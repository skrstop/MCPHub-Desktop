// @vitest-environment jsdom
import { vi, beforeEach } from 'vitest';
import { configure } from '@testing-library/react';
import React from 'react';
import '@/test/expectMatchers';

// waitFor 默认 1000ms 超时：RagPage 列表链含 250ms 防抖 + 异步取数，
// 满载下整链可超 1s（100 轮第 16 轮根因）。统一放宽到 5s。
configure({ asyncUtilTimeout: 15000 });

/**
 * 共享测试基建：RagPage 系列测试的统一 mock 装配。
 * 各测试文件 import 这里的 state/fixture，避免重复样板。
 */

const tMock_h = vi.hoisted(() => (k: string, o?: Record<string, unknown>) => {
  /* v8 ignore start — 测试基建：defaultValue 回退分支由消费方按需触发 */
  const fallback =
    o && typeof o === 'object' && 'defaultValue' in o ? (o.defaultValue as string) : undefined;
  return fallback ?? k;
  /* v8 ignore stop */
});

vi.mock('react-i18next', () => ({
  /* v8 ignore next 2 — mock factories run in a separate module context */
  useTranslation: () => ({ t: tMock_h }),
}));

// ── Tauri 环境 ──
const tauriState_h = vi.hoisted(() => ({ isTauri: true }));
vi.mock('@/utils/tauriClient', () => ({
  /* v8 ignore next 2 — mock factories run in a separate module context */
  isTauri: () => tauriState_h.isTauri,
}));

const listenMock_h = vi.hoisted(() => vi.fn<(...args: any[]) => any>(() => Promise.resolve(() => {})));
vi.mock('@tauri-apps/api/event', () => ({
  /* v8 ignore next 2 — mock factories run in a separate module context */
  listen: (event: string, cb: (...a: unknown[]) => void) => listenMock_h(event, cb),
}));

// ── Toast ──
const toastMocks_h = vi.hoisted(() => ({ showToast: vi.fn<(...args: any[]) => any>() }));
vi.mock('@/contexts/ToastContext', () => ({
  /* v8 ignore next 2 — mock factories run in a separate module context */
  useToast: () => toastMocks_h,
  /* v8 ignore next — 桩 Provider：仅渲染透传，无独立行为 */
  ToastProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

// ── useRagData：整只 hook 桩化，字段可按用例覆写 ──
const ragState_h = vi.hoisted(() => {
  const fn = () => vi.fn<(...args: any[]) => any>(() => Promise.resolve());
  return {
    // data
    ragDocs: [] as unknown[],
    enabled: true,
    statusKnown: true,
    initializing: false,
    togglingTo: null as string | null,
    switchingModel: false,
    settings: {
      vectorWeight: 0.7,
      keywordWeight: 0.3,
      maxResults: 10,
      scoreThreshold: 0,
      chunkSize: 0,
      chunkOverlap: 0,
      autoUpdateEnabled: true,
      autoUpdateIntervalSecs: 300,
      docLoadChunkKb: 200,
      historyRetention: 3,
      sourceSyncAddEnabled: false,
      sourceSyncRemoveEnabled: true,
    },
    modelLimits: { maxContext: 4096, chunkSize: 512, chunkOverlap: 64 },
    viewedDoc: null as unknown,
    viewLoading: false,
    viewMoreLoading: false,
    searchResults: [] as unknown[],
    searching: false,
    uploading: false,
    uploadProgress: null as unknown,
    charProgress: null as unknown,
    updatingDoc: false,
    reindexConfirm: false,
    reindexMode: 'rag',
    reindexScope: '',
    pendingModel: '',
    currentModel: 'bge-m3',
    chunksDoc: null as unknown,
    chunksList: [] as unknown[],
    chunksTotal: 0,
    chunksLoading: false,
    chunksMoreLoading: false,
    batchUpdateRunning: false,
    batchProgress: null as unknown,
    batchTiming: null as unknown,
    ocrMissing: null as unknown,
    docsVersion: 0,
    // actions
    requestReload: vi.fn<(...args: any[]) => any>(),
    startReindex: vi.fn<(...args: any[]) => any>(),
    dismissReindex: vi.fn<(...args: any[]) => any>(),
    toggleEnabled: fn(),
    upload: fn(),
    updateDoc: fn(),
    remove: fn(),
    removeMany: fn(),
    view: fn(),
    closeView: vi.fn<(...args: any[]) => any>(),
    viewChunks: vi.fn<(...args: any[]) => any>(),
    loadMoreChunks: vi.fn<(...args: any[]) => any>(),
    closeChunks: vi.fn<(...args: any[]) => any>(),
    loadMoreView: vi.fn<(...args: any[]) => any>(),
    openLocation: fn(),
    openSourceFile: fn(),
    search: fn(),
    setTags: fn(),
    pickFiles: fn(),
    pickFolder: fn(),
    updateSettings: fn(),
    checkUpdate: fn(),
    getBatchPreview: fn(),
    batchUpdate: fn(),
    dismissOcrMissing: vi.fn<(...args: any[]) => any>(),
    /* v8 ignore next — 桩内回调：RagPage 经 hook 桩间接消费，测试未直接触发 */
    reportOcrMissingIf: vi.fn(() => Promise.resolve(false)),
    refresh: fn(),
    setDocCountTotal: vi.fn<(...args: any[]) => any>(),
  };
});
vi.mock('@/hooks/useRagData', () => ({
  /* v8 ignore next 2 — mock factories run in a separate module context */
  useRagData: () => ragState_h,
}));

vi.mock('@/hooks/useSettingsData', () => ({
  /* v8 ignore next 2 — mock factories run in a separate module context */
  useSettingsData: () => ({ smartRoutingConfig: { enabled: false } }),
}));

// ── ragService：RagPage 用到的全部函数 ──
const svc_h = vi.hoisted(() => {
  const ok = (v: unknown) => vi.fn<(...args: any[]) => any>(() => Promise.resolve(v));
  return {
    getRagTools: ok([]),
    ragDocSearchPaged: ok({ items: [], total: 0, page: 0, pageSize: 10 }),
    ragTagSearchPaged: ok({ items: [], total: 0, page: 0, pageSize: 50 }),
    getOcrStatus: ok({ available: true, platform: 'macos', distro: null, engine: 'vision', missingLangs: [] }),
    pickRagGitRepo: ok({ root: '/clone', groups: [], skippedDirs: 0, skippedFiles: 0, truncated: false }),
    cancelRagGitPick: ok(undefined),
    getGitSourceErrors: ok([]),
    listRagExcludedPaths: ok([] as string[]),
    setRagExcludedPaths: ok([] as string[]),
    refreshRagSource: ok({ added: 1, removed: 0, updated: 2 }),
    previewRagSourceUpdate: ok({ total: 3, toUpdate: 1, skipped: 2, lost: 0, added: 0, removed: 0 }),
    getRagGitCloneDir: ok('/clone/dir'),
    setRagSourceAlias: ok(undefined),
    listRagDocHistory: ok([]),
    getRagDocHistory: ok(null),
    deleteRagDocHistory: ok(undefined),
    diffRagDocHistory: ok(''),
    openRagDocHistorySource: ok(undefined),
    openRagDocHistoryLocation: ok(undefined),
  };
});
vi.mock('@/services/ragService', () => svc_h);

// ── 重组件桩化 ──
vi.mock('@/components/ReindexDialog', () => ({
  default: (props: {
    open: boolean;
    mode: string;
    importFinished?: boolean;
    onClose: () => void;
  }) => (
    <div data-testid="reindex-dialog" data-mode={props.mode} data-open={String(props.open)}
      data-finished={String(props.importFinished)}>
      <button data-testid="reindex-dialog-close" onClick={props.onClose} />
    </div>
  ),
}));

vi.mock('@/components/ui/FileTypeRenderer', () => ({
  default: (props: { content: string; fileName: string; raw?: boolean }) => (
    <div data-testid="file-type-renderer" data-raw={String(!!props.raw)}>{props.content}</div>
  ),
}));

vi.mock('@/components/ui/Pagination', () => ({
  default: (props: {
    currentPage: number;
    totalPages: number;
    onPageChange: (p: number) => void;
    disabled?: boolean;
  }) => (
    <div data-testid="pagination" data-page={props.currentPage} data-total={props.totalPages}
      data-disabled={String(!!props.disabled)}>
      {Array.from({ length: props.totalPages }, (_, i) => (
        <button key={i} data-testid={`page-btn-${i + 1}`} disabled={props.disabled}
          onClick={() => props.onPageChange(i + 1)}>
          {i + 1}
        </button>
      ))}
    </div>
  ),
}));

// RagDocTree 桩：暴露 ref 句柄 + 触发各回调的按钮（目标由 treeCfg 控制）。
const treeCfg_h = vi.hoisted(() => ({
  refreshTarget: { kind: 'folder', root: '/data' } as Record<string, unknown>,
  dirPath: '/data',
  dirScope: undefined as unknown[] | undefined,
  sourceTarget: { kind: 'git', url: 'https://x/y.git' } as Record<string, unknown>,
  sourceScope: undefined as unknown[] | undefined,
  renameTarget: { kind: 'folder', root: '/data', currentLabel: 'data' } as Record<string, unknown>,
  toggleDocs: [] as { id: string }[],
  reportCollapsed: true,
  renderRowDoc: null as unknown | null,
}));
vi.mock('@/components/ui/RagDocTree', () => ({
  default: React.forwardRef(function RagDocTreeStub(props: Record<string, unknown> & {
    docs?: unknown[];
    onAllCollapsedChange?: (v: boolean) => void;
    onRefreshSource?: (t: unknown) => void;
    onToggleDirExcluded?: (p: string, scope?: unknown) => void;
    onToggleSourceExcluded?: (t: unknown, scope?: unknown) => void;
    onRenameSource?: (t: unknown) => void;
    onToggleDocs?: (docs: { id: string }[]) => void;
    onToggleDocsExcluded?: (docs: unknown[]) => void;
    renderRow?: (doc: unknown) => React.ReactNode;
  }, ref) {
    React.useImperativeHandle(ref, () => ({
      expandAll: () => props.onAllCollapsedChange?.(false),
      collapseAll: () => props.onAllCollapsedChange?.(true),
    }));
    /* v8 ignore start — 测试桩 JSX：行为由消费方测试经 data-testid 断言，直渲/未点击分支不强制覆盖 */
    return (
      <div data-testid="rag-doc-tree" data-docs={(props.docs as unknown[])?.length ?? 0}>
        {props.renderRow && treeCfg_h.renderRowDoc
          ? (props.renderRow as (d: unknown) => React.ReactNode)(treeCfg_h.renderRowDoc)
          : null}
        <button data-testid="tree-refresh-source" onClick={() => props.onRefreshSource?.(treeCfg_h.refreshTarget)} />
        <button data-testid="tree-toggle-dir" onClick={() => props.onToggleDirExcluded?.(treeCfg_h.dirPath, treeCfg_h.dirScope)} />
        <button data-testid="tree-toggle-source" onClick={() => props.onToggleSourceExcluded?.(treeCfg_h.sourceTarget, treeCfg_h.sourceScope)} />
        <button data-testid="tree-rename" onClick={() => props.onRenameSource?.(treeCfg_h.renameTarget)} />
        <button data-testid="tree-toggle-docs" onClick={() => props.onToggleDocs?.(treeCfg_h.toggleDocs)} />
        <button data-testid="tree-toggle-docs-excluded" onClick={() => props.onToggleDocsExcluded?.(treeCfg_h.toggleDocs)} />
        <button data-testid="tree-render-row" onClick={() => props.renderRow?.(treeCfg_h.renderRowDoc)} />
      </div>
    );
    /* v8 ignore stop */
  }),
}));

// jsdom 缺失的 API
beforeEach(() => {
  vi.clearAllMocks();
  // scrollIntoView（DiffDialog 跳转用）
  Element.prototype.scrollIntoView = vi.fn();
  if (!('clipboard' in navigator)) {
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn(() => Promise.resolve()) },
      configurable: true,
    });
  }
});

// ── fixtures ──
import type {
  RagDocInfo,
  RagDoc,
  RagFolderScan,
  RagScanFile,
  RagDocHistoryVersion,
} from '@/types';

export const makeDoc = (over: Partial<RagDocInfo> = {}): RagDocInfo => ({
  id: 'd1',
  name: 'a.pdf',
  size: 2048,
  uploadedAt: '2026-01-01 10:00',
  tags: ['t1'],
  chunkCount: 3,
  fileType: 'PDF',
  version: 1,
  fileName: '',
  ...over,
});

export const makeRagDoc = (over: Partial<RagDoc> = {}): RagDoc => ({
  id: 'd1',
  name: 'a.pdf',
  size: 2048,
  content: 'hello world',
  tags: ['t1'],
  chunkCount: 3,
  fileType: 'PDF',
  ...over,
});

export const scanFile = (over: Partial<RagScanFile> = {}): RagScanFile => ({
  path: '/data/f.txt',
  name: 'f.txt',
  size: 100,
  ...over,
});

export const makeScan = (over: Partial<RagFolderScan> = {}): RagFolderScan => ({
  root: '/data',
  skippedDirs: 0,
  skippedFiles: 0,
  truncated: false,
  groups: [{ relPath: '', files: [scanFile()] }],
  ...over,
});

export const makeVersion = (over: Partial<RagDocHistoryVersion> = {}): RagDocHistoryVersion => ({
  version: 1,
  savedAt: '2026-01-01',
  size: 100,
  name: 'a.pdf',
  ...over,
});

/** 受控 promise：手动 resolve/reject，用于竞态/卸载分支。
 * promise 预挂 no-op catch：reject 后若消费方已卸载（alive=false 分支不
 * setState），rejection 仍会被链上的 .catch 捕获——但 vitest 会把「在
 * await 窗口外 reject 且无同步消费者」的 promise 记为 Unhandled Rejection
 * （100 轮第 27 轮 'late boom' 根因）。预挂空 catch 消除该噪音，
 * 不影响真实消费方的 .then/.catch 语义。 */
export const deferred = <T,>() => {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  promise.catch(() => {});
  return { promise, resolve, reject };
};

export {
  tMock_h as tMock,
  tauriState_h as tauriState,
  listenMock_h as listenMock,
  toastMocks_h as toastMocks,
  ragState_h as ragState,
  svc_h as svc,
  treeCfg_h as treeCfg,
};
