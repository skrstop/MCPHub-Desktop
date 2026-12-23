// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, waitFor, cleanup } from '@testing-library/react';

const h = vi.hoisted(() => ({ getAdminToolsDocs: vi.fn() }));
vi.mock('@/services/adminService', () => ({
  getAdminToolsDocs: (...a: unknown[]) => h.getAdminToolsDocs(...a),
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (k: string, f?: Record<string, unknown>) =>
      f ? `${k}:${Object.values(f).join(',')}` : k,
  }),
}));
import { AdminToolsDialog } from './AdminToolsDialog';

afterEach(cleanup);

const doc = (over: Partial<Record<string, unknown>> = {}) => ({
  name: 'admin_list_servers',
  description: 'List servers.',
  write: false,
  confirm: 'never',
  permission: 'servers.view',
  readOnlyHint: true,
  destructive: false,
  idempotent: false,
  inputSchema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
  ...over,
});

const docs = (tools: unknown[], readOnly = false) => ({
  enabled: true,
  readOnly,
  instructions: 'instr',
  tools,
});

describe('AdminToolsDialog', () => {
  it('渲染全部工具卡与三徽章', async () => {
    const tools = [
      doc(),
      doc({ name: 'admin_add_server', write: true, readOnlyHint: false }),
      doc({ name: 'admin_remove_server', write: true, readOnlyHint: false, confirm: 'always', destructive: true }),
      doc({ name: 'admin_update_group', confirm: 'on-visibility-change' }),
    ];
    h.getAdminToolsDocs.mockResolvedValue(docs(tools));
    render(<AdminToolsDialog onClose={() => {}} />);
    await waitFor(() => expect(screen.getByText('admin_list_servers')).toBeTruthy());
    expect(screen.getByText('admin_add_server')).toBeTruthy();
    expect(screen.getByText('admin_remove_server')).toBeTruthy();
    expect(screen.getByText('admin_update_group')).toBeTruthy();
    // 徽章：read / write / needs confirm
    expect(screen.getAllByText('pages.dashboard.adminToolBadgeReadOnly').length).toBeGreaterThan(0);
    expect(screen.getAllByText('pages.dashboard.adminToolBadgeWrite').length).toBe(2);
    expect(screen.getAllByText('pages.dashboard.adminToolBadgeConfirm').length).toBe(2);
    // 参数列表：名称 + type + required（不渲染 inputSchema 参数 description）
    expect(screen.getAllByText(/^name$/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/· required/).length).toBeGreaterThan(0);
  });

  it('27 工具全部渲染', async () => {
    const tools = Array.from({ length: 27 }, (_, i) => doc({ name: `admin_tool_${i}` }));
    h.getAdminToolsDocs.mockResolvedValue(docs(tools));
    render(<AdminToolsDialog onClose={() => {}} />);
    await waitFor(() => expect(screen.getByText('admin_tool_26')).toBeTruthy());
    for (let i = 0; i < 27; i++) {
      expect(screen.getByText(`admin_tool_${i}`)).toBeTruthy();
    }
  });

  it('readOnly 模式显示提示条', async () => {
    h.getAdminToolsDocs.mockResolvedValue(docs([doc()], true));
    render(<AdminToolsDialog onClose={() => {}} />);
    await waitFor(() =>
      expect(screen.getByText('settings.adminMcp.readOnlyDescription')).toBeTruthy(),
    );
  });

  it('错误态展示错误消息', async () => {
    h.getAdminToolsDocs.mockRejectedValue(new Error('boom'));
    render(<AdminToolsDialog onClose={() => {}} />);
    await waitFor(() => expect(screen.getByText('boom')).toBeTruthy());
  });

  it('加载态：docs 未返回时不渲染工具卡', () => {
    h.getAdminToolsDocs.mockReturnValue(new Promise(() => {}));
    render(<AdminToolsDialog onClose={() => {}} />);
    expect(screen.queryByText('admin_list_servers')).toBeNull();
  });
});
