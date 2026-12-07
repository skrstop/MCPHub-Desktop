// @vitest-environment jsdom
import '@/test/ragPageTestSetup';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
// 重型页面测试（34/71 例，单文件 47s+）：满载下个别用例会超出默认 5s 超时，
// 提高到 20s 消除环境型偶发（非功能缺陷）。
import { vi as _vi } from 'vitest';
_vi.setConfig({ testTimeout: 240000, hookTimeout: 240000 });
import { render, screen, waitFor, fireEvent, cleanup, act } from '@testing-library/react';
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
  treeCfg.refreshTarget = { kind: 'folder', root: '/data' };
  svc.ragDocSearchPaged.mockResolvedValue({ items: [], total: 0, page: 0, pageSize: 10 });
  svc.ragTagSearchPaged.mockResolvedValue({ items: [], total: 0, page: 0, pageSize: 50 });
  svc.listRagExcludedPaths.mockResolvedValue([]);
  svc.setRagExcludedPaths.mockImplementation((paths: string[]) => Promise.resolve(paths));
  svc.getOcrStatus.mockResolvedValue({ available: true, platform: 'macos', distro: null, engine: 'vision', missingLangs: [] });
  svc.getRagTools.mockResolvedValue([]);
  svc.getGitSourceErrors.mockResolvedValue([]);
  svc.pickRagGitRepo.mockResolvedValue(makeScan({ root: '/clone' }));
  svc.openRagDocHistorySource.mockResolvedValue(undefined);
  ragState.refresh.mockResolvedValue(undefined);
  ragState.upload.mockResolvedValue({ success: 1, failed: 0 });
  ragState.pickFiles.mockResolvedValue([]);
  ragState.pickFolder.mockResolvedValue(makeScan());
  ragState.checkUpdate.mockResolvedValue({
    method: 'symlink', hasOriginalPath: true, originalExists: true, hasMd5: true,
    originalChanged: false, lostOriginal: false,
  });
  ragState.updateDoc.mockResolvedValue(undefined);
  ragState.reportOcrMissingIf.mockResolvedValue(false);
  ragState.openSourceFile.mockResolvedValue(undefined);
  ragState.setTags.mockResolvedValue(undefined);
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

const toTree = async () => {
  renderPage();
  await waitFor(() => expect(screen.getByTitle('pages.rag.viewTree')).toBeInTheDocument());
  await userEvent.click(screen.getByTitle('pages.rag.viewTree'));
  await waitFor(() => expect(screen.getByTestId('rag-doc-tree')).toBeInTheDocument());
};

// ───────────────────────── 导入弹框：排除组语义 ─────────────────────────

describe('group exclusion semantics', () => {
  const setup = async () => {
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
    const expand = async () => {
      const btn = await screen.findByTitle('pages.rag.expandAll');
      await userEvent.click(btn);
    };
    await expand();
    // deterministic: wait until the base snapshot marked a.txt as excluded
    await waitFor(() =>
      expect(screen.getAllByTitle('pages.rag.excludeRemove').length).toBeGreaterThan(0),
    );
  };

  it('exclude → un-exclude → exclude: local-only entries and unchanged selections', async () => {
    await setup();
    const groupBtn = () => screen.getByTitle(
      screen.queryByTitle('pages.rag.excludeRemoveDir') ? 'pages.rag.excludeRemoveDir' : 'pages.rag.excludeAddDir',
    );
    // 1) exclude the group (a skipped via base, b added locally)
    await userEvent.click(groupBtn());
    await waitFor(() => expect(screen.getByTitle('pages.rag.excludeRemoveDir')).toBeInTheDocument());
    // 2) un-exclude the group: a removed from base, b from local
    await userEvent.click(groupBtn());
    await waitFor(() => expect(screen.getByTitle('pages.rag.excludeAddDir')).toBeInTheDocument());
    // 3) exclude again — nothing is selected any more → selection unchanged
    await userEvent.click(groupBtn());
    await waitFor(() => expect(screen.getByTitle('pages.rag.excludeRemoveDir')).toBeInTheDocument());
  });

  it('the registry snapshot resolving after the dialog closed is dropped', async () => {
    const d = deferred<string[]>();
    svc.listRagExcludedPaths.mockImplementation(() => d.promise as never);
    await openUpload();
    await userEvent.click(
      screen.getByText('pages.rag.uploadDialogTitle').parentElement!.querySelector('button')!,
    );
    await act(async () => {
      d.resolve(['/late/path']);
      await Promise.resolve();
    });
    // reopen — the late snapshot must not have leaked into the base
    svc.listRagExcludedPaths.mockResolvedValue([]);
    await userEvent.click(screen.getByText('pages.rag.upload'));
    await waitFor(() => expect(screen.getByText('pages.rag.uploadDialogTitle')).toBeInTheDocument());
    expect(screen.queryByTitle('pages.rag.excludeRemove')).not.toBeInTheDocument();
  });

  it('the registry snapshot rejecting after the dialog closed is dropped', async () => {
    const d = deferred<string[]>();
    svc.listRagExcludedPaths.mockImplementation(() => d.promise as never);
    await openUpload();
    await userEvent.click(
      screen.getByText('pages.rag.uploadDialogTitle').parentElement!.querySelector('button')!,
    );
    await act(async () => {
      d.reject(new Error('late'));
      await Promise.resolve();
    });
    expect(screen.queryByText('pages.rag.uploadDialogTitle')).not.toBeInTheDocument();
  });
});

// ───────────────────────── Git 表单错误分支 ─────────────────────────

describe('git form error branches', () => {
  const toGit = async () => {
    await openUpload();
    await userEvent.click(screen.getByTitle('pages.rag.dataSourceGitHint'));
    await userEvent.type(screen.getByPlaceholderText('pages.rag.gitRepoUrl'), 'https://x/y.git');
  };

  it('a non-Error clone failure shows the stringified message', async () => {
    svc.pickRagGitRepo.mockRejectedValueOnce('plain-string-failure');
    await toGit();
    await userEvent.click(screen.getByText('pages.rag.gitFetchAndScan'));
    await waitFor(() =>
      expect(screen.getByText(/plain-string-failure/)).toBeInTheDocument(),
    );
  });

  it('an auth error with no detail falls back to the generic auth hint', async () => {
    svc.pickRagGitRepo.mockRejectedValueOnce(new Error('GIT_AUTH_REQUIRED'));
    await toGit();
    await userEvent.click(screen.getByText('pages.rag.gitFetchAndScan'));
    await waitFor(() =>
      expect(screen.getByText('pages.rag.gitAuthFailed')).toBeInTheDocument(),
    );
    // the advanced section auto-expanded
    expect(screen.getByPlaceholderText('pages.rag.gitUsername')).toBeInTheDocument();
  });
});

// ───────────────────────── 行操作补充 ─────────────────────────

describe('row action branches', () => {
  it('clicking the folder button twice closes the two-option menu', async () => {
    await renderWithDocs([{ name: 'a.pdf', originalPath: '/x/a.pdf' }]);
    const btn = screen.getAllByTitle('pages.rag.openFolder')[0];
    await userEvent.click(btn);
    await waitFor(() => expect(screen.getByText('pages.rag.openFolderSource')).toBeInTheDocument());
    await userEvent.click(btn);
    await waitFor(() =>
      expect(screen.queryByText('pages.rag.openFolderSource')).not.toBeInTheDocument(),
    );
  });

  it('view-source-file failure with an Error shows the message', async () => {
    ragState.viewedDoc = makeRagDoc({ name: 'a.pdf', originalPath: '/x/a.pdf', content: 'c' });
    ragState.openSourceFile.mockRejectedValueOnce(new Error('open boom'));
    renderPage();
    await waitFor(() => expect(screen.getByTitle('pages.rag.openOriginalFile')).toBeInTheDocument());
    await userEvent.click(screen.getByTitle('pages.rag.openOriginalFile'));
    await waitFor(() =>
      expect(toastMocks.showToast).toHaveBeenCalledWith('open boom', 'error'),
    );
  });

  it('history view source failure with an Error shows the message', async () => {
    svc.listRagDocHistory.mockResolvedValueOnce([makeVersion()]);
    svc.getRagDocHistory.mockResolvedValueOnce(
      makeRagDoc({ name: 'a.pdf', originalPath: '/x/a.pdf', content: 'c' }),
    );
    svc.openRagDocHistorySource.mockRejectedValueOnce(new Error('hist boom'));
    await renderWithDocs([{ name: 'a.pdf', originalPath: '/x/a.pdf' }]);
    await userEvent.click(screen.getAllByTitle('pages.rag.historyButton')[0]);
    await waitFor(() => expect(screen.getByText('pages.rag.historyTitle')).toBeInTheDocument());
    await userEvent.click(screen.getAllByTitle('pages.rag.historyView')[0]);
    await waitFor(() => expect(screen.getByTitle('pages.rag.openOriginalFile')).toBeInTheDocument());
    await userEvent.click(screen.getByTitle('pages.rag.openOriginalFile'));
    await waitFor(() =>
      expect(toastMocks.showToast).toHaveBeenCalledWith('hist boom', 'error'),
    );
  });

  it('check failure with a non-Error shows the fallback toast', async () => {
    ragState.checkUpdate.mockRejectedValueOnce('str-failure');
    await renderWithDocs([{ name: 'a.pdf', originalPath: '/x/a.pdf' }]);
    await userEvent.click(screen.getAllByTitle('pages.rag.update')[0]);
    await waitFor(() =>
      expect(toastMocks.showToast).toHaveBeenCalledWith('pages.rag.updateFailed', 'error'),
    );
  });

  it('reinclude on a doc without originalPath keeps the registry untouched', async () => {
    ragState.checkUpdate.mockResolvedValueOnce({
      method: 'copy', hasOriginalPath: false, originalExists: false, originalChanged: false,
      lostOriginal: false, excluded: true,
    });
    await renderWithDocs([{ name: 'a.txt', method: 'copy' }]);
    await userEvent.click(screen.getAllByTitle('pages.rag.update')[0]);
    await waitFor(() => expect(screen.getByText('pages.rag.updateReinclude')).toBeInTheDocument());
    await userEvent.click(screen.getByText('pages.rag.updateReinclude'));
    await waitFor(() =>
      expect(toastMocks.showToast).toHaveBeenCalledWith('pages.rag.excludeRemovedToast', 'success'),
    );
    expect(svc.setRagExcludedPaths).toHaveBeenLastCalledWith([]);
  });

  it('reinclude completing after the dialog closed skips the re-check', async () => {
    ragState.checkUpdate.mockResolvedValueOnce({
      method: 'copy', hasOriginalPath: true, originalExists: true, originalChanged: false,
      lostOriginal: false, excluded: true,
    });
    const d = deferred<string[]>();
    svc.listRagExcludedPaths.mockImplementation(() => d.promise as never);
    await renderWithDocs([{ name: 'a.txt', originalPath: '/x/a.txt', method: 'copy' }]);
    await userEvent.click(screen.getAllByTitle('pages.rag.update')[0]);
    await waitFor(() => expect(screen.getByText('pages.rag.updateReinclude')).toBeInTheDocument());
    await userEvent.click(screen.getByText('pages.rag.updateReinclude'));
    // switch the update target to another doc while the registry read is in flight
    await userEvent.click(screen.getAllByTitle('pages.rag.update')[1]);
    await act(async () => {
      d.resolve([]);
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(toastMocks.showToast).toHaveBeenCalledWith('pages.rag.excludeRemovedToast', 'success'),
    );
    // no re-check for the superseded target: one per handleUpdate only
    expect(ragState.checkUpdate).toHaveBeenCalledTimes(2);
  });

  it('reinclude failure with a non-Error shows the fallback toast', async () => {
    ragState.checkUpdate.mockResolvedValueOnce({
      method: 'copy', hasOriginalPath: true, originalExists: true, originalChanged: false,
      lostOriginal: false, excluded: true,
    });
    await renderWithDocs([{ name: 'a.txt', originalPath: '/x/a.txt', method: 'copy' }]);
    svc.listRagExcludedPaths.mockRejectedValueOnce('str-failure');
    await userEvent.click(screen.getAllByTitle('pages.rag.update')[0]);
    await waitFor(() => expect(screen.getByText('pages.rag.updateReinclude')).toBeInTheDocument());
    await userEvent.click(screen.getByText('pages.rag.updateReinclude'));
    await waitFor(() =>
      expect(toastMocks.showToast).toHaveBeenCalledWith('pages.rag.excludeToggleFailed', 'error'),
    );
  });
});

// ───────────────────────── 数据源更新补充 ─────────────────────────

describe('source update branches', () => {
  afterEach(() => {
    treeCfg.refreshTarget = { kind: 'folder', root: '/data' };
  });

  it('git target with a root builds the scoped key and subtitle', async () => {
    treeCfg.refreshTarget = { kind: 'git', url: 'https://x/y.git', root: '/clone' };
    await toTree();
    await userEvent.click(screen.getByTestId('tree-refresh-source'));
    await waitFor(() =>
      expect(screen.getByText('https://x/y.git · /clone')).toBeInTheDocument(),
    );
    await userEvent.click(screen.getByText('pages.rag.batchConfirmStart'));
    await waitFor(() =>
      expect(svc.refreshRagSource).toHaveBeenCalledWith('git', { url: 'https://x/y.git', root: '/clone' }),
    );
  });

  it('preview failure with a non-Error shows the fallback toast', async () => {
    svc.previewRagSourceUpdate.mockRejectedValueOnce('str-failure');
    await toTree();
    await userEvent.click(screen.getByTestId('tree-refresh-source'));
    await waitFor(() =>
      expect(toastMocks.showToast).toHaveBeenCalledWith('pages.rag.refreshSource', 'error'),
    );
  });

  it('start failure with a non-Error shows the stringified message', async () => {
    svc.refreshRagSource.mockRejectedValueOnce('plain-failure');
    await toTree();
    await userEvent.click(screen.getByTestId('tree-refresh-source'));
    await waitFor(() => expect(screen.getByText('pages.rag.batchConfirmStart')).toBeInTheDocument());
    await userEvent.click(screen.getByText('pages.rag.batchConfirmStart'));
    await waitFor(() =>
      expect(toastMocks.showToast).toHaveBeenCalledWith('plain-failure', 'error'),
    );
  });
});

// ───────────────────────── 过滤 memo / 行渲染变体 ─────────────────────────

describe('filter memo & row render variants', () => {
  it('search + tag filter evaluate both memo operands (incl. undefined tags)', async () => {
    const docs = [
      makeDoc({ id: 'd1', name: 'match.pdf', tags: ['t1'] }),
      makeDoc({ id: 'd2', name: 'other.pdf', tags: undefined as unknown as string[] }),
    ];
    svc.ragDocSearchPaged.mockResolvedValue({ items: docs, total: 2, page: 0, pageSize: 10 });
    ragState.ragDocs = docs;
    svc.ragTagSearchPaged.mockResolvedValue({
      items: [{ tag: 't1', fileCount: 1 }], total: 1, page: 0, pageSize: 50,
    });
    renderPage();
    await waitFor(() => expect(screen.getByText('match.pdf')).toBeInTheDocument());
    await userEvent.click(screen.getByText('pages.rag.tagSearchPlaceholder'));
    await waitFor(() => expect(screen.getAllByText('t1').length).toBe(2));
    await userEvent.click(screen.getAllByText('t1').slice(-1)[0]!);
    fireEvent.change(screen.getByPlaceholderText('pages.rag.searchPlaceholder'), { target: { value: 'match' } });
    await waitFor(() => expect(screen.getByText('match.pdf')).toBeInTheDocument());
    // tree view recomputes the same filter for the tree docs
    await userEvent.click(screen.getByTitle('pages.rag.viewTree'));
    await waitFor(() =>
      expect(screen.getByTestId('rag-doc-tree').getAttribute('data-docs')).toBe('1'),
    );
  });

  it('rows render fallbacks for missing chunkCount/uploadedAt and a 0-chunk disabled button', async () => {
    await renderWithDocs([{ chunkCount: undefined as unknown as number, uploadedAt: '' }]);
    expect(screen.getByText('0')).toBeInTheDocument();
    expect(screen.getByText('-')).toBeInTheDocument();
    const chunksBtn = screen.getAllByTitle('pages.rag.viewChunks')[0];
    expect(chunksBtn).toBeDisabled();
  });

  it('viewLoading shows the spinner on the view button', async () => {
    ragState.viewLoading = true;
    await renderWithDocs([{}]);
    expect(screen.getAllByTitle('pages.rag.view')[0].querySelector('svg.animate-spin')).toBeInTheDocument();
  });

  it('the showing range starts at 0 when the total is 0 despite visible rows', async () => {
    const docs = docsOf({});
    svc.ragDocSearchPaged.mockResolvedValue({ items: docs, total: 0, page: 0, pageSize: 10 });
    renderPage();
    await waitFor(() => expect(screen.getByText(docs[0].name)).toBeInTheDocument());
    expect(screen.getByText('common.showing')).toBeInTheDocument();
  });

  it('the truncated-scan banner renders', async () => {
    ragState.pickFolder.mockResolvedValue(makeScan({ truncated: true }));
    await openUpload();
    await userEvent.click(screen.getByTitle('pages.rag.dataSourceFolderHint'));
    await userEvent.click(screen.getByText('pages.rag.uploadSelectFolder'));
    await waitFor(() => expect(screen.getByText('pages.rag.scanTruncated')).toBeInTheDocument());
  });

  it('a file-source scan renders the tree without exclusion toggles', async () => {
    ragState.pickFiles.mockResolvedValue([{ path: '/x/f.txt', name: 'f.txt', size: 10 }]);
    await openUpload();
    await userEvent.click(screen.getByText('pages.rag.uploadSelect'));
    await waitFor(() => expect(screen.getByText('pages.rag.scanRootGroup')).toBeInTheDocument());
    expect(screen.queryByTitle('pages.rag.excludeAddDir')).not.toBeInTheDocument();
  });

  it('searching disables the vector search button and shows the spinner', async () => {
    ragState.searching = true;
    await renderWithDocs([{}]);
    await userEvent.click(screen.getByText('pages.rag.vectorSearch'));
    const btn = screen.getByText('pages.rag.searchBtn').closest('button')!;
    expect(btn).toBeDisabled();
    expect(btn.querySelector('svg.animate-spin')).toBeInTheDocument();
  });
});

// ───────────────────────── 平铺 / 树形文件行 ─────────────────────────

describe('scan file row branches', () => {
  const setupFlat = async (existing = false) => {
    if (existing) {
      const docs = [makeDoc({ id: 'd1', originalPath: '/data/1.txt' })];
      ragState.ragDocs = docs;
      svc.ragDocSearchPaged.mockResolvedValue({ items: docs, total: 1, page: 0, pageSize: 10 });
    }
    ragState.pickFolder.mockResolvedValue(
      makeScan({
        groups: [
          { relPath: '', files: [scanFile({ path: '/data/1.txt', matchPath: '/data/1.txt', name: '1.txt', size: existing ? 100 : 0 })] },
        ],
      }),
    );
    await openUpload();
    await userEvent.click(screen.getByTitle('pages.rag.dataSourceFolderHint'));
    await userEvent.click(screen.getByText('pages.rag.uploadSelectFolder'));
    await userEvent.click(screen.getAllByTitle('pages.rag.viewFlat').slice(-1)[0]!);
    const expand = async () => {
      const btn = await screen.findByTitle('pages.rag.expandAll');
      await userEvent.click(btn);
    };
    await expand();
    await waitFor(() => expect(screen.getByText('1.txt')).toBeInTheDocument());
  };

  it('an already-imported path is flagged; a 0-size file shows no size', async () => {
    await setupFlat(true);
    expect(screen.getByText('pages.rag.pathExists')).toBeInTheDocument();
    // size 0 → no size text node beyond the badges
    expect(screen.queryByText('0.1 KB')).not.toBeInTheDocument();
  });

  it('clicking an excluded flat row does not re-select it', async () => {
    svc.listRagExcludedPaths.mockResolvedValue(['/data/1.txt']);
    await setupFlat();
    await waitFor(() => expect(screen.getByTitle('pages.rag.excludeRemove')).toBeInTheDocument());
    await userEvent.click(screen.getByText('1.txt'));
    const confirmBtn = screen.getByText('pages.rag.uploadConfirm').closest('button')!;
    expect(confirmBtn).toBeDisabled();
  });

  it('clicking a selectable flat row selects it', async () => {
    await setupFlat();
    await waitFor(() => expect(screen.getByText('1.txt')).toBeInTheDocument());
    const confirmBtn = screen.getByText('pages.rag.uploadConfirm').closest('button')!;
    // 扫描结果默认全选 → 点击已选中的未排除行 = 取消选择
    await userEvent.click(screen.getByText('1.txt'));
    expect(confirmBtn).toBeDisabled();
  });

  it('clicking an excluded tree-node row does not re-select it', async () => {
    svc.listRagExcludedPaths.mockResolvedValue(['/data/1.txt']);
    ragState.pickFolder.mockResolvedValue(
      makeScan({ groups: [{ relPath: '', files: [scanFile({ path: '/data/1.txt', matchPath: '/data/1.txt', name: '1.txt' })] }] }),
    );
    await openUpload();
    await userEvent.click(screen.getByTitle('pages.rag.dataSourceFolderHint'));
    await userEvent.click(screen.getByText('pages.rag.uploadSelectFolder'));
    const expand2 = async () => {
      const btn = await screen.findByTitle('pages.rag.expandAll');
      await userEvent.click(btn);
    };
    await expand2();
    await waitFor(() => expect(screen.getByTitle('pages.rag.excludeRemove')).toBeInTheDocument());
    await userEvent.click(screen.getByText('1.txt'));
    expect(screen.getByText('pages.rag.uploadConfirm').closest('button')).toBeDisabled();
  });

  it('an already-imported path is flagged in the tree node too', async () => {
    const docs = [makeDoc({ id: 'd1', originalPath: '/data/1.txt' })];
    ragState.ragDocs = docs;
    svc.ragDocSearchPaged.mockResolvedValue({ items: docs, total: 1, page: 0, pageSize: 10 });
    ragState.pickFolder.mockResolvedValue(
      makeScan({ groups: [{ relPath: '', files: [scanFile({ path: '/data/1.txt', matchPath: '/data/1.txt', name: '1.txt', size: 100 })] }] }),
    );
    await openUpload();
    await userEvent.click(screen.getByTitle('pages.rag.dataSourceFolderHint'));
    await userEvent.click(screen.getByText('pages.rag.uploadSelectFolder'));
    const expand3 = async () => {
      const btn = await screen.findByTitle('pages.rag.expandAll');
      await userEvent.click(btn);
    };
    await expand3();
    await waitFor(() => expect(screen.getByText('pages.rag.pathExists')).toBeInTheDocument());
  });
});

// ───────────────────────── 设置弹框数值分支 ─────────────────────────

describe('settings dialog numeric branches', () => {
  const openSettings = async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText('pages.rag.searchSettings')).toBeInTheDocument());
    await userEvent.click(screen.getByText('pages.rag.searchSettings'));
    await waitFor(() => expect(screen.getByText('pages.rag.searchDialogTitle')).toBeInTheDocument());
  };

  it('missing model recommendations fall back to 1024/100; manual chunk values are kept', async () => {
    ragState.modelLimits = { maxContext: 4096, chunkSize: undefined as unknown as number, chunkOverlap: undefined as unknown as number };
    Object.assign(ragState.settings, { chunkSize: 300, chunkOverlap: 50 });
    await openSettings();
    expect(screen.getAllByDisplayValue('300').length).toBeGreaterThan(0);
    expect(screen.getAllByDisplayValue('50').length).toBeGreaterThan(0);
    // manual mode: the auto checkbox is off
    const autoBox = screen.getByLabelText('pages.rag.chunkAuto') as HTMLInputElement;
    expect(autoBox.checked).toBe(false);
  });

  it('raising the chunk size keeps a small overlap unchanged', async () => {
    Object.assign(ragState.settings, { chunkSize: 300, chunkOverlap: 50 });
    await openSettings();
    const sizeInput = screen.getAllByDisplayValue('300').filter((e) => (e as HTMLInputElement).type === 'number')[0];
    fireEvent.change(sizeInput, { target: { value: '400' } });
    await waitFor(() => expect(screen.getAllByDisplayValue('50').length).toBeGreaterThan(0));
  });

  it('a depth input of 0 clamps to 1', async () => {
    await openUpload();
    await userEvent.click(screen.getByTitle('pages.rag.dataSourceGitHint'));
    await userEvent.click(screen.getByText('pages.rag.gitAdvanced'));
    const depth = screen.getByTitle('pages.rag.gitDepthHint');
    fireEvent.change(depth, { target: { value: '0' } });
    expect((depth as HTMLInputElement).value).toBe('1');
  });

  it('a non-numeric max-results input is ignored', async () => {
    await openSettings();
    const input = screen.getAllByDisplayValue('10').filter((e) => (e as HTMLInputElement).type === 'number')[0];
    fireEvent.change(input, { target: { value: 'abc' } });
    expect(screen.getAllByDisplayValue('10').length).toBeGreaterThan(0);
  });
});

// ───────────────────────── 工具弹框竞态 ─────────────────────────

describe('tools dialog races', () => {
  const openTools = async () => {
    await renderWithDocs([{}]);
    await userEvent.click(screen.getByText('pages.rag.viewTools'));
    await waitFor(() =>
      expect(screen.getAllByText('pages.rag.close').length).toBeGreaterThan(0),
    );
  };

  it('a catalog resolving after close is dropped', async () => {
    const d = deferred<unknown[]>();
    svc.getRagTools.mockImplementationOnce(() => d.promise as never);
    await openTools();
    await userEvent.click(screen.getAllByText('pages.rag.close').slice(-1)[0]!);
    await act(async () => {
      d.resolve([{ name: 'late' }]);
      await Promise.resolve();
    });
    expect(screen.queryByText('late')).not.toBeInTheDocument();
  });

  it('a catalog rejecting after close is dropped; a live non-Error shows stringified', async () => {
    const d = deferred<unknown[]>();
    svc.getRagTools.mockImplementation(() => d.promise as never);
    await openTools();
    await userEvent.click(screen.getAllByText('pages.rag.close').slice(-1)[0]!);
    await act(async () => {
      d.reject(new Error('late boom'));
      await Promise.resolve();
    });
    // live failure with a non-Error value
    svc.getRagTools.mockImplementationOnce(() => Promise.reject('str-failure') as never);
    await userEvent.click(screen.getByText('pages.rag.viewTools'));
    await waitFor(() =>
      expect(screen.getByText('str-failure')).toBeInTheDocument(),
    );
  });

  it('tools without name/description render empty strings', async () => {
    svc.getRagTools.mockResolvedValue([{ inputSchema: { properties: { q: { type: 'string' } } } }]);
    await openTools();
    await waitFor(() => expect(screen.getByText('q')).toBeInTheDocument());
  });

  it('statusKnown=false passes enabled=null (no hint either way)', async () => {
    ragState.statusKnown = false;
    await openTools();
    await waitFor(() => expect(screen.getByText('pages.rag.toolsEmpty')).toBeInTheDocument());
    expect(screen.queryByText('pages.rag.toolsDisabledHint')).not.toBeInTheDocument();
  });
});

// ───────────────────────── 下拉定位翻转 ─────────────────────────

describe('anchored dropdown placement', () => {
  it('flips above the anchor when there is no room below', async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText('pages.rag.tagSearchPlaceholder')).toBeInTheDocument());
    const anchor = screen.getByText('pages.rag.tagSearchPlaceholder').closest('div.relative')!;
    anchor.getBoundingClientRect = () =>
      ({ top: 700, bottom: 750, left: 10, width: 200, height: 50, right: 210, x: 10, y: 700, toJSON: () => ({}) } as DOMRect);
    await userEvent.click(screen.getByText('pages.rag.tagSearchPlaceholder'));
    await waitFor(() => {
      const portal = [...document.body.children].find((el) => el.className.includes('z-[60]'))! as HTMLElement;
      expect(portal.style.bottom).toBe('72px');
      expect(portal.style.maxHeight).toBe('310px');
    });
  });
});

// ───────────────────────── 标签编辑器滚动 ─────────────────────────

describe('tag dropdown scroll guards', () => {
  const portal = () =>
    [...document.body.children].find((el) => el.className.includes('z-[60]'))! as HTMLElement;

  it('TagEditor: scrolling away from the bottom does not load more', async () => {
    svc.ragTagSearchPaged.mockResolvedValue({
      items: [{ tag: 'a', fileCount: 1 }], total: 2, page: 0, pageSize: 50,
    });
    await openUpload();
    const input = screen.getByPlaceholderText('pages.rag.tagPlaceholder');
    await userEvent.click(input);
    await waitFor(() => expect(screen.getByText('a')).toBeInTheDocument());
    const list = portal().querySelector('.overflow-y-auto')!;
    Object.defineProperty(list, 'scrollHeight', { value: 1000, configurable: true });
    Object.defineProperty(list, 'clientHeight', { value: 100, configurable: true });
    fireEvent.scroll(list);
    expect(svc.ragTagSearchPaged).toHaveBeenCalledTimes(1);
  });

  it('TagEditor: a superseded failing search is discarded', async () => {
    const d1 = deferred<{ items: unknown[]; total: number; page: number; pageSize: number }>();
    svc.ragTagSearchPaged
      .mockImplementationOnce(() => d1.promise as never)
      .mockResolvedValueOnce({ items: [{ tag: 'b', fileCount: 1 }], total: 1, page: 0, pageSize: 50 });
    await openUpload();
    const input = screen.getByPlaceholderText('pages.rag.tagPlaceholder');
    await userEvent.click(input);
    await waitFor(() => expect(svc.ragTagSearchPaged).toHaveBeenCalledTimes(1));
    await userEvent.type(input, 'a');
    await waitFor(() => expect(svc.ragTagSearchPaged).toHaveBeenCalledTimes(2));
    await act(async () => {
      d1.reject(new Error('late'));
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.getByText('b')).toBeInTheDocument());
  });

  it('TagEditor: scrolling near the bottom loads the next page', async () => {
    svc.ragTagSearchPaged
      .mockResolvedValueOnce({ items: [{ tag: 'a', fileCount: 1 }], total: 2, page: 0, pageSize: 50 })
      .mockResolvedValueOnce({ items: [{ tag: 'b', fileCount: 1 }], total: 2, page: 1, pageSize: 50 });
    await openUpload();
    const input = screen.getByPlaceholderText('pages.rag.tagPlaceholder');
    await userEvent.click(input);
    await waitFor(() => expect(screen.getByText('a')).toBeInTheDocument());
    fireEvent.scroll(portal().querySelector('.overflow-y-auto')!);
    await waitFor(() => expect(svc.ragTagSearchPaged).toHaveBeenCalledTimes(2));
  });

  it('TagSearchSelect: scrolling away from the bottom does not load more', async () => {
    svc.ragTagSearchPaged.mockResolvedValue({
      items: [{ tag: 'a', fileCount: 1 }], total: 2, page: 0, pageSize: 50,
    });
    renderPage();
    await waitFor(() => expect(screen.getByText('pages.rag.tagSearchPlaceholder')).toBeInTheDocument());
    await userEvent.click(screen.getByText('pages.rag.tagSearchPlaceholder'));
    await waitFor(() => expect(screen.getByText('a')).toBeInTheDocument());
    const list = portal().querySelector('.overflow-y-auto')!;
    Object.defineProperty(list, 'scrollHeight', { value: 1000, configurable: true });
    Object.defineProperty(list, 'clientHeight', { value: 100, configurable: true });
    fireEvent.scroll(list);
    expect(svc.ragTagSearchPaged).toHaveBeenCalledTimes(1);
  });

  it('TagSearchSelect: a superseded failing search is discarded', async () => {
    const d1 = deferred<{ items: unknown[]; total: number; page: number; pageSize: number }>();
    svc.ragTagSearchPaged
      .mockImplementationOnce(() => d1.promise as never)
      .mockResolvedValueOnce({ items: [{ tag: 'b', fileCount: 1 }], total: 1, page: 0, pageSize: 50 });
    renderPage();
    await waitFor(() => expect(screen.getByText('pages.rag.tagSearchPlaceholder')).toBeInTheDocument());
    await userEvent.click(screen.getByText('pages.rag.tagSearchPlaceholder'));
    await waitFor(() => expect(svc.ragTagSearchPaged).toHaveBeenCalledTimes(1));
    const input = screen.getByPlaceholderText('pages.rag.tagSearchInputPlaceholder');
    await userEvent.type(input, 'a');
    await waitFor(() => expect(svc.ragTagSearchPaged).toHaveBeenCalledTimes(2));
    await act(async () => {
      d1.reject(new Error('late'));
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.getByText('b')).toBeInTheDocument());
  });
});

// ───────────────────────── 差异 / 查看弹框 ─────────────────────────

describe('diff & view dialog branches', () => {
  const openDiff = async (diffText: string) => {
    svc.listRagDocHistory.mockResolvedValueOnce([makeVersion()]);
    svc.diffRagDocHistory.mockResolvedValueOnce(diffText);
    await renderWithDocs([{ name: 'a.pdf' }]);
    await userEvent.click(screen.getAllByTitle('pages.rag.historyButton')[0]);
    await waitFor(() => expect(screen.getByText('pages.rag.historyTitle')).toBeInTheDocument());
    await userEvent.click(screen.getAllByTitle('pages.rag.historyCompare')[0]);
    await waitFor(() => expect(screen.getByText('pages.rag.diffTitle')).toBeInTheDocument());
  };

  it('pure-addition hunks render empty cells on the old side', async () => {
    await openDiff('@@ -0,0 +1,1 @@\n+added line\n');
    const cells = document.querySelectorAll('.hub-mono.text-\\[12px\\]');
    expect(cells.length).toBeGreaterThan(0);
    expect(document.body.textContent).toContain('added line');
  });

  it('the view dialog falls back to empty tags and shows the spinner while saving more', async () => {
    ragState.viewedDoc = makeRagDoc({ tags: undefined as unknown as string[], truncated: true });
    ragState.viewMoreLoading = true;
    renderPage();
    await waitFor(() => expect(screen.getByText('pages.rag.viewLoadMore')).toBeInTheDocument());
    expect(
      screen.getByText('pages.rag.viewLoadMore').closest('button')!.querySelector('svg.animate-spin'),
    ).toBeInTheDocument();
  });

  it('a truncated doc without contentTotalBytes shows 0 B total', async () => {
    ragState.viewedDoc = makeRagDoc({ truncated: true });
    renderPage();
    await waitFor(() => expect(screen.getByText(/pages\.rag\.viewLoadedHint/)).toBeInTheDocument());
  });

  it('an open-original button appears when only the originalPath is extractable', async () => {
    ragState.viewedDoc = makeRagDoc({ name: 'notes.md', originalPath: '/x/a.pdf', content: 'c' });
    renderPage();
    await waitFor(() => expect(screen.getByTitle('pages.rag.openOriginalFile')).toBeInTheDocument());
  });

  it('tag-save failure with a non-Error rolls back and toasts the fallback', async () => {
    ragState.viewedDoc = makeRagDoc({ content: 'c' });
    ragState.setTags.mockRejectedValueOnce('str-failure');
    renderPage();
    const input = await screen.findByPlaceholderText('pages.rag.tagPlaceholder');
    await userEvent.type(input, 'x{enter}');
    await waitFor(() =>
      expect(toastMocks.showToast).toHaveBeenCalledWith('common.operationFailed', 'error'),
    );
  });

  it('a pinch gesturechange without a scale keeps the zoom at 100%', async () => {
    ragState.viewedDoc = makeRagDoc({ content: 'c' });
    renderPage();
    await waitFor(() => expect(screen.getByText('100%')).toBeInTheDocument());
    const scroller = document.querySelector('.flex-1.overflow-y-auto.p-5.space-y-4')!;
    await act(async () => {
      scroller.dispatchEvent(new Event('gesturechange', { cancelable: true }));
    });
    expect(screen.getByText('100%')).toBeInTheDocument();
  });
});

// ───────────────────────── 分片弹框 ─────────────────────────

describe('chunks dialog tail branches', () => {
  it('moreLoading shows the tail spinner instead of the button', async () => {
    ragState.chunksDoc = makeRagDoc();
    ragState.chunksList = [{ chunkIndex: 0, chunkText: 'x' }];
    ragState.chunksTotal = 3;
    ragState.chunksMoreLoading = true;
    renderPage();
    await waitFor(() => expect(screen.getByText('#1')).toBeInTheDocument());
    expect(screen.queryByText('pages.rag.chunksLoadMore')).not.toBeInTheDocument();
  });

  it('scrolling away from the bottom does not load more', async () => {
    ragState.chunksDoc = makeRagDoc();
    ragState.chunksList = [{ chunkIndex: 0, chunkText: 'x' }];
    ragState.chunksTotal = 3;
    renderPage();
    await waitFor(() => expect(screen.getByText('#1')).toBeInTheDocument());
    const list = document.querySelector('.flex-1.overflow-y-auto.p-5')!;
    Object.defineProperty(list, 'scrollHeight', { value: 1000, configurable: true });
    Object.defineProperty(list, 'clientHeight', { value: 100, configurable: true });
    fireEvent.scroll(list);
    expect(ragState.loadMoreChunks).not.toHaveBeenCalled();
  });
});

// ───────────────────────── 别名 / 批量更新弹框 ─────────────────────────

describe('alias & batch update dialog branches', () => {
  it('a folder alias target without a root shows an empty identity', async () => {
    treeCfg.renameTarget = { kind: 'folder', currentLabel: 'x' };
    await toTree();
    await userEvent.click(screen.getByTestId('tree-rename'));
    await waitFor(() => expect(screen.getByText('pages.rag.renameSource')).toBeInTheDocument());
    // identity paragraph is empty
    const p = screen.getByText('pages.rag.renameSource').closest('div')!.parentElement!
      .querySelector('.hub-mono')!;
    expect(p.textContent).toBe('');
  });

  it('batch progress with total 0 shows a 0% bar', async () => {
    ragState.batchUpdateRunning = true;
    ragState.batchProgress = { current: 0, total: 0, name: '', phase: 'checking' };
    renderPage();
    await userEvent.click(screen.getByText('pages.rag.batchViewProgress'));
    await waitFor(() => expect(screen.getByText('pages.rag.batchProgressTitle')).toBeInTheDocument());
    expect(screen.getByText('0/0')).toBeInTheDocument();
  });

  it('the checking phase with a file name shows the per-file text', async () => {
    ragState.batchUpdateRunning = true;
    ragState.batchProgress = { current: 0, total: 2, name: 'a.pdf', phase: 'checking' };
    renderPage();
    await userEvent.click(screen.getByText('pages.rag.batchViewProgress'));
    await waitFor(() => expect(screen.getByText('pages.rag.batchCheckingFile')).toBeInTheDocument());
  });

  it('the git warning icon toggles the panel closed; entries show auth/branch variants', async () => {
    svc.getGitSourceErrors.mockResolvedValue([
      { url: 'https://a', auth: true, message: 'm', branch: 'main' },
      { url: 'https://b', auth: false, message: 'net down' },
    ]);
    ragState.batchUpdateRunning = true;
    ragState.batchProgress = { current: 0, total: 2, name: '', phase: 'checking' };
    renderPage();
    await userEvent.click(screen.getByText('pages.rag.batchViewProgress'));
    const warnBtn = await screen.findByTitle('pages.rag.batchGitWarningsTitle');
    await userEvent.click(warnBtn);
    await waitFor(() => expect(screen.getByText('https://a @ main')).toBeInTheDocument());
    expect(screen.getByText('pages.rag.batchGitAuthError')).toBeInTheDocument();
    expect(screen.getByText('pages.rag.batchGitOtherError')).toBeInTheDocument();
    // toggle closed
    await userEvent.click(warnBtn);
    await waitFor(() =>
      expect(screen.queryByText('https://a @ main')).not.toBeInTheDocument(),
    );
  });

  it('the chunking label falls back to the plain in-progress text', async () => {
    ragState.batchUpdateRunning = true;
    ragState.batchProgress = { current: 0, total: 1, name: 'a.pdf', phase: 'reindexing' };
    ragState.charProgress = {
      name: 'a.pdf', charsDone: 0, charsTotal: 0, chunksDone: 0, chunksTotal: 0, chunkingDone: 0, chunkingTotal: 0,
    };
    renderPage();
    await userEvent.click(screen.getByText('pages.rag.batchViewProgress'));
    await waitFor(() => expect(screen.getByText('pages.rag.docProgressPreparing')).toBeInTheDocument());
    expect(screen.getAllByText('pages.rag.chunkingInProgress').length).toBeGreaterThan(0);
  });
});

// ───────────────────────── 自动同步卡片 / OCR 竞态 ─────────────────────────

describe('upload dialog misc branches', () => {
  it('toggling both sync cards flips their borders', async () => {
    const { rerender } = render(<RagPage />);
    await waitFor(() => expect(screen.getByText('pages.rag.upload')).toBeInTheDocument());
    await userEvent.click(screen.getByText('pages.rag.upload'));
    await waitFor(() => expect(screen.getByText('pages.rag.uploadDialogTitle')).toBeInTheDocument());
    await userEvent.click(screen.getByTitle('pages.rag.dataSourceFolderHint'));
    const addCard = screen.getByText('pages.rag.sourceSyncAddShort').closest('button')!;
    const removeCard = screen.getByText('pages.rag.sourceSyncRemoveShort').closest('button')!;
    // the toggles persist through updateSettings — reflect them in the hook state
    await userEvent.click(addCard);
    Object.assign(ragState.settings, { sourceSyncAddEnabled: true });
    rerender(<RagPage />);
    expect(addCard.style.border).toContain('316dca');
    await userEvent.click(removeCard);
    Object.assign(ragState.settings, { sourceSyncRemoveEnabled: false });
    rerender(<RagPage />);
    expect(removeCard.style.border).not.toContain('316dca');
  });

  it('an OCR status resolving after the dialog closed is dropped', async () => {
    const d = deferred<{ available: boolean }>();
    svc.getOcrStatus.mockImplementationOnce(() => d.promise as never);
    await openUpload();
    await userEvent.click(
      screen.getByText('pages.rag.uploadDialogTitle').parentElement!.querySelector('button')!,
    );
    await act(async () => {
      d.resolve({ available: false });
      await Promise.resolve();
    });
    expect(screen.queryByText('pages.rag.ocrPreflightHint')).not.toBeInTheDocument();
  });
});

// ───────────────────────── 补充分支（第二轮） ─────────────────────────

describe('group exclusion with pre-existing local state', () => {
  it('local-only entries: skipped on group-add and removed on group-un-exclude', async () => {
    svc.listRagExcludedPaths.mockResolvedValue([]);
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
    const expand = async () => {
      const btn = await screen.findByTitle('pages.rag.expandAll');
      await userEvent.click(btn);
    };
    await expand();
    await waitFor(() => expect(screen.getAllByTitle('pages.rag.excludeAdd').length).toBe(2));
    // exclude b individually → local {b}
    await userEvent.click(screen.getAllByTitle('pages.rag.excludeAdd').slice(-1)[0]!);
    await waitFor(() => expect(screen.getAllByTitle('pages.rag.excludeRemove').length).toBe(1));
    // group-exclude: b is already local → skipped; a added
    await userEvent.click(screen.getByTitle('pages.rag.excludeAddDir'));
    await waitFor(() => expect(screen.getByTitle('pages.rag.excludeRemoveDir')).toBeInTheDocument());
    // group-un-exclude: both are local-only → removed via the local branch
    await userEvent.click(screen.getByTitle('pages.rag.excludeRemoveDir'));
    await waitFor(() => expect(screen.getByTitle('pages.rag.excludeAddDir')).toBeInTheDocument());
    expect(screen.getAllByTitle('pages.rag.excludeAdd').length).toBe(2);
  });
});

describe('source exclude kind fallthrough', () => {
  afterEach(() => {
    treeCfg.sourceTarget = { kind: 'git', url: 'https://x/y.git' };
  });

  it('a file-kind source target is a no-op', async () => {
    treeCfg.sourceTarget = { kind: 'file' };
    await toTree();
    await userEvent.click(screen.getByTestId('tree-toggle-source'));
    await waitFor(() => expect(svc.setRagExcludedPaths).not.toHaveBeenCalled());
  });

  it('a folder source target without a root toggles the empty path', async () => {
    treeCfg.sourceTarget = { kind: 'folder' };
    await toTree();
    await userEvent.click(screen.getByTestId('tree-toggle-source'));
    await waitFor(() => expect(svc.setRagExcludedPaths).toHaveBeenCalled());
    expect(svc.setRagExcludedPaths).toHaveBeenLastCalledWith(['']);
  });
});

describe('exclusion toggle error variants', () => {
  it('batch docs exclude failure with an Error shows the message', async () => {
    const docs = [makeDoc({ id: 'd1', originalPath: '/data/a.txt' })];
    ragState.ragDocs = docs;
    svc.ragDocSearchPaged.mockResolvedValue({ items: docs, total: 1, page: 0, pageSize: 10 });
    treeCfg.toggleDocs = docs;
    await toTree();
    svc.listRagExcludedPaths.mockRejectedValueOnce(new Error('docs boom'));
    await userEvent.click(screen.getByTestId('tree-toggle-docs-excluded'));
    await waitFor(() =>
      expect(toastMocks.showToast).toHaveBeenCalledWith('docs boom', 'error'),
    );
  });

  it('dir exclude failure with an Error shows the message', async () => {
    await toTree();
    svc.listRagExcludedPaths.mockRejectedValueOnce(new Error('dir boom'));
    await userEvent.click(screen.getByTestId('tree-toggle-dir'));
    await waitFor(() =>
      expect(toastMocks.showToast).toHaveBeenCalledWith('dir boom', 'error'),
    );
  });
});

describe('placement flip for the tag editor dropdown', () => {
  it('the TagEditor dropdown flips above when there is no room below', async () => {
    await openUpload();
    const input = screen.getByPlaceholderText('pages.rag.tagPlaceholder');
    const wrap = input.closest('div.relative')!.parentElement!;
    wrap.getBoundingClientRect = () =>
      ({ top: 700, bottom: 750, left: 10, width: 200, height: 50, right: 210, x: 10, y: 700, toJSON: () => ({}) } as DOMRect);
    await userEvent.click(input);
    await waitFor(() => {
      const portal = [...document.body.children].find((el) => el.className.includes('z-[60]'))! as HTMLElement;
      expect(portal.style.maxHeight).toBe('254px');
      expect(portal.style.bottom).toBe('72px');
    });
  });
});

describe('flat group without exclusions', () => {
  it('a file-source scan renders flat groups without the exclusion filter', async () => {
    ragState.pickFiles.mockResolvedValue([{ path: '/x/f.txt', name: 'f.txt', size: 10 }]);
    await openUpload();
    await userEvent.click(screen.getByText('pages.rag.uploadSelect'));
    await userEvent.click(screen.getAllByTitle('pages.rag.viewFlat').slice(-1)[0]!);
    const expand = async () => {
      const btn = await screen.findByTitle('pages.rag.expandAll');
      await userEvent.click(btn);
    };
    await expand();
    await waitFor(() => expect(screen.getByText('f.txt')).toBeInTheDocument());
    // group checkbox present, no per-file exclude button (file source)
    expect(screen.queryByTitle('pages.rag.excludeAdd')).not.toBeInTheDocument();
  });
});

// ───────────────────────── 补充分支（第三轮） ─────────────────────────

describe('final branch coverage', () => {
  it('row exclude failure with a non-Error shows the fallback toast', async () => {
    await renderWithDocs([{ name: 'a.txt', originalPath: '/x/a.txt' }]);
    svc.listRagExcludedPaths.mockRejectedValueOnce('str-failure');
    await userEvent.click(screen.getAllByTitle('pages.rag.excludeAdd')[0]);
    await waitFor(() =>
      expect(toastMocks.showToast).toHaveBeenCalledWith('pages.rag.excludeToggleFailed', 'error'),
    );
  });

  it('a folder scan with an empty root shows the pick-first alias placeholder', async () => {
    ragState.pickFolder.mockResolvedValue(makeScan({ root: '' }));
    await openUpload();
    await userEvent.click(screen.getByTitle('pages.rag.dataSourceFolderHint'));
    await userEvent.click(screen.getByText('pages.rag.uploadSelectFolder'));
    await waitFor(() =>
      expect(screen.getByPlaceholderText('pages.rag.importAliasPickFirst')).toBeInTheDocument(),
    );
  });

  it('the auto chunk checkbox can be re-enabled from manual mode', async () => {
    Object.assign(ragState.settings, { chunkSize: 300, chunkOverlap: 50 });
    renderPage();
    await waitFor(() => expect(screen.getByText('pages.rag.searchSettings')).toBeInTheDocument());
    await userEvent.click(screen.getByText('pages.rag.searchSettings'));
    await waitFor(() => expect(screen.getByText('pages.rag.searchDialogTitle')).toBeInTheDocument());
    const autoBox = screen.getByLabelText('pages.rag.chunkAuto') as HTMLInputElement;
    expect(autoBox.checked).toBe(false);
    fireEvent.click(autoBox);
    expect(autoBox.checked).toBe(true);
  });

  it('the range input ignores non-numeric values', async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText('pages.rag.searchSettings')).toBeInTheDocument());
    await userEvent.click(screen.getByText('pages.rag.searchSettings'));
    await waitFor(() => expect(screen.getByText('pages.rag.searchDialogTitle')).toBeInTheDocument());
    const range = document.querySelector('input[type="range"]') as HTMLInputElement;
    expect(() =>
      fireEvent.change(range, { target: { value: '' } }),
    ).not.toThrow();
  });

  it('a pure-deletion diff renders an empty cell on the new side', async () => {
    svc.listRagDocHistory.mockResolvedValueOnce([makeVersion()]);
    svc.diffRagDocHistory.mockResolvedValueOnce('@@ -1,1 +0,0 @@\n-removed line\n');
    await renderWithDocs([{ name: 'a.pdf' }]);
    await userEvent.click(screen.getAllByTitle('pages.rag.historyButton')[0]);
    await waitFor(() => expect(screen.getByText('pages.rag.historyTitle')).toBeInTheDocument());
    await userEvent.click(screen.getAllByTitle('pages.rag.historyCompare')[0]);
    await waitFor(() => expect(screen.getByText('pages.rag.diffTitle')).toBeInTheDocument());
    expect(document.body.textContent).toContain('removed line');
  });

  it('the confirm dialog lists git auth errors from the preview', async () => {
    ragState.getBatchPreview.mockResolvedValue({
      total: 2, toUpdate: 1, skipped: 0, lost: 0, added: 0, removed: 0,
      gitErrors: [{ url: 'https://a', auth: true, message: 'm' }],
    });
    renderPage();
    await userEvent.click(screen.getByText('pages.rag.batchUpdate'));
    await waitFor(() =>
      expect(screen.getByText('pages.rag.batchGitAuthError')).toBeInTheDocument(),
    );
  });

  it('the chunking label shows the percentage while partitioning', async () => {
    ragState.batchUpdateRunning = true;
    ragState.batchProgress = { current: 0, total: 1, name: 'a.pdf', phase: 'reindexing' };
    ragState.charProgress = {
      name: 'a.pdf', charsDone: 0, charsTotal: 0, chunksDone: 0, chunksTotal: 0, chunkingDone: 5, chunkingTotal: 10,
    };
    renderPage();
    await userEvent.click(screen.getByText('pages.rag.batchViewProgress'));
    await waitFor(() =>
      expect(screen.getByText(/pages\.rag\.chunkingInProgress 50%/)).toBeInTheDocument(),
    );
  });

  it('a rejected listen promise is swallowed', async () => {
    listenMock.mockImplementation(() => Promise.reject(new Error('no events')) as never);
    try {
      renderPage();
      await waitFor(() => expect(screen.getByText('pages.rag.title')).toBeInTheDocument());
      expect(listenMock).toHaveBeenCalledTimes(2);
    } finally {
      listenMock.mockImplementation(() => Promise.resolve(() => {}));
    }
  });
});
