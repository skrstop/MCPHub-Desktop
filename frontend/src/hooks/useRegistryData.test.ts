// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, waitFor, cleanup } from '@testing-library/react';

const apiMocks = vi.hoisted(() => ({ apiGet: vi.fn() }));
vi.mock('../utils/fetchInterceptor', () => ({ apiGet: (...a: unknown[]) => apiMocks.apiGet(...a) }));

vi.mock('react-i18next', () => {
  const t = (k: string) => k;
  return { useTranslation: () => ({ t }) };
});

import { useRegistryData } from './useRegistryData';

const ok = <T,>(data: T) => ({ success: true, data });
const page = (cursor: string | null, count = 9) => ({
  servers: Array.from({ length: count }, (_, i) => ({ name: `srv${i}` })),
  metadata: { count, nextCursor: cursor },
});

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  apiMocks.apiGet.mockResolvedValue(ok(page('c2')));
});
afterEach(() => cleanup());

const waitLoaded = async (result: { current: ReturnType<typeof useRegistryData> }) => {
  await waitFor(() => expect(result.current.loading).toBe(false));
};

describe('useRegistryData', () => {
  it('初始加载：首页数据 + hasNextPage', async () => {
    const { result } = renderHook(() => useRegistryData());
    await waitLoaded(result);
    expect(result.current.servers).toHaveLength(9);
    expect(result.current.allServers).toHaveLength(9);
    expect(result.current.hasNextPage).toBe(true);
    expect(result.current.hasPreviousPage).toBe(false);
    expect(result.current.currentPage).toBe(1);
  });

  it('goToNextPage：成功后推进页码并保留历史', async () => {
    const { result } = renderHook(() => useRegistryData());
    await waitLoaded(result);
    apiMocks.apiGet.mockResolvedValue(ok(page(null)));
    await act(async () => {
      await result.current.goToNextPage();
    });
    expect(result.current.currentPage).toBe(2);
    expect(result.current.hasNextPage).toBe(false);
    expect(result.current.hasPreviousPage).toBe(true);
    // 第二页请求带 cursor
    expect(apiMocks.apiGet).toHaveBeenLastCalledWith(expect.stringContaining('cursor=c2'));
  });

  it('goToNextPage：无下一页时 no-op', async () => {
    apiMocks.apiGet.mockResolvedValue(ok(page(null)));
    const { result } = renderHook(() => useRegistryData());
    await waitLoaded(result);
    const before = apiMocks.apiGet.mock.calls.length;
    await act(async () => {
      await result.current.goToNextPage();
    });
    expect(apiMocks.apiGet.mock.calls.length).toBe(before);
    expect(result.current.currentPage).toBe(1);
  });

  it('goToPreviousPage：回到上一页', async () => {
    const { result } = renderHook(() => useRegistryData());
    await waitLoaded(result);
    await act(async () => {
      await result.current.goToNextPage();
    });
    await act(async () => {
      await result.current.goToPreviousPage();
    });
    expect(result.current.currentPage).toBe(1);
    expect(result.current.hasPreviousPage).toBe(false);
  });

  it('goToPreviousPage：第 1 页时 no-op', async () => {
    const { result } = renderHook(() => useRegistryData());
    await waitLoaded(result);
    const before = apiMocks.apiGet.mock.calls.length;
    await act(async () => {
      await result.current.goToPreviousPage();
    });
    expect(apiMocks.apiGet.mock.calls.length).toBe(before);
  });

  it('changePage：相同页 no-op / 前进 / 后退', async () => {
    const { result } = renderHook(() => useRegistryData());
    await waitLoaded(result);
    await act(async () => {
      await result.current.changePage(1); // 相同页
    });
    expect(result.current.currentPage).toBe(1);
    await act(async () => {
      await result.current.changePage(2);
    });
    expect(result.current.currentPage).toBe(2);
    await act(async () => {
      await result.current.changePage(1);
    });
    expect(result.current.currentPage).toBe(1);
  });

  it('changePage：越界前进（无下一页）不动', async () => {
    apiMocks.apiGet.mockResolvedValue(ok(page(null)));
    const { result } = renderHook(() => useRegistryData());
    await waitLoaded(result);
    await act(async () => {
      await result.current.changePage(2);
    });
    expect(result.current.currentPage).toBe(1);
  });

  it('changeServersPerPage：重置分页并按新页大小拉取', async () => {
    const { result } = renderHook(() => useRegistryData());
    await waitLoaded(result);
    apiMocks.apiGet.mockResolvedValue(ok(page(null, 6)));
    await act(async () => {
      await result.current.changeServersPerPage(6);
    });
    expect(result.current.serversPerPage).toBe(6);
    expect(result.current.currentPage).toBe(1);
    expect(apiMocks.apiGet).toHaveBeenLastCalledWith(expect.stringContaining('limit=6'));
  });

  it('fetchRegistryServers：非法数据结构 → fetchError', async () => {
    apiMocks.apiGet.mockResolvedValue(ok({ servers: 'bad', metadata: {} }));
    const { result } = renderHook(() => useRegistryData());
    await waitFor(() => expect(result.current.error).toBe('registry.fetchError'));
  });

  it('fetchRegistryServers：响应失败 → fetchError', async () => {
    apiMocks.apiGet.mockResolvedValue({ success: false });
    const { result } = renderHook(() => useRegistryData());
    await waitFor(() => expect(result.current.error).toBe('registry.fetchError'));
  });

  it('fetchRegistryServers：抛非 Error → String(err)', async () => {
    apiMocks.apiGet.mockRejectedValue('raw');
    const { result } = renderHook(() => useRegistryData());
    await waitFor(() => expect(result.current.error).toBe('raw'));
  });

  it('fetchRegistryServers：带 search 参数', async () => {
    const { result } = renderHook(() => useRegistryData());
    await waitLoaded(result);
    await act(async () => {
      await result.current.searchServers('abc');
    });
    expect(apiMocks.apiGet).toHaveBeenLastCalledWith(expect.stringContaining('search=abc'));
    expect(result.current.searchQuery).toBe('abc');
  });

  it('clearSearch：清空并回源', async () => {
    const { result } = renderHook(() => useRegistryData());
    await waitLoaded(result);
    await act(async () => {
      await result.current.searchServers('abc');
    });
    await act(async () => {
      await result.current.clearSearch();
    });
    expect(result.current.searchQuery).toBe('');
    expect(apiMocks.apiGet).toHaveBeenLastCalledWith(expect.not.stringContaining('search=abc'));
  });

  it('fetchServerByName：成功 / 空列表 / 响应失败 / 抛错', async () => {
    const { result } = renderHook(() => useRegistryData());
    await waitLoaded(result);
    apiMocks.apiGet.mockResolvedValue(ok({ servers: [{ name: 'a' }] }));
    await act(async () => {
      await expect(result.current.fetchServerByName('a b')).resolves.toEqual({ name: 'a' });
    });
    expect(apiMocks.apiGet).toHaveBeenLastCalledWith('/registry/servers/versions?serverName=a%20b');
    apiMocks.apiGet.mockResolvedValue(ok({ servers: [] }));
    await act(async () => {
      await expect(result.current.fetchServerByName('a')).resolves.toBeNull();
    });
    expect(result.current.error).toBe('registry.serverNotFound');
    apiMocks.apiGet.mockResolvedValue(ok({ servers: 'bad' }));
    await act(async () => {
      await expect(result.current.fetchServerByName('a')).resolves.toBeNull();
    });
    expect(result.current.error).toBe('registry.serverNotFound');
    apiMocks.apiGet.mockResolvedValue({ success: false });
    await act(async () => {
      await expect(result.current.fetchServerByName('a')).resolves.toBeNull();
    });
    expect(result.current.error).toBe('registry.serverNotFound');
    apiMocks.apiGet.mockRejectedValue(new Error('bn'));
    await act(async () => {
      await expect(result.current.fetchServerByName('a')).resolves.toBeNull();
    });
    expect(result.current.error).toBe('bn');
  });

  it('fetchServerVersions：成功 / 非法 / 响应失败 / 抛错', async () => {
    const { result } = renderHook(() => useRegistryData());
    await waitLoaded(result);
    apiMocks.apiGet.mockResolvedValue(ok({ servers: [{ name: 'a' }] }));
    await act(async () => {
      await expect(result.current.fetchServerVersions('a')).resolves.toEqual([{ name: 'a' }]);
    });
    apiMocks.apiGet.mockResolvedValue(ok({ servers: 'bad' }));
    await act(async () => {
      await expect(result.current.fetchServerVersions('a')).resolves.toEqual([]);
    });
    apiMocks.apiGet.mockResolvedValue({ success: false });
    await act(async () => {
      await expect(result.current.fetchServerVersions('a')).resolves.toEqual([]);
    });
    apiMocks.apiGet.mockRejectedValue(new Error('v'));
    await act(async () => {
      await expect(result.current.fetchServerVersions('a')).resolves.toEqual([]);
    });
    expect(result.current.error).toBe('v');
  });

  it('fetchServerVersion：成功 / 无 server / 响应失败 / 抛错', async () => {
    const { result } = renderHook(() => useRegistryData());
    await waitLoaded(result);
    apiMocks.apiGet.mockResolvedValue(ok({ server: { name: 'a', version: '1' } }));
    await act(async () => {
      await expect(result.current.fetchServerVersion('a', '1')).resolves.toEqual({
        server: { name: 'a', version: '1' },
      });
    });
    expect(apiMocks.apiGet).toHaveBeenLastCalledWith(
      '/registry/servers/version?serverName=a&version=1',
    );
    apiMocks.apiGet.mockResolvedValue(ok({}));
    await act(async () => {
      await expect(result.current.fetchServerVersion('a', '1')).resolves.toBeNull();
    });
    apiMocks.apiGet.mockResolvedValue({ success: false });
    await act(async () => {
      await expect(result.current.fetchServerVersion('a', '1')).resolves.toBeNull();
    });
    apiMocks.apiGet.mockRejectedValue(new Error('sv'));
    await act(async () => {
      await expect(result.current.fetchServerVersion('a', '1')).resolves.toBeNull();
    });
    expect(result.current.error).toBe('sv');
  });

  it('active=false 时不拉取；激活后按共享页大小拉取', async () => {
    const { result, rerender } = renderHook(({ active }: { active?: boolean }) => useRegistryData({ active }), {
      initialProps: { active: false },
    });
    expect(apiMocks.apiGet).not.toHaveBeenCalled();
    rerender({ active: true });
    await waitFor(() => expect(apiMocks.apiGet).toHaveBeenCalled());
    await waitFor(() => expect(result.current.loading).toBe(false));
  });

  it('externalServersPerPage 变化时同步页大小并重拉', async () => {
    const { result, rerender } = renderHook(
      ({ n }: { n?: number }) => useRegistryData({ serversPerPage: n }),
      { initialProps: { n: 12 as number | undefined } },
    );
    await waitLoaded(result);
    expect(result.current.serversPerPage).toBe(12);
    rerender({ n: 6 });
    await waitFor(() => expect(result.current.serversPerPage).toBe(6));
    expect(result.current.currentPage).toBe(1);
  });

  it('翻页失败时不推进页码', async () => {
    const { result } = renderHook(() => useRegistryData());
    await waitLoaded(result);
    apiMocks.apiGet.mockRejectedValue(new Error('pg'));
    await act(async () => {
      await result.current.goToNextPage();
    });
    expect(result.current.currentPage).toBe(1);
    expect(result.current.error).toBe('pg');
  });

  it('第二页数据按页偏移合并进 allServers', async () => {
    const { result } = renderHook(() => useRegistryData());
    await waitLoaded(result);
    apiMocks.apiGet.mockResolvedValue(
      ok({ servers: [{ name: 'p2a' }, { name: 'p2b' }], metadata: { count: 2, nextCursor: null } }),
    );
    await act(async () => {
      await result.current.goToNextPage();
    });
    expect(result.current.allServers.map((s) => (s as unknown as { name: string }).name)).toEqual([
      ...Array.from({ length: 9 }, (_, i) => `srv${i}`),
      'p2a',
      'p2b',
    ]);
  });

  it('翻页到第 3 页再返回：allServers 按偏移裁剪合并', async () => {
    const { result } = renderHook(() => useRegistryData());
    await waitLoaded(result);
    // 第 2 页：9 条（count===limit 才有下一页）
    await act(async () => {
      await result.current.goToNextPage();
    });
    // 第 3 页：2 条，无下一页
    apiMocks.apiGet.mockResolvedValue(
      ok({ servers: [{ name: 'p3a' }, { name: 'p3b' }], metadata: { count: 2, nextCursor: null } }),
    );
    await act(async () => {
      await result.current.goToNextPage();
    });
    expect(result.current.currentPage).toBe(3);
    // 返回第 2 页：prev(20) > 9 + 9 → 触发尾部保留分支
    apiMocks.apiGet.mockResolvedValue(ok(page('c3')));
    await act(async () => {
      await result.current.goToPreviousPage();
    });
    expect(result.current.currentPage).toBe(2);
    const names = result.current.allServers.map((s) => (s as unknown as { name: string }).name);
    expect(names).toHaveLength(20);
    expect(names.slice(9, 18)).toEqual(Array.from({ length: 9 }, (_, i) => `srv${i}`));
    expect(names.slice(18)).toEqual(['p3a', 'p3b']);
  });

  it('响应失败时翻页不推进（targetPage>1 的 else 分支）', async () => {
    const { result } = renderHook(() => useRegistryData());
    await waitLoaded(result);
    apiMocks.apiGet.mockResolvedValue({ success: false });
    await act(async () => {
      await result.current.goToNextPage();
    });
    expect(result.current.currentPage).toBe(1);
    expect(result.current.error).toBe('registry.fetchError');
  });

  it('返回上一页失败时不回退页码', async () => {
    const { result } = renderHook(() => useRegistryData());
    await waitLoaded(result);
    await act(async () => {
      await result.current.goToNextPage();
    });
    apiMocks.apiGet.mockRejectedValue(new Error('back'));
    await act(async () => {
      await result.current.goToPreviousPage();
    });
    expect(result.current.currentPage).toBe(2);
    expect(result.current.error).toBe('back');
  });

  it('fetchServerByName / Versions / Version 抛非 Error → String(err)', async () => {
    const { result } = renderHook(() => useRegistryData());
    await waitLoaded(result);
    apiMocks.apiGet.mockRejectedValue('raw');
    await act(async () => {
      await expect(result.current.fetchServerByName('a')).resolves.toBeNull();
    });
    expect(result.current.error).toBe('raw');
    await act(async () => {
      await expect(result.current.fetchServerVersions('a')).resolves.toEqual([]);
    });
    expect(result.current.error).toBe('raw');
    await act(async () => {
      await expect(result.current.fetchServerVersion('a', '1')).resolves.toBeNull();
    });
    expect(result.current.error).toBe('raw');
  });

  it('翻页时数据结构非法 → fetchError 且不推进', async () => {
    const { result } = renderHook(() => useRegistryData());
    await waitLoaded(result);
    apiMocks.apiGet.mockResolvedValue(ok({ servers: 'bad', metadata: {} }));
    await act(async () => {
      await result.current.goToNextPage();
    });
    expect(result.current.currentPage).toBe(1);
    expect(result.current.error).toBe('registry.fetchError');
  });

  it('双击翻页：在途时第二次调用早退，只发一次请求且 history 只 push 一次', async () => {
    const { result } = renderHook(() => useRegistryData());
    await waitLoaded(result);
    let resolvePage2!: (v: unknown) => void;
    apiMocks.apiGet.mockImplementation(
      () => new Promise((res) => { resolvePage2 = res; }),
    );
    let first!: Promise<void>;
    let second!: Promise<void>;
    act(() => {
      first = result.current.goToNextPage();
    });
    act(() => {
      second = result.current.goToNextPage();
    });
    await act(async () => {
      resolvePage2(ok(page(null)));
      await Promise.all([first, second]);
    });
    const cursorCalls = apiMocks.apiGet.mock.calls.filter((c) =>
      String(c[0]).includes('cursor='),
    );
    expect(cursorCalls).toHaveLength(1);
    expect(result.current.currentPage).toBe(2);
    // history 只 push 一次：回退一次即回到第 1 页且无更早页
    apiMocks.apiGet.mockResolvedValue(ok(page('c2')));
    await act(async () => {
      await result.current.goToPreviousPage();
    });
    expect(result.current.currentPage).toBe(1);
    expect(result.current.hasPreviousPage).toBe(false);
  });

  it('双击回退：在途时第二次调用早退', async () => {
    const { result } = renderHook(() => useRegistryData());
    await waitLoaded(result);
    await act(async () => {
      await result.current.goToNextPage();
    });
    let resolvePage1!: (v: unknown) => void;
    apiMocks.apiGet.mockImplementation(
      () => new Promise((res) => { resolvePage1 = res; }),
    );
    let first!: Promise<void>;
    let second!: Promise<void>;
    act(() => {
      first = result.current.goToPreviousPage();
    });
    act(() => {
      second = result.current.goToPreviousPage();
    });
    await act(async () => {
      resolvePage1(ok(page('c2')));
      await Promise.all([first, second]);
    });
    const cursorCalls = apiMocks.apiGet.mock.calls.filter((c) =>
      String(c[0]).includes('cursor='),
    );
    // 初始加载 1 次 + 翻到第 2 页 1 次 + 回退 1 次（回退 cursor 为 '' 不带参数）= 3 次
    expect(apiMocks.apiGet.mock.calls).toHaveLength(3);
    expect(result.current.currentPage).toBe(1);
  });

  it('翻页失败后在途标志清除，可再次翻页', async () => {
    const { result } = renderHook(() => useRegistryData());
    await waitLoaded(result);
    apiMocks.apiGet.mockRejectedValue(new Error('pg'));
    await act(async () => {
      await result.current.goToNextPage();
    });
    expect(result.current.currentPage).toBe(1);
    apiMocks.apiGet.mockResolvedValue(ok(page(null)));
    await act(async () => {
      await result.current.goToNextPage();
    });
    expect(result.current.currentPage).toBe(2);
  });

  it('active 切换 false→true 且页大小未变时不重复拉取', async () => {    const { result, rerender } = renderHook(({ active }: { active?: boolean }) => useRegistryData({ active }), {
      initialProps: { active: true },
    });
    await waitLoaded(result);
    const calls = apiMocks.apiGet.mock.calls.length;
    rerender({ active: false });
    rerender({ active: true });
    await waitLoaded(result);
    expect(apiMocks.apiGet.mock.calls.length).toBe(calls);
  });
});
