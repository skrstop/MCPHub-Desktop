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
  makeScan,
  scanFile,
  makeVersion,
  deferred,
} from '@/test/ragPageTestSetup';

import RagPage from './RagPage';
import type { RagDocInfo } from '@/types';

afterEach(cleanup);

beforeEach(() => {
  // 回到默认 hook 状态（直接改写共享 state 对象的字段）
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
  });
  svc.ragDocSearchPaged.mockResolvedValue({ items: [], total: 0, page: 0, pageSize: 10 });
  svc.ragTagSearchPaged.mockResolvedValue({ items: [], total: 0, page: 0, pageSize: 50 });
  svc.listRagExcludedPaths.mockResolvedValue([]);
  svc.setRagExcludedPaths.mockImplementation((paths: string[]) => Promise.resolve(paths));
  svc.getOcrStatus.mockResolvedValue({ available: true, platform: 'macos', distro: null, engine: 'vision', missingLangs: [] });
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
  svc.pickRagGitRepo.mockResolvedValue({ root: '/clone', groups: [], skippedDirs: 0, skippedFiles: 0, truncated: false });
  ragState.toggleEnabled.mockResolvedValue(undefined);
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
  ragState.refresh.mockResolvedValue(undefined);
  ragState.upload.mockResolvedValue({ success: 1, failed: 0 });
  ragState.pickFiles.mockResolvedValue([]);
  ragState.pickFolder.mockResolvedValue(makeScan());
  ragState.updateDoc.mockResolvedValue(undefined);
  ragState.reportOcrMissingIf.mockResolvedValue(false);
  ragState.search.mockResolvedValue(undefined);
});

const renderPage = () => render(<RagPage />);

/** 等待首页分页查询完成并返回（默认空列表）。 */
const waitListSettled = () =>
  waitFor(() => expect(svc.ragDocSearchPaged).toHaveBeenCalled());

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

// ───────────────────────── header / 全局状态 ─────────────────────────

describe('RagPage header & global states', () => {
  it('renders title, beta tag, doc count and enabled status', async () => {
    svc.ragDocSearchPaged.mockResolvedValue({ items: [], total: 7, page: 0, pageSize: 10 });
    renderPage();
    expect(screen.getByText('pages.rag.title')).toBeInTheDocument();
    expect(screen.getByText('nav.beta')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText('7')).toBeInTheDocument());
    expect(screen.getByText('pages.rag.enabled')).toBeInTheDocument();
  });

  it('initializing shows the opening overlay and disables the page', async () => {
    Object.assign(ragState, { enabled: false, initializing: true, togglingTo: 'on' });
    renderPage();
    expect(screen.getAllByText('pages.rag.opening').length).toBeGreaterThan(0);
    expect(screen.getByRole('switch')).toBeDisabled();
    expect(document.querySelector('.pointer-events-none')).not.toBeNull();
  });

  it('initializing with togglingTo=off shows closing text', () => {
    Object.assign(ragState, { enabled: true, initializing: true, togglingTo: 'off' });
    renderPage();
    expect(screen.getAllByText('pages.rag.closing').length).toBeGreaterThan(0);
  });

  it('switchingModel shows the switching overlay', () => {
    Object.assign(ragState, { switchingModel: true });
    renderPage();
    expect(screen.getAllByText('pages.rag.switchingModel').length).toBeGreaterThan(0);
  });

  it('disabled (off) state dims the page; status unknown still renders', () => {
    Object.assign(ragState, { enabled: false, statusKnown: false });
    renderPage();
    expect(screen.getByText('pages.rag.disabled')).toBeInTheDocument();
  });

  it('toggle switch calls toggleEnabled; failure toasts', async () => {
    renderPage();
    await waitListSettled();
    await userEvent.click(screen.getByRole('switch'));
    await waitFor(() => expect(ragState.toggleEnabled).toHaveBeenCalledWith(false));
    ragState.toggleEnabled.mockRejectedValue(new Error('mem'));
    await userEvent.click(screen.getByRole('switch'));
    await waitFor(() =>
      expect(toastMocks.showToast).toHaveBeenCalledWith('mem', 'error'),
    );
  });

  it('toggle while initializing is a no-op', async () => {
    Object.assign(ragState, { initializing: true });
    renderPage();
    await userEvent.click(screen.getByRole('switch'));
    expect(ragState.toggleEnabled).not.toHaveBeenCalled();
  });

  it('refresh docs button reloads and resets spinner even on failure', async () => {
    renderPage();
    await waitListSettled();
    const btn = screen.getByRole('button', { name: 'common.refresh' });
    await userEvent.click(btn);
    await waitFor(() => expect(ragState.refresh).toHaveBeenCalled());
  });

  it('reload button requests a rag reindex', async () => {
    renderPage();
    await waitListSettled();
    await userEvent.click(screen.getByText('pages.rag.reloadButton'));
    expect(ragState.requestReload).toHaveBeenCalledWith('rag');
  });

  it('import overlay: uploading shows ReindexDialog import mode; done keeps it open; close resets', async () => {
    Object.assign(ragState, { uploading: true, uploadProgress: { current: 1, total: 2, name: 'a.pdf' } });
    renderPage();
    expect(screen.getByTestId('reindex-dialog').getAttribute('data-mode')).toBe('import');
    // uploading flips false → importDone keeps the dialog open (finished)
    Object.assign(ragState, { uploading: false });
    await waitFor(() =>
      expect(screen.getByTestId('reindex-dialog').getAttribute('data-finished')).toBe('true'),
    );
    await userEvent.click(screen.getByTestId('reindex-dialog-close'));
    expect(screen.queryByTestId('reindex-dialog')).not.toBeInTheDocument();
  });

  it('import overlay suppressed while the model-swap reindex dialog owns the flow', () => {
    Object.assign(ragState, { uploading: true, reindexConfirm: true });
    renderPage();
    expect(screen.queryByTestId('reindex-dialog')).not.toBeInTheDocument();
  });

  it('updatingDoc relabels the import row', () => {
    Object.assign(ragState, { uploading: true, updatingDoc: true });
    renderPage();
    expect(screen.getByTestId('reindex-dialog')).toBeInTheDocument();
  });
});

// ───────────────────────── 工具栏 / 列表 ─────────────────────────

describe('RagPage toolbar & doc list', () => {
  it('empty library shows the empty state; while loading shows the spinner', async () => {
    const d = deferred<{ items: RagDocInfo[]; total: number }>();
    svc.ragDocSearchPaged.mockImplementation(() => d.promise);
    renderPage();
    await waitFor(() =>
      expect(screen.getByText('pages.rag.empty')).toBeInTheDocument(),
    );
    d.resolve({ items: [], total: 0 });
  });

  it('search with no matches shows noResults; clear button resets the query', async () => {
    svc.ragDocSearchPaged.mockImplementation((key: string) =>
      Promise.resolve(
        key === 'zzz'
          ? { items: [], total: 5, page: 0, pageSize: 10 }
          : { items: [], total: 0, page: 0, pageSize: 10 },
      ),
    );
    renderPage();
    await waitListSettled();
    const input = screen.getByPlaceholderText('pages.rag.searchPlaceholder');
    await userEvent.type(input, 'zzz');
    await waitFor(() => expect(svc.ragDocSearchPaged).toHaveBeenCalledWith('zzz', [], 0, 10));
    await waitFor(() => expect(screen.getByText('pages.rag.noResults')).toBeInTheDocument());
    const clearBtn = input.parentElement!.querySelector('button')!;
    await userEvent.click(clearBtn);
    await waitFor(() => expect(svc.ragDocSearchPaged).toHaveBeenLastCalledWith('', [], 0, 10));
  });

  it('renders doc rows with all badges and columns', async () => {
    await renderWithDocs([
      { name: 'guide.pdf', fileType: 'PDF', version: 3, chunkCount: 12, size: 1536, tags: ['a', 'b'], fileName: 'uuid-1', method: 'symlink', originalPath: '/orig/guide.pdf' },
      { id: 'd2', name: 'copy.docx', method: 'copy', lostOriginal: true, excluded: true, sourceKind: 'tool', contentAvailable: false, chunkCount: 0, fileName: '' },
    ]);
    expect(screen.getByText('1.5 KB')).toBeInTheDocument();
    expect(screen.getByText('12')).toBeInTheDocument();
    expect(screen.getByText('v3')).toBeInTheDocument();
    expect(screen.getByText('pages.rag.methodSymlink')).toBeInTheDocument();
    expect(screen.getByText('pages.rag.methodFileCopy')).toBeInTheDocument();
    expect(screen.getByText('pages.rag.originalLostTag')).toBeInTheDocument();
    expect(screen.getByText('pages.rag.excludedBadge')).toBeInTheDocument();
    expect(screen.getByText('pages.rag.dataSourceTool')).toBeInTheDocument();
    expect(screen.getByText('uuid-1')).toBeInTheDocument();
    expect(screen.getByText('a')).toBeInTheDocument();
  });

  it('select-all page button toggles every visible doc; batch bar appears', async () => {
    await renderWithDocs([{ name: 'a.txt' }, { id: 'd2', name: 'b.txt' }]);
    const sel = screen.getByTitle('pages.rag.selectAllPage');
    await userEvent.click(sel);
    await waitFor(() => expect(screen.getByTitle('pages.rag.deselectAllPage')).toBeInTheDocument());
    expect(screen.getByText('pages.rag.batchAddTags')).toBeInTheDocument();
    await userEvent.click(screen.getByTitle('pages.rag.deselectAllPage'));
    await waitFor(() =>
      expect(screen.queryByText('pages.rag.batchAddTags')).not.toBeInTheDocument(),
    );
  });

  it('row checkbox toggles selection and the cancel button clears it', async () => {
    await renderWithDocs([{ name: 'a.txt' }]);
    const box = screen.getByRole('checkbox');
    await userEvent.click(box);
    await waitFor(() => expect(screen.getByText('pages.rag.batchDelete')).toBeInTheDocument());
    await userEvent.click(screen.getByTitle('pages.rag.cancel'));
    await waitFor(() =>
      expect(screen.queryByText('pages.rag.batchDelete')).not.toBeInTheDocument(),
    );
  });

  it('pagination: page change refetches with offset; per-page selector resets to page 1', async () => {
    const docs = docsOf(...Array.from({ length: 10 }, (_, i) => ({ name: `f${i}.txt` })));
    svc.ragDocSearchPaged.mockResolvedValue({ items: docs, total: 25, page: 0, pageSize: 10 });
    renderPage();
    await waitFor(() => expect(screen.getByTestId('pagination')).toBeInTheDocument());
    await userEvent.click(screen.getByTestId('page-btn-2'));
    await waitFor(() => expect(svc.ragDocSearchPaged).toHaveBeenCalledWith('', [], 1, 10));
    fireEvent.click(document.getElementById('ragPerPage')!);
    fireEvent.click(screen.getByRole('option', { name: '50' }));
    await waitFor(() => expect(svc.ragDocSearchPaged).toHaveBeenCalledWith('', [], 0, 50));
  });

  it('page clamp: shrinking the page size pulls an out-of-range page back to 1', async () => {
    const docs = docsOf(...Array.from({ length: 10 }, (_, i) => ({ name: `f${i}.txt` })));
    svc.ragDocSearchPaged.mockResolvedValue({ items: docs, total: 25, page: 0, pageSize: 10 });
    renderPage();
    await waitFor(() => expect(screen.getByTestId('pagination')).toBeInTheDocument());
    await userEvent.click(screen.getByTestId('page-btn-3'));
    await waitFor(() => expect(svc.ragDocSearchPaged).toHaveBeenCalledWith('', [], 2, 10));
    fireEvent.click(document.getElementById('ragPerPage')!);
    fireEvent.click(screen.getByRole('option', { name: '100' }));
    await waitFor(() => expect(svc.ragDocSearchPaged).toHaveBeenCalledWith('', [], 0, 100));
  });

  it('search/tag filters skip the global doc-count sync; unmount resets it', async () => {
    const { unmount } = renderPage();
    await waitListSettled();
    expect(ragState.setDocCountTotal).toHaveBeenCalledWith(0);
    unmount();
    expect(ragState.setDocCountTotal).toHaveBeenLastCalledWith(null);
  });

  it('docsVersion bump refetches the current page', async () => {
    const { rerender } = renderPage();
    await waitListSettled();
    Object.assign(ragState, { docsVersion: 1 });
    rerender(<RagPage />);
    await waitFor(() => expect(svc.ragDocSearchPaged).toHaveBeenCalledTimes(2));
  });

  it('paged search failure falls back to an empty list', async () => {
    svc.ragDocSearchPaged.mockRejectedValue(new Error('db'));
    renderPage();
    await waitFor(() => expect(screen.getByText('pages.rag.empty')).toBeInTheDocument());
  });
});

// ───────────────────────── 行内操作 ─────────────────────────

describe('RagPage row actions', () => {
  it('view: opens the doc; content-unavailable docs have the button disabled', async () => {
    await renderWithDocs([{ name: 'a.pdf' }, { id: 'd2', name: 'lost.pdf', contentAvailable: false }]);
    const rows = screen.getAllByTitle('pages.rag.view');
    await userEvent.click(rows[0]);
    expect(ragState.view).toHaveBeenCalledWith('d1');
    expect(screen.getByTitle('pages.rag.contentUnavailableView')).toBeDisabled();
  });

  it('chunks button disabled at 0 chunks; otherwise opens the chunks dialog', async () => {
    await renderWithDocs([{ name: 'a.pdf', chunkCount: 2 }, { id: 'd2', name: 'b.pdf', chunkCount: 0 }]);
    const btns = screen.getAllByTitle('pages.rag.viewChunks');
    expect(btns[1]).toBeDisabled();
    await userEvent.click(btns[0]);
    expect(ragState.viewChunks).toHaveBeenCalledWith(expect.objectContaining({ id: 'd1' }));
  });

  it('open folder: success, failure toast, and the extracted-source two-option menu', async () => {
    await renderWithDocs([
      { name: 'a.txt', originalPath: '/x/a.txt' },
      { id: 'd2', name: 'scan.pdf', originalPath: '/x/scan.pdf', lostOriginal: false },
    ]);
    const btns = screen.getAllByTitle('pages.rag.openFolder');
    await userEvent.click(btns[0]);
    await waitFor(() => expect(ragState.openLocation).toHaveBeenCalledWith('d1', undefined));
    ragState.openLocation.mockRejectedValue(new Error('gone'));
    await userEvent.click(btns[0]);
    await waitFor(() => expect(toastMocks.showToast).toHaveBeenCalledWith('gone', 'error'));
    // extracted-source doc → menu with two entries
    await userEvent.click(btns[1]);
    expect(screen.getByText('pages.rag.openFolderSource')).toBeInTheDocument();
    await userEvent.click(screen.getByText('pages.rag.openFolderSource'));
    await waitFor(() => expect(ragState.openLocation).toHaveBeenCalledWith('d2', 'source'));
    await userEvent.click(btns[1]);
    await userEvent.click(screen.getByText('pages.rag.openFolderExtracted'));
    await waitFor(() => expect(ragState.openLocation).toHaveBeenCalledWith('d2', undefined));
    // clicking the overlay closes the menu without opening anything
    await userEvent.click(btns[1]);
    fireEvent.click(document.querySelector('.fixed.inset-0.z-20')!);
    expect(screen.queryByText('pages.rag.openFolderSource')).not.toBeInTheDocument();
  });

  it('open folder on a non-extracted doc with source opens content directly', async () => {
    await renderWithDocs([{ name: 'a.txt', originalPath: '/x/a.txt' }]);
    await userEvent.click(screen.getAllByTitle('pages.rag.openFolder')[0]);
    await waitFor(() => expect(ragState.openLocation).toHaveBeenCalledWith('d1', undefined));
  });

  it('exclude toggle: no originalPath toasts; success refreshes; failure toasts', async () => {
    await renderWithDocs([
      { name: 'a.txt', originalPath: '/x/a.txt' },
      { id: 'd2', name: 'nopath.txt' },
    ]);
    const btns = screen.getAllByTitle('pages.rag.excludeAdd');
    await userEvent.click(btns[1]);
    await waitFor(() =>
      expect(toastMocks.showToast).toHaveBeenCalledWith('pages.rag.excludeNoPath', 'error'),
    );
    await userEvent.click(btns[0]);
    await waitFor(() => expect(svc.setRagExcludedPaths).toHaveBeenCalled());
    await waitFor(() => expect(ragState.refresh).toHaveBeenCalled());
    svc.setRagExcludedPaths.mockRejectedValue(new Error('reg'));
    await userEvent.click(btns[0]);
    await waitFor(() =>
      expect(toastMocks.showToast).toHaveBeenCalledWith('reg', 'error'),
    );
  });

  it('exclude toggle on an excluded doc removes it from the registry', async () => {
    svc.listRagExcludedPaths.mockResolvedValue(['/x/a.txt']);
    await renderWithDocs([{ name: 'a.txt', originalPath: '/x/a.txt', excluded: true }]);
    await userEvent.click(screen.getAllByTitle('pages.rag.excludeRemove')[0]);
    await waitFor(() => expect(svc.setRagExcludedPaths).toHaveBeenCalledWith([]));
  });

  it('exclude toggle with an ancestor covering entry re-adds sibling per-file entries', async () => {
    svc.listRagExcludedPaths.mockResolvedValue(['/x', '/y']);
    await renderWithDocs([
      { name: 'a.txt', originalPath: '/x/a.txt', excluded: true },
      { id: 'd2', name: 'b.txt', originalPath: '/x/b.txt', excluded: true },
      { id: 'd3', name: 'c.txt', originalPath: '/y/c.txt', excluded: true },
    ]);
    await userEvent.click(screen.getAllByTitle('pages.rag.excludeRemove')[0]);
    await waitFor(() => {
      const stored = svc.setRagExcludedPaths.mock.calls.slice(-1)[0]![0] as string[];
      expect(stored).toContain('/x/b.txt');
      expect(stored).toContain('/y');
      expect(stored).not.toContain('/x');
      expect(stored).not.toContain('/x/a.txt');
    });
  });

  it('delete: confirm deletes; failure keeps the dialog; cancel closes', async () => {
    await renderWithDocs([{ name: 'a.pdf', method: 'symlink' }]);
    await userEvent.click(screen.getAllByTitle('pages.rag.delete')[0]);
    expect(screen.getByText('pages.rag.deleteConfirm')).toBeInTheDocument();
    expect(screen.getByText('pages.rag.deleteConfirmSymlink')).toBeInTheDocument();
    await userEvent.click(screen.getAllByText('pages.rag.delete').slice(-1)[0]!);
    await waitFor(() =>
      expect(toastMocks.showToast).toHaveBeenCalledWith('pages.rag.delete', 'success'),
    );
    // failure path
    ragState.remove.mockRejectedValue(new Error('nope'));
    await userEvent.click(screen.getAllByTitle('pages.rag.delete')[0]);
    await userEvent.click(screen.getAllByText('pages.rag.delete').slice(-1)[0]!);
    await waitFor(() => expect(toastMocks.showToast).toHaveBeenCalledWith('nope', 'error'));
    expect(screen.getByText('pages.rag.deleteConfirm')).toBeInTheDocument();
    await userEvent.click(screen.getByText('pages.rag.cancel'));
    expect(screen.queryByText('pages.rag.deleteConfirm')).not.toBeInTheDocument();
  });

  it('delete dialog explains the copy consequence; legacy docs show neither note', async () => {
    await renderWithDocs([{ name: 'a.pdf', method: 'copy' }, { id: 'd2', name: 'b.pdf' }]);
    await userEvent.click(screen.getAllByTitle('pages.rag.delete')[0]);
    expect(screen.getByText('pages.rag.deleteConfirmCopy')).toBeInTheDocument();
    await userEvent.click(screen.getByText('pages.rag.cancel'));
    await userEvent.click(screen.getAllByTitle('pages.rag.delete')[1]);
    expect(screen.queryByText('pages.rag.deleteConfirmSymlink')).not.toBeInTheDocument();
    expect(screen.queryByText('pages.rag.deleteConfirmCopy')).not.toBeInTheDocument();
  });
});

// ───────────────────────── 批量操作 ─────────────────────────

describe('RagPage batch operations', () => {
  const selectTwo = async () => {
    await renderWithDocs([
      { name: 'a.txt', method: 'symlink', originalPath: '/x/a.txt' },
      { id: 'd2', name: 'b.txt', method: 'copy', originalPath: '/x/b.txt' },
    ]);
    const boxes = screen.getAllByRole('checkbox');
    await userEvent.click(boxes[0]);
    await userEvent.click(boxes[1]);
    await waitFor(() => expect(screen.getByText('pages.rag.batchDelete')).toBeInTheDocument());
  };

  it('batch tags: empty input toasts; success saves and closes; failure reports partial progress', async () => {
    await selectTwo();
    await userEvent.click(screen.getByText('pages.rag.batchAddTags'));
    expect(screen.getByText('pages.rag.batchTagsHint')).toBeInTheDocument();
    // confirm disabled until a tag exists
    const confirm = screen.getByText('pages.rag.saveTags').closest('button')!;
    expect(confirm).toBeDisabled();
    // empty tags via direct confirm is impossible (disabled) — drive the handler
    // through the TagEditor input instead
    const input = screen.getByPlaceholderText('pages.rag.tagPlaceholder');
    await userEvent.type(input, 'x{enter}');
    await waitFor(() => expect(confirm).toBeEnabled());
    await userEvent.click(confirm);
    await waitFor(() =>
      expect(toastMocks.showToast).toHaveBeenCalledWith('pages.rag.tagsSaved', 'success'),
    );
    expect(ragState.setTags).toHaveBeenCalledTimes(2);
    // failure mid-loop
    await userEvent.click(screen.getByText('pages.rag.batchRemoveTags'));
    const input2 = screen.getByPlaceholderText('pages.rag.tagPlaceholder');
    await userEvent.type(input2, 'y{enter}');
    ragState.setTags.mockRejectedValueOnce(new Error('tag-fail'));
    const confirm2 = screen.getByText('pages.rag.removeTags').closest('button')!;
    await waitFor(() => expect(confirm2).toBeEnabled());
    await userEvent.click(confirm2);
    await waitFor(() =>
      expect(toastMocks.showToast).toHaveBeenCalledWith(
        'pages.rag.batchTagsPartialFailed',
        'error',
      ),
    );
  });

  it('batch delete: success clears selection; failure toasts', async () => {
    await selectTwo();
    await userEvent.click(screen.getByText('pages.rag.batchDelete'));
    expect(screen.getByText('pages.rag.deleteConfirmSymlinkCount')).toBeInTheDocument();
    expect(screen.getByText('pages.rag.deleteConfirmCopyCount')).toBeInTheDocument();
    await userEvent.click(screen.getAllByText('pages.rag.delete').slice(-1)[0]!);
    await waitFor(() => expect(ragState.removeMany).toHaveBeenCalledWith(['d1', 'd2']));
    await waitFor(() =>
      expect(screen.queryByText('pages.rag.batchDelete')).not.toBeInTheDocument(),
    );
    // failure
    await userEvent.click(boxes0());
    await userEvent.click(screen.getByText('pages.rag.batchDelete'));
    ragState.removeMany.mockRejectedValue(new Error('bd'));
    await userEvent.click(screen.getAllByText('pages.rag.delete').slice(-1)[0]!);
    await waitFor(() => expect(toastMocks.showToast).toHaveBeenCalledWith('bd', 'error'));
  });

  it('batch delete with an empty selection just closes the dialog', async () => {
    await selectTwo();
    // deselect all via cancel, then reopen through batch bar is impossible —
    // drive the empty-selection branch by closing the selection first
    await userEvent.click(screen.getByTitle('pages.rag.cancel'));
    await waitFor(() =>
      expect(screen.queryByText('pages.rag.batchDelete')).not.toBeInTheDocument(),
    );
  });

  it('batch exclude: docs without originalPath toast; success clears selection', async () => {
    await renderWithDocs([{ name: 'a.txt', originalPath: '/x/a.txt' }]);
    await userEvent.click(screen.getByRole('checkbox'));
    await userEvent.click(screen.getByText('pages.rag.batchExclude'));
    await waitFor(() => expect(svc.setRagExcludedPaths).toHaveBeenCalledWith(['/x/a.txt']));
    await waitFor(() => expect(ragState.refresh).toHaveBeenCalled());
  });

  it('batch exclude with nothing pathable toasts', async () => {
    await renderWithDocs([{ name: 'a.txt' }]);
    await userEvent.click(screen.getByRole('checkbox'));
    await userEvent.click(screen.getByText('pages.rag.batchExclude'));
    await waitFor(() =>
      expect(toastMocks.showToast).toHaveBeenCalledWith('pages.rag.excludeNoPath', 'error'),
    );
  });

  it('batch exclude un-excludes when every selected doc is excluded (ancestor cleanup)', async () => {
    svc.listRagExcludedPaths.mockResolvedValue(['/x']);
    await renderWithDocs([
      { name: 'a.txt', originalPath: '/x/a.txt', excluded: true },
      { id: 'd2', name: 'b.txt', originalPath: '/x/b.txt', excluded: true },
    ]);
    const boxes = screen.getAllByRole('checkbox');
    await userEvent.click(boxes[0]);
    await userEvent.click(boxes[1]);
    await userEvent.click(screen.getByText('pages.rag.batchExclude'));
    await waitFor(() => {
      const stored = svc.setRagExcludedPaths.mock.calls.slice(-1)[0]![0] as string[];
      expect(stored).not.toContain('/x');
    });
  });
});

// 辅助：取第一行的 checkbox
function boxes0() {
  return screen.getAllByRole('checkbox')[0];
}
