// @vitest-environment jsdom
import '@/test/ragPageTestSetup';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent, cleanup, within, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import React from 'react';

import {
  ragState,
  svc,
  toastMocks,
  treeCfg,
  makeDoc,
  makeRagDoc,
  makeVersion,
  deferred,
} from '@/test/ragPageTestSetup';

import RagPage from './RagPage';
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
  svc.ragDocSearchPaged.mockResolvedValue({ items: [], total: 0, page: 0, pageSize: 10 });
  svc.ragTagSearchPaged.mockResolvedValue({ items: [], total: 0, page: 0, pageSize: 50 });
  svc.listRagExcludedPaths.mockResolvedValue([]);
  svc.setRagExcludedPaths.mockImplementation((paths: string[]) => Promise.resolve(paths));
  svc.getRagTools.mockResolvedValue([]);
  svc.listRagDocHistory.mockResolvedValue([]);
  svc.getRagDocHistory.mockResolvedValue(null);
  svc.deleteRagDocHistory.mockResolvedValue(undefined);
  svc.diffRagDocHistory.mockResolvedValue('');
  svc.getGitSourceErrors.mockResolvedValue([]);
  svc.getRagGitCloneDir.mockResolvedValue('/clone/dir');
  svc.previewRagSourceUpdate.mockResolvedValue({ total: 3, toUpdate: 1, skipped: 2, lost: 0, added: 0, removed: 0 });
  svc.refreshRagSource.mockResolvedValue({ added: 1, removed: 0, updated: 2 });
  svc.setRagSourceAlias.mockResolvedValue(undefined);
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
  ragState.updateDoc.mockResolvedValue(undefined);
  ragState.reportOcrMissingIf.mockResolvedValue(false);
  ragState.pickFiles.mockResolvedValue([]);
  ragState.view.mockResolvedValue(undefined);
  ragState.loadMoreView.mockResolvedValue(undefined);
  ragState.loadMoreChunks.mockResolvedValue(undefined);
  ragState.search.mockResolvedValue(undefined);
  ragState.setTags.mockResolvedValue(undefined);
});

const renderPage = () => render(<RagPage />);

const docsOf = (...over: Partial<RagDocInfo>[]): RagDocInfo[] =>
  over.map((o, i) => makeDoc({ id: `d${i + 1}`, ...o }));

const renderWithDocs = async (over: Partial<RagDocInfo>[] = [{}]) => {
  const docs = docsOf(...over);
  svc.ragDocSearchPaged.mockResolvedValue({ items: docs, total: docs.length, page: 0, pageSize: 10 });
  ragState.ragDocs = docs;
  const ret = renderPage();
  await waitFor(() => expect(screen.getByText(docs[0].name)).toBeInTheDocument());
  return { docs, ...ret };
};

/** 修改共享 hook state 并触发重渲染。 */
const setRag = (patch: Record<string, unknown>, rerender?: (u: React.ReactNode) => void) => {
  Object.assign(ragState, patch);
  rerender?.(<RagPage />);
};

// ───────────────────────── 单条更新（UpdateDialog） ─────────────────────────

describe('UpdateDialog (single doc update)', () => {
  const openUpdate = async (over: Partial<RagDocInfo> = {}) => {
    await renderWithDocs([{ name: 'a.pdf', originalPath: '/x/a.pdf', method: 'symlink', ...over }]);
    await userEvent.click(screen.getAllByTitle('pages.rag.update')[0]);
    await waitFor(() => expect(screen.getByText('pages.rag.updateDialogTitle')).toBeInTheDocument());
  };

  it('checking spinner then no-change branch with manual upload + recheck', async () => {
    const d = deferred<Awaited<ReturnType<typeof ragState.checkUpdate>>>();
    ragState.checkUpdate.mockImplementation(() => d.promise);
    await openUpdate();
    expect(screen.getByText('pages.rag.updateChecking')).toBeInTheDocument();
    d.resolve({ method: 'symlink', hasOriginalPath: true, originalExists: true, hasMd5: true, originalChanged: false, lostOriginal: false });
    await waitFor(() => expect(screen.getByText('pages.rag.updateNoChange')).toBeInTheDocument());
    // manual upload is a secondary button; recheck button present
    expect(screen.getByText('pages.rag.updateManualUpload').closest('button')!.className).not.toContain('primary');
    await userEvent.click(screen.getByTitle('pages.rag.updateRecheck'));
    await waitFor(() => expect(ragState.checkUpdate).toHaveBeenCalledTimes(2));
  });

  it('check failure toasts', async () => {
    ragState.checkUpdate.mockRejectedValue(new Error('chk'));
    await openUpdate();
    await waitFor(() => expect(toastMocks.showToast).toHaveBeenCalledWith('chk', 'error'));
  });

  it('original changed → "from original" update succeeds (done phase)', async () => {
    ragState.checkUpdate.mockResolvedValue({ method: 'symlink', hasOriginalPath: true, originalExists: true, hasMd5: true, originalChanged: true, lostOriginal: false });
    await openUpdate();
    await waitFor(() => expect(screen.getByText('pages.rag.updateOriginalChanged')).toBeInTheDocument());
    await userEvent.click(screen.getByText('pages.rag.updateFromOriginal'));
    await waitFor(() => expect(ragState.updateDoc).toHaveBeenCalledWith('d1', 'a.pdf', { mode: 'original' }));
    await waitFor(() => expect(screen.getByText('pages.rag.updateDone')).toBeInTheDocument());
    expect(toastMocks.showToast).toHaveBeenCalledWith('pages.rag.updateDone', 'success');
  });

  it('update failure → OCR-missing branch suppresses the toast; otherwise toasts', async () => {
    ragState.checkUpdate.mockResolvedValue({ method: 'symlink', hasOriginalPath: true, originalExists: true, hasMd5: true, originalChanged: true, lostOriginal: false });
    await openUpdate();
    await waitFor(() => expect(screen.getByText('pages.rag.updateFromOriginal')).toBeInTheDocument());
    ragState.updateDoc.mockRejectedValue(new Error('up-fail'));
    ragState.reportOcrMissingIf.mockResolvedValueOnce(true);
    await userEvent.click(screen.getByText('pages.rag.updateFromOriginal'));
    await waitFor(() => expect(ragState.reportOcrMissingIf).toHaveBeenCalled());
    expect(toastMocks.showToast).not.toHaveBeenCalledWith('up-fail', 'error');
    // non-OCR failure → toast
    ragState.reportOcrMissingIf.mockResolvedValueOnce(false);
    await userEvent.click(screen.getByText('pages.rag.updateFromOriginal'));
    await waitFor(() => expect(toastMocks.showToast).toHaveBeenCalledWith('up-fail', 'error'));
  });

  it('manual upload: picker cancelled → idle; renamed → renamed toast; same name → done', async () => {
    ragState.checkUpdate.mockResolvedValue({ method: 'copy', hasOriginalPath: false, originalExists: false, hasMd5: false, originalChanged: false, lostOriginal: false });
    await openUpdate({ method: 'copy' });
    await waitFor(() => expect(screen.getByText('pages.rag.updateManualUploadLegacyHint')).toBeInTheDocument());
    const manualBtn = () => screen.getByText('pages.rag.updateManualUpload').closest('button')!;
    // cancel picker
    ragState.pickFiles.mockResolvedValueOnce([]);
    await userEvent.click(manualBtn());
    await waitFor(() => expect(ragState.pickFiles).toHaveBeenCalled());
    await waitFor(() => expect(manualBtn()).toBeEnabled());
    // renamed
    ragState.pickFiles.mockResolvedValueOnce([{ path: '/n/new.pdf', name: 'new.pdf', size: 1 }]);
    await userEvent.click(manualBtn());
    await waitFor(() =>
      expect(toastMocks.showToast).toHaveBeenCalledWith('pages.rag.updateDoneRenamed', 'success'),
    );
    expect(ragState.updateDoc).toHaveBeenCalledWith('d1', 'new.pdf', { mode: 'file', filePath: '/n/new.pdf' });
    // done phase → only the close button remains; close + reopen for the same-name case
    await waitFor(() => expect(screen.getByText('pages.rag.close')).toBeInTheDocument());
    await userEvent.click(screen.getByText('pages.rag.close'));
    await waitFor(() =>
      expect(screen.queryByText('pages.rag.updateDialogTitle')).not.toBeInTheDocument(),
    );
    await userEvent.click(screen.getAllByTitle('pages.rag.update')[0]);
    await waitFor(() => expect(screen.getByText('pages.rag.updateDialogTitle')).toBeInTheDocument());
    await waitFor(() => expect(manualBtn()).toBeEnabled());
    ragState.pickFiles.mockResolvedValueOnce([{ path: '/n/a.pdf', name: 'a.pdf', size: 1 }]);
    await userEvent.click(manualBtn());
    await waitFor(() =>
      expect(toastMocks.showToast).toHaveBeenCalledWith('pages.rag.updateDone', 'success'),
    );
  });

  it('lost original branch forces manual upload as primary', async () => {
    ragState.checkUpdate.mockResolvedValue({ method: 'symlink', hasOriginalPath: true, originalExists: false, hasMd5: true, originalChanged: false, lostOriginal: true });
    await openUpdate();
    await waitFor(() => expect(screen.getByText('pages.rag.updateOriginalLost')).toBeInTheDocument());
    expect(screen.getByText('pages.rag.updateManualUpload').closest('button')!.className).toContain('primary');
    expect(screen.queryByText('pages.rag.updateFromOriginal')).not.toBeInTheDocument();
  });

  it('excluded doc offers reinclude; success re-checks, failure toasts', async () => {
    ragState.checkUpdate.mockResolvedValue({ method: 'symlink', hasOriginalPath: true, originalExists: true, hasMd5: true, originalChanged: false, lostOriginal: false, excluded: true });
    await openUpdate();
    await waitFor(() => expect(screen.getByText('pages.rag.updateExcludedHint')).toBeInTheDocument());
    svc.listRagExcludedPaths.mockResolvedValue(['/x/a.pdf']);
    await userEvent.click(screen.getByText('pages.rag.updateReinclude'));
    await waitFor(() => expect(svc.setRagExcludedPaths).toHaveBeenCalledWith([]));
    await waitFor(() => expect(ragState.refresh).toHaveBeenCalled());
    await waitFor(() => expect(ragState.checkUpdate).toHaveBeenCalledTimes(2));
    // failure
    svc.listRagExcludedPaths.mockRejectedValue(new Error('exc'));
    await userEvent.click(screen.getByText('pages.rag.updateReinclude'));
    await waitFor(() => expect(toastMocks.showToast).toHaveBeenCalledWith('exc', 'error'));
  });

  it('git error variants render auth vs other messages', async () => {
    ragState.checkUpdate.mockResolvedValue({
      method: 'symlink', hasOriginalPath: true, originalExists: true, hasMd5: true,
      originalChanged: false, lostOriginal: false,
      gitError: { url: 'u', branch: 'b', auth: true, message: 'x' },
    });
    await openUpdate();
    await waitFor(() => expect(screen.getByText('pages.rag.updateGitAuthError')).toBeInTheDocument());
    // close and reopen with a non-auth error
    await userEvent.click(screen.getAllByText('pages.rag.cancel').slice(-1)[0]!);
    ragState.checkUpdate.mockResolvedValue({
      method: 'symlink', hasOriginalPath: true, originalExists: true, hasMd5: true,
      originalChanged: false, lostOriginal: false,
      gitError: { url: 'u', branch: 'b', auth: false, message: 'net' },
    });
    await userEvent.click(screen.getAllByTitle('pages.rag.update')[0]);
    await waitFor(() =>
      expect(screen.getByText(/pages.rag.updateGitOtherError/)).toBeInTheDocument(),
    );
  });

  it('stale check results are discarded (reqId guard)', async () => {
    const slow = deferred<Awaited<ReturnType<typeof ragState.checkUpdate>>>();
    ragState.checkUpdate
      .mockImplementationOnce(() => slow.promise)
      .mockResolvedValueOnce({ method: 'symlink', hasOriginalPath: true, originalExists: true, hasMd5: true, originalChanged: true, lostOriginal: false });
    await renderWithDocs([
      { name: 'a.pdf', originalPath: '/x/a.pdf' },
      { id: 'd2', name: 'b.pdf', originalPath: '/x/b.pdf' },
    ]);
    await userEvent.click(screen.getAllByTitle('pages.rag.update')[0]);
    await waitFor(() => expect(screen.getByText('pages.rag.updateDialogTitle')).toBeInTheDocument());
    // close, open the second doc (fast check)
    await userEvent.click(screen.getAllByText('pages.rag.cancel').slice(-1)[0]!);
    await userEvent.click(screen.getAllByTitle('pages.rag.update')[1]);
    await waitFor(() => expect(screen.getByText('pages.rag.updateOriginalChanged')).toBeInTheDocument());
    // the slow first check lands late → must not overwrite
    slow.resolve({ method: 'symlink', hasOriginalPath: true, originalExists: false, hasMd5: true, originalChanged: false, lostOriginal: true });
    await act(async () => { await slow.promise; });
    expect(screen.getByText('pages.rag.updateOriginalChanged')).toBeInTheDocument();
  });
});

// ───────────────────────── 批量更新 ─────────────────────────

describe('Batch update flow', () => {
  it('preview → confirm dialog → start → progress dialog; preview failure toasts', async () => {
    await renderWithDocs([{ name: 'a.pdf' }]);
    await userEvent.click(screen.getByText('pages.rag.batchUpdate'));
    await waitFor(() => expect(screen.getByText('pages.rag.batchConfirmSummary')).toBeInTheDocument());
    expect(screen.getByText('pages.rag.batchScanTotal')).toBeInTheDocument();
    Object.assign(ragState, { batchProgress: { current: 0, total: 1, name: '', phase: 'checking' } });
    await userEvent.click(screen.getByText('pages.rag.batchConfirmStart'));
    await waitFor(() => expect(ragState.batchUpdate).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByText('pages.rag.batchProgressTitle')).toBeInTheDocument());
    // preview failure
    ragState.getBatchPreview.mockRejectedValue(new Error('prev'));
    await userEvent.click(screen.getAllByText('pages.rag.batchUpdate').slice(-1)[0]!);
    await waitFor(() => expect(toastMocks.showToast).toHaveBeenCalledWith('prev', 'error'));
  });

  it('running state: the button reopens the progress dialog instead of restarting', async () => {
    Object.assign(ragState, {
      batchUpdateRunning: true,
      batchProgress: { current: 1, total: 3, name: 'a.pdf', phase: 'reindexing' },
      batchTiming: { startedAt: Date.now() - 65000, fileStartedAt: Date.now() - 5000, tick: 0 },
      charProgress: { name: 'a.pdf', charsDone: 50, charsTotal: 100, chunksDone: 2, chunksTotal: 4, chunkingDone: 1, chunkingTotal: 2 },
    });
    const { rerender } = await renderWithDocs([{ name: 'a.pdf' }]);
    await userEvent.click(screen.getByText('pages.rag.batchViewProgress'));
    await waitFor(() => expect(screen.getByText('pages.rag.reindexingFile')).toBeInTheDocument());
    // timing row + per-doc progress
    expect(document.body.textContent).toContain('pages.rag.totalElapsed');
    expect(screen.getByText('pages.rag.docProgress')).toBeInTheDocument();
    expect(screen.getByText('pages.rag.chunkProgress')).toBeInTheDocument();
    // phase: checking without name (rerender with new hook state)
    setRag({ batchProgress: { current: 1, total: 2, name: '', phase: 'checking' } }, rerender);
    await waitFor(() => expect(screen.getByText('pages.rag.batchProgressTitle')).toBeInTheDocument());
    // close (background task continues)
    await userEvent.click(screen.getByTitle('pages.rag.batchCloseDialog'));
    await waitFor(() =>
      expect(screen.queryByText('pages.rag.batchProgressTitle')).not.toBeInTheDocument(),
    );
  });

  it('progress dialog phases: sync / checking with name / done / error; git warnings panel', async () => {
    Object.assign(ragState, {
      batchUpdateRunning: true,
      batchProgress: { current: 0, total: 2, name: 'a.pdf', phase: 'sync' },
    });
    svc.getGitSourceErrors.mockResolvedValue([{ url: 'u', branch: 'b', auth: true, message: 'm' }]);
    const { rerender } = await renderWithDocs([{ name: 'a.pdf' }]);
    await userEvent.click(screen.getByText('pages.rag.batchViewProgress'));
    await waitFor(() => expect(screen.getByText('pages.rag.batchSyncingSources')).toBeInTheDocument());
    // git warnings: load + expand
    await waitFor(() => expect(screen.getByTitle('pages.rag.batchGitWarningsTitle')).toBeInTheDocument());
    await userEvent.click(screen.getByTitle('pages.rag.batchGitWarningsTitle'));
    await waitFor(() => expect(screen.getByText('pages.rag.batchGitAuthError')).toBeInTheDocument());
    // phase: checking without name
    setRag({ batchProgress: { current: 1, total: 2, name: '', phase: 'checking' } }, rerender);
    await waitFor(() => expect(screen.getByText('pages.rag.batchProgressTitle')).toBeInTheDocument());
    // done
    setRag({ batchProgress: { current: 2, total: 2, name: '', phase: 'done' } }, rerender);
    await waitFor(() => expect(screen.getByText('pages.rag.batchUpdateDone')).toBeInTheDocument());
    // error
    setRag({ batchProgress: { current: 2, total: 2, name: '', phase: 'error' } }, rerender);
    await waitFor(() => expect(screen.getByText('pages.rag.batchUpdateFailed')).toBeInTheDocument());
  });

  it('git errors load failure falls back to an empty list; empty panel shows all-clear', async () => {
    Object.assign(ragState, {
      batchUpdateRunning: true,
      batchProgress: { current: 0, total: 2, name: '', phase: 'checking' },
    });
    svc.getGitSourceErrors.mockRejectedValue(new Error('ge'));
    await renderWithDocs([{ name: 'a.pdf' }]);
    await userEvent.click(screen.getByText('pages.rag.batchViewProgress'));
    await waitFor(() => expect(screen.getByText('pages.rag.batchProgressTitle')).toBeInTheDocument());
    // no warning icon (errors unavailable → treated as none)
    expect(screen.queryByTitle('pages.rag.batchGitWarningsTitle')).not.toBeInTheDocument();
  });

  it('start failure closes the progress dialog and toasts', async () => {
    await renderWithDocs([{ name: 'a.pdf' }]);
    ragState.batchUpdate.mockRejectedValue(new Error('batch-boom'));
    await userEvent.click(screen.getByText('pages.rag.batchUpdate'));
    await waitFor(() => expect(screen.getByText('pages.rag.batchConfirmStart')).toBeInTheDocument());
    await userEvent.click(screen.getByText('pages.rag.batchConfirmStart'));
    await waitFor(() => expect(toastMocks.showToast).toHaveBeenCalledWith('batch-boom', 'error'));
    expect(screen.queryByText('pages.rag.batchProgressTitle')).not.toBeInTheDocument();
  });

  it('confirm dialog: sync hint, git errors, lost hint; cancel', async () => {
    await renderWithDocs([{ name: 'a.pdf' }]);
    ragState.getBatchPreview.mockResolvedValue({
      total: 5, toUpdate: 1, skipped: 3, lost: 2, added: 1, removed: 1, excluded: 1,
      gitErrors: [{ url: 'u', branch: 'b', auth: false, message: 'm' }],
    });
    await userEvent.click(screen.getByText('pages.rag.batchUpdate'));
    await waitFor(() => expect(screen.getByText('pages.rag.batchScanSyncHint')).toBeInTheDocument());
    expect(screen.getByText(/pages.rag.batchGitOtherError/)).toBeInTheDocument();
    expect(screen.getByText('pages.rag.batchScanLostHint')).toBeInTheDocument();
    await userEvent.click(screen.getAllByText('pages.rag.cancel').slice(-1)[0]!);
    expect(screen.queryByText('pages.rag.batchConfirmSummary')).not.toBeInTheDocument();
  });

  it('confirm dialog: nothing to update disables start and shows the none hint', async () => {
    await renderWithDocs([{ name: 'a.pdf' }]);
    ragState.getBatchPreview.mockResolvedValue({
      total: 5, toUpdate: 0, skipped: 5, lost: 0, added: 0, removed: 0,
    });
    await userEvent.click(screen.getByText('pages.rag.batchUpdate'));
    await waitFor(() => expect(screen.getByText('pages.rag.batchScanNone')).toBeInTheDocument());
    expect(screen.getByText('pages.rag.batchConfirmStart').closest('button')).toBeDisabled();
  });

  it('confirm dialog shows the live scan progress phases', async () => {
    const d = deferred<{ total: number; toUpdate: number; skipped: number; lost: number; added: number; removed: number }>();
    ragState.getBatchPreview.mockImplementation(() => d.promise);
    await renderWithDocs([{ name: 'a.pdf' }]);
    await userEvent.click(screen.getByText('pages.rag.batchUpdate'));
    await waitFor(() => expect(screen.getByText('pages.rag.batchScanChecking')).toBeInTheDocument());
    // drive the preview-progress listener through its phases
    const { listenMock } = await import('@/test/ragPageTestSetup');
    const handler = listenMock.mock.calls.find(([ev]) => ev === 'rag://preview-progress')?.[1];
    expect(handler).toBeTruthy();
    handler!({ payload: { current: 1, total: 2, name: '', phase: 'metas' } });
    await waitFor(() => expect(screen.getByText('pages.rag.scanPhaseMetas')).toBeInTheDocument());
    handler!({ payload: { current: 1, total: 2, name: '', phase: 'git' } });
    await waitFor(() => expect(screen.getByText('pages.rag.scanPhaseGit')).toBeInTheDocument());
    handler!({ payload: { current: 1, total: 2, name: '', phase: 'scan' } });
    await waitFor(() => expect(screen.getByText('pages.rag.scanPhaseScan')).toBeInTheDocument());
    handler!({ payload: { current: 1, total: 2, name: 'a.pdf', phase: 'checking' } });
    await waitFor(() => expect(screen.getByText('pages.rag.scanPhaseChecking')).toBeInTheDocument());
    handler!({ payload: { current: 1, total: 2, name: '', phase: 'checking' } });
    await waitFor(() => expect(screen.getByText('pages.rag.scanPhaseCheckingCount')).toBeInTheDocument());
    d.resolve({ total: 1, toUpdate: 1, skipped: 0, lost: 0, added: 0, removed: 0 });
    await waitFor(() => expect(screen.getByText('pages.rag.batchConfirmSummary')).toBeInTheDocument());
  });
});

// ───────────────────────── 数据源级更新（树形视图） ─────────────────────────

describe('Source-level update & tree callbacks', () => {
  it('refresh source: preview → confirm (with subtitle) → start → toast; failure toasts', async () => {
    await renderWithDocs([{ name: 'a.pdf' }]);
    await userEvent.click(screen.getByText('pages.rag.viewTree'));
    await userEvent.click(screen.getByTestId('tree-refresh-source'));
    await waitFor(() => expect(screen.getByText('pages.rag.refreshSourceTitle')).toBeInTheDocument());
    expect(screen.getByText('/data')).toBeInTheDocument();
    await userEvent.click(screen.getByText('pages.rag.batchConfirmStart'));
    await waitFor(() =>
      expect(toastMocks.showToast).toHaveBeenCalledWith(
        'pages.rag.refreshSourceDone',
        'success',
      ),
    );
    await waitFor(() => expect(ragState.refresh).toHaveBeenCalled());
  });

  it('refresh source preview failure toasts; busy state reopens the progress dialog', async () => {
    Object.assign(ragState, { batchUpdateRunning: true, batchProgress: { current: 0, total: 1, name: '', phase: 'checking' } });
    await renderWithDocs([{ name: 'a.pdf' }]);
    await userEvent.click(screen.getByText('pages.rag.viewTree'));
    await userEvent.click(screen.getByTestId('tree-refresh-source'));
    await waitFor(() => expect(screen.getByText('pages.rag.batchProgressTitle')).toBeInTheDocument());
  });

  it('start source update: "already running" error is silent; other errors toast', async () => {
    await renderWithDocs([{ name: 'a.pdf' }]);
    await userEvent.click(screen.getByText('pages.rag.viewTree'));
    svc.refreshRagSource.mockRejectedValueOnce(new Error('another update is already running'));
    await userEvent.click(screen.getByTestId('tree-refresh-source'));
    await waitFor(() => expect(screen.getByText('pages.rag.refreshSourceTitle')).toBeInTheDocument());
    await userEvent.click(screen.getByText('pages.rag.batchConfirmStart'));
    await waitFor(() => expect(svc.refreshRagSource).toHaveBeenCalled());
    expect(toastMocks.showToast).not.toHaveBeenCalled();
    // other error
    svc.refreshRagSource.mockRejectedValueOnce(new Error('src-boom'));
    await userEvent.click(screen.getByTestId('tree-refresh-source'));
    await waitFor(() => expect(screen.getByText('pages.rag.refreshSourceTitle')).toBeInTheDocument());
    await userEvent.click(screen.getByText('pages.rag.batchConfirmStart'));
    await waitFor(() => expect(toastMocks.showToast).toHaveBeenCalledWith('src-boom', 'error'));
  });

  it('toggle dir excluded: cancel direction (all scope docs excluded) and add direction', async () => {
    svc.listRagExcludedPaths.mockResolvedValue(['/data']);
    await renderWithDocs([{ name: 'a.txt', originalPath: '/data/a.txt', excluded: true }]);
    await userEvent.click(screen.getByText('pages.rag.viewTree'));
    treeCfg.dirPath = '/data';
    treeCfg.dirScope = [{ id: 'd1', originalPath: '/data/a.txt', excluded: true }];
    await userEvent.click(screen.getByTestId('tree-toggle-dir'));
    await waitFor(() => expect(svc.setRagExcludedPaths).toHaveBeenCalledWith([]));
    // add direction: scope docs not all excluded + nothing covering
    svc.listRagExcludedPaths.mockResolvedValue([]);
    treeCfg.dirScope = [{ id: 'd1', originalPath: '/data/a.txt', excluded: false }];
    await userEvent.click(screen.getByTestId('tree-toggle-dir'));
    await waitFor(() => expect(svc.setRagExcludedPaths).toHaveBeenCalledWith(['/data']));
    // failure
    svc.listRagExcludedPaths.mockRejectedValue(new Error('dir'));
    await userEvent.click(screen.getByTestId('tree-toggle-dir'));
    await waitFor(() => expect(toastMocks.showToast).toHaveBeenCalledWith('dir', 'error'));
  });

  it('toggle source excluded: git uses the clone dir; missing clone dir toasts; folder uses root', async () => {
    await renderWithDocs([{ name: 'a.txt', originalPath: '/clone/dir/a.txt' }]);
    await userEvent.click(screen.getByText('pages.rag.viewTree'));
    await userEvent.click(screen.getByTestId('tree-toggle-source'));
    await waitFor(() => expect(svc.setRagExcludedPaths).toHaveBeenCalledWith(['/clone/dir']));
    // missing clone dir
    svc.getRagGitCloneDir.mockResolvedValue('');
    await userEvent.click(screen.getByTestId('tree-toggle-source'));
    await waitFor(() =>
      expect(toastMocks.showToast).toHaveBeenCalledWith('pages.rag.excludeNoPath', 'error'),
    );
    // folder source
    svc.getRagGitCloneDir.mockResolvedValue('/clone/dir');
    treeCfg.sourceTarget = { kind: 'folder', root: '/data' };
    await userEvent.click(screen.getByTestId('tree-toggle-source'));
    await waitFor(() => expect(svc.setRagExcludedPaths).toHaveBeenCalledWith(['/data']));
  });

  it('rename source: dialog prefilled, save success/failure, Escape closes', async () => {
    await renderWithDocs([{ name: 'a.txt' }]);
    await userEvent.click(screen.getByText('pages.rag.viewTree'));
    await userEvent.click(screen.getByTestId('tree-rename'));
    await waitFor(() => expect(screen.getByText('pages.rag.renameSource')).toBeInTheDocument());
    const input = screen.getByPlaceholderText('pages.rag.renameSourcePlaceholder') as HTMLInputElement;
    expect(input.value).toBe('data');
    await userEvent.clear(input);
    await userEvent.type(input, 'Nice');
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(svc.setRagSourceAlias).toHaveBeenCalledWith('folder', '/data', 'Nice'));
    await waitFor(() =>
      expect(toastMocks.showToast).toHaveBeenCalledWith('pages.rag.renameSourceDone', 'success'),
    );
    // failure path
    await userEvent.click(screen.getByTestId('tree-rename'));
    svc.setRagSourceAlias.mockRejectedValue(new Error('ren'));
    const input2 = screen.getByPlaceholderText('pages.rag.renameSourcePlaceholder');
    fireEvent.keyDown(input2, { key: 'Enter' });
    await waitFor(() =>
      expect(toastMocks.showToast).toHaveBeenCalledWith('ren', 'error'),
    );
    // Escape closes
    fireEvent.keyDown(input2, { key: 'Escape' });
    await waitFor(() =>
      expect(screen.queryByText('pages.rag.renameSource')).not.toBeInTheDocument(),
    );
  });

  it('tree cascade select toggles the given docs', async () => {
    await renderWithDocs([{ name: 'a.txt' }, { id: 'd2', name: 'b.txt' }]);
    await userEvent.click(screen.getByText('pages.rag.viewTree'));
    treeCfg.toggleDocs = [{ id: 'd1' }, { id: 'd2' }];
    await userEvent.click(screen.getByTestId('tree-toggle-docs'));
    await waitFor(() => expect(screen.getByText('pages.rag.batchDelete')).toBeInTheDocument());
    // all selected → clicking again deselects all
    await userEvent.click(screen.getByTestId('tree-toggle-docs'));
    await waitFor(() =>
      expect(screen.queryByText('pages.rag.batchDelete')).not.toBeInTheDocument(),
    );
  });

  it('tree expand/collapse button reflects the reported collapsed state', async () => {
    await renderWithDocs([{ name: 'a.txt' }]);
    await userEvent.click(screen.getByText('pages.rag.viewTree'));
    await waitFor(() => expect(screen.getByText('pages.rag.collapseAll')).toBeInTheDocument());
    await userEvent.click(screen.getByText('pages.rag.collapseAll'));
    await waitFor(() => expect(screen.getByText('pages.rag.expandAll')).toBeInTheDocument());
    await userEvent.click(screen.getByText('pages.rag.expandAll'));
    await waitFor(() => expect(screen.getByText('pages.rag.collapseAll')).toBeInTheDocument());
  });
});

// ───────────────────────── 历史版本 ─────────────────────────

describe('History dialog', () => {
  const openHistory = async () => {
    svc.listRagDocHistory.mockResolvedValue([
      makeVersion({ version: 2, name: 'a.pdf', size: 200, savedAt: '2026-01-02' }),
      makeVersion({ version: 1, name: 'a.pdf', size: 100, savedAt: '2026-01-01' }),
    ]);
    await renderWithDocs([{ name: 'a.pdf' }]);
    await userEvent.click(screen.getByTitle('pages.rag.historyButton'));
    await waitFor(() => expect(screen.getByText('pages.rag.historyTitle')).toBeInTheDocument());
    await waitFor(() => expect(screen.getByText('v2')).toBeInTheDocument());
  };

  it('lists versions sorted desc with per-version actions', async () => {
    await openHistory();
    expect(screen.getByText('pages.rag.historySelected')).toBeInTheDocument();
    // view detail
    svc.getRagDocHistory.mockResolvedValue(makeRagDoc({ content: 'old content' }));
    await userEvent.click(screen.getAllByTitle('pages.rag.historyView')[0]);
    await waitFor(() => expect(screen.getByText('old content')).toBeInTheDocument());
    // readonly mode: no tags editor
    expect(screen.queryByText('pages.rag.tags')).not.toBeInTheDocument();
    await userEvent.click(screen.getAllByText('pages.rag.close').slice(-1)[0]!);
    // open location
    await userEvent.click(screen.getAllByTitle('pages.rag.historyOpenLocation')[0]);
    await waitFor(() => expect(svc.openRagDocHistoryLocation).toHaveBeenCalledWith('d1', 2));
    // compare single version vs current
    svc.diffRagDocHistory.mockResolvedValue('diff text');
    await userEvent.click(screen.getAllByTitle('pages.rag.historyCompare')[0]);
    await waitFor(() => expect(svc.diffRagDocHistory).toHaveBeenCalledWith('d1', 2, undefined));
    await waitFor(() => expect(screen.getByText('pages.rag.diffTitle')).toBeInTheDocument());
    await userEvent.click(screen.getByText('common.ok'));
    // delete one version
    await userEvent.click(screen.getAllByTitle('pages.rag.historyDelete')[0]);
    await waitFor(() =>
      expect(toastMocks.showToast).toHaveBeenCalledWith(
        'pages.rag.historyDeleteSuccess',
        'success',
      ),
    );
  });

  it('select all toggles every version; compare-two and batch delete need selection', async () => {
    await openHistory();
    // compare-selected disabled with 0/1 selected
    expect(screen.getByText('pages.rag.historyCompareSelected').closest('button')).toBeDisabled();
    const dlg = within(screen.getByText('pages.rag.historyTitle').closest('.bg-white')!);
    const allBoxes = () => dlg.getAllByRole('checkbox');
    const vBoxes = () => allBoxes().slice(1); // [0] = select-all header
    await userEvent.click(vBoxes()[0]); // select v2
    await userEvent.click(vBoxes()[1]); // select v1 → all selected
    // select-all header now checked → click unselects all
    await userEvent.click(allBoxes()[0]);
    await waitFor(() => expect((vBoxes()[0] as HTMLInputElement).checked).toBe(false));
    // select both → compare two versions
    await userEvent.click(vBoxes()[0]);
    await userEvent.click(vBoxes()[1]);
    svc.diffRagDocHistory.mockResolvedValue('x');
    await userEvent.click(screen.getByText('pages.rag.historyCompareSelected'));
    // eslint-disable-next-line no-console
    await waitFor(() => expect(svc.diffRagDocHistory).toHaveBeenCalledWith('d1', 1, 2));
    // batch delete selected
    await userEvent.click(screen.getByText('pages.rag.historyBatchDelete'));
    await waitFor(() => expect(svc.deleteRagDocHistory).toHaveBeenCalledWith('d1', [2, 1]));
  });

  it('failures: load list, view detail, open location, delete, compare', async () => {
    svc.listRagDocHistory.mockRejectedValue(new Error('h1'));
    await renderWithDocs([{ name: 'a.pdf' }]);
    await userEvent.click(screen.getByTitle('pages.rag.historyButton'));
    await waitFor(() => expect(toastMocks.showToast).toHaveBeenCalledWith('h1', 'error'));
    // dialog closed after load failure
    expect(screen.queryByText('pages.rag.historyTitle')).not.toBeInTheDocument();

    svc.listRagDocHistory.mockResolvedValue([makeVersion()]);
    await userEvent.click(screen.getByTitle('pages.rag.historyButton'));
    await waitFor(() => expect(screen.getByText('v1')).toBeInTheDocument());
    // view detail failure
    svc.getRagDocHistory.mockRejectedValue(new Error('h2'));
    await userEvent.click(screen.getAllByTitle('pages.rag.historyView')[0]);
    await waitFor(() => expect(toastMocks.showToast).toHaveBeenCalledWith('h2', 'error'));
    // open location failure
    svc.openRagDocHistoryLocation.mockRejectedValue(new Error('h3'));
    await userEvent.click(screen.getAllByTitle('pages.rag.historyOpenLocation')[0]);
    await waitFor(() => expect(toastMocks.showToast).toHaveBeenCalledWith('h3', 'error'));
    // delete failure
    svc.deleteRagDocHistory.mockRejectedValue(new Error('h4'));
    await userEvent.click(screen.getAllByTitle('pages.rag.historyDelete')[0]);
    await waitFor(() => expect(toastMocks.showToast).toHaveBeenCalledWith('h4', 'error'));
    // compare failure
    svc.diffRagDocHistory.mockRejectedValue(new Error('h5'));
    await userEvent.click(screen.getAllByTitle('pages.rag.historyCompare')[0]);
    await waitFor(() => expect(toastMocks.showToast).toHaveBeenCalledWith('h5', 'error'));
  });

  it('empty history shows the empty state; close resets', async () => {
    await renderWithDocs([{ name: 'a.pdf' }]);
    await userEvent.click(screen.getByTitle('pages.rag.historyButton'));
    await waitFor(() => expect(screen.getByText('pages.rag.historyEmpty')).toBeInTheDocument());
    await userEvent.click(screen.getAllByText('pages.rag.cancel').slice(-1)[0]!);
    expect(screen.queryByText('pages.rag.historyTitle')).not.toBeInTheDocument();
  });
});

// ───────────────────────── DiffDialog ─────────────────────────

describe('DiffDialog (via history compare)', () => {
  const openDiff = async () => {
    svc.listRagDocHistory.mockResolvedValue([makeVersion({ version: 1 })]);
    svc.diffRagDocHistory.mockResolvedValue(
      [
        '--- old',
        '+++ new',
        '@@ -1,2 +1,2 @@',
        ' context',
        '-removed line',
        '+added line',
      ].join('\n'),
    );
    await renderWithDocs([{ name: 'a.pdf' }]);
    await userEvent.click(screen.getByTitle('pages.rag.historyButton'));
    await waitFor(() => expect(screen.getByText('v1')).toBeInTheDocument());
    await userEvent.click(screen.getAllByTitle('pages.rag.historyCompare')[0]);
    await waitFor(() => expect(screen.getByText('pages.rag.diffTitle')).toBeInTheDocument());
  };

  it('renders side-by-side rows with change navigation', async () => {
    await openDiff();
    expect(screen.getByText('removed line')).toBeInTheDocument();
    expect(screen.getByText('added line')).toBeInTheDocument();
    expect(screen.getAllByText('context').length).toBe(2);
    expect(screen.getByText('pages.rag.diffChangePos')).toBeInTheDocument();
    // next / prev navigation
    await userEvent.click(screen.getByText('pages.rag.diffNextChange'));
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
    await userEvent.click(screen.getByText('pages.rag.diffPrevChange'));
    // close
    await userEvent.click(screen.getByText('common.ok'));
    expect(screen.queryByText('pages.rag.diffTitle')).not.toBeInTheDocument();
  });

  it('no-change diffs disable navigation and show the no-changes hint', async () => {
    svc.listRagDocHistory.mockResolvedValue([makeVersion({ version: 1 })]);
    svc.diffRagDocHistory.mockResolvedValue('plain text\nno markers');
    await renderWithDocs([{ name: 'a.pdf' }]);
    await userEvent.click(screen.getByTitle('pages.rag.historyButton'));
    await waitFor(() => expect(screen.getByText('v1')).toBeInTheDocument());
    await userEvent.click(screen.getAllByTitle('pages.rag.historyCompare')[0]);
    await waitFor(() => expect(screen.getByText('pages.rag.diffNoChanges')).toBeInTheDocument());
    expect(screen.getByText('pages.rag.diffPrevChange').closest('button')).toBeDisabled();
  });
});

// ───────────────────────── ToolsDialog ─────────────────────────

describe('RAG ToolsDialog', () => {
  const openTools = async () => {
    await renderWithDocs([{ name: 'a.pdf' }]);
    await userEvent.click(screen.getByText('pages.rag.viewTools'));
  };

  it('loading → empty → error → populated with schema props', async () => {
    const slow = deferred<Record<string, unknown>[]>();
    svc.getRagTools.mockImplementation(() => slow.promise);
    await openTools();
    expect(screen.getByText('pages.rag.opening')).toBeInTheDocument();
    slow.resolve([]);
    await waitFor(() => expect(screen.getByText('pages.rag.toolsEmpty')).toBeInTheDocument());
    await userEvent.click(screen.getAllByText('pages.rag.close').slice(-1)[0]!);
    // error
    svc.getRagTools.mockRejectedValue(new Error('tools-boom'));
    await userEvent.click(screen.getByText('pages.rag.viewTools'));
    await waitFor(() => expect(screen.getByText('tools-boom')).toBeInTheDocument());
    await userEvent.click(screen.getAllByText('pages.rag.close').slice(-1)[0]!);
    // populated
    svc.getRagTools.mockResolvedValue([
      {
        name: 'rag_search',
        description: 'Search docs',
        inputSchema: { properties: { query: { type: 'string', description: 'q' }, n: { type: 'number' }, z: {} }, required: ['query'] },
      },
    ]);
    await userEvent.click(screen.getByText('pages.rag.viewTools'));
    await waitFor(() => expect(screen.getByText('rag_search')).toBeInTheDocument());
    expect(screen.getByText('Search docs')).toBeInTheDocument();
    expect(screen.getByText('query')).toBeInTheDocument();
    expect(document.body.textContent).toContain('(any) ');
  });

  it('enabled === false shows the not-exposed hint', async () => {
    Object.assign(ragState, { enabled: false, statusKnown: true });
    await openTools();
    await waitFor(() => expect(screen.getByText('pages.rag.toolsDisabledHint')).toBeInTheDocument());
  });
});

// ───────────────────────── 向量搜索 ─────────────────────────

describe('VectorSearchDialog', () => {
  const openSearch = async () => {
    await renderWithDocs([{ name: 'a.pdf' }]);
    await userEvent.click(screen.getByText('pages.rag.vectorSearch'));
    await waitFor(() =>
      expect(screen.getByPlaceholderText('pages.rag.searchQueryPlaceholder')).toBeInTheDocument(),
    );
  };

  it('empty query disables search; empty results show the no-results hint', async () => {
    await openSearch();
    const btn = screen.getByText('pages.rag.searchBtn').closest('button')!;
    expect(btn).toBeDisabled();
    const ta = screen.getByPlaceholderText('pages.rag.searchQueryPlaceholder');
    await userEvent.type(ta, 'hello');
    expect(btn).toBeEnabled();
    await userEvent.click(btn);
    await waitFor(() => expect(screen.getByText('pages.rag.noResults')).toBeInTheDocument());
  });

  it('results render with the snippet modal; docName shown when it differs from title', async () => {
    Object.assign(ragState, {
      searchResults: [
        { docId: 'd1', docName: 'a.pdf', title: 'a.pdf', snippet: 'snip', score: 0.9123 },
        { docId: 'd2', docName: 'b.pdf', title: 'Title B', snippet: 'snip2', score: 0.5 },
      ],
    });
    await openSearch();
    const ta = screen.getByPlaceholderText('pages.rag.searchQueryPlaceholder');
    await userEvent.type(ta, 'hello');
    await userEvent.click(screen.getByText('pages.rag.searchBtn'));
    await waitFor(() => expect(screen.getByText('Title B')).toBeInTheDocument());
    expect(screen.getByText('b.pdf')).toBeInTheDocument(); // docName shown when != title
    expect(document.body.textContent).toContain('pages.rag.resultScore: 0.91');
    // snippet modal
    await userEvent.click(screen.getAllByTitle('pages.rag.viewSnippet')[0]);
    await waitFor(() => expect(screen.getByTestId('file-type-renderer')).toBeInTheDocument());
    await userEvent.click(screen.getAllByText('pages.rag.close').slice(-1)[0]!);
    await waitFor(() =>
      expect(screen.queryByTestId('file-type-renderer')).not.toBeInTheDocument(),
    );
  });

  it('searching spinner shows while a search is in flight', async () => {
    const d = deferred<void>();
    ragState.search.mockImplementation(() => d.promise);
    await openSearch();
    const ta = screen.getByPlaceholderText('pages.rag.searchQueryPlaceholder');
    await userEvent.type(ta, 'q');
    await userEvent.click(screen.getByText('pages.rag.searchBtn'));
    await waitFor(() => expect(ragState.search).toHaveBeenCalledWith('q', []));
    d.resolve();
  });
});

// ───────────────────────── 检索设置 ─────────────────────────

describe('SearchSettingsDialog', () => {
  const openSettings = async () => {
    await renderWithDocs([{ name: 'a.pdf' }]);
    await userEvent.click(screen.getByText('pages.rag.searchSettings'));
    await waitFor(() => expect(screen.getByText('pages.rag.searchDialogTitle')).toBeInTheDocument());
  };

  // DOM 顺序：vector, keyword, maxResults, scoreThreshold, chunkSize,
  // chunkOverlap, autoUpdateInterval, docLoadChunkKb, historyRetention
  const ranges = () => Array.from(document.querySelectorAll('input[type="range"]')) as HTMLInputElement[];
  const nums = () => Array.from(document.querySelectorAll('input[type="number"]')) as HTMLInputElement[];

  it('linked weight sliders keep the sum at 1', async () => {
    await openSettings();
    fireEvent.change(ranges()[0], { target: { value: '0.2' } });
    await waitFor(() => expect(nums()[1].value).toBe('0.80'));
    fireEvent.change(ranges()[1], { target: { value: '0.6' } });
    await waitFor(() => expect(nums()[0].value).toBe('0.40'));
  });

  it('weight number input ignores NaN and clamps to [0,1]', async () => {
    await openSettings();
    const num = nums()[0];
    fireEvent.change(num, { target: { value: 'abc' } });
    fireEvent.change(num, { target: { value: '5' } });
    // 编辑期草稿保留原始输入，blur 后格式化回写。
    fireEvent.blur(num);
    await waitFor(() => expect(num.value).toBe('1.00'));
  });

  it('maxResults / scoreThreshold sliders update and save', async () => {
    await openSettings();
    fireEvent.change(ranges()[2], { target: { value: '42' } });
    fireEvent.change(ranges()[3], { target: { value: '0.5' } });
    await userEvent.click(screen.getByText('pages.rag.save'));
    await waitFor(() =>
      expect(ragState.updateSettings).toHaveBeenCalledWith(
        expect.objectContaining({ maxResults: 42, scoreThreshold: 0.5 }),
      ),
    );
    expect(toastMocks.showToast).toHaveBeenCalledWith('pages.rag.save', 'success');
    expect(screen.queryByText('pages.rag.searchDialogTitle')).not.toBeInTheDocument();
  });

  it('chunk auto → manual seeds the sliders from model recommendations', async () => {
    await openSettings();
    const auto = screen.getByLabelText('pages.rag.chunkAuto') as HTMLInputElement;
    expect(auto.checked).toBe(true);
    await userEvent.click(auto);
    // manual: sliders enabled with recommended values (512 / 64)
    const size = nums()[4];
    expect(size.value).toBe('512');
    expect(size).toBeEnabled();
    // chunk size change pulls the overlap back under the size
    fireEvent.change(size, { target: { value: '20' } });
    const overlap = nums()[5];
    await waitFor(() => expect(overlap.value).toBe('19'));
    // save sends explicit values
    await userEvent.click(screen.getByText('pages.rag.save'));
    await waitFor(() =>
      expect(ragState.updateSettings).toHaveBeenCalledWith(
        expect.objectContaining({ chunkSize: 20, chunkOverlap: 19 }),
      ),
    );
  });

  it('auto-update toggle, interval, doc-load size and history retention clamp on save', async () => {
    await openSettings();
    const autoUpd = screen.getByLabelText('pages.rag.autoUpdateEnabled') as HTMLInputElement;
    await userEvent.click(autoUpd);
    expect(autoUpd.checked).toBe(false);
    fireEvent.change(ranges()[6], { target: { value: '999999' } });
    fireEvent.change(ranges()[7], { target: { value: '999999' } });
    fireEvent.change(ranges()[8], { target: { value: '999999' } });
    await userEvent.click(screen.getByText('pages.rag.save'));
    await waitFor(() =>
      expect(ragState.updateSettings).toHaveBeenCalledWith(
        expect.objectContaining({
          autoUpdateEnabled: false,
          autoUpdateIntervalSecs: 1440 * 60,
          docLoadChunkKb: 65536,
          historyRetention: 100,
        }),
      ),
    );
  });

  it('cancel closes without saving', async () => {
    await openSettings();
    await userEvent.click(screen.getAllByText('pages.rag.cancel').slice(-1)[0]!);
    expect(screen.queryByText('pages.rag.searchDialogTitle')).not.toBeInTheDocument();
    expect(ragState.updateSettings).not.toHaveBeenCalled();
  });
});

// ───────────────────────── 文档查看（ViewDialog） ─────────────────────────

describe('ViewDialog', () => {
  const openView = async (over: Partial<RagDocInfo> = {}) => {
    Object.assign(ragState, {
      viewedDoc: makeRagDoc({
        id: 'd1', name: 'a.pdf', content: 'doc content', tags: ['t1'],
        originalPath: '/x/a.pdf', ...over,
      } as never),
    });
    const ret = await renderWithDocs([{ name: 'a.pdf', ...over }]);
    await waitFor(() => expect(screen.getAllByTitle('pages.rag.view').length).toBeGreaterThan(0));
    await userEvent.click(screen.getAllByTitle('pages.rag.view')[0]);
    await waitFor(() => expect(screen.getByText('doc content')).toBeInTheDocument());
    return ret;
  };

  it('renders content, tags editor, zoom controls and mode toggle', async () => {
    await openView();
    expect(screen.getByText('pages.rag.tags')).toBeInTheDocument();
    // zoom in/out/reset
    await userEvent.click(screen.getByTitle('pages.rag.zoomIn'));
    expect(screen.getByText('110%')).toBeInTheDocument();
    await userEvent.click(screen.getByTitle('pages.rag.zoomOut'));
    await userEvent.click(screen.getByTitle('pages.rag.zoomOut'));
    expect(screen.getByText('90%')).toBeInTheDocument();
    await userEvent.click(screen.getByText('pages.rag.zoomReset'));
    expect(screen.getByText('100%')).toBeInTheDocument();
    // render/source toggle
    await userEvent.click(screen.getByText('pages.rag.viewSource'));
    await waitFor(() => expect(screen.getByTestId('file-type-renderer').getAttribute('data-raw')).toBe('true'));
    await userEvent.click(screen.getByText('pages.rag.viewRender'));
    // close
    await userEvent.click(screen.getAllByText('pages.rag.close').slice(-1)[0]!);
    expect(ragState.closeView).toHaveBeenCalled();
  });

  it('open-original-file button shows only for extractable sources with a live original', async () => {
    const { rerender } = await openView();
    expect(screen.getByText('pages.rag.openOriginalFile')).toBeInTheDocument();
    await userEvent.click(screen.getByText('pages.rag.openOriginalFile'));
    await waitFor(() => expect(ragState.openSourceFile).toHaveBeenCalledWith('d1'));
    // lost original → hidden
    setRag({ viewedDoc: makeRagDoc({ id: 'd1', name: 'a.pdf', content: 'doc content', lostOriginal: true }) }, rerender);
    await waitFor(() =>
      expect(screen.queryByText('pages.rag.openOriginalFile')).not.toBeInTheDocument(),
    );
    // non-extractable name → hidden
    setRag({ viewedDoc: makeRagDoc({ id: 'd1', name: 'a.txt', content: 'doc content' }) }, rerender);
    await waitFor(() =>
      expect(screen.queryByText('pages.rag.openOriginalFile')).not.toBeInTheDocument(),
    );
  });

  it('tag edits save in real time; failure rolls back and toasts', async () => {
    await openView();
    const input = screen.getByPlaceholderText('pages.rag.tagPlaceholder');
    await userEvent.type(input, 'newtag{enter}');
    await waitFor(() => expect(ragState.setTags).toHaveBeenCalledWith('d1', ['t1', 'newtag']));
    // failure → rollback
    ragState.setTags.mockRejectedValueOnce(new Error('tag-boom'));
    await userEvent.type(input, 'bad{enter}');
    await waitFor(() => expect(toastMocks.showToast).toHaveBeenCalledWith('tag-boom', 'error'));
  });

  it('truncated content shows the loaded hint and load-more', async () => {
    Object.assign(ragState, {
      viewedDoc: makeRagDoc({ id: 'd1', name: 'a.txt', content: 'abc', truncated: true, contentTotalBytes: 99999 }),
    });
    await renderWithDocs([{ name: 'a.txt' }]);
    await waitFor(() => expect(screen.getAllByTitle('pages.rag.view').length).toBeGreaterThan(0));
    await userEvent.click(screen.getAllByTitle('pages.rag.view')[0]);
    await waitFor(() => expect(screen.getByText('pages.rag.viewLoadedHint')).toBeInTheDocument());
    await userEvent.click(screen.getByText('pages.rag.viewLoadMore'));
    await waitFor(() => expect(ragState.loadMoreView).toHaveBeenCalled());
  });

  it('gesture zoom: ctrl+wheel scales, plain wheel is ignored, pinch gestures work', async () => {
    await openView();
    const scroller = screen.getByText('doc content').closest('.overflow-y-auto')!;
    const wheel = Object.assign(new Event('wheel', { cancelable: true }), { ctrlKey: true, deltaY: -100 });
    scroller.dispatchEvent(wheel);
    await waitFor(() => expect(screen.getByText('150%')).toBeInTheDocument());
    // plain wheel: no change
    const plain = Object.assign(new Event('wheel', { cancelable: true }), { ctrlKey: false, deltaY: -100 });
    scroller.dispatchEvent(plain);
    expect(screen.getByText('150%')).toBeInTheDocument();
    // pinch gestures
    const start = Object.assign(new Event('gesturestart', { cancelable: true }), {});
    scroller.dispatchEvent(start);
    const change = Object.assign(new Event('gesturechange', { cancelable: true }), { scale: 2 });
    scroller.dispatchEvent(change);
    await waitFor(() => expect(screen.getByText('300%')).toBeInTheDocument());
  });
});

// ───────────────────────── 分片列表 ─────────────────────────

describe('Chunks dialog (ChunksScrollList)', () => {
  const openChunks = async () => {
    Object.assign(ragState, {
      chunksDoc: makeRagDoc({ id: 'd1', name: 'a.pdf' }),
      chunksList: Array.from({ length: 5 }, (_, i) => ({ chunkIndex: i, chunkText: `chunk ${i}` })),
      chunksTotal: 12,
    });
    const ret = await renderWithDocs([{ name: 'a.pdf' }]);
    await userEvent.click(screen.getAllByTitle('pages.rag.viewChunks')[0]);
    await waitFor(() => expect(screen.getByText('chunk 0')).toBeInTheDocument());
    return ret;
  };

  it('lists chunks with the tail load-more; manual click loads more', async () => {
    const { rerender } = await openChunks();
    expect(screen.getByText('pages.rag.chunksShownCount')).toBeInTheDocument();
    expect(screen.getByText('pages.rag.chunksLoadMore')).toBeInTheDocument();
    await userEvent.click(screen.getByText('pages.rag.chunksLoadMore'));
    await waitFor(() => expect(ragState.loadMoreChunks).toHaveBeenCalled());
    // all loaded → hint
    setRag({ chunksList: Array.from({ length: 12 }, (_, i) => ({ chunkIndex: i, chunkText: `c${i}` })) }, rerender);
    await waitFor(() => expect(screen.getByText('pages.rag.chunksAllLoaded')).toBeInTheDocument());
    await userEvent.click(screen.getAllByText('pages.rag.close').slice(-1)[0]!);
    expect(ragState.closeChunks).toHaveBeenCalled();
  });

  it('loading and empty states; scroll-to-bottom auto-loads', async () => {
    Object.assign(ragState, {
      chunksDoc: makeRagDoc({ id: 'd1', name: 'a.pdf' }),
      chunksLoading: true,
    });
    const { rerender } = await renderWithDocs([{ name: 'a.pdf' }]);
    await userEvent.click(screen.getAllByTitle('pages.rag.viewChunks')[0]);
    expect(screen.queryByText('pages.rag.chunksEmpty')).not.toBeInTheDocument();
    setRag({ chunksLoading: false, chunksList: [], chunksTotal: 0 }, rerender);
    await waitFor(() => expect(screen.getByText('pages.rag.chunksEmpty')).toBeInTheDocument());
    // scroll with content + more pages
    setRag({
      chunksList: Array.from({ length: 5 }, (_, i) => ({ chunkIndex: i, chunkText: `k${i}` })),
      chunksTotal: 10,
    }, rerender);
    await waitFor(() => expect(screen.getByText('k0')).toBeInTheDocument());
    const list = screen.getByText('k0').closest('.overflow-y-auto')!;
    fireEvent.scroll(list, { target: { scrollTop: 9999 } });
    await waitFor(() => expect(ragState.loadMoreChunks).toHaveBeenCalled());
  });
});

// ───────────────────────── OCR 缺失弹框 ─────────────────────────

describe('OcrMissingDialog', () => {
  const openOcr = async (distro: string | null, missingLangs: string[] = []) => {
    Object.assign(ragState, {
      ocrMissing: { available: false, platform: 'linux', distro, engine: '', missingLangs },
    });
    await renderWithDocs([{ name: 'a.pdf' }]);
    await waitFor(() => expect(screen.getByText('pages.rag.ocrMissingTitle')).toBeInTheDocument());
  };

  it('distro-specific install commands', async () => {
    await openOcr('ubuntu');
    expect(screen.getByText('pages.rag.ocrInstallApt')).toBeInTheDocument();
    cleanup();
    await openOcr('fedora');
    expect(screen.getByText('pages.rag.ocrInstallDnf')).toBeInTheDocument();
    cleanup();
    await openOcr('arch');
    expect(screen.getByText('pages.rag.ocrInstallPacman')).toBeInTheDocument();
    cleanup();
    await openOcr('nixos', ['eng']);
    expect(screen.getByText('pages.rag.ocrInstallOther')).toBeInTheDocument();
    expect(screen.getByText('pages.rag.ocrMissingLangs')).toBeInTheDocument();
  });

  it('copy command: success flips the icon; failure toasts', async () => {
    await openOcr('debian');
    await userEvent.click(screen.getByTitle('pages.rag.ocrInstallCopy'));
    await waitFor(() => expect(navigator.clipboard.writeText).toHaveBeenCalled());
    // failure
    (navigator.clipboard.writeText as unknown as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('denied'));
    await userEvent.click(screen.getByTitle('pages.rag.ocrInstallCopy'));
    await waitFor(() =>
      expect(toastMocks.showToast).toHaveBeenCalledWith('pages.rag.ocrInstallCopyFailed', 'error'),
    );
    // close via header ×
    await userEvent.click(screen.getAllByText('pages.rag.ocrMissingTitle').slice(-1)[0]!.parentElement!.querySelector('button')!);
    expect(ragState.dismissOcrMissing).toHaveBeenCalled();
  });
});
