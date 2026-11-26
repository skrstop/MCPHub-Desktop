// @vitest-environment jsdom
import '@/test/ragPageTestSetup';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent, cleanup, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import React from 'react';

import {
  ragState,
  svc,
  toastMocks,
  treeCfg,
  tauriState,
  listenMock,
  makeDoc,
  makeScan,
  scanFile,
  makeVersion,
  makeRagDoc,
  deferred,
} from '@/test/ragPageTestSetup';

import RagPage, { pathUnderRoot } from './RagPage';
import type { RagDocInfo } from '@/types';

afterEach(cleanup);

beforeEach(() => {
  Object.assign(ragState, {
    ragDocs: [],
    enabled: true,
    statusKnown: true,
    initializing: false,
    togglingTo: null,
    switchingModel: false,
    uploading: false,
    uploadProgress: null,
    charProgress: null,
    updatingDoc: false,
    reindexConfirm: false,
    viewedDoc: null,
    viewLoading: false,
    viewMoreLoading: false,
    searchResults: [],
    searching: false,
    chunksDoc: null,
    chunksList: [],
    chunksTotal: 0,
    chunksLoading: false,
    chunksMoreLoading: false,
    batchUpdateRunning: false,
    batchProgress: null,
    batchTiming: null,
    ocrMissing: null,
    docsVersion: 0,
    settings: {
      vectorWeight: 0.7, keywordWeight: 0.3, maxResults: 10, scoreThreshold: 0,
      chunkSize: 0, chunkOverlap: 0, autoUpdateEnabled: true, autoUpdateIntervalSecs: 300,
      docLoadChunkKb: 200, historyRetention: 3,
      sourceSyncAddEnabled: false, sourceSyncRemoveEnabled: true,
    },
    modelLimits: { maxContext: 4096, chunkSize: 512, chunkOverlap: 64 },
  });
  treeCfg.renderRowDoc = null;
  svc.ragDocSearchPaged.mockResolvedValue({ items: [], total: 0, page: 0, pageSize: 10 });
  svc.ragTagSearchPaged.mockResolvedValue({ items: [], total: 0, page: 0, pageSize: 50 });
  svc.listRagExcludedPaths.mockResolvedValue([]);
  svc.setRagExcludedPaths.mockImplementation((paths: string[]) => Promise.resolve(paths));
  svc.getOcrStatus.mockResolvedValue({ available: true, platform: 'macos', distro: null, engine: 'vision', missingLangs: [] });
  svc.listRagDocHistory.mockResolvedValue([]);
  svc.getRagDocHistory.mockResolvedValue(null);
  svc.deleteRagDocHistory.mockResolvedValue(undefined);
  svc.diffRagDocHistory.mockResolvedValue('');
  svc.openRagDocHistorySource.mockResolvedValue(undefined);
  svc.openRagDocHistoryLocation.mockResolvedValue(undefined);
  svc.getGitSourceErrors.mockResolvedValue([]);
  svc.getRagGitCloneDir.mockResolvedValue('/clone/dir');
  svc.previewRagSourceUpdate.mockResolvedValue({ total: 3, toUpdate: 1, skipped: 2, lost: 0, added: 0, removed: 0 });
  svc.refreshRagSource.mockResolvedValue({ added: 1, removed: 0, updated: 2 });
  svc.setRagSourceAlias.mockResolvedValue(undefined);
  svc.pickRagGitRepo.mockResolvedValue(makeScan({ root: '/clone' }));
  svc.cancelRagGitPick.mockResolvedValue(undefined);
  ragState.toggleEnabled.mockResolvedValue(undefined);
  ragState.refresh.mockResolvedValue(undefined);
  ragState.remove.mockResolvedValue(undefined);
  ragState.removeMany.mockResolvedValue(undefined);
  ragState.setTags.mockResolvedValue(undefined);
  ragState.openLocation.mockResolvedValue(undefined);
  ragState.openSourceFile.mockResolvedValue(undefined);
  ragState.checkUpdate.mockResolvedValue({
    method: 'symlink', hasOriginalPath: true, originalExists: true, hasMd5: true,
    originalChanged: false, lostOriginal: false,
  });
  ragState.getBatchPreview.mockResolvedValue({ total: 3, toUpdate: 1, skipped: 2, lost: 0, added: 0, removed: 0 });
  ragState.batchUpdate.mockResolvedValue(undefined);
  ragState.upload.mockResolvedValue({ success: 1, failed: 0 });
  ragState.pickFiles.mockResolvedValue([]);
  ragState.pickFolder.mockResolvedValue(makeScan());
  ragState.updateDoc.mockResolvedValue(undefined);
  ragState.reportOcrMissingIf.mockResolvedValue(false);
  ragState.search.mockResolvedValue(undefined);
  ragState.updateSettings.mockResolvedValue(undefined);
});

const renderPage = () => render(<RagPage />);

const docsOf = (...over: Partial<RagDocInfo>[]): RagDocInfo[] =>
  over.map((o, i) => makeDoc({ id: `d${i + 1}`, ...o }));

const renderWithDocs = async (over: Partial<RagDocInfo>[] = [{}]) => {
  const docs = docsOf(...over);
  svc.ragDocSearchPaged.mockResolvedValue({ items: docs, total: docs.length, page: 0, pageSize: 10 });
  ragState.ragDocs = docs;
  renderPage();
  await waitFor(() => expect(screen.getByText(docs[0].name)).toBeInTheDocument());
  return docs;
};

/** 切到树形视图（树回调按钮都在 RagDocTree 桩里）。 */
const toTree = async () => {
  renderPage();
  await waitFor(() => expect(screen.getByTitle('pages.rag.viewTree')).toBeInTheDocument());
  await userEvent.click(screen.getByTitle('pages.rag.viewTree'));
  await waitFor(() => expect(screen.getByTestId('rag-doc-tree')).toBeInTheDocument());
};

const openUpload = async () => {
  renderPage();
  await waitFor(() => expect(screen.getByText('pages.rag.upload')).toBeInTheDocument());
  await userEvent.click(screen.getByText('pages.rag.upload'));
  await waitFor(() => expect(screen.getByText('pages.rag.uploadDialogTitle')).toBeInTheDocument());
};

const toGit = async () => {
  await openUpload();
  await userEvent.click(screen.getByTitle('pages.rag.dataSourceGitHint'));
};

/** 导入弹框新扫描默认全部收起——展开。 */
const expandScan = async () => {
  const btn = await screen.findByTitle('pages.rag.expandAll');
  await userEvent.click(btn);
};

// ───────────────────────── 纯函数 / 环境分支 ─────────────────────────

describe('pure helpers & environment branches', () => {
  it('pathUnderRoot: empty operands are rejected', () => {
    expect(pathUnderRoot('', '/x')).toBe(false);
    expect(pathUnderRoot('/x', '')).toBe(false);
  });

  it('pathUnderRoot folds ASCII case on macOS/Windows platforms', () => {
    const desc = Object.getOwnPropertyDescriptor(window.navigator, 'platform');
    Object.defineProperty(window.navigator, 'platform', { value: 'MacIntel', configurable: true });
    try {
      expect(pathUnderRoot('/Data/Sub/A.TXT', '/data')).toBe(true);
      expect(pathUnderRoot('/other/a.txt', '/data')).toBe(false);
    } finally {
      Object.defineProperty(window.navigator, 'platform', {
        value: desc?.value ?? '', configurable: true,
      });
    }
  });

  it('non-Tauri environment skips the event listeners and still renders', () => {
    tauriState.isTauri = false;
    try {
      renderPage();
      expect(screen.getByText('pages.rag.title')).toBeInTheDocument();
      expect(listenMock).not.toHaveBeenCalled();
    } finally {
      tauriState.isTauri = true;
    }
  });

  it('unmounting before the listen promise resolves still unsubscribes', async () => {
    const d = deferred<() => void>();
    listenMock.mockImplementation(() => d.promise);
    try {
      const { unmount } = renderPage();
      unmount();
      await act(async () => {
        d.resolve(() => {});
        await Promise.resolve();
      });
      // no crash — both listeners were disposed before registration
      expect(listenMock).toHaveBeenCalledTimes(2);
    } finally {
      listenMock.mockImplementation(() => Promise.resolve(() => {}));
    }
  });

  it('toggle failure with a non-Error rejection shows the memory hint', async () => {
    ragState.toggleEnabled.mockRejectedValueOnce('boom');
    renderPage();
    await userEvent.click(screen.getByLabelText('pages.rag.title'));
    await waitFor(() =>
      expect(toastMocks.showToast).toHaveBeenCalledWith('pages.rag.memoryInsufficient', 'error'),
    );
  });
});

// ───────────────────────── 行为：选择 / 行操作 ─────────────────────────

describe('doc row selection & actions', () => {
  it('clicking a checked row checkbox deselects it', async () => {
    await renderWithDocs([{}]);
    fireEvent.click(screen.getAllByRole('checkbox')[0]);
    await waitFor(() => expect(screen.getByText('pages.rag.batchAddTags')).toBeInTheDocument());
    fireEvent.click(screen.getAllByRole('checkbox')[0]);
    await waitFor(() =>
      expect(screen.queryByText('pages.rag.batchAddTags')).not.toBeInTheDocument(),
    );
  });

  it('open folder failure with a non-Error rejection toasts the fallback', async () => {
    ragState.openLocation.mockRejectedValueOnce('str-failure');
    await renderWithDocs([{ name: 'a.txt' }]);
    await userEvent.click(screen.getAllByTitle('pages.rag.openFolder')[0]);
    await waitFor(() =>
      expect(toastMocks.showToast).toHaveBeenCalledWith('pages.rag.openFolderNotReady', 'error'),
    );
  });

  it('a lost-original extracted doc opens the location directly without the menu', async () => {
    await renderWithDocs([{ name: 'a.pdf', originalPath: '/x/a.pdf', lostOriginal: true }]);
    await userEvent.click(screen.getAllByTitle('pages.rag.openFolder')[0]);
    await waitFor(() => expect(ragState.openLocation).toHaveBeenCalledWith('d1', undefined));
    expect(screen.queryByText('pages.rag.openFolderSource')).not.toBeInTheDocument();
  });

  it('single-doc update: stale success and stale failure responses are discarded', async () => {
    const d1 = deferred<Record<string, unknown>>();
    const d2 = deferred<Record<string, unknown>>();
    ragState.checkUpdate
      .mockImplementationOnce(() => d1.promise as never)
      .mockImplementationOnce(() => d2.promise as never);
    await renderWithDocs([
      { name: 'a.pdf', originalPath: '/x/a.pdf' },
      { id: 'd2', name: 'b.pdf', originalPath: '/x/b.pdf' },
    ]);
    const upd = screen.getAllByTitle('pages.rag.update');
    await userEvent.click(upd[0]);
    await userEvent.click(upd[1]);
    await act(async () => {
      d2.resolve({ method: 'symlink', hasOriginalPath: true, originalExists: true, originalChanged: false, lostOriginal: false });
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.getByText('pages.rag.updateNoChange')).toBeInTheDocument());
    // late rejection for the superseded request must not toast
    await act(async () => {
      d1.reject(new Error('late failure'));
      await Promise.resolve();
    });
    expect(toastMocks.showToast).not.toHaveBeenCalledWith('late failure', 'error');
  });

  it('manual upload with a cancelled picker returns to idle', async () => {
    ragState.checkUpdate.mockResolvedValueOnce({
      method: 'symlink', hasOriginalPath: true, originalExists: true, originalChanged: true, lostOriginal: false,
    });
    ragState.pickFiles.mockResolvedValueOnce([]);
    await renderWithDocs([{ name: 'a.pdf', originalPath: '/x/a.pdf' }]);
    await userEvent.click(screen.getAllByTitle('pages.rag.update')[0]);
    await waitFor(() => expect(screen.getByText('pages.rag.updateFromOriginal')).toBeInTheDocument());
    await userEvent.click(screen.getByText('pages.rag.updateManualUpload'));
    await waitFor(() => expect(ragState.pickFiles).toHaveBeenCalled());
    // stays open, no done phase
    expect(screen.getByText('pages.rag.updateDialogTitle')).toBeInTheDocument();
    expect(screen.queryByText('pages.rag.updateDone')).not.toBeInTheDocument();
  });

  it('manual upload with the same file name shows the plain done toast', async () => {
    ragState.checkUpdate.mockResolvedValueOnce({
      method: 'symlink', hasOriginalPath: true, originalExists: true, originalChanged: true, lostOriginal: false,
    });
    ragState.pickFiles.mockResolvedValueOnce([{ path: '/x/a.pdf', name: 'a.pdf' }]);
    await renderWithDocs([{ name: 'a.pdf', originalPath: '/x/a.pdf' }]);
    await userEvent.click(screen.getAllByTitle('pages.rag.update')[0]);
    await waitFor(() => expect(screen.getByText('pages.rag.updateFromOriginal')).toBeInTheDocument());
    await userEvent.click(screen.getByText('pages.rag.updateManualUpload'));
    await waitFor(() =>
      expect(toastMocks.showToast).toHaveBeenCalledWith('pages.rag.updateDone', 'success'),
    );
  });

  it('update failure (non-OCR, non-Error) toasts the fallback message', async () => {
    ragState.checkUpdate.mockResolvedValueOnce({
      method: 'symlink', hasOriginalPath: true, originalExists: true, originalChanged: true, lostOriginal: false,
    });
    ragState.updateDoc.mockRejectedValueOnce('str-failure');
    await renderWithDocs([{ name: 'a.pdf', originalPath: '/x/a.pdf' }]);
    await userEvent.click(screen.getAllByTitle('pages.rag.update')[0]);
    await waitFor(() => expect(screen.getByText('pages.rag.updateFromOriginal')).toBeInTheDocument());
    await userEvent.click(screen.getByText('pages.rag.updateFromOriginal'));
    await waitFor(() =>
      expect(toastMocks.showToast).toHaveBeenCalledWith('pages.rag.updateFailed', 'error'),
    );
  });

  it('batch tags on a doc without tags still persists the new list', async () => {
    await renderWithDocs([{ tags: undefined as unknown as string[] }]);
    fireEvent.click(screen.getAllByRole('checkbox')[0]);
    await userEvent.click(screen.getByText('pages.rag.batchAddTags'));
    const input = screen.getByPlaceholderText('pages.rag.tagPlaceholder');
    await userEvent.type(input, 'x{enter}');
    await userEvent.click(screen.getByText('pages.rag.saveTags'));
    await waitFor(() => expect(ragState.setTags).toHaveBeenCalledWith('d1', ['x']));
  });

  it('delete failure with a non-Error rejection toasts the fallback and keeps the dialog', async () => {
    ragState.remove.mockRejectedValueOnce('str-failure');
    await renderWithDocs([{}]);
    await userEvent.click(screen.getAllByTitle('pages.rag.delete')[0]);
    await userEvent.click(document.querySelector('button.hub-btn.danger')!);
    await waitFor(() =>
      expect(toastMocks.showToast).toHaveBeenCalledWith('common.operationFailed', 'error'),
    );
    expect(screen.getByText('pages.rag.deleteConfirm')).toBeInTheDocument();
  });

  it('batch delete failure with a non-Error rejection toasts the fallback', async () => {
    ragState.removeMany.mockRejectedValueOnce('str-failure');
    await renderWithDocs([{}]);
    fireEvent.click(screen.getAllByRole('checkbox')[0]);
    await userEvent.click(screen.getByText('pages.rag.batchDelete'));
    await userEvent.click(document.querySelector('button.hub-btn.danger')!);
    await waitFor(() =>
      expect(toastMocks.showToast).toHaveBeenCalledWith('pages.rag.delete', 'error'),
    );
  });

  it('batch update button reopens the progress dialog while running', async () => {
    ragState.batchUpdateRunning = true;
    ragState.batchProgress = { current: 1, total: 2, name: 'a.pdf', phase: 'reindexing' };
    renderPage();
    await userEvent.click(screen.getByText('pages.rag.batchViewProgress'));
    await waitFor(() => expect(screen.getByText('pages.rag.reindexingFile')).toBeInTheDocument());
  });

  it('batch update preview failure with a non-Error rejection toasts the fallback', async () => {
    ragState.getBatchPreview.mockRejectedValueOnce('str-failure');
    renderPage();
    await userEvent.click(screen.getByText('pages.rag.batchUpdate'));
    await waitFor(() =>
      expect(toastMocks.showToast).toHaveBeenCalledWith('pages.rag.batchUpdate', 'error'),
    );
  });

  it('batch update start failure with a non-Error rejection closes the dialog and toasts', async () => {
    ragState.batchUpdate.mockRejectedValueOnce('str-failure');
    renderPage();
    await userEvent.click(screen.getByText('pages.rag.batchUpdate'));
    await waitFor(() => expect(screen.getByText('pages.rag.batchConfirmStart')).toBeInTheDocument());
    await userEvent.click(screen.getByText('pages.rag.batchConfirmStart'));
    await waitFor(() =>
      expect(toastMocks.showToast).toHaveBeenCalledWith('pages.rag.batchUpdate', 'error'),
    );
    expect(screen.queryByText('pages.rag.batchConfirmStart')).not.toBeInTheDocument();
  });
});

// ───────────────────────── 历史版本 ─────────────────────────

describe('history dialog gaps', () => {
  const openHistory = async (over: Partial<RagDocInfo> = {}) => {
    await renderWithDocs([{ name: 'a.pdf', originalPath: '/x/a.pdf', ...over }]);
    await userEvent.click(screen.getAllByTitle('pages.rag.historyButton')[0]);
    await waitFor(() => expect(screen.getByText('pages.rag.historyTitle')).toBeInTheDocument());
  };

  it('load failure with a non-Error rejection toasts and closes', async () => {
    svc.listRagDocHistory.mockRejectedValueOnce('str-failure');
    await renderWithDocs([{ name: 'a.pdf' }]);
    await userEvent.click(screen.getAllByTitle('pages.rag.historyButton')[0]);
    await waitFor(() =>
      expect(toastMocks.showToast).toHaveBeenCalledWith('pages.rag.historyLoadFailed', 'error'),
    );
    expect(screen.queryByText('pages.rag.historyTitle')).not.toBeInTheDocument();
  });

  it('view detail failure with a non-Error rejection toasts', async () => {
    svc.listRagDocHistory.mockResolvedValueOnce([makeVersion()]);
    svc.getRagDocHistory.mockRejectedValueOnce('str-failure');
    await openHistory();
    await userEvent.click(screen.getAllByTitle('pages.rag.historyView')[0]);
    await waitFor(() =>
      expect(toastMocks.showToast).toHaveBeenCalledWith('pages.rag.historyLoadFailed', 'error'),
    );
  });

  it('readonly detail view opens the archived source file (success + failure)', async () => {
    svc.listRagDocHistory.mockResolvedValueOnce([makeVersion()]);
    svc.getRagDocHistory.mockResolvedValueOnce(
      makeRagDoc({ name: 'a.pdf', originalPath: '/x/a.pdf', content: 'c' }),
    );
    await openHistory();
    await userEvent.click(screen.getAllByTitle('pages.rag.historyView')[0]);
    await waitFor(() => expect(screen.getByTitle('pages.rag.openOriginalFile')).toBeInTheDocument());
    // readonly mode: no tags editor
    expect(screen.queryByText('pages.rag.tags')).not.toBeInTheDocument();
    // open the archived original
    await userEvent.click(screen.getByTitle('pages.rag.openOriginalFile'));
    await waitFor(() =>
      expect(svc.openRagDocHistorySource).toHaveBeenCalledWith('d1', 1),
    );
    // failure path
    svc.openRagDocHistorySource.mockRejectedValueOnce('str-failure');
    await userEvent.click(screen.getByTitle('pages.rag.openOriginalFile'));
    await waitFor(() =>
      expect(toastMocks.showToast).toHaveBeenCalledWith('pages.rag.openFolderNotReady', 'error'),
    );
  });

  it('open location failure with a non-Error rejection toasts', async () => {
    svc.listRagDocHistory.mockResolvedValueOnce([makeVersion()]);
    svc.openRagDocHistoryLocation.mockRejectedValueOnce('str-failure');
    await openHistory();
    await userEvent.click(screen.getAllByTitle('pages.rag.historyOpenLocation')[0]);
    await waitFor(() =>
      expect(toastMocks.showToast).toHaveBeenCalledWith('pages.rag.openFolderNotReady', 'error'),
    );
  });

  it('readonly detail footer: load-more noop and close button', async () => {
    svc.listRagDocHistory.mockResolvedValueOnce([makeVersion()]);
    svc.getRagDocHistory.mockResolvedValueOnce(
      makeRagDoc({ name: 'a.pdf', content: 'c', truncated: true, originalPath: '/x/a.pdf' }),
    );
    await openHistory();
    await userEvent.click(screen.getAllByTitle('pages.rag.historyView')[0]);
    const more = await screen.findByTitle('pages.rag.viewLoadMoreHint');
    await userEvent.click(more);
    // close via the header X (icon button next to the doc-name h2)
    const xBtn = screen.getAllByTitle('a.pdf').slice(-1)[0]!.parentElement!.querySelector('button.hub-icon-btn') as HTMLButtonElement;
    await userEvent.click(xBtn);
    await waitFor(() =>
      expect(screen.queryByTitle('pages.rag.openOriginalFile')).not.toBeInTheDocument(),
    );
  });

  it('delete failure with a non-Error rejection toasts the fallback', async () => {
    svc.listRagDocHistory.mockResolvedValueOnce([makeVersion()]);
    svc.deleteRagDocHistory.mockRejectedValueOnce('str-failure');
    await openHistory();
    await userEvent.click(screen.getAllByTitle('pages.rag.historyDelete')[0]);
    await waitFor(() =>
      expect(toastMocks.showToast).toHaveBeenCalledWith('common.operationFailed', 'error'),
    );
  });

  it('compare failure with a non-Error rejection toasts the fallback', async () => {
    svc.listRagDocHistory.mockResolvedValueOnce([makeVersion()]);
    svc.diffRagDocHistory.mockRejectedValueOnce('str-failure');
    await openHistory();
    await userEvent.click(screen.getAllByTitle('pages.rag.historyCompare')[0]);
    await waitFor(() =>
      expect(toastMocks.showToast).toHaveBeenCalledWith('common.operationFailed', 'error'),
    );
  });

  it('select-all with an empty selection checks every version', async () => {
    svc.listRagDocHistory.mockResolvedValueOnce([makeVersion(), makeVersion({ version: 2 })]);
    await openHistory();
    const selectAll = screen.getByText('pages.rag.historySelectAll').closest('label')!
      .querySelector('input') as HTMLInputElement;
    fireEvent.click(selectAll);
    await waitFor(() => {
      const checked = (screen.getAllByRole('checkbox') as HTMLInputElement[]).filter((c) => c.checked);
      // select-all + 2 version boxes (the doc-row checkbox behind the modal is untouched)
      expect(checked.length).toBe(3);
    });
  });
});

// ───────────────────────── 数据源级更新 / 树回调 ─────────────────────────

describe('source-level update & tree callbacks', () => {
  afterEach(() => {
    treeCfg.refreshTarget = { kind: 'folder', root: '/data' };
    treeCfg.sourceTarget = { kind: 'git', url: 'https://x/y.git' };
    treeCfg.renameTarget = { kind: 'folder', root: '/data', currentLabel: 'data' };
  });

  it('preview failure toasts and no confirm dialog opens', async () => {
    svc.previewRagSourceUpdate.mockRejectedValueOnce(new Error('preview boom'));
    await toTree();
    await userEvent.click(screen.getByTestId('tree-refresh-source'));
    await waitFor(() =>
      expect(toastMocks.showToast).toHaveBeenCalledWith('preview boom', 'error'),
    );
    expect(screen.queryByText('pages.rag.refreshSourceTitle')).not.toBeInTheDocument();
  });

  it('while a batch update runs, the tree refresh button reopens the progress dialog', async () => {
    ragState.batchUpdateRunning = true;
    ragState.batchProgress = { current: 1, total: 2, name: 'a.pdf', phase: 'reindexing' };
    await toTree();
    await userEvent.click(screen.getByTestId('tree-refresh-source'));
    await waitFor(() => expect(screen.getByText('pages.rag.reindexingFile')).toBeInTheDocument());
  });

  it('confirm dialog cancel (X) closes it', async () => {
    await toTree();
    await userEvent.click(screen.getByTestId('tree-refresh-source'));
    await waitFor(() => expect(screen.getByText('pages.rag.refreshSourceTitle')).toBeInTheDocument());
    await userEvent.click(
      screen.getByText('pages.rag.refreshSourceTitle').parentElement!.querySelector('button')!,
    );
    await waitFor(() =>
      expect(screen.queryByText('pages.rag.refreshSourceTitle')).not.toBeInTheDocument(),
    );
  });

  it.each([
    ['git without root', { kind: 'git' as const, url: 'https://x/y.git' }],
    ['folder', { kind: 'folder' as const, root: '/data' }],
  ])('start source update for %s', async (_n, target) => {
    treeCfg.refreshTarget = target;
    await toTree();
    await userEvent.click(screen.getByTestId('tree-refresh-source'));
    await waitFor(() => expect(screen.getByText('pages.rag.batchConfirmStart')).toBeInTheDocument());
    await userEvent.click(screen.getByText('pages.rag.batchConfirmStart'));
    const t = target as unknown as { url?: string; root?: string };
    await waitFor(() =>
      expect(svc.refreshRagSource).toHaveBeenCalledWith(target.kind, { url: t.url, root: t.root }),
    );
    expect(toastMocks.showToast).toHaveBeenCalledWith('pages.rag.refreshSourceDone', 'success');
  });

  it('start source update for a file-kind target uses the file scope', async () => {
    treeCfg.refreshTarget = { kind: 'file' };
    await toTree();
    await userEvent.click(screen.getByTestId('tree-refresh-source'));
    await waitFor(() => expect(screen.getByText('pages.rag.refreshFileGroupScope')).toBeInTheDocument());
    await userEvent.click(screen.getByText('pages.rag.batchConfirmStart'));
    await waitFor(() =>
      expect(svc.refreshRagSource).toHaveBeenCalledWith('file', { url: undefined, root: undefined }),
    );
  });

  it('"another update is already running" errors stay silent', async () => {
    svc.refreshRagSource.mockRejectedValueOnce(new Error('another update is already running'));
    await toTree();
    await userEvent.click(screen.getByTestId('tree-refresh-source'));
    await waitFor(() => expect(screen.getByText('pages.rag.batchConfirmStart')).toBeInTheDocument());
    await userEvent.click(screen.getByText('pages.rag.batchConfirmStart'));
    await waitFor(() => expect(svc.refreshRagSource).toHaveBeenCalled());
    expect(toastMocks.showToast).not.toHaveBeenCalled();
  });

  it('tree renderRow renders the shared doc row', async () => {
    treeCfg.renderRowDoc = makeDoc({ id: 'rx', name: 'row-doc.pdf' });
    await toTree();
    await userEvent.click(screen.getByTestId('tree-render-row'));
    expect(screen.getByText('row-doc.pdf')).toBeInTheDocument();
  });

  it('rename source identity falls back to root for folder targets', async () => {
    treeCfg.renameTarget = { kind: 'folder', root: '/data', currentLabel: 'data' };
    await toTree();
    await userEvent.click(screen.getByTestId('tree-rename'));
    await waitFor(() => expect(screen.getByText('pages.rag.renameSource')).toBeInTheDocument());
    expect(screen.getByText('/data')).toBeInTheDocument();
    svc.setRagSourceAlias.mockRejectedValueOnce('str-failure');
    await userEvent.click(screen.getByText('common.save'));
    await waitFor(() =>
      expect(toastMocks.showToast).toHaveBeenCalledWith('pages.rag.renameSourceFailed', 'error'),
    );
  });

  it('rename source with a git target without url uses an empty identity', async () => {
    treeCfg.renameTarget = { kind: 'git', currentLabel: 'x' };
    await toTree();
    await userEvent.click(screen.getByTestId('tree-rename'));
    await waitFor(() => expect(screen.getByText('pages.rag.renameSource')).toBeInTheDocument());
    await userEvent.click(screen.getByText('common.save'));
    await waitFor(() =>
      expect(svc.setRagSourceAlias).toHaveBeenCalledWith('git', '', 'x'),
    );
  });
});

describe('tree exclusion toggles', () => {
  const withDocs = async (docs: RagDocInfo[]) => {
    ragState.ragDocs = docs;
    svc.ragDocSearchPaged.mockResolvedValue({ items: docs, total: docs.length, page: 0, pageSize: 10 });
  };

  it('batch docs exclude: docs without originalPath are skipped from the path list', async () => {
    const docs = [
      makeDoc({ id: 'd1', originalPath: '/data/a.txt', excluded: true }),
      makeDoc({ id: 'd2' }), // no originalPath
    ];
    await withDocs(docs);
    treeCfg.toggleDocs = docs;
    await toTree();
    await userEvent.click(screen.getByTestId('tree-toggle-docs-excluded'));
    await waitFor(() => expect(svc.setRagExcludedPaths).toHaveBeenCalled());
    expect(svc.setRagExcludedPaths).toHaveBeenLastCalledWith([]);
  });

  it('batch docs exclude with no pathable docs toasts', async () => {
    const docs = [makeDoc({ id: 'd1' })];
    await withDocs(docs);
    treeCfg.toggleDocs = docs;
    await toTree();
    await userEvent.click(screen.getByTestId('tree-toggle-docs-excluded'));
    await waitFor(() =>
      expect(toastMocks.showToast).toHaveBeenCalledWith('pages.rag.excludeNoPath', 'error'),
    );
  });

  it('batch docs exclude is guarded against re-entry', async () => {
    const d = deferred<string[]>();
    svc.listRagExcludedPaths.mockImplementationOnce(() => d.promise as never);
    const docs = [makeDoc({ id: 'd1', originalPath: '/data/a.txt' })];
    await withDocs(docs);
    treeCfg.toggleDocs = docs;
    await toTree();
    fireEvent.click(screen.getByTestId('tree-toggle-docs-excluded'));
    fireEvent.click(screen.getByTestId('tree-toggle-docs-excluded'));
    await act(async () => {
      d.resolve([]);
      await Promise.resolve();
    });
    await waitFor(() => expect(svc.setRagExcludedPaths).toHaveBeenCalledTimes(1));
  });

  it('batch un-exclude re-adds per-file entries for covered siblings', async () => {
    const docs = [
      makeDoc({ id: 'd1', originalPath: '/data/a.txt', excluded: true }),
      makeDoc({ id: 'd2', originalPath: '/data/b.txt', excluded: true }),
    ];
    await withDocs(docs);
    svc.listRagExcludedPaths.mockResolvedValue(['/data']);
    treeCfg.toggleDocs = [docs[0]];
    await toTree();
    await userEvent.click(screen.getByTestId('tree-toggle-docs-excluded'));
    await waitFor(() => expect(svc.setRagExcludedPaths).toHaveBeenCalled());
    expect(svc.setRagExcludedPaths).toHaveBeenLastCalledWith(['/data/b.txt']);
  });

  it('batch docs exclude failure with a non-Error rejection toasts', async () => {
    const docs = [makeDoc({ id: 'd1', originalPath: '/data/a.txt' })];
    await withDocs(docs);
    treeCfg.toggleDocs = docs;
    await toTree();
    svc.listRagExcludedPaths.mockRejectedValueOnce('str-failure');
    await userEvent.click(screen.getByTestId('tree-toggle-docs-excluded'));
    await waitFor(() =>
      expect(toastMocks.showToast).toHaveBeenCalledWith('pages.rag.excludeToggleFailed', 'error'),
    );
  });

  it('dir exclude cancel removes entries under the dir but keeps unrelated ones', async () => {
    svc.listRagExcludedPaths.mockResolvedValue(['/data/a.txt', '/other/b.txt']);
    treeCfg.dirScope = [makeDoc({ id: 'd1', originalPath: '/data/a.txt', excluded: true })];
    await toTree();
    await userEvent.click(screen.getByTestId('tree-toggle-dir'));
    await waitFor(() => expect(svc.setRagExcludedPaths).toHaveBeenCalled());
    expect(svc.setRagExcludedPaths).toHaveBeenLastCalledWith(['/other/b.txt']);
  });

  it('dir exclude with a covering entry but a partially-excluded scope is a no-op', async () => {
    svc.listRagExcludedPaths.mockResolvedValue(['/data']);
    treeCfg.dirScope = [
      makeDoc({ id: 'd1', originalPath: '/data/a.txt', excluded: true }),
      makeDoc({ id: 'd2', originalPath: '/data/b.txt', excluded: false }),
    ];
    await toTree();
    await userEvent.click(screen.getByTestId('tree-toggle-dir'));
    await waitFor(() => expect(svc.setRagExcludedPaths).toHaveBeenCalled());
    expect(svc.setRagExcludedPaths).toHaveBeenLastCalledWith(['/data']);
  });

  it('dir exclude is guarded against re-entry', async () => {
    const d = deferred<string[]>();
    svc.listRagExcludedPaths.mockImplementationOnce(() => d.promise as never);
    await toTree();
    fireEvent.click(screen.getByTestId('tree-toggle-dir'));
    fireEvent.click(screen.getByTestId('tree-toggle-dir'));
    await act(async () => {
      d.resolve([]);
      await Promise.resolve();
    });
    await waitFor(() => expect(svc.setRagExcludedPaths).toHaveBeenCalledTimes(1));
  });

  it('dir exclude failure with a non-Error rejection toasts', async () => {
    await toTree();
    svc.listRagExcludedPaths.mockRejectedValueOnce('str-failure');
    await userEvent.click(screen.getByTestId('tree-toggle-dir'));
    await waitFor(() =>
      expect(toastMocks.showToast).toHaveBeenCalledWith('pages.rag.excludeToggleFailed', 'error'),
    );
  });

  it('source exclude is guarded while another exclusion toggle is in flight', async () => {
    const d = deferred<string[]>();
    svc.listRagExcludedPaths.mockImplementationOnce(() => d.promise as never);
    await toTree();
    fireEvent.click(screen.getByTestId('tree-toggle-dir'));
    fireEvent.click(screen.getByTestId('tree-toggle-source'));
    await act(async () => {
      d.resolve([]);
      await Promise.resolve();
    });
    // only the dir toggle went through; the source toggle returned early
    await waitFor(() => expect(svc.setRagExcludedPaths).toHaveBeenCalledTimes(1));
    expect(svc.getRagGitCloneDir).not.toHaveBeenCalled();
  });

  it('source exclude for git with a missing clone dir toasts', async () => {
    svc.getRagGitCloneDir.mockResolvedValueOnce('');
    await toTree();
    await userEvent.click(screen.getByTestId('tree-toggle-source'));
    await waitFor(() =>
      expect(toastMocks.showToast).toHaveBeenCalledWith('pages.rag.excludeNoPath', 'error'),
    );
  });

  it('source exclude for a folder target uses the root', async () => {
    treeCfg.sourceTarget = { kind: 'folder', root: '/data' };
    await toTree();
    await userEvent.click(screen.getByTestId('tree-toggle-source'));
    await waitFor(() => expect(svc.setRagExcludedPaths).toHaveBeenCalled());
    expect(svc.setRagExcludedPaths).toHaveBeenLastCalledWith(['/data']);
  });
});

// ───────────────────────── 列表分页 / 过滤 ─────────────────────────

describe('paged list races & filters', () => {
  it('a stale successful page response is discarded', async () => {
    const d1 = deferred<{ items: RagDocInfo[]; total: number; page: number; pageSize: number }>();
    svc.ragDocSearchPaged
      .mockImplementationOnce(() => d1.promise as never)
      .mockResolvedValueOnce({ items: [makeDoc({ id: 'd2', name: 'new.pdf' })], total: 1, page: 0, pageSize: 10 });
    renderPage();
    await waitFor(() => expect(svc.ragDocSearchPaged).toHaveBeenCalledTimes(1));
    fireEvent.change(screen.getByPlaceholderText('pages.rag.searchPlaceholder'), { target: { value: 'q' } });
    await waitFor(() => expect(svc.ragDocSearchPaged).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByText('new.pdf')).toBeInTheDocument());
    await act(async () => {
      d1.resolve({ items: [makeDoc({ id: 'd1', name: 'old.pdf' })], total: 1, page: 0, pageSize: 10 });
      await Promise.resolve();
    });
    expect(screen.queryByText('old.pdf')).not.toBeInTheDocument();
  });

  it('a stale failed page response is discarded', async () => {
    const d1 = deferred<unknown>();
    svc.ragDocSearchPaged
      .mockImplementationOnce(() => d1.promise as never)
      .mockResolvedValueOnce({ items: [makeDoc({ id: 'd2', name: 'new.pdf' })], total: 1, page: 0, pageSize: 10 });
    renderPage();
    await waitFor(() => expect(svc.ragDocSearchPaged).toHaveBeenCalledTimes(1));
    fireEvent.change(screen.getByPlaceholderText('pages.rag.searchPlaceholder'), { target: { value: 'q' } });
    await waitFor(() => expect(screen.getByText('new.pdf')).toBeInTheDocument());
    await act(async () => {
      d1.reject(new Error('late'));
      await Promise.resolve();
    });
    expect(screen.getByText('new.pdf')).toBeInTheDocument();
  });

  it('an out-of-range page is clamped back when the total shrinks', async () => {
    svc.ragDocSearchPaged.mockResolvedValue({
      items: [makeDoc()], total: 25, page: 1, pageSize: 10,
    });
    renderPage();
    await waitFor(() => expect(screen.getByTestId('pagination').getAttribute('data-page')).toBe('1'));
    fireEvent.click(screen.getByTestId('page-btn-2'));
    await waitFor(() => expect(screen.getByTestId('pagination').getAttribute('data-page')).toBe('2'));
    // new search shrinks the total → totalPages 1 → page clamps to 1 (pagination hidden)
    svc.ragDocSearchPaged.mockResolvedValue({ items: [makeDoc()], total: 5, page: 0, pageSize: 10 });
    fireEvent.change(screen.getByPlaceholderText('pages.rag.searchPlaceholder'), { target: { value: 'x' } });
    await waitFor(() => expect(screen.queryByTestId('pagination')).not.toBeInTheDocument());
    expect(screen.getByText('common.showing')).toBeInTheDocument();
  });

  it('tag filter feeds both the flat memo and the tree docs', async () => {
    const docs = [
      makeDoc({ id: 'd1', name: 'tagged.pdf', tags: ['t1'] }),
      makeDoc({ id: 'd2', name: 'plain.pdf', tags: [] }),
    ];
    svc.ragDocSearchPaged.mockResolvedValue({ items: docs, total: 2, page: 0, pageSize: 10 });
    ragState.ragDocs = docs;
    svc.ragTagSearchPaged.mockResolvedValue({
      items: [{ tag: 't1', fileCount: 1 }], total: 1, page: 0, pageSize: 50,
    });
    renderPage();
    await waitFor(() => expect(screen.getByText('tagged.pdf')).toBeInTheDocument());
    // open the tag filter dropdown and pick t1
    await userEvent.click(screen.getByText('pages.rag.tagSearchPlaceholder'));
    // the doc row already shows a 't1' chip — wait for the dropdown item (2nd match)
    await waitFor(() => expect(screen.getAllByText('t1').length).toBe(2));
    await userEvent.click(screen.getAllByText('t1').slice(-1)[0]!);
    // switch to the tree view — the filtered tree only keeps docs with the tag
    await userEvent.click(screen.getByTitle('pages.rag.viewTree'));
    await waitFor(() =>
      expect(screen.getByTestId('rag-doc-tree').getAttribute('data-docs')).toBe('1'),
    );
  });

  it('switching back to the flat view renders the flat list', async () => {
    await renderWithDocs([{}]);
    await userEvent.click(screen.getByTitle('pages.rag.viewTree'));
    expect(screen.getByTestId('rag-doc-tree')).toBeInTheDocument();
    await userEvent.click(screen.getByTitle('pages.rag.viewFlat'));
    await waitFor(() => expect(screen.getByText('pages.rag.columnName')).toBeInTheDocument());
  });
});

// ───────────────────────── 导入弹框：排除 / 合并 / Git ─────────────────────────

describe('upload dialog exclusion bookkeeping', () => {
  it('toggling a persisted exclusion removes it from the base; re-toggle goes through local', async () => {
    svc.listRagExcludedPaths.mockResolvedValue(['/data/f.txt']);
    ragState.pickFolder.mockResolvedValue(
      makeScan({
        groups: [{
          relPath: '',
          files: [
            scanFile({ path: '/data/f.txt', matchPath: '/data/f.txt', name: 'f.txt' }),
            scanFile({ path: '/data/g.txt', matchPath: '/data/g.txt', name: 'g.txt' }),
          ],
        }],
      }),
    );
    await openUpload();
    await userEvent.click(screen.getByTitle('pages.rag.dataSourceFolderHint'));
    await userEvent.click(screen.getByText('pages.rag.uploadSelectFolder'));
    await expandScan();
    await waitFor(() => expect(screen.getByText('f.txt')).toBeInTheDocument());
    // persisted exclusion → click removes from base
    const rowBtn = () => screen.getAllByTitle('pages.rag.excludeRemove').slice(-1)[0]!;
    await userEvent.click(rowBtn());
    await waitFor(() => expect(screen.getAllByTitle('pages.rag.excludeAdd').length).toBeGreaterThan(0));
    // click again → local add
    await userEvent.click(screen.getAllByTitle('pages.rag.excludeAdd').slice(-1)[0]!);
    await waitFor(() => expect(screen.getAllByTitle('pages.rag.excludeRemove').length).toBeGreaterThan(0));
    // click again → local remove
    await userEvent.click(rowBtn());
    await waitFor(() => expect(screen.getAllByTitle('pages.rag.excludeAdd').length).toBeGreaterThan(0));
    // confirm → the cancelled base entry is persisted as removed
    await userEvent.click(screen.getByText('pages.rag.uploadConfirm'));
    await waitFor(() => expect(svc.setRagExcludedPaths).toHaveBeenLastCalledWith([]));
  });

  it('group exclude: mixed base/local entries are all added, then all removed', async () => {
    svc.listRagExcludedPaths.mockResolvedValue(['/data/a.txt']);
    ragState.pickFolder.mockResolvedValue(
      makeScan({
        groups: [{
          relPath: '',
          files: [
            scanFile({ path: '/data/a.txt', matchPath: '/data/a.txt', name: 'a.txt' }),
            scanFile({ path: '/data/b.txt', matchPath: '/data/b.txt', name: 'b.txt' }),
          ],
        }],
      }),
    );
    await openUpload();
    await userEvent.click(screen.getByTitle('pages.rag.dataSourceFolderHint'));
    await userEvent.click(screen.getByText('pages.rag.uploadSelectFolder'));
    await expandScan();
    await waitFor(() => expect(screen.getByText('a.txt')).toBeInTheDocument());
    // exclude the whole group: a.txt already in base (skipped), b.txt added locally
    await userEvent.click(screen.getByTitle('pages.rag.excludeAddDir'));
    await waitFor(() => expect(screen.getByTitle('pages.rag.excludeRemoveDir')).toBeInTheDocument());
    // click again → the whole group is un-excluded (base + local cleaned)
    await userEvent.click(screen.getByTitle('pages.rag.excludeRemoveDir'));
    await waitFor(() => expect(screen.getByTitle('pages.rag.excludeAddDir')).toBeInTheDocument());
  });

  it('group exclude with no pathable files is a no-op', async () => {
    ragState.pickFolder.mockResolvedValue(
      makeScan({ groups: [{ relPath: '', files: [scanFile({ path: '', name: 'x.txt' })] }] }),
    );
    await openUpload();
    await userEvent.click(screen.getByTitle('pages.rag.dataSourceFolderHint'));
    await userEvent.click(screen.getByText('pages.rag.uploadSelectFolder'));
    await userEvent.click(screen.getAllByTitle('pages.rag.viewFlat').slice(-1)[0]!);
    const btn = await screen.findByTitle('pages.rag.excludeAddDir');
    const before = svc.setRagExcludedPaths.mock.calls.length;
    await userEvent.click(btn);
    expect(svc.setRagExcludedPaths.mock.calls.length).toBe(before);
  });

  it('a failed registry snapshot load starts from an empty base', async () => {
    renderPage();
    await waitFor(() => expect(svc.listRagExcludedPaths).toHaveBeenCalled());
    svc.listRagExcludedPaths.mockRejectedValueOnce(new Error('db down'));
    await userEvent.click(screen.getByText('pages.rag.upload'));
    await waitFor(() => expect(screen.getByText('pages.rag.uploadDialogTitle')).toBeInTheDocument());
    // dialog rendered from an empty base — no crash
    expect(screen.getByText('pages.rag.uploadHint')).toBeInTheDocument();
  });

  it('merging file picks: duplicates are skipped and excluded files stay unselected', async () => {
    svc.listRagExcludedPaths.mockResolvedValue(['/src/file1.txt']);
    ragState.pickFiles
      .mockResolvedValueOnce([
        { path: '/src/file1.txt', name: 'file1.txt', size: 10 },
        { path: '/src/file2.txt', name: 'file2.txt', size: 10 },
      ])
      .mockResolvedValueOnce([{ path: '/src/file1.txt', name: 'file1.txt', size: 10 }])
      .mockResolvedValueOnce([{ path: '/src/file3.txt', name: 'file3.txt', size: 10 }]);
    await openUpload();
    // 1st pick: file1 excluded (base) → unselected; file2 selected
    await userEvent.click(screen.getByText('pages.rag.uploadSelect'));
    await expandScan();
    await waitFor(() => expect(screen.getByText('file2.txt')).toBeInTheDocument());
    // 2nd pick: full duplicate → nothing changes
    await userEvent.click(screen.getByText('pages.rag.uploadSelect'));
    await waitFor(() => expect(ragState.pickFiles).toHaveBeenCalledTimes(2));
    // 3rd pick: new file merges into the root group
    await userEvent.click(screen.getByText('pages.rag.uploadSelect'));
    await expandScan();
    await waitFor(() => expect(screen.getByText('file3.txt')).toBeInTheDocument());
    // excluded file1 never re-enters the selection across merges
    const confirmBtn = screen.getByText('pages.rag.uploadConfirm').closest('button')!;
    expect(confirmBtn.textContent).toContain('2');
  });
});

describe('upload dialog git form gaps', () => {
  it('pressing Enter with an empty URL shows the required error', async () => {
    await toGit();
    const url = screen.getByPlaceholderText('pages.rag.gitRepoUrl');
    fireEvent.keyDown(url, { key: 'Enter' });
    expect(screen.getByText('pages.rag.gitUrlRequired')).toBeInTheDocument();
  });

  it('a successful clone without branch/username omits them from the meta', async () => {
    await toGit();
    await userEvent.type(screen.getByPlaceholderText('pages.rag.gitRepoUrl'), 'https://x/y.git');
    await userEvent.click(screen.getByText('pages.rag.gitFetchAndScan'));
    await waitFor(() => expect(screen.getByText('https://x/y.git')).toBeInTheDocument());
    expect(screen.queryByText(/ @ /)).not.toBeInTheDocument();
    expect(svc.pickRagGitRepo).toHaveBeenCalledWith('https://x/y.git', undefined, undefined, undefined, 1);
  });

  it('an SSH URL shows the SSH hint; scanning disables the fetch button', async () => {
    const d = deferred<ReturnType<typeof makeScan>>();
    svc.pickRagGitRepo.mockImplementationOnce(() => d.promise as never);
    await toGit();
    const url = screen.getByPlaceholderText('pages.rag.gitRepoUrl');
    await userEvent.type(url, 'git@host:path');
    expect(screen.getByText('pages.rag.gitSshHint')).toBeInTheDocument();
    const fetchBtn = screen.getByText('pages.rag.gitFetchAndScan').closest('button')!;
    await userEvent.click(fetchBtn);
    expect(screen.getAllByText('pages.rag.gitCloning').length).toBeGreaterThan(0);
    expect(fetchBtn).toBeDisabled();
    await act(async () => {
      d.resolve(makeScan({ root: '/clone' }));
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.getByText('/clone')).toBeInTheDocument());
  });
});
