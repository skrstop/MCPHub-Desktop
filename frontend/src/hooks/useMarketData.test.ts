// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, waitFor, cleanup } from '@testing-library/react';

const apiMocks = vi.hoisted(() => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(),
}));
vi.mock('../utils/fetchInterceptor', () => ({
  apiGet: (...a: unknown[]) => apiMocks.apiGet(...a),
  apiPost: (...a: unknown[]) => apiMocks.apiPost(...a),
}));

vi.mock('react-i18next', () => {
  const t = (k: string) => k;
  return { useTranslation: () => ({ t }) };
});

import { useMarketData } from './useMarketData';

const servers = Array.from({ length: 12 }, (_, i) => ({ name: `srv${i}`, installations: {} }));
const ok = <T,>(data: T) => ({ success: true, data });

// T20.2 (origin #1995)：带 categories 的数据集，验证逐类计数与全量计数。
const categorizedServers = [
  { name: 'a', installations: {}, categories: ['Communication', 'Dev Tools'] },
  { name: 'b', installations: {}, categories: ['Communication'] },
  { name: 'c', installations: {}, categories: ['Dev Tools', 'Dev Tools'] }, // 去重后计 1
];

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  apiMocks.apiGet.mockImplementation((url: string) => {
    if (url === '/market/servers') return Promise.resolve(ok(servers));
    if (url === '/market/categories') return Promise.resolve(ok(['cat1', 'cat2']));
    if (url === '/market/tags') return Promise.resolve(ok(['tag1']));
    if (url === '/servers') return Promise.resolve(ok([{ name: 'srv1' }]));
    return Promise.resolve(ok({}));
  });
});
afterEach(() => cleanup());

describe('useMarketData', () => {
  it('初始加载：分页、分类、标签、已安装列表', async () => {
    const { result } = renderHook(() => useMarketData());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.servers).toHaveLength(9); // 默认每页 9
    expect(result.current.allServers).toHaveLength(12);
    expect(result.current.totalPages).toBe(2);
    expect(result.current.categories).toEqual(['cat1', 'cat2']);
    expect(result.current.tags).toEqual(['tag1']);
    expect(result.current.isServerInstalled('srv1')).toBe(true);
    expect(result.current.isServerInstalled('srv2')).toBe(false);
  });

  it('T20.2：totalCatalogCount 为全量数、categoryCounts 按类去重累计', async () => {
    apiMocks.apiGet.mockImplementation((url: string) =>
      url === '/market/servers' ? Promise.resolve(ok(categorizedServers)) : Promise.resolve(ok([])),
    );
    const { result } = renderHook(() => useMarketData());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.totalCatalogCount).toBe(3);
    expect(result.current.categoryCounts).toEqual({ Communication: 2, 'Dev Tools': 2 });
  });

  it('fetchMarketServers 返回非法数据 → 设置 fetchError', async () => {    apiMocks.apiGet.mockImplementation((url: string) =>
      url === '/market/servers' ? Promise.resolve({ success: true, data: 'bad' }) : Promise.resolve(ok([])),
    );
    const { result } = renderHook(() => useMarketData());
    await waitFor(() => expect(result.current.error).toBe('market.fetchError'));
  });

  it('fetchMarketServers 抛错 → error 为异常消息', async () => {
    apiMocks.apiGet.mockImplementation((url: string) =>
      url === '/market/servers' ? Promise.reject(new Error('net')) : Promise.resolve(ok([])),
    );
    const { result } = renderHook(() => useMarketData());
    await waitFor(() => expect(result.current.error).toBe('net'));
  });

  it('fetchCategories / fetchTags 非法数据与抛错均静默', async () => {
    apiMocks.apiGet.mockImplementation((url: string) => {
      if (url === '/market/categories' || url === '/market/tags') return Promise.reject(new Error('x'));
      if (url === '/market/servers') return Promise.resolve(ok(servers));
      return Promise.resolve(ok([]));
    });
    const { result } = renderHook(() => useMarketData());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.categories).toEqual([]);
    expect(result.current.tags).toEqual([]);
  });

  it('fetchInstalledServers 抛错静默', async () => {
    apiMocks.apiGet.mockImplementation((url: string) => {
      if (url === '/servers') return Promise.reject(new Error('x'));
      if (url === '/market/servers') return Promise.resolve(ok(servers));
      return Promise.resolve(ok([]));
    });
    const { result } = renderHook(() => useMarketData());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.isServerInstalled('srv1')).toBe(false);
  });

  it('changePage 翻页', async () => {
    const { result } = renderHook(() => useMarketData());
    await waitFor(() => expect(result.current.loading).toBe(false));
    act(() => result.current.changePage(2));
    expect(result.current.currentPage).toBe(2);
    expect(result.current.servers[0].name).toBe('srv9');
  });

  it('changeServersPerPage 修改页大小并回到第 1 页', async () => {
    const { result } = renderHook(() => useMarketData());
    await waitFor(() => expect(result.current.loading).toBe(false));
    act(() => result.current.changePage(2));
    act(() => result.current.changeServersPerPage(6));
    expect(result.current.serversPerPage).toBe(6);
    expect(result.current.currentPage).toBe(1);
    expect(result.current.totalPages).toBe(2);
    expect(window.localStorage.getItem('mcphub_market_per_page')).toBe('6');
  });

  it('externalServersPerPage 受控：初始与后续变化', async () => {
    const { result, rerender } = renderHook(({ n }: { n?: number }) => useMarketData(n), {
      initialProps: { n: 12 },
    });
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.serversPerPage).toBe(12);
    rerender({ n: 6 });
    await waitFor(() => expect(result.current.serversPerPage).toBe(6));
    expect(result.current.currentPage).toBe(1);
    // 相同值不触发重置
    rerender({ n: 6 });
    expect(result.current.currentPage).toBe(1);
  });

  it('fetchServerByName：成功 / 未找到 / 抛错', async () => {
    const { result } = renderHook(() => useMarketData());
    await waitFor(() => expect(result.current.loading).toBe(false));
    apiMocks.apiGet.mockResolvedValue(ok({ name: 'srvX' }));
    await act(async () => {
      await expect(result.current.fetchServerByName('srvX')).resolves.toEqual({ name: 'srvX' });
    });
    expect(result.current.currentServer).toEqual({ name: 'srvX' });
    apiMocks.apiGet.mockResolvedValue({ success: true, data: null });
    await act(async () => {
      await expect(result.current.fetchServerByName('nope')).resolves.toBeNull();
    });
    expect(result.current.error).toBe('market.serverNotFound');
    apiMocks.apiGet.mockRejectedValue(new Error('nf'));
    await act(async () => {
      await expect(result.current.fetchServerByName('nope')).resolves.toBeNull();
    });
    expect(result.current.error).toBe('nf');
  });

  it('searchServers：空查询回源刷新 / 成功 / 非法 / 抛错', async () => {
    const { result } = renderHook(() => useMarketData());
    await waitFor(() => expect(result.current.loading).toBe(false));
    await act(async () => {
      await result.current.searchServers('  ');
    });
    expect(result.current.searchQuery).toBe('  ');
    apiMocks.apiGet.mockResolvedValue(ok([{ name: 'hit1' }]));
    await act(async () => {
      await result.current.searchServers('hit');
    });
    expect(apiMocks.apiGet).toHaveBeenCalledWith('/market/servers/search?query=hit');
    expect(result.current.allServers).toEqual([{ name: 'hit1' }]);
    expect(result.current.servers).toEqual([{ name: 'hit1' }]);
    apiMocks.apiGet.mockResolvedValue({ success: false });
    await act(async () => {
      await result.current.searchServers('hit');
    });
    expect(result.current.error).toBe('market.searchError');
    apiMocks.apiGet.mockRejectedValue(new Error('se'));
    await act(async () => {
      await result.current.searchServers('hit');
    });
    expect(result.current.error).toBe('se');
  });

  it('filterByCategory：空回源 / 成功 / 非法 / 抛错，并重置 tag', async () => {
    const { result } = renderHook(() => useMarketData());
    await waitFor(() => expect(result.current.loading).toBe(false));
    await act(async () => {
      await result.current.filterByTag('tag1');
    });
    expect(result.current.selectedTag).toBe('tag1');
    await act(async () => {
      await result.current.filterByCategory('');
    });
    expect(result.current.selectedCategory).toBe('');
    expect(result.current.selectedTag).toBe('');
    apiMocks.apiGet.mockResolvedValue(ok([{ name: 'c1' }]));
    await act(async () => {
      await result.current.filterByCategory('cat1');
    });
    expect(apiMocks.apiGet).toHaveBeenCalledWith('/market/categories/cat1');
    expect(result.current.allServers).toEqual([{ name: 'c1' }]);
    apiMocks.apiGet.mockResolvedValue({ success: false });
    await act(async () => {
      await result.current.filterByCategory('cat1');
    });
    expect(result.current.error).toBe('market.filterError');
    apiMocks.apiGet.mockRejectedValue(new Error('ce'));
    await act(async () => {
      await result.current.filterByCategory('cat1');
    });
    expect(result.current.error).toBe('ce');
  });

  it('filterByTag：空回源 / 成功 / 非法 / 抛错，并重置 category', async () => {
    const { result } = renderHook(() => useMarketData());
    await waitFor(() => expect(result.current.loading).toBe(false));
    await act(async () => {
      await result.current.filterByCategory('cat1');
    });
    expect(result.current.selectedCategory).toBe('cat1');
    await act(async () => {
      await result.current.filterByTag('');
    });
    expect(result.current.selectedTag).toBe('');
    expect(result.current.selectedCategory).toBe('');
    apiMocks.apiGet.mockResolvedValue(ok([{ name: 't1' }]));
    await act(async () => {
      await result.current.filterByTag('tag1');
    });
    expect(apiMocks.apiGet).toHaveBeenCalledWith('/market/tags/tag1');
    expect(result.current.allServers).toEqual([{ name: 't1' }]);
    apiMocks.apiGet.mockResolvedValue({ success: false });
    await act(async () => {
      await result.current.filterByTag('tag1');
    });
    expect(result.current.error).toBe('market.tagFilterError');
    apiMocks.apiGet.mockRejectedValue(new Error('te'));
    await act(async () => {
      await result.current.filterByTag('tag1');
    });
    expect(result.current.error).toBe('te');
  });

  it('installServer：无安装方式 → false + 错误', async () => {
    const { result } = renderHook(() => useMarketData());
    await waitFor(() => expect(result.current.loading).toBe(false));
    await act(async () => {
      await expect(result.current.installServer({ name: 's', installations: {} } as never, {} as never)).resolves.toBe(false);
    });
    expect(result.current.error).toBe('market.noInstallationMethod');
  });

  it('installServer：npm stdio 合并配置并成功', async () => {
    const { result } = renderHook(() => useMarketData());
    await waitFor(() => expect(result.current.loading).toBe(false));
    apiMocks.apiPost.mockResolvedValue({ success: true });
    const server = {
      name: 's1',
      installations: { npm: { command: 'npx', args: ['-y', 'pkg'], env: { A: '1' } } },
    };
    await act(async () => {
      await expect(
        result.current.installServer(server as never, { type: 'stdio', env: { B: '2' } } as never),
      ).resolves.toBe(true);
    });
    expect(apiMocks.apiPost).toHaveBeenCalledWith('/servers', {
      name: 's1',
      config: { command: 'npx', args: ['-y', 'pkg'], env: { A: '1', B: '2' } },
    });
    expect(result.current.error).toBeNull();
  });

  it('installServer：非 stdio 时透传 customConfig', async () => {
    const { result } = renderHook(() => useMarketData());
    await waitFor(() => expect(result.current.loading).toBe(false));
    apiMocks.apiPost.mockResolvedValue({ success: true });
    const server = { name: 's2', installations: { http: { url: 'x' } } };
    await act(async () => {
      await expect(
        result.current.installServer(server as never, { type: 'http', url: 'custom' } as never),
      ).resolves.toBe(true);
    });
    expect(apiMocks.apiPost).toHaveBeenCalledWith('/servers', {
      name: 's2',
      config: { type: 'http', url: 'custom' },
    });
  });

  it('installServer：API 返回失败 → 抛错并置 error', async () => {
    const { result } = renderHook(() => useMarketData());
    await waitFor(() => expect(result.current.loading).toBe(false));
    apiMocks.apiPost.mockResolvedValue({ success: false, message: 'dup' });
    const server = { name: 's', installations: { npm: {} } };
    await act(async () => {
      await expect(result.current.installServer(server as never, { type: 'stdio' } as never)).resolves.toBe(false);
    });
    expect(result.current.error).toBe('dup');
  });

  it('installServer：API 抛错 → error 为消息', async () => {
    const { result } = renderHook(() => useMarketData());
    await waitFor(() => expect(result.current.loading).toBe(false));
    apiMocks.apiPost.mockRejectedValue(new Error('post fail'));
    const server = { name: 's', installations: { npm: {} } };
    await act(async () => {
      await expect(result.current.installServer(server as never, { type: 'stdio' } as never)).resolves.toBe(false);
    });
    expect(result.current.error).toBe('post fail');
  });

  it('installServer：installations 存在但目标方式缺失 → false', async () => {
    const { result } = renderHook(() => useMarketData());
    await waitFor(() => expect(result.current.loading).toBe(false));
    // installations 有键但取出的 installation 为 undefined 不可构造（防御分支）
    const server = { name: 's', installations: { npm: undefined } };
    await act(async () => {
      await expect(result.current.installServer(server as never, { type: 'stdio' } as never)).resolves.toBe(false);
    });
    expect(result.current.error).toBe('market.noInstallationMethod');
  });

  it('fetchMarketServers 抛非 Error → String(err)', async () => {
    apiMocks.apiGet.mockImplementation((url: string) =>
      url === '/market/servers' ? Promise.reject('str') : Promise.resolve(ok([])),
    );
    const { result } = renderHook(() => useMarketData());
    await waitFor(() => expect(result.current.error).toBe('str'));
  });

  it('fetchCategories / fetchTags 返回 success=false → 保持空', async () => {
    apiMocks.apiGet.mockImplementation((url: string) => {
      if (url === '/market/categories' || url === '/market/tags') return Promise.resolve({ success: false });
      if (url === '/market/servers') return Promise.resolve(ok(servers));
      return Promise.resolve(ok([]));
    });
    const { result } = renderHook(() => useMarketData());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.categories).toEqual([]);
    expect(result.current.tags).toEqual([]);
  });

  it('fetchInstalledServers 返回 success=false → 保持空', async () => {
    apiMocks.apiGet.mockImplementation((url: string) => {
      if (url === '/servers') return Promise.resolve({ success: false });
      if (url === '/market/servers') return Promise.resolve(ok(servers));
      return Promise.resolve(ok([]));
    });
    const { result } = renderHook(() => useMarketData());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.isServerInstalled('srv1')).toBe(false);
  });

  it('changePage 超界页码被钳制到最后一页', async () => {
    const { result } = renderHook(() => useMarketData());
    await waitFor(() => expect(result.current.loading).toBe(false));
    act(() => result.current.changePage(99));
    expect(result.current.currentPage).toBe(2);
  });

  it('各 catch 抛非 Error 时 error 为 String(err)', async () => {
    const { result } = renderHook(() => useMarketData());
    await waitFor(() => expect(result.current.loading).toBe(false));
    apiMocks.apiGet.mockRejectedValue('raw');
    await act(async () => {
      await result.current.fetchServerByName('x');
    });
    expect(result.current.error).toBe('raw');
    await act(async () => {
      await result.current.searchServers('q');
    });
    expect(result.current.error).toBe('raw');
    await act(async () => {
      await result.current.filterByCategory('c');
    });
    expect(result.current.error).toBe('raw');
    await act(async () => {
      await result.current.filterByTag('t');
    });
    expect(result.current.error).toBe('raw');
  });

  it('installServer：installations 为 undefined → false', async () => {
    const { result } = renderHook(() => useMarketData());
    await waitFor(() => expect(result.current.loading).toBe(false));
    await act(async () => {
      await expect(
        result.current.installServer({ name: 's' } as never, { type: 'stdio' } as never),
      ).resolves.toBe(false);
    });
    expect(result.current.error).toBe('market.noInstallationMethod');
  });

  it('installServer：API 失败无 message → 默认文案；抛非 Error → String(err)', async () => {
    const { result } = renderHook(() => useMarketData());
    await waitFor(() => expect(result.current.loading).toBe(false));
    const server = { name: 's', installations: { npm: {} } };
    apiMocks.apiPost.mockResolvedValue({ success: false });
    await act(async () => {
      await expect(result.current.installServer(server as never, { type: 'stdio' } as never)).resolves.toBe(false);
    });
    expect(result.current.error).toBe('Failed to install server');
    apiMocks.apiPost.mockRejectedValue('raw');
    await act(async () => {
      await expect(result.current.installServer(server as never, { type: 'stdio' } as never)).resolves.toBe(false);
    });
    expect(result.current.error).toBe('raw');
  });
});
