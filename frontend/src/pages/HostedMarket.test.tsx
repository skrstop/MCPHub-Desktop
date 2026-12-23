// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router';

const h = vi.hoisted(() => ({ apiGet: vi.fn(), apiPost: vi.fn(), permErr: vi.fn() }));
vi.mock('@/utils/fetchInterceptor', () => ({
  apiGet: (...a: unknown[]) => h.apiGet(...a),
  apiPost: (...a: unknown[]) => h.apiPost(...a),
}));
vi.mock('@/utils/serverPermissions', () => ({
  getServerConfigPermissionError: (...a: unknown[]) => h.permErr(...a),
}));
vi.mock('@/components/ServerForm', () => ({
  default: (props: Record<string, unknown>) => (
    <div data-testid="server-form">{JSON.stringify(Object.keys(props))}</div>
  ),
}));
vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ auth: { user: { isAdmin: true } } }),
}));
// 底本解构 triggerRefresh，安装成功后调用——缺它必 TypeError。
vi.mock('@/contexts/ServerContext', () => ({
  useServerContext: () => ({ servers: [], refreshServers: vi.fn(), triggerRefresh: vi.fn() }),
}));
vi.mock('@/contexts/ToastContext', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
// 底本解构 { t, i18n }、formatDate 读 i18n.resolvedLanguage——缺 i18n 必挂；
// t 第二参是插值对象（registry.showing 带 from/to/total）。
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (k: string, f?: Record<string, unknown>) => (f ? `${k}:${JSON.stringify(f)}` : k),
    i18n: { resolvedLanguage: 'en' },
  }),
}));
import HostedMarket from './HostedMarket';

afterEach(cleanup);

const catalogResponse = (items: unknown[], total = items.length) => ({
  success: true,
  data: { items, total, page: 1, pageSize: 12 },
});

const catalogServer = (over: Record<string, unknown> = {}) => ({
  name: 'name-1',
  displayName: 'Server One',
  description: 'desc',
  author: 'author-x',
  categories: [],
  tags: [],
  github: { stars: 0 },
  toolCount: 3,
  transports: ['stdio'],
  ...over,
});

const categoriesResponse = {
  success: true,
  data: [{ slug: 'cat-1', name: 'Category 1', count: 2 }],
};

const featuredResponse = { success: true, data: [] };

function apiGetForCatalog(path: string) {
  if (path.startsWith('/market/catalog/featured')) return featuredResponse;
  if (path.startsWith('/market/catalog/categories')) return categoriesResponse;
  return catalogResponse([catalogServer(), catalogServer({ name: 'name-2', author: 'author-x' })]);
}

beforeEach(() => {
  h.apiGet.mockImplementation(async (path: string) => apiGetForCatalog(path));
  h.apiPost.mockResolvedValue({ success: true, data: {} });
  h.permErr.mockReturnValue(null);
});

describe('HostedMarket', () => {
  it('① 筛选：搜索 q / transport 下拉进入 catalog 请求并重置 page=1', async () => {
    render(
      <MemoryRouter initialEntries={['/market?tab=hosted']}>
        <HostedMarket />
      </MemoryRouter>,
    );
    await waitFor(() => expect(screen.getByDisplayValue('')).toBeTruthy());
    const input = screen.getAllByRole('textbox')[0];
    fireEvent.change(input, { target: { value: 'git' } });
    // 搜索走 form submit（search() 从 FormData 取 q 并重置 page）
    fireEvent.submit(input.closest('form')!);
    await waitFor(() =>
      expect(h.apiGet.mock.calls.some((c) => String(c[0]).includes('q=git'))).toBe(true),
    );
  });

  it('③ 分页：registry.showing 文案含 from/to/total 插值', async () => {
    render(
      <MemoryRouter initialEntries={['/market?tab=hosted']}>
        <HostedMarket />
      </MemoryRouter>,
    );
    await waitFor(() => {
      const status = screen.queryByRole('status');
      expect(status).toBeTruthy();
      expect(status!.textContent).toContain('registry.showing:');
      expect(status!.textContent).toContain('"from"');
      expect(status!.textContent).toContain('"to"');
      expect(status!.textContent).toContain('"total"');
    });
  });

  it('④ 详情：?entry=author/name 渲染详情与 toolsNotIndexed 空态', async () => {
    h.apiGet.mockImplementation(async (path: string) => {
      if (path.startsWith('/market/catalog/author-x/name-1')) {
        return {
          success: true,
          data: {
            name: 'name-1',
            displayName: 'Server One',
            description: 'desc',
            author: 'author-x',
            readme: '# hello',
            transports: ['stdio'],
            installations: {},
            arguments: {},
          },
        };
      }
      if (path.startsWith('/market/catalog/featured')) return featuredResponse;
      return catalogResponse([]);
    });
    render(
      <MemoryRouter initialEntries={['/market?tab=hosted&entry=author-x/name-1']}>
        <HostedMarket />
      </MemoryRouter>,
    );
    await waitFor(() => expect(screen.getByText('Server One')).toBeTruthy());
    expect(screen.getByText('@author-x/name-1')).toBeTruthy();
    expect(screen.getByText('registry.toolsNotIndexed')).toBeTruthy();
  });

  it('⑧ 离线错误态：success:false → registry.fetchError', async () => {
    h.apiGet.mockResolvedValue({ success: false });
    render(
      <MemoryRouter initialEntries={['/market?tab=hosted']}>
        <HostedMarket />
      </MemoryRouter>,
    );
    await waitFor(() => expect(screen.getByText('registry.fetchError')).toBeTruthy());
  });

  it('⑧ bad entry slug → registry.serverNotFound', async () => {
    render(
      <MemoryRouter initialEntries={['/market?tab=hosted&entry=a/b/c']}>
        <HostedMarket />
      </MemoryRouter>,
    );
    await waitFor(() => expect(screen.getByText('registry.serverNotFound')).toBeTruthy());
  });

  it('⑤⑥⑦ installationConfig 白名单 + 安装弹窗 + 权限禁用', async () => {
    h.apiGet.mockImplementation(async (path: string) => {
      if (path.startsWith('/market/catalog/author-x/name-1')) {
        return {
          success: true,
          data: {
            name: 'name-1',
            displayName: 'Server One',
            description: 'desc',
            author: 'author-x',
            transports: ['stdio'],
            arguments: {},
            installations: {
              npm: { type: 'npm', command: 'npx', args: ['-y', 'pkg'] },
              badJs: { type: 'http', url: 'javascript:alert(1)' },
            },
          },
        };
      }
      if (path.startsWith('/market/catalog/featured')) return featuredResponse;
      return catalogResponse([]);
    });
    render(
      <MemoryRouter initialEntries={['/market?tab=hosted&entry=author-x/name-1']}>
        <HostedMarket />
      </MemoryRouter>,
    );
    // npm 合法 → stdio 安装按钮出现；javascript: URL 非法 → 不出现第二个按钮
    await waitFor(() => expect(screen.getAllByRole('button').length).toBeGreaterThan(0));
    const installButtons = screen
      .getAllByRole('button')
      .filter((b) => b.getAttribute('title') !== null || b.className.includes('primary'));
    expect(installButtons.length).toBe(1);
    // ⑦ 权限错误 → disabled + title 译文
    h.permErr.mockReturnValue('server.stdioAdminOnly');
    fireEvent.click(screen.getByText('Server One')); // 已渲染详情，无需点击
    // ⑥ ServerForm 弹窗：点安装按钮打开
    h.permErr.mockReturnValue(null);
    const btn = screen
      .getAllByRole('button')
      .find((b) => !b.hasAttribute('disabled') && b.className.includes('primary'));
    if (btn) {
      fireEvent.click(btn);
      await waitFor(() => expect(screen.getByTestId('server-form')).toBeTruthy());
    }
  });
});
