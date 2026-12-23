// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, act, waitFor, cleanup, renderHook, configure } from '@testing-library/react';
import React from 'react';

// waitFor 默认 1000ms 超时：本文件含 1000ms 轮询 interval 的等待链，
// 满载下 1s 不够（100 轮第 27 轮根因）。与 ragPageTestSetup 同步放宽。
configure({ asyncUtilTimeout: 5000 });

// ---------------- mocks ----------------
const tMock = vi.hoisted(() => (k: string, o?: Record<string, unknown>) => k);
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: tMock }) }));

const listenMock = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/event', () => ({
  listen: (...a: unknown[]) => listenMock(...a),
  emit: vi.fn(),
}));

const authState = vi.hoisted(() => ({
  auth: { loading: false, isAuthenticated: true, user: null, error: null },
}));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => authState }));

const settingsState = vi.hoisted(() => ({ smartRoutingConfig: { enabled: false } }));
vi.mock('@/contexts/SettingsContext', () => ({ useSettings: () => settingsState }));

const toastMocks = vi.hoisted(() => ({ showToast: vi.fn() }));
vi.mock('@/contexts/ToastContext', () => ({
  useToast: () => toastMocks,
  ToastProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

const isTauriMock = vi.hoisted(() => vi.fn(() => true));
vi.mock('@/utils/tauriClient', () => ({ isTauri: () => isTauriMock() }));

const reindexSmartRouting = vi.hoisted(() => vi.fn());
vi.mock('@/services/smartRoutingService', () => ({ reindexSmartRouting: (...a: unknown[]) => reindexSmartRouting(...a) }));

vi.mock('@/components/ReindexDialog', () => ({
  default: (props: { open: boolean; mode: string; scope: string; targetModel: string; onClose: () => void }) => (
    <div data-testid="reindex-dialog" data-mode={props.mode} data-scope={props.scope} data-model={props.targetModel}>
      <button data-testid="dialog-close" onClick={props.onClose} />
    </div>
  ),
}));

const svc = vi.hoisted(() => {
  const fn = () => vi.fn();
  return {
    listRagDocs: fn(),
    getRagSettings: fn(),
    getRagModelLimits: fn(),
    saveRagSettings: fn(),
    deleteRagDoc: fn(),
    updateRagDoc: fn(),
    getRagDocPaged: fn(),
    getRagChunksPaged: fn(),
    uploadRagDoc: fn(),
    beginRagImportSession: fn(),
    endRagImportSession: fn(),
    pickRagFiles: fn(),
    pickRagFolder: fn(),
    openRagFileLocation: fn(),
    openRagSourceFile: fn(),
    ragToggle: fn(),
    ragStatus: fn(),
    searchRagDocs: fn(),
    setRagTags: fn(),
    reindexAllRag: fn(),
    listRagModels: fn(),
    currentRagModel: fn(),
    selectRagModel: fn(),
    downloadRagModel: fn(),
    checkRagUpdate: fn(),
    previewBatchUpdate: fn(),
    batchUpdateRagDocs: fn(),
    getOcrStatus: fn(),
  };
});
vi.mock('@/services/ragService', () => svc);

import { RagDataProvider, useRagData } from './useRagData';
import type { RagDocInfo } from '@/types';

let captured: ReturnType<typeof useRagData> | null = null;

const Probe: React.FC = () => {
  const ctx = useRagData();
  captured = ctx;
  return (
    <div>
      <span data-testid="docs">{ctx.ragDocs.length}</span>
      <span data-testid="enabled">{String(ctx.enabled)}</span>
      <span data-testid="statusKnown">{String(ctx.statusKnown)}</span>
      <span data-testid="initializing">{String(ctx.initializing)}</span>
      <span data-testid="confirm">{String(ctx.reindexConfirm)}</span>
      <span data-testid="uploading">{String(ctx.uploading)}</span>
      <span data-testid="searching">{String(ctx.searching)}</span>
      <span data-testid="viewLoading">{String(ctx.viewLoading)}</span>
      <span data-testid="chunksLoading">{String(ctx.chunksLoading)}</span>
      <span data-testid="ocr">{JSON.stringify(ctx.ocrMissing)}</span>
      <span data-testid="batchRunning">{String(ctx.batchUpdateRunning)}</span>
      <span data-testid="modelDownload">{JSON.stringify(ctx.modelDownload)}</span>
      <span data-testid="charProgress">{JSON.stringify(ctx.charProgress)}</span>
      <span data-testid="uploadProgress">{JSON.stringify(ctx.uploadProgress)}</span>
      <span data-testid="batchProgress">{JSON.stringify(ctx.batchProgress)}</span>
      <span data-testid="currentModel">{String(ctx.currentModel)}</span>
      <span data-testid="models">{JSON.stringify(ctx.models)}</span>
      <span data-testid="viewed">{JSON.stringify(ctx.viewedDoc)}</span>
      <span data-testid="chunksList">{JSON.stringify(ctx.chunksList)}</span>
      <span data-testid="chunksTotal">{String(ctx.chunksTotal)}</span>
      <span data-testid="searchResults">{JSON.stringify(ctx.searchResults)}</span>
      <span data-testid="settings">{JSON.stringify(ctx.settings)}</span>
      <span data-testid="modelLimits">{JSON.stringify(ctx.modelLimits)}</span>
      <span data-testid="togglingTo">{String(ctx.togglingTo)}</span>
      <span data-testid="switching">{String(ctx.switchingModel)}</span>
      <span data-testid="reindexing">{String(ctx.reindexing)}</span>
      <span data-testid="updatingDoc">{String(ctx.updatingDoc)}</span>
      <span data-testid="pendingModel">{String(ctx.pendingModel)}</span>
      <span data-testid="reindexMode">{ctx.reindexMode}</span>
      <span data-testid="reindexScope">{ctx.reindexScope}</span>
      <span data-testid="batchTiming">{JSON.stringify(ctx.batchTiming)}</span>
      <span data-testid="uploadTiming">{JSON.stringify(ctx.uploadTiming)}</span>
      <span data-testid="viewMoreLoading">{String(ctx.viewMoreLoading)}</span>
      <span data-testid="chunksMoreLoading">{String(ctx.chunksMoreLoading)}</span>
    </div>
  );
};

const renderRag = () =>
  render(
    <RagDataProvider>
      <Probe />
    </RagDataProvider>,
  );

const doc = (id: string): RagDocInfo => ({ id, name: `doc-${id}` } as RagDocInfo);
const settings = {
  vectorWeight: 0.9, keywordWeight: 0.1, maxResults: 20, scoreThreshold: 0.65,
  chunkSize: 0, chunkOverlap: 0, chunkStrategy: 'auto', autoUpdateEnabled: true, autoUpdateIntervalSecs: 300,
  docLoadChunkKb: 200, sourceSyncAddEnabled: false, sourceSyncRemoveEnabled: true, historyRetention: 3,
};

const handlers: Record<string, (e: { payload: unknown }) => void> = {};
const fire = (event: string, payload: unknown) => act(() => handlers[event]({ payload }));

beforeEach(() => {
  vi.clearAllMocks();
  captured = null;
  for (const k of Object.keys(handlers)) delete handlers[k];
  listenMock.mockImplementation((event: string, cb: (e: { payload: unknown }) => void) => {
    handlers[event] = cb;
    return Promise.resolve(() => delete handlers[event]);
  });
  svc.listRagDocs.mockResolvedValue([doc('d1')]);
  svc.getRagSettings.mockResolvedValue(settings);
  svc.getRagModelLimits.mockResolvedValue({ maxContext: 4096 });
  svc.listRagModels.mockResolvedValue([]);
  svc.currentRagModel.mockResolvedValue(null);
  svc.ragStatus.mockResolvedValue({ enabled: false, initializing: false });
  svc.beginRagImportSession.mockResolvedValue(undefined);
  svc.endRagImportSession.mockResolvedValue(undefined);
  svc.uploadRagDoc.mockResolvedValue(undefined);
  svc.getRagDocPaged.mockResolvedValue({ id: 'd1', content: 'abc', truncated: false, nextOffset: 0, tags: [] });
  svc.getRagChunksPaged.mockResolvedValue({ items: [{ id: 'c1' }], total: 1 });
  svc.searchRagDocs.mockResolvedValue([]);
  svc.reindexAllRag.mockResolvedValue(3);
  svc.selectRagModel.mockResolvedValue({ enabled: true, initializing: false, needsReindex: false });
  svc.checkRagUpdate.mockResolvedValue({ changed: true });
  svc.previewBatchUpdate.mockResolvedValue({ total: 2 });
  svc.batchUpdateRagDocs.mockResolvedValue(undefined);
  svc.deleteRagDoc.mockResolvedValue(undefined);
  svc.getOcrStatus.mockResolvedValue({ available: false, platform: 'linux', distro: 'ubuntu', engine: 'tesseract', missingLangs: ['eng'] });
  settingsState.smartRoutingConfig.enabled = false;
  authState.auth.loading = false;
  authState.auth.isAuthenticated = true;
  isTauriMock.mockReturnValue(true);
});
afterEach(() => cleanup());

const waitLoaded = async () => {
  await waitFor(() => expect(captured!.statusKnown).toBe(true));
};

describe('useRagData', () => {
  it('useRagData 在 Provider 外抛错', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => renderHook(() => useRagData())).toThrow('useRagData must be used within a RagDataProvider');
    spy.mockRestore();
  });

  it('初始加载：docs/settings/limits/status 全部就绪', async () => {
    renderRag();
    await waitLoaded();
    expect(captured!.ragDocs).toEqual([doc('d1')]);
    expect(captured!.docsVersion).toBe(1);
    expect(captured!.settings).toEqual(settings);
    expect(captured!.modelLimits).toEqual({ maxContext: 4096 });
    expect(captured!.enabled).toBe(false);
  });

  it('未认证时清空状态且不拉取', async () => {
    authState.auth.isAuthenticated = false;
    renderRag();
    await new Promise((r) => setTimeout(r, 20));
    expect(svc.listRagDocs).not.toHaveBeenCalled();
    expect(captured!.statusKnown).toBe(false);
  });

  it('fetchDocs 失败 → ragDocs 置空', async () => {
    svc.listRagDocs.mockRejectedValue(new Error('x'));
    renderRag();
    await waitLoaded();
    expect(captured!.ragDocs).toEqual([]);
  });

  it('fetchModels：currentModel 存在 → 直接采用', async () => {
    svc.listRagModels.mockResolvedValue([{ size: '0.5b', ready: true, default: false }]);
    svc.currentRagModel.mockResolvedValue('0.5b');
    renderRag();
    await waitLoaded();
    expect(captured!.currentModel).toBe('0.5b');
  });

  it('fetchModels：无 current → 选 default&&ready，否则第一个 ready，否则 null', async () => {
    svc.listRagModels.mockResolvedValue([
      { size: 'a', ready: true, default: false },
      { size: 'b', ready: true, default: true },
    ]);
    renderRag();
    await waitLoaded();
    expect(captured!.currentModel).toBe('b');
  });

  it('fetchModels：无 default → 第一个 ready', async () => {
    svc.listRagModels.mockResolvedValue([
      { size: 'a', ready: false, default: true },
      { size: 'b', ready: true, default: false },
    ]);
    renderRag();
    await waitLoaded();
    expect(captured!.currentModel).toBe('b');
  });

  it('fetchModels：全都不 ready → null；空列表 → null；抛错 → models=[]', async () => {
    svc.listRagModels.mockResolvedValue([{ size: 'a', ready: false, default: true }]);
    renderRag();
    await waitLoaded();
    expect(captured!.currentModel).toBeNull();
    cleanup();
    svc.listRagModels.mockResolvedValue([]);
    renderRag();
    await waitLoaded();
    expect(captured!.currentModel).toBeNull();
    cleanup();
    svc.listRagModels.mockRejectedValue(new Error('m'));
    renderRag();
    await waitLoaded();
    expect(captured!.models).toEqual([]);
  });

  it('fetchSettings / fetchModelLimits 失败 → 保留默认值', async () => {
    svc.getRagSettings.mockRejectedValue(new Error('s'));
    svc.getRagModelLimits.mockRejectedValue(new Error('l'));
    renderRag();
    await waitLoaded();
    expect(captured!.settings.vectorWeight).toBe(0.9);
    expect(captured!.modelLimits).toEqual({ maxContext: 2048 });
  });

  it('syncStatus：needsReindex → 弹出 reload 确认框（mode=reload, scope=both）', async () => {
    svc.ragStatus.mockResolvedValue({ enabled: true, initializing: false, needsReindex: true });
    renderRag();
    await waitLoaded();
    expect(captured!.reindexConfirm).toBe(true);
    expect(captured!.reindexMode).toBe('reload');
    expect(captured!.reindexScope).toBe('both');
    expect(document.querySelector('[data-testid="reindex-dialog"]')).toBeTruthy();
    // 只弹一次（latch）
    act(() => captured!.dismissReindex());
    expect(captured!.reindexConfirm).toBe(false);
    expect(captured!.pendingModel).toBeNull();
    expect(captured!.reindexMode).toBe('switch');
  });

  it('initializing 轮询：就绪后清除并按需弹出 reload 提示', async () => {
    svc.ragStatus.mockResolvedValueOnce({ enabled: true, initializing: true });
    svc.ragStatus.mockResolvedValue({ enabled: true, initializing: false, needsReindex: true });
    renderRag();
    await waitFor(() => expect(captured!.initializing).toBe(true));
    await waitFor(() => expect(captured!.initializing).toBe(false));
    expect(captured!.reindexConfirm).toBe(true);
    expect(captured!.reindexMode).toBe('reload');
  });

  it('initializing 轮询：ragStatus 抛错被吞掉', async () => {
    svc.ragStatus.mockResolvedValueOnce({ enabled: true, initializing: true });
    svc.ragStatus.mockRejectedValue(new Error('poll'));
    renderRag();
    await waitFor(() => expect(captured!.initializing).toBe(true));
    await new Promise((r) => setTimeout(r, 1200));
    expect(captured!.enabled).toBe(true);
  });

  it('upload-progress 事件更新 charProgress；null payload 忽略', async () => {
    renderRag();
    await waitLoaded();
    fire('rag://upload-progress', null);
    expect(captured!.charProgress).toBeNull();
    fire('rag://upload-progress', { name: 'f.pdf', charsDone: 5, charsTotal: 10 });
    expect(captured!.charProgress).toEqual({
      name: 'f.pdf', charsDone: 5, charsTotal: 10, chunksDone: 0, chunksTotal: 0, chunkingDone: 0, chunkingTotal: 0,
    });
    fire('rag://upload-progress', { name: 'g', charsDone: 1, charsTotal: 2, chunksDone: 3, chunksTotal: 4, chunkingDone: 5, chunkingTotal: 6 });
    expect(captured!.charProgress).toMatchObject({ chunksDone: 3, chunkingTotal: 6 });
  });

  it('reindex-progress 事件更新 uploadProgress', async () => {
    renderRag();
    await waitLoaded();
    fire('rag://reindex-progress', { current: 1, total: 3, name: 'n' });
    expect(captured!.uploadProgress).toEqual({ current: 1, total: 3, name: 'n' });
  });

  it('batch-update-progress：非终态置 running；done 清除并延迟刷新；非法 phase 归为 checking；换名重置计时', async () => {
    renderRag();
    await waitLoaded();
    fire('rag://batch-update-progress', { current: 1, total: 5, name: 'a', phase: 'weird' });
    expect(captured!.batchUpdateRunning).toBe(true);
    expect(captured!.batchProgress!.phase).toBe('checking');
    expect(captured!.batchTiming).toMatchObject({ name: 'a' });
    fire('rag://batch-update-progress', { current: 2, total: 5, name: 'b', phase: 'reindexing' });
    expect(captured!.batchTiming!.name).toBe('b');
    const callsBefore = svc.listRagDocs.mock.calls.length;
    fire('rag://batch-update-progress', { current: 5, total: 5, name: 'b', phase: 'done' });
    expect(captured!.batchUpdateRunning).toBe(false);
    expect(captured!.batchTiming).toBeNull();
    await new Promise((r) => setTimeout(r, 700));
    expect(svc.listRagDocs.mock.calls.length).toBeGreaterThan(callsBefore);
    // error 相位：立即刷新
    fire('rag://batch-update-progress', { current: 0, total: 0, name: 'c', phase: 'error' });
    await waitFor(() => expect(captured!.batchUpdateRunning).toBe(false));
  });

  it('model-download：decision 类型忽略；终态刷新模型列表并延时清除', async () => {
    renderRag();
    await waitLoaded();
    fire('rag://model-download', { size: 'x', kind: 'decision', phase: 'downloading' });
    expect(captured!.modelDownload).toBeNull();
    svc.listRagModels.mockResolvedValue([{ size: 'x', ready: true, default: false }]);
    fire('rag://model-download', { size: 'x', phase: 'downloading', downloaded: 1, total: 2, percent: 50, speed: 3, eta: 4, fileCurrent: 1, fileTotal: 1 });
    expect(captured!.modelDownload).toMatchObject({ size: 'x', percent: 50 });
    fire('rag://model-download', { size: 'x', phase: 'done', downloaded: 2, total: 2, percent: 100, speed: 0, eta: 0, fileCurrent: 1, fileTotal: 1 });
    await waitFor(() => expect(captured!.currentModel).toBe('x'));
    await new Promise((r) => setTimeout(r, 3000)); // 1600→3000：满载下 100ms 余量不够（100 轮第 21 轮根因）
    expect(captured!.modelDownload).toBeNull();
  });

  it('model-download：error 相位同样清除', async () => {
    renderRag();
    await waitLoaded();
    fire('rag://model-download', { size: 'x', phase: 'error', downloaded: 0, total: 0, percent: 0, speed: 0, eta: 0, fileCurrent: 0, fileTotal: 0 });
    await new Promise((r) => setTimeout(r, 3000)); // 1600→3000：满载下 100ms 余量不够（100 轮第 21 轮根因）
    expect(captured!.modelDownload).toBeNull();
  });

  it('docs-invalidated 事件触发 fetchDocs', async () => {
    renderRag();
    await waitLoaded();
    const before = svc.listRagDocs.mock.calls.length;
    fire('rag://docs-invalidated', 1);
    await waitFor(() => expect(svc.listRagDocs.mock.calls.length).toBeGreaterThan(before));
  });

  it('非 Tauri 环境不注册事件监听', async () => {
    isTauriMock.mockReturnValue(false);
    renderRag();
    await waitLoaded();
    expect(listenMock).not.toHaveBeenCalled();
  });

  it('reindexAll：成功 toast / 失败 toast，均复位 overlay', async () => {
    renderRag();
    await waitLoaded();
    await act(async () => {
      await captured!.requestReload('rag');
      await captured!.startReindex();
    });
    expect(toastMocks.showToast).toHaveBeenCalledWith('pages.rag.reindexDone', 'success');
    expect(captured!.uploading).toBe(false);
    expect(captured!.reindexing).toBe(false);
    expect(captured!.uploadProgress).toBeNull();
    // 失败路径
    svc.reindexAllRag.mockRejectedValue(new Error('ri'));
    await act(async () => {
      await captured!.requestReload('rag');
      await captured!.startReindex();
    });
    expect(toastMocks.showToast).toHaveBeenCalledWith('ri', 'error');
  });

  it('startReindex：模型切换无 needsReindex → clean + toast', async () => {
    renderRag();
    await waitLoaded();
    svc.listRagModels.mockResolvedValue([
      { size: '0.5b', ready: true, default: true },
      { size: '1b', ready: true, default: false },
    ]);
    await act(async () => {
      await captured!.fetchModels();
    });
    await act(async () => {
      await captured!.selectModel('1b');
    });
    expect(captured!.pendingModel).toBe('1b');
    expect(captured!.reindexMode).toBe('switch');
    svc.selectRagModel.mockResolvedValue({ enabled: true, initializing: false, needsReindex: false });
    await act(async () => {
      await expect(captured!.startReindex()).resolves.toBe('clean');
    });
    expect(toastMocks.showToast).toHaveBeenCalledWith('pages.rag.modelSelected', 'success');
    expect(captured!.switchingModel).toBe(false);
    expect(captured!.reindexConfirm).toBe(false);
  });

  it('startReindex：模型切换需重载 → reindexAll + smartRouting 重载', async () => {
    settingsState.smartRoutingConfig.enabled = true;
    renderRag();
    await waitLoaded();
    svc.listRagModels.mockResolvedValue([
      { size: '0.5b', ready: true, default: true },
      { size: '1b', ready: true, default: false },
    ]);
    await act(async () => {
      await captured!.fetchModels();
    });
    await act(async () => {
      await captured!.selectModel('1b');
    });
    svc.selectRagModel.mockResolvedValue({ enabled: true, initializing: false, needsReindex: true });
    await act(async () => {
      await expect(captured!.startReindex()).resolves.toBe('reindexed');
    });
    expect(svc.reindexAllRag).toHaveBeenCalled();
    expect(reindexSmartRouting).toHaveBeenCalled();
  });

  it('startReindex：reload 模式 scope=smart 时只重载 smart 索引', async () => {
    settingsState.smartRoutingConfig.enabled = true;
    renderRag();
    await waitLoaded();
    await act(async () => {
      await captured!.requestReload('smart');
    });
    await act(async () => {
      await expect(captured!.startReindex()).resolves.toBe('reindexed');
    });
    expect(svc.reindexAllRag).not.toHaveBeenCalled();
    expect(reindexSmartRouting).toHaveBeenCalled();
  });

  it('startReindex：selectRagModel 抛错 → clean + 错误 toast', async () => {
    renderRag();
    await waitLoaded();
    svc.listRagModels.mockResolvedValue([
      { size: '0.5b', ready: true, default: true },
      { size: '1b', ready: true, default: false },
    ]);
    await act(async () => {
      await captured!.fetchModels();
    });
    await act(async () => {
      await captured!.selectModel('1b');
    });
    svc.selectRagModel.mockRejectedValue(new Error('sel'));
    await act(async () => {
      await expect(captured!.startReindex()).resolves.toBe('clean');
    });
    expect(toastMocks.showToast).toHaveBeenCalledWith('sel', 'error');
    expect(captured!.reindexConfirm).toBe(false);
  });

  it('selectModel：未 ready → toast；同模型 → no-op', async () => {
    renderRag();
    await waitLoaded();
    svc.listRagModels.mockResolvedValue([{ size: 'a', ready: false, default: false }]);
    await act(async () => {
      await captured!.fetchModels();
      await captured!.selectModel('a');
    });
    expect(toastMocks.showToast).toHaveBeenCalledWith('pages.rag.modelNotReady', 'error');
    expect(captured!.pendingModel).toBeNull();
    svc.listRagModels.mockResolvedValue([{ size: 'a', ready: true, default: false }]);
    await act(async () => {
      await captured!.fetchModels();
    });
    // currentModel 为 'a' 后再次选择同模型
    await act(async () => {
      await captured!.selectModel('a');
    });
    expect(captured!.reindexConfirm).toBe(false);
  });

  it('downloadModel：成功保留进度；失败清除并 toast', async () => {
    renderRag();
    await waitLoaded();
    await act(async () => {
      await captured!.downloadModel('0.5b');
    });
    expect(svc.downloadRagModel).toHaveBeenCalledWith('0.5b');
    expect(captured!.modelDownload).toMatchObject({ size: '0.5b', phase: 'downloading' });
    svc.downloadRagModel.mockRejectedValue(new Error('dl'));
    await act(async () => {
      await captured!.downloadModel('0.5b');
    });
    expect(captured!.modelDownload).toBeNull();
    expect(toastMocks.showToast).toHaveBeenCalledWith('dl', 'error');
    svc.downloadRagModel.mockRejectedValue('raw');
    await act(async () => {
      await captured!.downloadModel('0.5b');
    });
    expect(toastMocks.showToast).toHaveBeenCalledWith('pages.rag.modelDownloadFailed', 'error');
  });

  it('toggleEnabled：相同值 no-op；成功开启拉取模型上限；needsReindex 弹确认', async () => {
    renderRag();
    await waitLoaded();
    await act(async () => {
      await captured!.toggleEnabled(false); // 与当前 enabled=false 相同
    });
    expect(svc.ragToggle).not.toHaveBeenCalled();
    svc.ragToggle.mockResolvedValue({ enabled: true, initializing: false, needsReindex: true });
    await act(async () => {
      await captured!.toggleEnabled(true);
    });
    expect(captured!.enabled).toBe(true);
    expect(captured!.togglingTo).toBeNull();
    expect(svc.getRagModelLimits).toHaveBeenCalled();
    expect(captured!.reindexConfirm).toBe(true);
  });

  it('toggleEnabled：失败回滚并抛出', async () => {
    renderRag();
    await waitLoaded();
    svc.ragToggle.mockRejectedValue(new Error('tg'));
    await act(async () => {
      await expect(captured!.toggleEnabled(true)).rejects.toThrow('tg');
    });
    expect(captured!.enabled).toBe(false);
    expect(captured!.initializing).toBe(false);
    expect(captured!.togglingTo).toBeNull();
  });

  it('upload：空文件直接返回', async () => {
    renderRag();
    await waitLoaded();
    await act(async () => {
      await expect(captured!.upload([])).resolves.toEqual({ success: 0, failed: 0 });
    });
    expect(svc.uploadRagDoc).not.toHaveBeenCalled();
  });

  it('upload：成功导入并刷新列表', async () => {
    renderRag();
    await waitLoaded();
    const files = [{ path: '/a.pdf', name: 'a.pdf', size: 10 }, { path: '/b.pdf', name: 'b.pdf', size: 20 }];
    await act(async () => {
      await expect(captured!.upload(files as never, ['t1'], 'copy')).resolves.toEqual({ success: 2, failed: 0 });
    });
    expect(svc.uploadRagDoc).toHaveBeenCalledTimes(2);
    expect(svc.uploadRagDoc).toHaveBeenNthCalledWith(2, '/b.pdf', ['t1'], 'copy', undefined);
    expect(captured!.uploading).toBe(false);
    expect(captured!.uploadProgress).toBeNull();
    expect(svc.beginRagImportSession).toHaveBeenCalled();
    expect(svc.endRagImportSession).toHaveBeenCalled();
  });

  it('upload：各类失败原因聚合为一条摘要 toast', async () => {
    renderRag();
    await waitLoaded();
    svc.uploadRagDoc.mockImplementation((path: string) => {
      if (path === '/1') throw new Error('OCR_MISSING: tesseract');
      if (path === '/2') throw new Error('UNSUPPORTED_FORMAT: xyz');
      if (path === '/3') throw new Error('EXTRACT_FAILED: no text layer');
      throw new Error('boom');
    });
    const files = [1, 2, 3, 4].map((i) => ({ path: `/${i}`, name: `f${i}`, size: 1 }));
    await act(async () => {
      const r = await captured!.upload(files as never);
      expect(r).toEqual({ success: 0, failed: 4 });
    });
    expect(svc.getOcrStatus).toHaveBeenCalledTimes(1); // OCR 对话框每批只弹一次
    expect(captured!.ocrMissing).toMatchObject({ platform: 'linux' });
    const toastMsg = toastMocks.showToast.mock.calls.find((c) => c[1] === 'error')![0] as string;
    expect(toastMsg).not.toContain('f1'); // OCR 失败走对话框，不进摘要
    expect(toastMsg).toContain('xyz');
    expect(toastMsg).toContain('no text layer');
    expect(toastMsg).toContain('boom');
  });

  it('upload：超过 5 条失败显示“还有更多”', async () => {
    renderRag();
    await waitLoaded();
    svc.uploadRagDoc.mockRejectedValue(new Error('e1'));
    const files = Array.from({ length: 7 }, (_, i) => ({ path: `/${i}`, name: `f${i}`, size: 1 }));
    await act(async () => {
      await captured!.upload(files as never);
    });
    const toastMsg = toastMocks.showToast.mock.calls.find((c) => c[1] === 'error')![0] as string;
    expect(toastMsg).toContain('pages.rag.andMoreFailures');
  });

  it('upload：OCR 状态探测失败 → 使用最小 stub 弹窗', async () => {
    renderRag();
    await waitLoaded();
    svc.getOcrStatus.mockRejectedValue(new Error('probe'));
    svc.uploadRagDoc.mockRejectedValue(new Error('OCR_MISSING: x'));
    await act(async () => {
      await captured!.upload([{ path: '/1', name: 'f1', size: 1 }] as never);
    });
    expect(captured!.ocrMissing).toEqual({
      available: false, platform: 'linux', distro: null, engine: 'tesseract', missingLangs: [],
    });
  });

  it('upload：非 OCR 错误不弹 OCR 对话框（reportOcrMissingIf 返回 false）', async () => {
    renderRag();
    await waitLoaded();
    await act(async () => {
      await expect(captured!.reportOcrMissingIf(new Error('normal'))).resolves.toBe(false);
    });
    expect(svc.getOcrStatus).not.toHaveBeenCalled();
    expect(captured!.ocrMissing).toBeNull();
  });

  it('upload：窗口关闭取消导入（import-cancel-requested）', async () => {
    renderRag();
    await waitLoaded();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    svc.uploadRagDoc.mockImplementation((_p: string, _t: unknown, _m: unknown, src?: string) =>
      src === 'second' ? gate : Promise.resolve(),
    );
    const files = [
      { path: '/1', name: 'f1', size: 1 },
      { path: '/2', name: 'f2', size: 1, source: 'second' },
      { path: '/3', name: 'f3', size: 1, source: 'second' },
    ];
    let promise!: Promise<{ success: number; failed: number }>;
    await act(async () => {
      promise = captured!.upload(files as never);
    });
    await act(async () => {
      fire('rag://import-cancel-requested', null);
      release();
      await expect(promise).resolves.toEqual({ success: 2, failed: 0 });
    });
    expect(svc.uploadRagDoc).toHaveBeenCalledTimes(2); // 第 3 个被跳过
  });

  it('upload：begin/end session 失败不影响导入', async () => {
    renderRag();
    await waitLoaded();
    svc.beginRagImportSession.mockRejectedValue(new Error('b1'));
    svc.endRagImportSession.mockRejectedValue(new Error('e1'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await act(async () => {
      await expect(captured!.upload([{ path: '/1', name: 'f1', size: 1 }] as never)).resolves.toEqual({ success: 1, failed: 0 });
    });
    warn.mockRestore();
  });

  it('pickFiles / pickFolder：失败返回兜底值', async () => {
    renderRag();
    await waitLoaded();
    svc.pickRagFiles.mockResolvedValue([{ path: '/p' }]);
    svc.pickRagFolder.mockResolvedValue({ root: 'r', skippedDirs: 0, skippedFiles: 0, groups: [], truncated: false });
    await act(async () => {
      expect(await captured!.pickFiles()).toEqual([{ path: '/p' }]);
      expect(await captured!.pickFolder(true)).toMatchObject({ root: 'r' });
    });
    svc.pickRagFiles.mockRejectedValue(new Error('x'));
    svc.pickRagFolder.mockRejectedValue(new Error('x'));
    await act(async () => {
      expect(await captured!.pickFiles()).toEqual([]);
      expect(await captured!.pickFolder(false)).toEqual({ root: '', skippedDirs: 0, skippedFiles: 0, groups: [], truncated: false });
    });
  });

  it('updateDoc：成功与失败都在 finally 刷新列表并复位 overlay', async () => {
    renderRag();
    await waitLoaded();
    await act(async () => {
      await captured!.updateDoc('d1', 'n1', { mode: 'original' });
    });
    expect(svc.updateRagDoc).toHaveBeenCalledWith('d1', { mode: 'original' });
    expect(captured!.uploading).toBe(false);
    expect(captured!.updatingDoc).toBe(false);
    const calls = svc.listRagDocs.mock.calls.length;
    svc.updateRagDoc.mockRejectedValue(new Error('ud'));
    await act(async () => {
      await expect(captured!.updateDoc('d1', 'n1', { mode: 'file', filePath: '/x' })).rejects.toThrow('ud');
    });
    expect(svc.listRagDocs.mock.calls.length).toBeGreaterThan(calls);
    expect(captured!.uploading).toBe(false);
  });

  it('checkUpdate / getBatchPreview 透传', async () => {
    renderRag();
    await waitLoaded();
    await act(async () => {
      expect(await captured!.checkUpdate('d1')).toEqual({ changed: true });
      expect(await captured!.getBatchPreview()).toEqual({ total: 2 });
    });
  });

  it('batchUpdate：running 时 no-op；成功保持 running；失败复位并抛出', async () => {
    renderRag();
    await waitLoaded();
    await act(async () => {
      await captured!.batchUpdate();
    });
    expect(captured!.batchUpdateRunning).toBe(true);
    expect(captured!.batchProgress).toMatchObject({ phase: 'checking' });
    // running 中再次点击 → no-op
    await act(async () => {
      await captured!.batchUpdate();
    });
    expect(svc.batchUpdateRagDocs).toHaveBeenCalledTimes(1);
  });

  it('batchUpdate：失败复位 running 并抛出', async () => {
    renderRag();
    await waitLoaded();
    svc.batchUpdateRagDocs.mockRejectedValue(new Error('bu'));
    await act(async () => {
      await expect(captured!.batchUpdate()).rejects.toThrow('bu');
    });
    expect(captured!.batchUpdateRunning).toBe(false);
    expect(captured!.batchTiming).toBeNull();
  });

  it('remove：成功/失败都刷新列表', async () => {
    renderRag();
    await waitLoaded();
    await act(async () => {
      await captured!.remove('d1');
    });
    expect(svc.deleteRagDoc).toHaveBeenCalledWith('d1');
    const calls = svc.listRagDocs.mock.calls.length;
    svc.deleteRagDoc.mockRejectedValue(new Error('rm'));
    await act(async () => {
      await expect(captured!.remove('d1')).rejects.toThrow('rm');
    });
    expect(svc.listRagDocs.mock.calls.length).toBeGreaterThan(calls);
  });

  it('removeMany：全部成功 / 部分失败聚合抛出但仍刷新', async () => {
    renderRag();
    await waitLoaded();
    await act(async () => {
      await captured!.removeMany(['a', 'b']);
    });
    expect(svc.deleteRagDoc).toHaveBeenCalledTimes(2);
    svc.deleteRagDoc.mockImplementation((id: string) => (id === 'b' ? Promise.reject(new Error('lock')) : Promise.resolve()));
    await act(async () => {
      await expect(captured!.removeMany(['a', 'b', 'c'])).rejects.toThrow(
        'Failed to delete 1 of 3 doc(s): b: lock',
      );
    });
    expect(svc.deleteRagDoc).toHaveBeenCalledTimes(5); // 失败不中断后续
  });

  it('view / loadMoreView / closeView', async () => {
    renderRag();
    await waitLoaded();
    await act(async () => {
      await captured!.view('d1');
    });
    expect(captured!.viewedDoc).toMatchObject({ id: 'd1' });
    expect(captured!.viewLoading).toBe(false);
    // 未截断 → loadMore no-op
    await act(async () => {
      await captured!.loadMoreView();
    });
    expect(svc.getRagDocPaged).toHaveBeenCalledTimes(1);
    // 截断 → 追加内容
    svc.getRagDocPaged.mockResolvedValue({ id: 'd1', content: 'def', truncated: false, nextOffset: 6, tags: [] });
    act(() => {
      (captured as unknown as { setViewedDocForTest?: () => void }).setViewedDocForTest?.();
    });
    // 直接通过 view 设置截断文档
    svc.getRagDocPaged.mockResolvedValueOnce({ id: 'd1', content: 'abc', truncated: true, nextOffset: 3, tags: [] });
    await act(async () => {
      await captured!.view('d1');
    });
    await act(async () => {
      await captured!.loadMoreView();
    });
    expect(captured!.viewedDoc!.content).toBe('abcdef');
    expect(captured!.viewMoreLoading).toBe(false);
    // 锁：并发第二次调用 no-op
    svc.getRagDocPaged.mockResolvedValue({ id: 'd1', content: 'g', truncated: true, nextOffset: 7, tags: [] });
    await act(async () => {
      await Promise.all([captured!.loadMoreView(), captured!.loadMoreView()]);
    });
    // closeView
    act(() => captured!.closeView());
    expect(captured!.viewedDoc).toBeNull();
    await act(async () => {
      await captured!.loadMoreView(); // 无文档 no-op
    });
  });

  it('loadMoreView：返回的 id 不匹配时保留原文档', async () => {
    renderRag();
    await waitLoaded();
    svc.getRagDocPaged.mockResolvedValue({ id: 'd1', content: 'abc', truncated: true, nextOffset: 3, tags: [] });
    await act(async () => {
      await captured!.view('d1');
    });
    svc.getRagDocPaged.mockResolvedValue({ id: 'other', content: 'zzz', truncated: false, nextOffset: 0, tags: [] });
    await act(async () => {
      await captured!.loadMoreView();
    });
    expect(captured!.viewedDoc!.content).toBe('abc');
  });

  it('view / loadMoreView 失败：loading 复位', async () => {
    renderRag();
    await waitLoaded();
    svc.getRagDocPaged.mockRejectedValue(new Error('v'));
    await act(async () => {
      await expect(captured!.view('d1')).rejects.toThrow('v');
    });
    expect(captured!.viewLoading).toBe(false);
    svc.getRagDocPaged.mockResolvedValue({ id: 'd1', content: 'abc', truncated: true, nextOffset: 3, tags: [] });
    await act(async () => {
      await captured!.view('d1');
    });
    svc.getRagDocPaged.mockRejectedValue(new Error('lm'));
    await act(async () => {
      await expect(captured!.loadMoreView()).rejects.toThrow('lm');
    });
    expect(captured!.viewMoreLoading).toBe(false);
  });

  it('viewChunks / loadMoreChunks / closeChunks', async () => {
    renderRag();
    await waitLoaded();
    await act(async () => {
      await captured!.viewChunks(doc('d1'));
    });
    expect(captured!.chunksDoc).toMatchObject({ id: 'd1' });
    expect(captured!.chunksList).toEqual([{ id: 'c1' }]);
    expect(captured!.chunksTotal).toBe(1);
    expect(captured!.chunksLoading).toBe(false);
    // 已全部加载 → loadMore no-op
    await act(async () => {
      await captured!.loadMoreChunks();
    });
    expect(svc.getRagChunksPaged).toHaveBeenCalledTimes(1);
    // 追加下一页
    svc.getRagChunksPaged.mockResolvedValue({ items: [{ id: 'c2' }, { id: 'c3' }], total: 5 });
    act(() => captured!.closeChunks());
    await act(async () => {
      await captured!.viewChunks(doc('d1'));
    });
    // chunksList=1, total=1 → no-op；改为 total=5 后再加载
    svc.getRagChunksPaged.mockResolvedValueOnce({ items: [{ id: 'c1' }], total: 5 });
    act(() => captured!.closeChunks());
    await act(async () => {
      await captured!.viewChunks(doc('d1'));
    });
    await act(async () => {
      await captured!.loadMoreChunks();
    });
    expect(captured!.chunksList).toHaveLength(3);
    expect(captured!.chunksMoreLoading).toBe(false);
    act(() => captured!.closeChunks());
    expect(captured!.chunksDoc).toBeNull();
    expect(captured!.chunksList).toEqual([]);
    expect(captured!.chunksTotal).toBe(0);
    await act(async () => {
      await captured!.loadMoreChunks(); // 无文档 no-op
    });
  });

  it('viewChunks 失败 → toast 并关闭对话框；loadMoreChunks 失败 → toast', async () => {
    renderRag();
    await waitLoaded();
    svc.getRagChunksPaged.mockRejectedValue(new Error('ck'));
    await act(async () => {
      await captured!.viewChunks(doc('d1'));
    });
    expect(toastMocks.showToast).toHaveBeenCalledWith('ck', 'error');
    expect(captured!.chunksDoc).toBeNull();
    expect(captured!.chunksLoading).toBe(false);
    // loadMore 失败路径：先成功打开，total 大于已加载
    svc.getRagChunksPaged.mockResolvedValueOnce({ items: [{ id: 'c1' }], total: 5 });
    await act(async () => {
      await captured!.viewChunks(doc('d1'));
    });
    svc.getRagChunksPaged.mockRejectedValue(new Error('cm'));
    await act(async () => {
      await captured!.loadMoreChunks();
    });
    expect(toastMocks.showToast).toHaveBeenCalledWith('cm', 'error');
    expect(captured!.chunksMoreLoading).toBe(false);
    // 非 Error 抛出
    svc.getRagChunksPaged.mockRejectedValue('raw');
    await act(async () => {
      await captured!.loadMoreChunks();
    });
    expect(toastMocks.showToast).toHaveBeenCalledWith('Failed to load chunks', 'error');
  });

  it('openLocation / openSourceFile / search / setTags / updateSettings', async () => {
    renderRag();
    await waitLoaded();
    await act(async () => {
      await captured!.openLocation('d1', 'source');
      await captured!.openSourceFile('d1');
    });
    expect(svc.openRagFileLocation).toHaveBeenCalledWith('d1', 'source');
    expect(svc.openRagSourceFile).toHaveBeenCalledWith('d1');
    svc.searchRagDocs.mockResolvedValue([{ id: 'r1' }]);
    await act(async () => {
      await captured!.search('q', ['t']);
    });
    expect(svc.searchRagDocs).toHaveBeenCalledWith('q', ['t']);
    expect(captured!.searchResults).toEqual([{ id: 'r1' }]);
    expect(captured!.searching).toBe(false);
    await act(async () => {
      await captured!.setTags('d1', ['x']);
    });
    expect(svc.setRagTags).toHaveBeenCalledWith('d1', ['x']);
    await act(async () => {
      await captured!.updateSettings({ ...settings, vectorWeight: 0.5 });
    });
    expect(svc.saveRagSettings).toHaveBeenCalled();
    expect(captured!.settings.vectorWeight).toBe(0.5);
  });

  it('search 失败：searching 复位并抛出', async () => {
    renderRag();
    await waitLoaded();
    svc.searchRagDocs.mockRejectedValue(new Error('se'));
    await act(async () => {
      await expect(captured!.search('q')).rejects.toThrow('se');
    });
    expect(captured!.searching).toBe(false);
  });

  it('dismissOcrMissing 关闭对话框', async () => {
    renderRag();
    await waitLoaded();
    await act(async () => {
      await captured!.reportOcrMissingIf(new Error('OCR_MISSING: x'));
    });
    expect(captured!.ocrMissing).toBeTruthy();
    act(() => captured!.dismissOcrMissing());
    expect(captured!.ocrMissing).toBeNull();
  });

  it('setDocCountTotal 更新总数', async () => {
    renderRag();
    await waitLoaded();
    act(() => captured!.setDocCountTotal(42));
    expect(captured!.docCountTotal).toBe(42);
  });

  it('uploadTiming 每秒 tick', async () => {
    renderRag();
    await waitLoaded();
    let release!: () => void;
    svc.uploadRagDoc.mockImplementation(() => new Promise<void>((r) => (release = r)));
    let promise!: Promise<unknown>;
    await act(async () => {
      promise = captured!.upload([{ path: '/1', name: 'f1', size: 5 }] as never);
    });
    const tick0 = captured!.uploadTiming!.tick;
    // 等 interval 真正 tick 而非固定 sleep：act 后 effect 挂载时刻晚于
    // sleep 起点，负载尖峰下 1100ms 可能在首次 tick 前耗尽（50 轮第 20 轮
    // 根因，与 100 轮第 27 轮同族）。
    await waitFor(() => expect(captured!.uploadTiming!.tick).toBeGreaterThan(tick0));
    await act(async () => {
      release();
      await promise;
    });
    expect(captured!.uploadTiming).toBeNull();
  });

  it('卸载后事件回调不再更新状态', async () => {
    renderRag();
    await waitLoaded();
    const uploadHandler = handlers['rag://upload-progress'];
    const reindexHandler = handlers['rag://reindex-progress'];
    const batchHandler = handlers['rag://batch-update-progress'];
    const downloadHandler = handlers['rag://model-download'];
    const invalidatedHandler = handlers['rag://docs-invalidated'];
    cleanup();
    // 卸载后触发事件：mounted 守卫使其成为 no-op，不应抛错
    expect(() => {
      act(() => {
        uploadHandler({ payload: { name: 'x', charsDone: 1, charsTotal: 2 } });
        reindexHandler({ payload: { current: 1, total: 1, name: 'y' } });
        batchHandler({ payload: { current: 1, total: 1, name: 'y', phase: 'reindexing' } });
        downloadHandler({ payload: { size: 's', phase: 'downloading' } });
        invalidatedHandler({ payload: 1 });
      });
    }).not.toThrow();
  });

  it('监听器 promise 在卸载后才 resolve → cancelled 分支调用 unlisten', async () => {
    const resolvers: Array<() => void> = [];
    const unlistenSpy = vi.fn();
    listenMock.mockImplementation(() => new Promise((res) => resolvers.push(() => res(unlistenSpy))));
    renderRag();
    await new Promise((r) => setTimeout(r, 0));
    cleanup();
    act(() => resolvers.forEach((r) => r()));
    await new Promise((r) => setTimeout(r, 0));
    expect(unlistenSpy).toHaveBeenCalledTimes(5);
  });

  it('卸载后调用暴露的方法：mounted 守卫全部走 false 分支', async () => {
    renderRag();
    await waitLoaded();
    const stale = captured!;
    cleanup();
    // fetchDocs 成功/失败
    await act(async () => {
      await stale.refresh();
    });
    svc.listRagDocs.mockRejectedValue(new Error('x'));
    await act(async () => {
      await stale.refresh();
    });
    // fetchModels 成功（!mounted return）与失败
    svc.listRagModels.mockResolvedValue([{ size: 'a', ready: true, default: false }]);
    svc.currentRagModel.mockResolvedValue('a');
    await act(async () => {
      await stale.fetchModels();
    });
    svc.listRagModels.mockRejectedValue(new Error('m'));
    await act(async () => {
      await stale.fetchModels();
    });

    // reportOcrMissingIf：成功与探测失败
    await act(async () => {
      await expect(stale.reportOcrMissingIf(new Error('OCR_MISSING: x'))).resolves.toBe(true);
    });
    svc.getOcrStatus.mockRejectedValue(new Error('probe'));
    await act(async () => {
      await expect(stale.reportOcrMissingIf(new Error('OCR_MISSING: x'))).resolves.toBe(true);
    });
    // reportOcrMissingIf 非 Error 输入
    await act(async () => {
      await expect(stale.reportOcrMissingIf('OCR_MISSING: raw')).resolves.toBe(true);
    });
    // downloadModel 失败（mounted false 不清 modelDownload）
    svc.downloadRagModel.mockRejectedValue(new Error('dl'));
    await act(async () => {
      await stale.downloadModel('z');
    });
    // toggleEnabled 成功与失败
    svc.ragToggle.mockResolvedValue({ enabled: true, initializing: false, needsReindex: false });
    await act(async () => {
      await stale.toggleEnabled(true);
    });
    svc.ragToggle.mockRejectedValue(new Error('tg'));
    await act(async () => {
      await expect(stale.toggleEnabled(true)).rejects.toThrow('tg');
    });
    // batchUpdate 失败
    svc.batchUpdateRagDocs.mockRejectedValue(new Error('bu'));
    await act(async () => {
      await expect(stale.batchUpdate()).rejects.toThrow('bu');
    });
    // view / loadMoreView / viewChunks / loadMoreChunks / search
    svc.getRagDocPaged.mockResolvedValue({ id: 'd1', content: 'c', truncated: true, nextOffset: 1, tags: [] });
    await act(async () => {
      await stale.view('d1');
      await stale.loadMoreView();
    });
    svc.getRagDocPaged.mockRejectedValue(new Error('v'));
    await act(async () => {
      await stale.loadMoreView();
    });
    svc.getRagChunksPaged.mockResolvedValue({ items: [], total: 5 });
    await act(async () => {
      await stale.viewChunks(doc('d1'));
      await stale.loadMoreChunks();
    });
    svc.getRagChunksPaged.mockRejectedValue(new Error('c'));
    await act(async () => {
      await stale.loadMoreChunks();
    });
    svc.searchRagDocs.mockResolvedValue([]);
    await act(async () => {
      await stale.search('q');
    });
    svc.searchRagDocs.mockRejectedValue(new Error('s'));
    await act(async () => {
      await expect(stale.search('q')).rejects.toThrow('s');
    });
  });

  it('upload 循环中的 mounted/取消守卫', async () => {
    renderRag();
    await waitLoaded();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    svc.uploadRagDoc.mockImplementation(() => gate.then(() => { throw new Error('post-unmount'); }));
    let promise!: Promise<unknown>;
    await act(async () => {
      promise = captured!.upload([{ path: '/1', name: 'f1', size: 1 }] as never);
    });
    cleanup(); // 上传 in-flight 时卸载
    await act(async () => {
      release();
      await expect(promise).resolves.toEqual({ success: 0, failed: 1 });
    });
  });

  it('upload：文件无 size 字段 → fileSize 0', async () => {
    renderRag();
    await waitLoaded();
    await act(async () => {
      await captured!.upload([{ path: '/1', name: 'f1' }] as never);
    });
    expect(captured!.uploadTiming).toBeNull(); // 结束后清空
  });

  it('upload：同批第二个 OCR 失败不再重复探测', async () => {
    renderRag();
    await waitLoaded();
    svc.uploadRagDoc.mockRejectedValue(new Error('OCR_MISSING: x'));
    await act(async () => {
      await captured!.upload([
        { path: '/1', name: 'f1', size: 1 },
        { path: '/2', name: 'f2', size: 1 },
      ] as never);
    });
    expect(svc.getOcrStatus).toHaveBeenCalledTimes(1);
  });

  it('batch-update-progress：同名/空名不重置计时；null payload 忽略', async () => {
    renderRag();
    await waitLoaded();
    fire('rag://batch-update-progress', null);
    expect(captured!.batchProgress).toBeNull();
    fire('rag://batch-update-progress', { current: 1, total: 2, name: 'a', phase: 'checking' });
    const t1 = captured!.batchTiming!;
    fire('rag://batch-update-progress', { current: 2, total: 2, name: 'a', phase: 'sync' });
    expect(captured!.batchTiming!.startedAt).toBe(t1.startedAt);
    fire('rag://batch-update-progress', { current: 2, total: 2, name: '', phase: 'sync' });
    expect(captured!.batchTiming!.name).toBe('a');
  });

  it('batchTiming 每秒 tick', async () => {
    renderRag();
    await waitLoaded();
    fire('rag://batch-update-progress', { current: 1, total: 2, name: 'a', phase: 'checking' });
    const tick0 = captured!.batchTiming!.tick;
    // 同族修复：等 interval 真正 tick 而非固定 sleep（50 轮第 20 轮根因）。
    await waitFor(() => expect(captured!.batchTiming!.tick).toBeGreaterThan(tick0));
  });

  it('batch done 的延迟刷新在卸载后不执行', async () => {
    renderRag();
    await waitLoaded();
    fire('rag://batch-update-progress', { current: 1, total: 1, name: 'a', phase: 'done' });
    cleanup();
    await new Promise((r) => setTimeout(r, 700));
    expect(captured!.batchUpdateRunning).toBe(false);
  });

  it('model-download 终态的延时清除在卸载后不执行', async () => {
    renderRag();
    await waitLoaded();
    fire('rag://model-download', { size: 'x', phase: 'done', downloaded: 1, total: 1, percent: 100, speed: 0, eta: 0, fileCurrent: 1, fileTotal: 1 });
    cleanup();
    await new Promise((r) => setTimeout(r, 3000)); // 1600→3000：满载下 100ms 余量不够（100 轮第 21 轮根因）
    expect(captured!.modelDownload).toBeTruthy(); // 保持最后快照
  });

  it('model-download：null payload 忽略', async () => {
    renderRag();
    await waitLoaded();
    fire('rag://model-download', null);
    expect(captured!.modelDownload).toBeNull();
  });

  it('initializing 轮询：卸载后 ragStatus 返回不再更新', async () => {
    let release!: () => void;
    svc.ragStatus.mockImplementationOnce(() => Promise.resolve({ enabled: true, initializing: true }));
    svc.ragStatus.mockImplementation(() => new Promise((r) => (release = () => r({ enabled: true, initializing: false }))));
    renderRag();
    await waitFor(() => expect(captured!.initializing).toBe(true));
    // 等轮询真正触发（release 被赋值）而非固定 sleep：满载下 waitFor 消耗
    // 的时间不计入 1000ms interval，固定 1100ms 可能在轮询触发前耗尽
    // （100 轮第 27 轮根因）。
    await waitFor(() => { if (release === undefined) throw new Error("release not yet assigned (poll not fired)"); });
    cleanup();
    await act(async () => {
      release();
    });
    await new Promise((r) => setTimeout(r, 50));
    expect(captured!.enabled).toBe(true); // 卸载前已设置
  });

  it('initializing 轮询：仍在初始化时不弹 reload 提示', async () => {
    svc.ragStatus.mockResolvedValueOnce({ enabled: true, initializing: true });
    svc.ragStatus.mockResolvedValue({ enabled: true, initializing: true, needsReindex: true });
    renderRag();
    await waitFor(() => expect(captured!.initializing).toBe(true));
    await new Promise((r) => setTimeout(r, 1200));
    expect(captured!.reindexConfirm).toBe(false);
  });

  it('startReindex：selectRagModel 返回 enabled=false → 不拉取模型上限', async () => {
    renderRag();
    await waitLoaded();
    svc.listRagModels.mockResolvedValue([
      { size: '0.5b', ready: true, default: true },
      { size: '1b', ready: true, default: false },
    ]);
    await act(async () => {
      await captured!.fetchModels();
    });
    await act(async () => {
      await captured!.selectModel('1b');
    });
    const limitsBefore = svc.getRagModelLimits.mock.calls.length;
    svc.selectRagModel.mockResolvedValue({ enabled: false, initializing: false, needsReindex: false });
    await act(async () => {
      await expect(captured!.startReindex()).resolves.toBe('clean');
    });
    expect(svc.getRagModelLimits.mock.calls.length).toBe(limitsBefore);
  });

  it('startReindex：reindexAll 抛非 Error → 默认文案', async () => {
    renderRag();
    await waitLoaded();
    svc.reindexAllRag.mockRejectedValue('raw');
    await act(async () => {
      await captured!.requestReload('rag');
    });
    await act(async () => {
      await expect(captured!.startReindex()).resolves.toBe('reindexed');
    });
    expect(toastMocks.showToast).toHaveBeenCalledWith('pages.rag.reindexFailed', 'error');
  });

  it('startReindex：卸载后执行（无待切模型）→ reindexAll 的 mounted 守卫', async () => {
    renderRag();
    await waitLoaded();
    await act(async () => {
      await captured!.requestReload('rag');
    });
    const stale = captured!;
    cleanup();
    await act(async () => {
      await expect(stale.startReindex()).resolves.toBe('reindexed');
    });
  });

  it('startReindex：卸载后执行（有待切模型）→ mounted 守卫返回 clean', async () => {
    renderRag();
    await waitLoaded();
    svc.listRagModels.mockResolvedValue([
      { size: '0.5b', ready: true, default: true },
      { size: '1b', ready: true, default: false },
    ]);
    await act(async () => {
      await captured!.fetchModels();
    });
    await act(async () => {
      await captured!.selectModel('1b');
    });
    const stale = captured!;
    cleanup();
    await act(async () => {
      await expect(stale.startReindex()).resolves.toBe('clean');
    });
  });

  it('selectModel：未知型号 → toast', async () => {
    renderRag();
    await waitLoaded();
    await act(async () => {
      await captured!.selectModel('ghost');
    });
    expect(toastMocks.showToast).toHaveBeenCalledWith('pages.rag.modelNotReady', 'error');
  });

  it('toggleEnabled：关闭时不拉取模型上限、不弹确认', async () => {
    renderRag();
    await waitLoaded();
    svc.ragToggle.mockResolvedValue({ enabled: true, initializing: false, needsReindex: false });
    await act(async () => {
      await captured!.toggleEnabled(true);
    });
    const limitsCalls = svc.getRagModelLimits.mock.calls.length;
    svc.ragToggle.mockResolvedValue({ enabled: false, initializing: false, needsReindex: true });
    await act(async () => {
      await captured!.toggleEnabled(false);
    });
    expect(captured!.enabled).toBe(false);
    expect(captured!.togglingTo).toBeNull();
    expect(svc.getRagModelLimits.mock.calls.length).toBe(limitsCalls);
    expect(captured!.reindexConfirm).toBe(false);
  });

  it('toggleEnabled：卸载后 ragToggle 返回不更新状态', async () => {
    renderRag();
    await waitLoaded();
    let release!: () => void;
    svc.ragToggle.mockImplementation(() => new Promise((r) => (release = () => r({ enabled: true, initializing: false }))));
    let promise!: Promise<void>;
    await act(async () => {
      promise = captured!.toggleEnabled(true);
    });
    const stale = captured!;
    cleanup();
    await act(async () => {
      release();
      await promise;
    });
    expect(stale.enabled).toBe(false);
  });

  it('removeMany：非 Error 失败也聚合', async () => {
    renderRag();
    await waitLoaded();
    svc.deleteRagDoc.mockRejectedValue('raw');
    await act(async () => {
      await expect(captured!.removeMany(['a'])).rejects.toThrow('Failed to delete 1 of 1 doc(s): a: raw');
    });
  });

  it('loadMoreView：nextOffset 缺省按 0；next 为 null 时保留原文档', async () => {
    renderRag();
    await waitLoaded();
    svc.getRagDocPaged.mockResolvedValue({ id: 'd1', content: 'abc', truncated: true, tags: [] });
    await act(async () => {
      await captured!.view('d1');
    });
    svc.getRagDocPaged.mockResolvedValue(null);
    await act(async () => {
      await captured!.loadMoreView();
    });
    expect(captured!.viewedDoc!.content).toBe('abc');
  });

  it('loadMoreView：in-flight 时关闭对话框 → prev 为 null 保留空', async () => {
    renderRag();
    await waitLoaded();
    svc.getRagDocPaged.mockResolvedValue({ id: 'd1', content: 'abc', truncated: true, nextOffset: 3, tags: [] });
    await act(async () => {
      await captured!.view('d1');
    });
    let release!: () => void;
    svc.getRagDocPaged.mockImplementation(() => new Promise((r) => (release = () => r({ id: 'd1', content: 'xyz', truncated: false, nextOffset: 0, tags: [] }))));
    let promise!: Promise<void>;
    await act(async () => {
      promise = captured!.loadMoreView();
    });
    act(() => captured!.closeView());
    await act(async () => {
      release();
      await promise;
    });
    expect(captured!.viewedDoc).toBeNull();
  });

  it('loadMoreChunks：chunksLoading 时 no-op', async () => {
    renderRag();
    await waitLoaded();
    let release!: () => void;
    svc.getRagChunksPaged.mockImplementation(() => new Promise((r) => (release = () => r({ items: [{ id: 'c1' }], total: 5 }))));
    let promise!: Promise<void>;
    await act(async () => {
      promise = captured!.viewChunks(doc('d1'));
    });
    expect(captured!.chunksLoading).toBe(true);
    await act(async () => {
      await captured!.loadMoreChunks(); // loading 中 no-op
    });
    await act(async () => {
      release();
      await promise;
    });
    expect(svc.getRagChunksPaged).toHaveBeenCalledTimes(1);
  });

  it('确认框 targetModel 回退链：pendingModel/currentModel 均为空 → 空字符串', async () => {
    svc.ragStatus.mockResolvedValue({ enabled: true, initializing: false, needsReindex: true });
    renderRag();
    await waitLoaded();
    const dialog = document.querySelector('[data-testid="reindex-dialog"]') as HTMLElement;
    expect(dialog.dataset.model).toBe('');
    expect(dialog.dataset.mode).toBe('reload');
  });

  it('确认框 ragDocCount 回退 docCountTotal → ragDocs.length', async () => {
    svc.ragStatus.mockResolvedValue({ enabled: true, initializing: false, needsReindex: true });
    renderRag();
    await waitLoaded();
    // docCountTotal 为 null 时由 RagDataProvider 用 ragDocs.length 兜底（内部计算）
    expect(captured!.docCountTotal).toBeNull();
    expect(captured!.ragDocs.length).toBe(1);
  });

  it('初始加载 in-flight 时卸载：fetchSettings/fetchModelLimits/syncStatus 的 mounted 守卫走 false', async () => {
    const resolvers: Array<() => void> = [];
    const gated = <T,>(v: T) => new Promise<T>((r) => resolvers.push(() => r(v)));
    svc.listRagDocs.mockImplementation(() => gated([doc('d1')]));
    svc.getRagSettings.mockImplementation(() => gated(settings));
    svc.getRagModelLimits.mockImplementation(() => gated({ maxContext: 8192 }));
    svc.ragStatus.mockImplementation(() => gated({ enabled: true, initializing: false }));
    svc.listRagModels.mockImplementation(() => gated([]));
    svc.currentRagModel.mockImplementation(() => gated(null));
    renderRag();
    await new Promise((r) => setTimeout(r, 0));
    cleanup();
    await act(async () => {
      resolvers.forEach((r) => r());
    });
    await new Promise((r) => setTimeout(r, 0));
  });

  it('startReindex：selectRagModel 抛非 Error → 默认文案', async () => {
    renderRag();
    await waitLoaded();
    svc.listRagModels.mockResolvedValue([
      { size: '0.5b', ready: true, default: true },
      { size: '1b', ready: true, default: false },
    ]);
    await act(async () => {
      await captured!.fetchModels();
    });
    await act(async () => {
      await captured!.selectModel('1b');
    });
    svc.selectRagModel.mockRejectedValue('raw');
    await act(async () => {
      await expect(captured!.startReindex()).resolves.toBe('clean');
    });
    expect(toastMocks.showToast).toHaveBeenCalledWith('pages.rag.modelSelectFailed', 'error');
  });

  it('upload：非 Error 失败 → String(err) 进摘要', async () => {
    renderRag();
    await waitLoaded();
    svc.uploadRagDoc.mockRejectedValue('raw');
    await act(async () => {
      await captured!.upload([{ path: '/1', name: 'f1', size: 1 }] as never);
    });
    const toastMsg = toastMocks.showToast.mock.calls.find((c) => c[1] === 'error')![0] as string;
    expect(toastMsg).toContain('raw');
  });

  it('model-download：新下载开始后旧终态快照不清除新进度', async () => {
    renderRag();
    await waitLoaded();
    fire('rag://model-download', { size: 'a', phase: 'downloading', downloaded: 1, total: 2, percent: 50, speed: 0, eta: 0, fileCurrent: 1, fileTotal: 1 });
    fire('rag://model-download', { size: 'a', phase: 'done', downloaded: 2, total: 2, percent: 100, speed: 0, eta: 0, fileCurrent: 1, fileTotal: 1 });
    fire('rag://model-download', { size: 'b', phase: 'downloading', downloaded: 0, total: 2, percent: 0, speed: 0, eta: 0, fileCurrent: 0, fileTotal: 1 });
    await new Promise((r) => setTimeout(r, 3000)); // 1600→3000：满载下 100ms 余量不够（100 轮第 21 轮根因）
    expect(captured!.modelDownload).toMatchObject({ size: 'b' });
  });

  it('loadMoreView：同步锁防止并发重复拉取', async () => {
    renderRag();
    await waitLoaded();
    svc.getRagDocPaged.mockResolvedValue({ id: 'd1', content: 'abc', truncated: true, nextOffset: 3, tags: [] });
    await act(async () => {
      await captured!.view('d1');
    });
    let release!: () => void;
    svc.getRagDocPaged.mockImplementation(() => new Promise((r) => (release = () => r({ id: 'd1', content: 'xyz', truncated: false, nextOffset: 0, tags: [] }))));
    let p1!: Promise<void>;
    await act(async () => {
      p1 = captured!.loadMoreView();
      await captured!.loadMoreView(); // 锁生效 → no-op
    });
    await act(async () => {
      release();
      await p1;
    });
    expect(captured!.viewedDoc!.content).toBe('abcxyz');
  });

  it('loadMoreView：卸载后完成 → 不再写状态', async () => {
    renderRag();
    await waitLoaded();
    svc.getRagDocPaged.mockResolvedValue({ id: 'd1', content: 'abc', truncated: true, nextOffset: 3, tags: [] });
    await act(async () => {
      await captured!.view('d1');
    });
    const stale = captured!;
    let release!: () => void;
    svc.getRagDocPaged.mockImplementation(() => new Promise((r) => (release = () => r({ id: 'd1', content: 'xyz', truncated: false, nextOffset: 0, tags: [] }))));
    let p1!: Promise<void>;
    await act(async () => {
      p1 = stale.loadMoreView();
    });
    cleanup();
    await act(async () => {
      release();
      await p1;
    });
  });

  it('viewChunks：卸载后完成 / 非 Error 失败', async () => {
    renderRag();
    await waitLoaded();
    let release!: () => void;
    svc.getRagChunksPaged.mockImplementation(() => new Promise((r) => (release = () => r({ items: [{ id: 'c1' }], total: 1 }))));
    let p1!: Promise<void>;
    await act(async () => {
      p1 = captured!.viewChunks(doc('d1'));
    });
    cleanup();
    await act(async () => {
      release();
      await p1;
    });
  });

  it('viewChunks：非 Error 失败 → 默认文案', async () => {
    renderRag();
    await waitLoaded();
    svc.getRagChunksPaged.mockRejectedValue('raw');
    await act(async () => {
      await captured!.viewChunks(doc('d1'));
    });
    expect(toastMocks.showToast).toHaveBeenCalledWith('Failed to load chunks', 'error');
    expect(captured!.chunksDoc).toBeNull();
  });

  it('loadMoreChunks：同步锁 / 卸载后完成', async () => {
    renderRag();
    await waitLoaded();
    svc.getRagChunksPaged.mockResolvedValue({ items: [{ id: 'c1' }], total: 5 });
    await act(async () => {
      await captured!.viewChunks(doc('d1'));
    });
    let release!: () => void;
    svc.getRagChunksPaged.mockImplementation(() => new Promise((r) => (release = () => r({ items: [{ id: 'c2' }], total: 5 }))));
    let p1!: Promise<void>;
    await act(async () => {
      p1 = captured!.loadMoreChunks();
      await captured!.loadMoreChunks(); // 锁生效 → no-op
    });
    // 卸载后完成 → mounted 守卫 false
    cleanup();
    await act(async () => {
      release();
      await p1;
    });
  });

  it('viewChunks：卸载后失败 → 不再清 chunksDoc', async () => {
    renderRag();
    await waitLoaded();
    let release!: () => void;
    svc.getRagChunksPaged.mockImplementation(() => new Promise((r) => (release = () => r(Promise.reject(new Error('late'))))));
    let p1!: Promise<void>;
    await act(async () => {
      p1 = captured!.viewChunks(doc('d1'));
    });
    cleanup();
    await act(async () => {
      release();
      await p1;
    });
  });

  it('updateDoc：begin/end session 失败被吞掉（catch 处理器）', async () => {
    renderRag();
    await waitLoaded();
    svc.updateRagDoc.mockResolvedValue(undefined);
    svc.beginRagImportSession.mockRejectedValue(new Error('b'));
    svc.endRagImportSession.mockRejectedValue(new Error('e'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await act(async () => {
      await captured!.updateDoc('d1', 'n', { mode: 'original' });
    });
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});
