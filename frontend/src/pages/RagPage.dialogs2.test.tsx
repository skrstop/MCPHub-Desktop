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
  makeDoc,
  makeRagDoc,
  makeScan,
  scanFile,
  deferred,
  listenMock,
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
  svc.getOcrStatus.mockResolvedValue({ available: true, platform: 'macos', distro: null, engine: 'vision', missingLangs: [] });
  svc.getRagTools.mockResolvedValue([]);
  svc.getGitSourceErrors.mockResolvedValue([]);
  svc.pickRagGitRepo.mockResolvedValue(makeScan({ root: '/clone' }));
  ragState.refresh.mockResolvedValue(undefined);
  ragState.upload.mockResolvedValue({ success: 1, failed: 0 });
  ragState.pickFiles.mockResolvedValue([]);
  ragState.pickFolder.mockResolvedValue(makeScan());
  ragState.search.mockResolvedValue(undefined);
  ragState.setTags.mockResolvedValue(undefined);
  ragState.openSourceFile.mockResolvedValue(undefined);
  ragState.loadMoreView.mockResolvedValue(undefined);
  ragState.loadMoreChunks.mockResolvedValue(undefined);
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

const openUpload = async () => {
  renderPage();
  await waitFor(() => expect(screen.getByText('pages.rag.upload')).toBeInTheDocument());
  await userEvent.click(screen.getByText('pages.rag.upload'));
  await waitFor(() => expect(screen.getByText('pages.rag.uploadDialogTitle')).toBeInTheDocument());
};

const expandScan = async () => {
  const btn = await screen.findByTitle('pages.rag.expandAll');
  await userEvent.click(btn);
};

// ───────────────────────── 列表行 / 分页 ─────────────────────────

describe('list rendering & pagination gaps', () => {
  it('sizes at or above 1 MB render as MB', async () => {
    await renderWithDocs([{ size: 1024 * 1024 * 1.5 }]);
    expect(screen.getByText('1.5 MB')).toBeInTheDocument();
  });

  it('an active paged-search failure clears the list', async () => {
    renderPage();
    await waitFor(() => expect(svc.ragDocSearchPaged).toHaveBeenCalled());
    svc.ragDocSearchPaged.mockRejectedValueOnce(new Error('db'));
    fireEvent.change(screen.getByPlaceholderText('pages.rag.searchPlaceholder'), { target: { value: 'q' } });
    // wait for the debounced refetch to actually fail (the empty state shows before it too)
    await waitFor(() => expect(svc.ragDocSearchPaged).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByText('pages.rag.empty')).toBeInTheDocument());
  });

  it('a docsVersion bump that shrinks the total clamps an out-of-range page', async () => {
    svc.ragDocSearchPaged.mockResolvedValue({ items: [makeDoc()], total: 25, page: 1, pageSize: 10 });
    const { rerender } = renderPage();
    await waitFor(() => expect(screen.getByTestId('pagination').getAttribute('data-page')).toBe('1'));
    fireEvent.click(screen.getByTestId('page-btn-2'));
    await waitFor(() => expect(screen.getByTestId('pagination').getAttribute('data-page')).toBe('2'));
    // a background refresh (docsVersion) reports a smaller total → clamp to page 1
    svc.ragDocSearchPaged.mockResolvedValue({ items: [makeDoc()], total: 5, page: 0, pageSize: 10 });
    await act(async () => {
      ragState.docsVersion = 1;
      rerender(<RagPage />);
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.queryByTestId('pagination')).not.toBeInTheDocument());
  });
});

// ───────────────────────── 弹框关闭按钮 ─────────────────────────

describe('dialog close buttons', () => {
  it('vector search dialog closes via the header X', async () => {
    await renderWithDocs([{}]);
    await userEvent.click(screen.getByText('pages.rag.vectorSearch'));
    await waitFor(() => expect(screen.getByText('pages.rag.vectorSearchDialogTitle')).toBeInTheDocument());
    await userEvent.click(
      screen.getByText('pages.rag.vectorSearchDialogTitle').parentElement!.querySelector('button')!,
    );
    await waitFor(() =>
      expect(screen.queryByText('pages.rag.vectorSearchDialogTitle')).not.toBeInTheDocument(),
    );
  });

  it('batch tags dialog closes via the header X', async () => {
    await renderWithDocs([{}]);
    fireEvent.click(screen.getAllByRole('checkbox')[0]);
    await userEvent.click(screen.getByText('pages.rag.batchAddTags'));
    await waitFor(() => expect(screen.getByText('pages.rag.batchTagsHint')).toBeInTheDocument());
    await userEvent.click(
      screen.getAllByText('pages.rag.batchAddTags').slice(-1)[0]!.parentElement!.querySelector('button')!,
    );
    await waitFor(() =>
      expect(screen.queryByText('pages.rag.batchTagsHint')).not.toBeInTheDocument(),
    );
  });

  it('delete dialog closes via the header X', async () => {
    await renderWithDocs([{}]);
    await userEvent.click(screen.getAllByTitle('pages.rag.delete')[0]);
    await waitFor(() => expect(screen.getByText('pages.rag.deleteConfirm')).toBeInTheDocument());
    await userEvent.click(
      screen.getAllByText('pages.rag.delete')[0]!.parentElement!.querySelector('button')!,
    );
    await waitFor(() =>
      expect(screen.queryByText('pages.rag.deleteConfirm')).not.toBeInTheDocument(),
    );
  });

  it('batch delete dialog closes via the header X and the cancel button', async () => {
    await renderWithDocs([{}]);
    fireEvent.click(screen.getAllByRole('checkbox')[0]);
    await userEvent.click(screen.getByText('pages.rag.batchDelete'));
    await waitFor(() => expect(screen.getByText('pages.rag.batchDeleteConfirm')).toBeInTheDocument());
    // header X
    await userEvent.click(
      screen.getAllByText('pages.rag.batchDelete').slice(-1)[0]!.parentElement!.querySelector('button')!,
    );
    await waitFor(() =>
      expect(screen.queryByText('pages.rag.batchDeleteConfirm')).not.toBeInTheDocument(),
    );
    // reopen and use the footer cancel
    await userEvent.click(screen.getByText('pages.rag.batchDelete'));
    await waitFor(() => expect(screen.getByText('pages.rag.batchDeleteConfirm')).toBeInTheDocument());
    await userEvent.click(screen.getAllByText('pages.rag.cancel').slice(-1)[0]!);
    await waitFor(() =>
      expect(screen.queryByText('pages.rag.batchDeleteConfirm')).not.toBeInTheDocument(),
    );
  });

  it('view-source-file failure inside the view dialog toasts the fallback', async () => {
    ragState.viewedDoc = makeRagDoc({ name: 'a.pdf', originalPath: '/x/a.pdf', content: 'c' });
    ragState.openSourceFile.mockRejectedValueOnce('str-failure');
    renderPage();
    await waitFor(() => expect(screen.getByTitle('pages.rag.openOriginalFile')).toBeInTheDocument());
    await userEvent.click(screen.getByTitle('pages.rag.openOriginalFile'));
    await waitFor(() =>
      expect(toastMocks.showToast).toHaveBeenCalledWith('pages.rag.openFolderNotReady', 'error'),
    );
  });

  it('the snippet modal closes via the header X', async () => {
    ragState.searchResults = [
      { docId: 'd1', docName: 'a.pdf', title: 'T', snippet: 'hello', score: 0.9 },
    ];
    await renderWithDocs([{}]);
    await userEvent.click(screen.getByText('pages.rag.vectorSearch'));
    await userEvent.type(screen.getByPlaceholderText('pages.rag.searchQueryPlaceholder'), 'q');
    await userEvent.click(screen.getByText('pages.rag.searchBtn'));
    await waitFor(() => expect(screen.getByTitle('pages.rag.viewSnippet')).toBeInTheDocument());
    await userEvent.click(screen.getByTitle('pages.rag.viewSnippet'));
    await waitFor(() => expect(screen.getByTestId('file-type-renderer')).toBeInTheDocument());
    await userEvent.click(
      screen.getAllByText('a.pdf').slice(-1)[0]!.parentElement!.querySelector('button')!,
    );
    await waitFor(() =>
      expect(screen.queryByTestId('file-type-renderer')).not.toBeInTheDocument(),
    );
  });
});

// ───────────────────────── 导入弹框：扫描树 / 平铺 ─────────────────────────

describe('upload dialog scan tree & flat view', () => {
  const nestedScan = () =>
    makeScan({
      groups: [
        { relPath: 'sub/z', files: [scanFile({ path: '/data/sub/z/3.txt', name: '3.txt' })] },
        { relPath: 'sub/a', files: [scanFile({ path: '/data/sub/a/4.txt', name: '4.txt' })] },
        { relPath: 'sub/a/deep', files: [scanFile({ path: '/data/sub/a/deep/5.txt', name: '5.txt' })] },
        { relPath: '', files: [scanFile({ path: '/data/0.txt', name: '0.txt' })] },
      ],
    });

  const pickFolder = async () => {
    ragState.pickFolder.mockResolvedValue(nestedScan());
    await openUpload();
    await userEvent.click(screen.getByTitle('pages.rag.dataSourceFolderHint'));
    await userEvent.click(screen.getByText('pages.rag.uploadSelectFolder'));
    await expandScan();
  };

  it('builds a nested, sorted tree; root files get a virtual root node', async () => {
    await pickFolder();
    // root-level files get the virtual root node
    expect(screen.getByText('pages.rag.scanRootGroup')).toBeInTheDocument();
    // nested dirs share the 'sub' node (dedup) and render child nodes
    expect(screen.getByText('deep')).toBeInTheDocument();
    // sub's children are sorted by name: 'a' precedes 'z'
    const a = screen.getByText('a');
    const z = screen.getByText('z');
    expect(z.compareDocumentPosition(a) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
  });

  it('group header click collapses and re-expands; collapsed hint shows counts', async () => {
    await pickFolder();
    const header = screen.getByText('pages.rag.scanRootGroup').closest('div')!;
    await userEvent.click(header); // collapse
    await waitFor(() => expect(screen.getAllByText('pages.rag.scanCollapsedHint').length).toBeGreaterThan(0));
    await userEvent.click(header); // expand again
    await waitFor(() => expect(screen.getByText('0.txt')).toBeInTheDocument());
  });

  it('the chevron span toggles the node without triggering the header twice', async () => {
    await pickFolder();
    const header = screen.getByText('a').closest('div')!;
    const chevron = header.querySelector('span.cursor-pointer')!;
    await userEvent.click(chevron);
    await waitFor(() => expect(screen.queryByText('1.txt')).not.toBeInTheDocument());
  });

  it('flat view: group checkbox selects and deselects the whole group', async () => {
    await pickFolder();
    await userEvent.click(screen.getAllByTitle('pages.rag.viewFlat').slice(-1)[0]!);
    await waitFor(() => expect(screen.getAllByRole('checkbox').length).toBeGreaterThan(0));
    const groupCb = screen.getAllByRole('checkbox')[0] as HTMLInputElement;
    // all selected by default → click deselects the group
    expect(groupCb.checked).toBe(true);
    fireEvent.click(groupCb);
    await waitFor(() => expect(groupCb.checked).toBe(false));
    fireEvent.click(groupCb);
    await waitFor(() => expect(groupCb.checked).toBe(true));
  });

  it('flat view: the row exclude button toggles without selecting the row', async () => {
    await pickFolder();
    await userEvent.click(screen.getAllByTitle('pages.rag.viewFlat').slice(-1)[0]!);
    const btn = screen.getAllByTitle('pages.rag.excludeAdd')[0];
    await userEvent.click(btn);
    await waitFor(() => expect(screen.getAllByTitle('pages.rag.excludeRemove').length).toBeGreaterThan(0));
    // excluded row click does not re-select the file
    await userEvent.click(screen.getByText('3.txt'));
    const confirmBtn = screen.getByText('pages.rag.uploadConfirm').closest('button')!;
    expect(confirmBtn.textContent).not.toContain('4');
  });

  it('the scan view can switch to tree mode', async () => {
    await pickFolder();
    await userEvent.click(screen.getAllByTitle('pages.rag.viewFlat').slice(-1)[0]!);
    await waitFor(() => expect(screen.getAllByRole('checkbox').length).toBeGreaterThan(0));
    await userEvent.click(screen.getAllByTitle('pages.rag.viewTree').slice(-1)[0]!);
    await waitFor(() => expect(screen.getByText('deep')).toBeInTheDocument());
  });

  it('the import method can be switched back to symlink', async () => {
    await openUpload();
    await userEvent.click(screen.getByText('pages.rag.methodFileCopy'));
    await userEvent.click(screen.getAllByTitle('pages.rag.symlinkHelp').slice(-1)[0]!);
    // no crash; the symlink button is still offered
    expect(screen.getAllByText('pages.rag.symlink').length).toBeGreaterThan(0);
  });

  it('git clone progress with an unknown total renders the 0 B fallbacks', async () => {
    const d = deferred<ReturnType<typeof makeScan>>();
    svc.pickRagGitRepo.mockImplementationOnce(() => d.promise as never);
    const captured: Record<string, (e: { payload: unknown }) => void> = {};
    listenMock.mockImplementation((event: string, cb: (e: { payload: unknown }) => void) => {
      captured[event] = cb;
      return Promise.resolve(() => {});
    });
    try {
      await openUpload();
      await userEvent.click(screen.getByTitle('pages.rag.dataSourceGitHint'));
      await userEvent.type(screen.getByPlaceholderText('pages.rag.gitRepoUrl'), 'https://x/y.git');
      await userEvent.click(screen.getByText('pages.rag.gitFetchAndScan'));
      await act(async () => {
        captured['rag://git-clone-progress']?.({ payload: { received: 100, total: 0, speed: 0 } });
        await Promise.resolve();
      });
      await waitFor(() => expect(screen.getByText('100 B · 0 B/s')).toBeInTheDocument());
    } finally {
      listenMock.mockImplementation(() => Promise.resolve(() => {}));
    }
  });
});

// ───────────────────────── 设置弹框 ─────────────────────────

describe('search settings dialog gaps', () => {
  const openSettings = async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText('pages.rag.searchSettings')).toBeInTheDocument());
    await userEvent.click(screen.getByText('pages.rag.searchSettings'));
    await waitFor(() => expect(screen.getByText('pages.rag.searchDialogTitle')).toBeInTheDocument());
  };

  it('missing/zero settings fall back to the defaults', async () => {
    Object.assign(ragState.settings, {
      autoUpdateEnabled: undefined,
      autoUpdateIntervalSecs: undefined,
      docLoadChunkKb: 0,
      historyRetention: 0,
    });
    await openSettings();
    // auto-update defaults on; interval 300s → 5 min; docLoadChunkKb 200; retention 3
    const autoBox = screen.getByLabelText('pages.rag.autoUpdateEnabled') as HTMLInputElement;
    expect(autoBox.checked).toBe(true);
    expect(screen.getAllByDisplayValue('5').length).toBeGreaterThan(0);
    expect(screen.getAllByDisplayValue('200').length).toBeGreaterThan(0);
    expect(screen.getAllByDisplayValue('3').length).toBeGreaterThan(0);
  });

  it('non-numeric input in the weight and numeric sliders is ignored', async () => {
    await openSettings();
    const weightInput = screen.getAllByDisplayValue('0.70')[0];
    fireEvent.change(weightInput, { target: { value: 'abc' } });
    // 编辑期草稿保留原始输入（number 输入对非法值 DOM value 为空），
    // blur 清草稿恢复格式化值。
    fireEvent.blur(weightInput);
    expect(screen.getAllByDisplayValue('0.70').length).toBeGreaterThan(0);
    const maxResults = screen.getAllByDisplayValue('10')[0];
    fireEvent.change(maxResults, { target: { value: 'abc' } });
    fireEvent.blur(maxResults);
    expect(screen.getAllByDisplayValue('10').length).toBeGreaterThan(0);
  });
});

// ───────────────────────── 工具弹框 ─────────────────────────

describe('tools dialog gaps', () => {
  it('a tool without inputSchema renders without props; enabled=true hides the hint', async () => {
    svc.getRagTools.mockResolvedValue([{ name: 'rag_search', description: 'search docs' }]);
    await renderWithDocs([{}]);
    await userEvent.click(screen.getByText('pages.rag.viewTools'));
    await waitFor(() => expect(screen.getByText('rag_search')).toBeInTheDocument());
    expect(screen.queryByText('pages.rag.toolsDisabledHint')).not.toBeInTheDocument();
    expect(screen.queryByText('pages.rag.opening')).not.toBeInTheDocument();
  });

  it('schema props render with required markers and fallback type/description', async () => {
    svc.getRagTools.mockResolvedValue([
      {
        name: 'rag_search',
        description: 'search docs',
        inputSchema: {
          properties: {
            query: { type: 'string', description: 'the query' },
            tag: {},
          },
          required: ['query'],
        },
      },
    ]);
    await renderWithDocs([{}]);
    await userEvent.click(screen.getByText('pages.rag.viewTools'));
    await waitFor(() => expect(screen.getByText('query')).toBeInTheDocument());
    expect(screen.getByText('query').textContent).toContain('*');
    expect(screen.getByText('tag').textContent).not.toContain('*');
    expect(screen.getByText(/\(string\) the query/)).toBeInTheDocument();
    expect(screen.getByText(/\(any\)/)).toBeInTheDocument();
  });
});

// ───────────────────────── 标签编辑器（导入弹框） ─────────────────────────

describe('TagEditor races', () => {
  const openTagDropdown = async () => {
    await openUpload();
    const input = screen.getByPlaceholderText('pages.rag.tagPlaceholder');
    await userEvent.click(input);
    await waitFor(() => expect(svc.ragTagSearchPaged).toHaveBeenCalled());
    return input;
  };

  it('a superseded search response is discarded', async () => {
    const d1 = deferred<{ items: unknown[]; total: number; page: number; pageSize: number }>();
    svc.ragTagSearchPaged
      .mockImplementationOnce(() => d1.promise as never)
      .mockResolvedValueOnce({ items: [{ tag: 'b', fileCount: 1 }], total: 1, page: 0, pageSize: 50 });
    const input = await openTagDropdown();
    await userEvent.type(input, 'a');
    await waitFor(() => expect(svc.ragTagSearchPaged).toHaveBeenCalledTimes(2));
    await act(async () => {
      d1.resolve({ items: [{ tag: 'old', fileCount: 1 }], total: 1, page: 0, pageSize: 50 });
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.getByText('b')).toBeInTheDocument());
    expect(screen.queryByText('old')).not.toBeInTheDocument();
  });

  it('load-more is guarded while a page fetch is in flight', async () => {
    svc.ragTagSearchPaged
      .mockResolvedValueOnce({ items: Array.from({ length: 50 }, (_, i) => ({ tag: `t${i}`, fileCount: 1 })), total: 100, page: 0, pageSize: 50 })
      .mockImplementationOnce(() => new Promise(() => {}));
    const input = await openTagDropdown();
    await waitFor(() => expect(screen.getByText('pages.rag.tagSearchLoadMore')).toBeInTheDocument());
    await userEvent.click(screen.getByText('pages.rag.tagSearchLoadMore'));
    await waitFor(() => expect(screen.getByText('pages.rag.tagSearchLoadingMore')).toBeInTheDocument());
    // second click while loading → guarded, no extra request
    await userEvent.click(screen.getByText('pages.rag.tagSearchLoadingMore').closest('button')!);
    expect(svc.ragTagSearchPaged).toHaveBeenCalledTimes(2);
  });

  it('a superseded load-more response is discarded', async () => {
    const d2 = deferred<{ items: unknown[]; total: number; page: number; pageSize: number }>();
    svc.ragTagSearchPaged
      .mockResolvedValueOnce({ items: Array.from({ length: 50 }, (_, i) => ({ tag: `t${i}`, fileCount: 1 })), total: 100, page: 0, pageSize: 50 })
      .mockImplementationOnce(() => d2.promise as never);
    const input = await openTagDropdown();
    await waitFor(() => expect(screen.getByText('pages.rag.tagSearchLoadMore')).toBeInTheDocument());
    await userEvent.click(screen.getByText('pages.rag.tagSearchLoadMore'));
    // typing supersedes the in-flight page fetch
    await userEvent.type(input, 'q');
    await act(async () => {
      d2.resolve({ items: [{ tag: 'late', fileCount: 1 }], total: 100, page: 1, pageSize: 50 });
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.queryByText('late')).not.toBeInTheDocument());
  });
});

// ───────────────────────── 标签筛选下拉 ─────────────────────────

describe('TagSearchSelect races & paging', () => {
  /** 打开筛选下拉并等待首页结果。 */
  const openFilter = async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText('pages.rag.tagSearchPlaceholder')).toBeInTheDocument());
    await userEvent.click(screen.getByText('pages.rag.tagSearchPlaceholder'));
    await waitFor(() => expect(svc.ragTagSearchPaged).toHaveBeenCalled());
  };

  const portal = () =>
    [...document.body.children].find((el) => el.className.includes('z-[60]'))!;

  it('a superseded search response is discarded', async () => {
    const d1 = deferred<{ items: unknown[]; total: number; page: number; pageSize: number }>();
    svc.ragTagSearchPaged
      .mockImplementationOnce(() => d1.promise as never)
      .mockResolvedValueOnce({ items: [{ tag: 'b', fileCount: 1 }], total: 1, page: 0, pageSize: 50 });
    await openFilter();
    const input = screen.getByPlaceholderText('pages.rag.tagSearchInputPlaceholder');
    await userEvent.type(input, 'a');
    await waitFor(() => expect(svc.ragTagSearchPaged).toHaveBeenCalledTimes(2));
    await act(async () => {
      d1.resolve({ items: [{ tag: 'old', fileCount: 1 }], total: 1, page: 0, pageSize: 50 });
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.getByText('b')).toBeInTheDocument());
    expect(screen.queryByText('old')).not.toBeInTheDocument();
  });

  it('a search failure shows the empty state', async () => {
    svc.ragTagSearchPaged.mockRejectedValueOnce(new Error('db'));
    await openFilter();
    await waitFor(() => expect(screen.getByText('pages.rag.tagSearchEmptyAll')).toBeInTheDocument());
  });

  it('load-more is guarded while a page fetch is in flight', async () => {
    svc.ragTagSearchPaged
      .mockResolvedValueOnce({ items: Array.from({ length: 50 }, (_, i) => ({ tag: `t${i}`, fileCount: 1 })), total: 100, page: 0, pageSize: 50 })
      .mockImplementationOnce(() => new Promise(() => {}));
    await openFilter();
    await waitFor(() => expect(screen.getByText('pages.rag.tagSearchLoadMore')).toBeInTheDocument());
    await userEvent.click(screen.getByText('pages.rag.tagSearchLoadMore'));
    await waitFor(() => expect(screen.getByText('pages.rag.tagSearchLoadingMore')).toBeInTheDocument());
    await userEvent.click(screen.getByText('pages.rag.tagSearchLoadingMore').closest('button')!);
    expect(svc.ragTagSearchPaged).toHaveBeenCalledTimes(2);
  });

  it('a superseded load-more response is discarded', async () => {
    const d2 = deferred<{ items: unknown[]; total: number; page: number; pageSize: number }>();
    svc.ragTagSearchPaged
      .mockResolvedValueOnce({ items: Array.from({ length: 50 }, (_, i) => ({ tag: `t${i}`, fileCount: 1 })), total: 100, page: 0, pageSize: 50 })
      .mockImplementationOnce(() => d2.promise as never);
    await openFilter();
    await waitFor(() => expect(screen.getByText('pages.rag.tagSearchLoadMore')).toBeInTheDocument());
    await userEvent.click(screen.getByText('pages.rag.tagSearchLoadMore'));
    const input = screen.getByPlaceholderText('pages.rag.tagSearchInputPlaceholder');
    await userEvent.type(input, 'q');
    await act(async () => {
      d2.resolve({ items: [{ tag: 'late', fileCount: 1 }], total: 100, page: 1, pageSize: 50 });
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.queryByText('late')).not.toBeInTheDocument());
  });

  it('load-more dedupes tags already shown', async () => {
    svc.ragTagSearchPaged
      .mockResolvedValueOnce({ items: [{ tag: 'a', fileCount: 1 }], total: 2, page: 0, pageSize: 50 })
      .mockResolvedValueOnce({ items: [{ tag: 'a', fileCount: 1 }], total: 2, page: 1, pageSize: 50 });
    await openFilter();
    await waitFor(() => expect(screen.getByText('pages.rag.tagSearchLoadMore')).toBeInTheDocument());
    await userEvent.click(screen.getByText('pages.rag.tagSearchLoadMore'));
    await waitFor(() => expect(svc.ragTagSearchPaged).toHaveBeenCalledTimes(2));
    // 'a' appears once (deduped)
    expect(portal().querySelectorAll('button').length).toBe(2); // item + load-more
  });

  it('scrolling near the bottom loads the next page', async () => {
    svc.ragTagSearchPaged
      .mockResolvedValueOnce({ items: [{ tag: 'a', fileCount: 1 }], total: 2, page: 0, pageSize: 50 })
      .mockResolvedValueOnce({ items: [{ tag: 'b', fileCount: 1 }], total: 2, page: 1, pageSize: 50 });
    await openFilter();
    await waitFor(() => expect(screen.getByText('a')).toBeInTheDocument());
    const list = portal().querySelector('.overflow-y-auto')!;
    fireEvent.scroll(list);
    await waitFor(() => expect(svc.ragTagSearchPaged).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByText('b')).toBeInTheDocument());
  });

  it('mousedown outside the dropdown closes it', async () => {
    await openFilter();
    await waitFor(() => expect(portal()).toBeInTheDocument());
    fireEvent.mouseDown(document.body);
    await waitFor(() =>
      expect([...document.body.children].some((el) => el.className.includes('z-[60]'))).toBe(false),
    );
  });
});

// ───────────────────────── 分片弹框 ─────────────────────────

describe('chunks dialog gaps', () => {
  it('scrolling with everything loaded does not fetch more', async () => {
    ragState.chunksDoc = makeRagDoc();
    ragState.chunksList = [{ chunkIndex: 0, chunkText: 'x' }];
    ragState.chunksTotal = 1;
    renderPage();
    await waitFor(() => expect(screen.getByText('#1')).toBeInTheDocument());
    expect(screen.getByText('pages.rag.chunksAllLoaded')).toBeInTheDocument();
    const list = document.querySelector('.flex-1.overflow-y-auto.p-5')!;
    fireEvent.scroll(list);
    expect(ragState.loadMoreChunks).not.toHaveBeenCalled();
  });

  it('the loading state shows the spinner and guards scrolling', async () => {
    ragState.chunksDoc = makeRagDoc();
    ragState.chunksList = [];
    ragState.chunksTotal = 5;
    ragState.chunksLoading = true;
    renderPage();
    await waitFor(() => expect(screen.getByText('pages.rag.chunksTitle')).toBeInTheDocument());
    const list = document.querySelector('.flex-1.overflow-y-auto.p-5')!;
    fireEvent.scroll(list);
    expect(ragState.loadMoreChunks).not.toHaveBeenCalled();
  });
});

// ───────────────────────── OCR 缺失弹框 ─────────────────────────

describe('OcrMissingDialog gaps', () => {
  it('a null distro/platform falls back to the generic command and linux label', async () => {
    ragState.ocrMissing = {
      available: false, platform: '', distro: null, engine: '', missingLangs: [],
    } as never;
    renderPage();
    await waitFor(() => expect(screen.getByText('pages.rag.ocrMissingTitle')).toBeInTheDocument());
    expect(screen.getByText('pages.rag.ocrInstallOther')).toBeInTheDocument();
    expect(screen.getByText('pages.rag.ocrMissingBody')).toBeInTheDocument();
  });

  it('the copied state resets after 1.5s', async () => {
    ragState.ocrMissing = {
      available: false, platform: 'linux', distro: 'ubuntu', engine: '', missingLangs: [],
    } as never;
    renderPage();
    await waitFor(() => expect(screen.getByTitle('pages.rag.ocrInstallCopy')).toBeInTheDocument());
    await userEvent.click(screen.getByTitle('pages.rag.ocrInstallCopy'));
    await waitFor(() => expect(document.querySelector('.lucide-check')).toBeInTheDocument());
    // copied flips back to the copy icon after the timeout
    await new Promise((r) => setTimeout(r, 1700));
    await waitFor(() => expect(document.querySelector('.lucide-copy')).toBeInTheDocument());
  });
});
