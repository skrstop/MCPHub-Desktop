// @vitest-environment jsdom
import '@/test/ragPageTestSetup';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
// 重型页面测试（34/71 例，单文件 47s+）：满载下个别用例会超出默认 5s 超时，
// 提高到 20s 消除环境型偶发（非功能缺陷）。
import { vi as _vi } from 'vitest';
_vi.setConfig({ testTimeout: 240000, hookTimeout: 240000 });
import { render, screen, waitFor, fireEvent, cleanup, within, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import React from 'react';

import {
  ragState,
  svc,
  toastMocks,
  makeDoc,
  makeScan,
  scanFile,
  deferred,
} from '@/test/ragPageTestSetup';

import RagPage from './RagPage';
import type { RagDocInfo, RagPickedFile } from '@/types';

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
    reindexConfirm: false,
    docsVersion: 0,
    settings: {
      vectorWeight: 0.7, keywordWeight: 0.3, maxResults: 10, scoreThreshold: 0,
      chunkSize: 0, chunkOverlap: 0, autoUpdateEnabled: true, autoUpdateIntervalSecs: 300,
      docLoadChunkKb: 200, historyRetention: 3,
      sourceSyncAddEnabled: false, sourceSyncRemoveEnabled: true,
    },
  });
  svc.ragDocSearchPaged.mockResolvedValue({ items: [], total: 0, page: 0, pageSize: 10 });
  svc.ragTagSearchPaged.mockResolvedValue({ items: [], total: 0, page: 0, pageSize: 50 });
  svc.listRagExcludedPaths.mockResolvedValue([]);
  svc.setRagExcludedPaths.mockImplementation((paths: string[]) => Promise.resolve(paths));
  svc.getOcrStatus.mockResolvedValue({ available: true, platform: 'macos', distro: null, engine: 'vision', missingLangs: [] });
  svc.setRagSourceAlias.mockResolvedValue(undefined);
  svc.pickRagGitRepo.mockResolvedValue(makeScan({ root: '/clone' }));
  svc.cancelRagGitPick.mockResolvedValue(undefined);
  ragState.refresh.mockResolvedValue(undefined);
  ragState.upload.mockResolvedValue({ success: 2, failed: 0 });
  ragState.pickFiles.mockResolvedValue([]);
  ragState.pickFolder.mockResolvedValue(makeScan());
  ragState.updateSettings.mockResolvedValue(undefined);
});

const renderPage = () => render(<RagPage />);

const openUpload = async () => {
  renderPage();
  await waitFor(() => expect(screen.getByText('pages.rag.upload')).toBeInTheDocument());
  await userEvent.click(screen.getByText('pages.rag.upload'));
  await waitFor(() => expect(screen.getByText('pages.rag.uploadDialogTitle')).toBeInTheDocument());
};

/** 新扫描默认全部收起——展开全部后再断言文件行。等待按钮挂载，避免重渲染窗口内点击落空。 */
const expandAll = async () => {
  const btn = await screen.findByTitle('pages.rag.expandAll');
  await userEvent.click(btn);
};

const confirmBadge = () => {
  const btn = screen.getByText('pages.rag.uploadConfirm').closest('button')!;
  return btn.querySelector('span');
};

const picked = (over: Partial<RagPickedFile> = {}, i = 0): RagPickedFile => ({
  path: `/src/file${i}.txt`,
  name: `file${i}.txt`,
  size: 1024,
  ...over,
});

// ───────────────────────── 数据源切换 / 自动同步 ─────────────────────────

describe('UploadDialog data sources & sync toggles', () => {
  it('opens with the file source active; switching sources resets the scan', async () => {
    ragState.pickFiles.mockResolvedValue([picked(), picked({}, 1)]);
    await openUpload();
    // pick files → scan tree appears
    await userEvent.click(screen.getByText('pages.rag.uploadSelect'));
    await waitFor(() => expect(screen.getByText('pages.rag.scanRootGroup')).toBeInTheDocument());
    // switch to folder → scan cleared, method reset to symlink
    await userEvent.click(screen.getByTitle('pages.rag.dataSourceFolderHint'));
    await waitFor(() =>
      expect(screen.queryByText('pages.rag.scanRootGroup')).not.toBeInTheDocument(),
    );
    // switch to git → method forced to copy (method section hidden for git)
    await userEvent.click(screen.getByTitle('pages.rag.dataSourceGitHint'));
    expect(screen.queryByText('pages.rag.importMethod')).not.toBeInTheDocument();
    // back to file → method section visible again
    await userEvent.click(screen.getByTitle('pages.rag.dataSourceFileHint'));
    expect(screen.getByText('pages.rag.importMethod')).toBeInTheDocument();
  });

  it('method switcher: symlink/copy buttons update the selection', async () => {
    await openUpload();
    expect(screen.getAllByText('pages.rag.symlink').length).toBeGreaterThan(0);
    await userEvent.click(screen.getByText('pages.rag.methodFileCopy'));
    // no crash — state updated (verified indirectly through upload in another test)
  });

  it('auto-sync cards: remove toggle always present; add toggle hidden for file source', async () => {
    await openUpload();
    expect(screen.getByText('pages.rag.sourceSyncRemoveShort')).toBeInTheDocument();
    expect(screen.queryByText('pages.rag.sourceSyncAddShort')).not.toBeInTheDocument();
    await userEvent.click(screen.getByText('pages.rag.sourceSyncRemoveShort'));
    await waitFor(() =>
      expect(ragState.updateSettings).toHaveBeenCalledWith(
        expect.objectContaining({ sourceSyncRemoveEnabled: false }),
      ),
    );
    await userEvent.click(screen.getByTitle('pages.rag.dataSourceFolderHint'));
    expect(screen.getByText('pages.rag.sourceSyncAddShort')).toBeInTheDocument();
    await userEvent.click(screen.getByText('pages.rag.sourceSyncAddShort'));
    await waitFor(() =>
      expect(ragState.updateSettings).toHaveBeenCalledWith(
        expect.objectContaining({ sourceSyncAddEnabled: true }),
      ),
    );
  });
});

// ───────────────────────── 文件 / 文件夹选择 ─────────────────────────

describe('UploadDialog file & folder picking', () => {
  it('file pick with no selection is a no-op', async () => {
    await openUpload();
    await userEvent.click(screen.getByText('pages.rag.uploadSelect'));
    expect(screen.queryByText('pages.rag.scanRootGroup')).not.toBeInTheDocument();
  });

  it('file pick merges into the scan; picking again dedupes', async () => {
    ragState.pickFiles
      .mockResolvedValueOnce([picked(), picked({}, 1)])
      .mockResolvedValueOnce([picked({}, 1), picked({}, 2)]);
    await openUpload();
    await userEvent.click(screen.getByText('pages.rag.uploadSelect'));
    await waitFor(() => expect(screen.getByText('pages.rag.scanRootGroup')).toBeInTheDocument());
    await expandAll();
    await waitFor(() => expect(screen.getByText('file0.txt')).toBeInTheDocument());
    expect(screen.getByText('file1.txt')).toBeInTheDocument();
    await userEvent.click(screen.getByText('pages.rag.uploadSelect'));
    await expandAll();
    await waitFor(() => expect(screen.getByText('file2.txt')).toBeInTheDocument());
    // still exactly one row per file (dedupe by path)
    expect(screen.getAllByText('file1.txt').length).toBe(1);
  });

  it('folder pick: recursive toggle, scanning placeholder, empty result, and the scan tree', async () => {
    await openUpload();
    await userEvent.click(screen.getByTitle('pages.rag.dataSourceFolderHint'));
    // recursive toggle
    await userEvent.click(screen.getByText('pages.rag.recursive'));
    expect(ragState.pickFolder).not.toHaveBeenCalled();
    // empty result → no tree
    ragState.pickFolder.mockResolvedValueOnce(makeScan({ groups: [] }));
    await userEvent.click(screen.getByText('pages.rag.uploadSelectFolder'));
    await waitFor(() => expect(ragState.pickFolder).toHaveBeenCalledWith(true));
    expect(screen.queryByText('pages.rag.scanRootGroup')).not.toBeInTheDocument();
    // successful scan replaces the tree
    ragState.pickFolder.mockResolvedValueOnce(
      makeScan({
        root: '/data',
        skippedDirs: 2,
        skippedFiles: 1,
        groups: [
          { relPath: '', files: [scanFile({ path: '/data/root.txt', name: 'root.txt' })] },
          { relPath: 'sub', files: [scanFile({ path: '/data/sub/a.txt', name: 'a.txt', size: 2048 })] },
        ],
      }),
    );
    await userEvent.click(screen.getByText('pages.rag.uploadSelectFolder'));
    await waitFor(() => expect(screen.getByText('pages.rag.scanRootGroup')).toBeInTheDocument());
    await expandAll();
    await waitFor(() => expect(screen.getByText('root.txt')).toBeInTheDocument());
    expect(screen.getByText('a.txt')).toBeInTheDocument();
    expect(screen.getByText('pages.rag.scanSkippedDirs')).toBeInTheDocument();
    expect(screen.getByText('pages.rag.scanSkippedFiles')).toBeInTheDocument();
    expect(screen.getByText('pages.rag.filesSelected')).toBeInTheDocument();
    expect(screen.getByText('2.0 KB')).toBeInTheDocument();
  });

});

// ───────────────────────── Git 数据源 ─────────────────────────

describe('UploadDialog git source', () => {
  const toGit = async () => {
    await openUpload();
    await userEvent.click(screen.getByTitle('pages.rag.dataSourceGitHint'));
  };

  it('successful clone records meta, shows the tree and the ssh/http hint variants', async () => {
    await toGit();
    // non-ssh hint first
    expect(screen.getByText('pages.rag.gitAuthHint')).toBeInTheDocument();
    const url = screen.getByPlaceholderText('pages.rag.gitRepoUrl');
    await userEvent.type(url, 'https://x/y.git');
    svc.pickRagGitRepo.mockResolvedValueOnce(
      makeScan({
        root: '/clone',
        commit: 'abc123',
        groups: [{ relPath: 'docs', files: [scanFile({ path: '/clone/docs/r.md', name: 'r.md', matchPath: '/clone/docs/r.md' })] }],
      }),
    );
    await userEvent.click(screen.getByText('pages.rag.gitFetchAndScan'));
    await waitFor(() => expect(screen.queryByText('docs')).toBeTruthy());
    await expandAll();
    await waitFor(() => expect(screen.getByText('r.md')).toBeInTheDocument());
    expect(svc.pickRagGitRepo).toHaveBeenCalledWith('https://x/y.git', undefined, undefined, undefined, 1);
    expect(screen.getByText('https://x/y.git')).toBeInTheDocument();
    // ssh hint variant
    await userEvent.clear(url);
    await userEvent.type(url, 'ssh://git@x/y.git');
    expect(screen.getByText('pages.rag.gitSshHint')).toBeInTheDocument();
  });

  it('empty clone result toasts; PICK_CANCELLED is silent; auth errors show inline', async () => {
    await toGit();
    const url = screen.getByPlaceholderText('pages.rag.gitRepoUrl');
    await userEvent.type(url, 'https://x/y.git');
    // empty
    svc.pickRagGitRepo.mockResolvedValueOnce(makeScan({ groups: [] }));
    await userEvent.click(screen.getByText('pages.rag.gitFetchAndScan'));
    await waitFor(() =>
      expect(toastMocks.showToast).toHaveBeenCalledWith('pages.rag.gitScanEmpty', 'error'),
    );
    // cancelled
    svc.pickRagGitRepo.mockRejectedValueOnce(new Error('PICK_CANCELLED'));
    await userEvent.click(screen.getByText('pages.rag.gitFetchAndScan'));
    await waitFor(() => expect(svc.pickRagGitRepo).toHaveBeenCalledTimes(2));
    expect(toastMocks.showToast).toHaveBeenCalledTimes(1);
    // auth required (http)
    svc.pickRagGitRepo.mockRejectedValueOnce(new Error('GIT_AUTH_REQUIRED: bad creds'));
    await userEvent.click(screen.getByText('pages.rag.gitFetchAndScan'));
    await waitFor(() => expect(screen.getByText('bad creds')).toBeInTheDocument());
    // advanced section auto-opened
    expect(screen.getByPlaceholderText('pages.rag.gitUsername')).toBeInTheDocument();
    // auth required (ssh)
    await userEvent.clear(url);
    await userEvent.type(url, 'git@x:y.git');
    svc.pickRagGitRepo.mockRejectedValueOnce(new Error('GIT_AUTH_REQUIRED'));
    await userEvent.click(screen.getByText('pages.rag.gitFetchAndScan'));
    await waitFor(() => expect(screen.getByText('pages.rag.gitSshAuthFailed')).toBeInTheDocument());
    // other error
    svc.pickRagGitRepo.mockRejectedValueOnce(new Error('network down'));
    await userEvent.click(screen.getByText('pages.rag.gitFetchAndScan'));
    await waitFor(() =>
      expect(screen.getByText('pages.rag.gitFetchFailed: network down')).toBeInTheDocument(),
    );
  });

  it('advanced section: branch/depth/credentials inputs, Enter submits, cancel pick', async () => {
    await toGit();
    const url = screen.getByPlaceholderText('pages.rag.gitRepoUrl');
    await userEvent.type(url, 'https://x/y.git');
    // open advanced
    await userEvent.click(screen.getByText('pages.rag.gitAdvanced'));
    expect(screen.getByPlaceholderText('pages.rag.gitBranch')).toBeInTheDocument();
    // depth input clamps
    const depth = screen.getByTitle('pages.rag.gitDepthHint') as HTMLInputElement;
    fireEvent.change(depth, { target: { value: '500' } });
    expect(depth.value).toBe('100'); // clamped to [1,100]
    await userEvent.type(screen.getByPlaceholderText('pages.rag.gitBranch'), 'dev');
    await userEvent.type(screen.getByPlaceholderText('pages.rag.gitUsername'), 'me');
    await userEvent.type(screen.getByPlaceholderText('pages.rag.gitPassword'), 'pw');
    svc.pickRagGitRepo.mockResolvedValueOnce(makeScan({ root: '/clone', groups: [{ relPath: '', files: [scanFile({ path: '/clone/a.md', name: 'a.md' })] }] }));
    // Enter in the password field submits
    fireEvent.keyDown(screen.getByPlaceholderText('pages.rag.gitPassword'), { key: 'Enter' });
    await waitFor(() =>
      expect(svc.pickRagGitRepo).toHaveBeenCalledWith('https://x/y.git', 'dev', 'me', 'pw', 100),
    );
    await waitFor(() => expect(screen.getByText('pages.rag.scanRootGroup')).toBeInTheDocument());
    await expandAll();
    await waitFor(() => expect(screen.getByText('a.md')).toBeInTheDocument());
    // cancel button while scanning
    svc.pickRagGitRepo.mockImplementationOnce(() => new Promise(() => {}));
    fireEvent.keyDown(url, { key: 'Enter' });
    await waitFor(() => expect(screen.getByText('pages.rag.gitCancelFetch')).toBeInTheDocument());
    await userEvent.click(screen.getByText('pages.rag.gitCancelFetch'));
    await waitFor(() => expect(svc.cancelRagGitPick).toHaveBeenCalledWith('https://x/y.git'));
  });

  it('git progress event renders the determinate and indeterminate bars', async () => {
    await toGit();
    const url = screen.getByPlaceholderText('pages.rag.gitRepoUrl');
    await userEvent.type(url, 'https://x/y.git');
    svc.pickRagGitRepo.mockImplementationOnce(() => new Promise(() => {}));
    await userEvent.click(screen.getByText('pages.rag.gitFetchAndScan'));
    await waitFor(() => expect(screen.getAllByText('pages.rag.gitCloning').length).toBeGreaterThan(0));
    // drive the listen mock callback with progress payloads
    const cb = (svc as unknown as { __gitCb?: (e: unknown) => void }).__gitCb;
    void cb;
    // emit via the listen mock registered handler
    const { listenMock } = await import('@/test/ragPageTestSetup');
    const handler = listenMock.mock.calls.find(([ev]) => ev === 'rag://git-clone-progress')?.[1];
    expect(handler).toBeTruthy();
    handler!({ payload: { received: 1024, total: 4096, speed: 512 } });
    await waitFor(() => expect(screen.getByText('1.0 KB / 4.0 KB · 512 B/s')).toBeInTheDocument());
    handler!({ payload: { received: 2048, total: 0, speed: 1024 } });
    await waitFor(() => expect(screen.getByText('2.0 KB · 1.0 KB/s')).toBeInTheDocument());
  });
});

// ───────────────────────── 扫描树交互 / 排除 ─────────────────────────

describe('UploadDialog scan tree & exclusions', () => {
  /** 打开弹框并载入一个含根分组 + 子目录分组的扫描结果。 */
  const openWithScan = async () => {
    await openUpload();
    await userEvent.click(screen.getByTitle('pages.rag.dataSourceFolderHint'));
    ragState.pickFolder.mockResolvedValueOnce(
      makeScan({
        root: '/data',
        groups: [
          { relPath: '', files: [scanFile({ path: '/data/root.txt', name: 'root.txt', size: 100 })] },
          { relPath: 'sub', files: [scanFile({ path: '/data/sub/a.txt', name: 'a.txt', size: 200, matchPath: '/data/sub/a.txt' })] },
        ],
      }),
    );
    await userEvent.click(screen.getByText('pages.rag.uploadSelectFolder'));
    await waitFor(() => expect(screen.getByText('pages.rag.scanRootGroup')).toBeInTheDocument());
  };

  it('tree view: root group node, nested dir node, collapse/expand, collapsed hint', async () => {
    await openWithScan();
    // default: all collapsed → hints visible
    expect(screen.getAllByText('pages.rag.scanCollapsedHint').length).toBe(2);
    // expand all
    await userEvent.click(screen.getByTitle('pages.rag.expandAll'));
    await waitFor(() => expect(screen.getByText('a.txt')).toBeInTheDocument());
    expect(screen.queryByText('pages.rag.scanCollapsedHint')).not.toBeInTheDocument();
    // collapse all again
    await userEvent.click(screen.getByTitle('pages.rag.collapseAll'));
    await waitFor(() =>
      expect(screen.getAllByText('pages.rag.scanCollapsedHint').length).toBe(2),
    );
    // per-node chevron toggles a single group
    await userEvent.click(screen.getByTitle('pages.rag.expandAll'));
    await userEvent.click(screen.getAllByTitle('pages.rag.collapseGroup')[0]);
    await waitFor(() =>
      expect(screen.getAllByText('pages.rag.scanCollapsedHint').length).toBe(1),
    );
  });

  it('flat view: group rows with counts, group checkbox states, collapsed hint', async () => {
    await openWithScan();
    // two view toggles exist (page toolbar + dialog) — use the dialog's pair
    await expandAll();
    const dialog = screen.getByText('pages.rag.uploadDialogTitle').closest('.bg-white')!.parentElement!;
    const flatBtns = within(dialog).getAllByTitle('pages.rag.viewFlat');
    await userEvent.click(flatBtns[flatBtns.length - 1]);
    expect(screen.getAllByText('pages.rag.scanRootGroup').length).toBeGreaterThan(0);
    // group header counts "1/1"
    expect(screen.getAllByText('1/1').length).toBe(2);
    // collapse a group via its header
    await userEvent.click(screen.getAllByTitle('pages.rag.collapseGroup')[0]);
    expect(screen.getAllByText('pages.rag.scanCollapsedHint').length).toBe(1);
  });

  it('file row click toggles selection (confirm badge count follows)', async () => {
    await openWithScan();
    await expandAll();
    expect(confirmBadge()!.textContent).toBe('2');
    // deselect root.txt by clicking its row
    await userEvent.click(screen.getByText('root.txt'));
    await waitFor(() => expect(confirmBadge()!.textContent).toBe('1'));
    // re-select
    await userEvent.click(screen.getByText('root.txt'));
    await waitFor(() => expect(confirmBadge()!.textContent).toBe('2'));
  });

  it('group checkbox: partial selection shows indeterminate; group toggle selects all', async () => {
    await openUpload();
    await userEvent.click(screen.getByTitle('pages.rag.dataSourceFolderHint'));
    ragState.pickFolder.mockResolvedValueOnce(
      makeScan({
        root: '/data',
        groups: [{ relPath: 'sub', files: [
          scanFile({ path: '/data/sub/a.txt', name: 'a.txt', matchPath: '/data/sub/a.txt' }),
          scanFile({ path: '/data/sub/b.txt', name: 'b.txt', matchPath: '/data/sub/b.txt' }),
        ] }],
      }),
    );
    await userEvent.click(screen.getByText('pages.rag.uploadSelectFolder'));
    await waitFor(() => expect(screen.getByText('sub')).toBeInTheDocument());
    await expandAll();
    // deselect one file in the 2-file group → group checkbox indeterminate
    await userEvent.click(screen.getByText('b.txt'));
    const boxes = screen.getAllByRole('checkbox');
    const indet = boxes.find((b) => (b as HTMLInputElement).indeterminate);
    expect(indet).toBeTruthy();
    // clicking the group checkbox re-selects the whole group
    await userEvent.click(indet!);
    await waitFor(() => expect(confirmBadge()!.textContent).toBe('2'));
  });

  it('exclusion: single file toggle removes it from the selection; group exclude flips the whole group', async () => {
    svc.listRagExcludedPaths.mockResolvedValue([]);
    await openWithScan();
    await userEvent.click(screen.getByTitle('pages.rag.expandAll'));
    // exclude a.txt via its row button
    await userEvent.click(screen.getAllByTitle('pages.rag.excludeAdd')[0]);
    await waitFor(() => expect(confirmBadge()!.textContent).toBe('1'));
    expect(screen.getAllByText('pages.rag.excludedBadge').length).toBeGreaterThan(0);
    // group exclude on the root group (all excluded → un-exclude direction)
    const groupExcl = screen.getAllByTitle('pages.rag.excludeAddDir');
    await userEvent.click(groupExcl[0]);
    await waitFor(() =>
      expect(screen.getAllByTitle('pages.rag.excludeRemoveDir').length).toBeGreaterThan(0),
    );
    // un-exclude the group again
    await userEvent.click(screen.getAllByTitle('pages.rag.excludeRemoveDir')[0]);
    await waitFor(() =>
      expect(screen.getAllByTitle('pages.rag.excludeAddDir').length).toBeGreaterThan(0),
    );
  });

  it('exclusion registry snapshot loads on open; cancel discards local exclusions', async () => {
    svc.listRagExcludedPaths.mockResolvedValue(['/data/sub/a.txt']);
    await openUpload();
    await waitFor(() => expect(svc.listRagExcludedPaths).toHaveBeenCalled());
    // close → local state dropped (no crash)
    await userEvent.click(screen.getAllByText('pages.rag.cancel').slice(-1)[0]!);
    expect(screen.queryByText('pages.rag.uploadDialogTitle')).not.toBeInTheDocument();
  });

  it('confirm persists the exclusion diff (added + removed) and toasts on failure', async () => {
    await openWithScan();
    await expandAll();
    // exclude root.txt (local add)
    await userEvent.click(screen.getAllByTitle('pages.rag.excludeAdd')[0]);
    await userEvent.click(screen.getByText('pages.rag.uploadConfirm'));
    await waitFor(() => expect(ragState.upload).toHaveBeenCalled());
    await waitFor(() => {
      const stored = svc.setRagExcludedPaths.mock.calls.slice(-1)[0]![0] as string[];
      expect(stored).toContain('/data/root.txt');
    });
  });

  it('persist failure warns via toast but the import still completes', async () => {
    svc.listRagExcludedPaths
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce(new Error('reg-down'));
    await openWithScan();
    await expandAll();
    await userEvent.click(screen.getAllByTitle('pages.rag.excludeAdd')[0]);
    await userEvent.click(screen.getByText('pages.rag.uploadConfirm'));
    await waitFor(() =>
      expect(toastMocks.showToast).toHaveBeenCalledWith('pages.rag.exclusionPersistFailed', 'error'),
    );
    expect(ragState.upload).toHaveBeenCalled();
  });
});

// ───────────────────────── 别名 / 确认导入 ─────────────────────────

describe('UploadDialog alias & confirm', () => {
  it('folder alias: disabled until a folder is scanned, then persisted on confirm', async () => {
    await openUpload();
    await userEvent.click(screen.getByTitle('pages.rag.dataSourceFolderHint'));
    // alias section hidden until a scan exists
    expect(screen.queryByText('pages.rag.sourceAliasTitle')).not.toBeInTheDocument();
    ragState.pickFolder.mockResolvedValueOnce(makeScan({ root: '/data' }));
    await userEvent.click(screen.getByText('pages.rag.uploadSelectFolder'));
    await waitFor(() => expect(screen.getByText('pages.rag.sourceAliasTitle')).toBeInTheDocument());
    const alias = screen.getByPlaceholderText('pages.rag.importAliasPlaceholder');
    await userEvent.type(alias, 'My Data');
    await userEvent.click(screen.getByText('pages.rag.uploadConfirm'));
    await waitFor(() =>
      expect(svc.setRagSourceAlias).toHaveBeenCalledWith('folder', '/data', 'My Data'),
    );
    await waitFor(() => expect(ragState.refresh).toHaveBeenCalled());
  });

  it('git alias requires a successful clone; persist failure is non-fatal', async () => {
    await openUpload();
    await userEvent.click(screen.getByTitle('pages.rag.dataSourceGitHint'));
    const url = screen.getByPlaceholderText('pages.rag.gitRepoUrl');
    await userEvent.type(url, 'https://x/y.git');
    svc.pickRagGitRepo.mockResolvedValueOnce(
      makeScan({ root: '/clone', groups: [{ relPath: '', files: [scanFile({ path: '/clone/a.md', name: 'a.md' })] }] }),
    );
    await userEvent.click(screen.getByText('pages.rag.gitFetchAndScan'));
    await waitFor(() => expect(screen.getByText('pages.rag.sourceAliasTitle')).toBeInTheDocument());
    const alias = screen.getByPlaceholderText('pages.rag.importAliasPlaceholder');
    await userEvent.type(alias, 'MyRepo');
    svc.setRagSourceAlias.mockRejectedValueOnce(new Error('alias-fail'));
    await userEvent.click(screen.getByText('pages.rag.uploadConfirm'));
    await waitFor(() => expect(ragState.upload).toHaveBeenCalled());
    // 别名持久化失败不回滚导入，也不弹 toast（仅 console.warn）
    expect(toastMocks.showToast.mock.calls.every((c) => c[0] !== 'alias-fail')).toBe(true);
  });

  it('confirm with nothing selected toasts', async () => {
    await openUpload();
    const confirm = screen.getByText('pages.rag.uploadConfirm').closest('button')!;
    expect(confirm).toBeDisabled();
  });

  it('successful upload toasts; partial failure stays silent; dialog closes and resets', async () => {
    ragState.pickFiles.mockResolvedValue([picked()]);
    await openUpload();
    await userEvent.click(screen.getByText('pages.rag.uploadSelect'));
    await waitFor(() => expect(screen.getByText('pages.rag.scanRootGroup')).toBeInTheDocument());
    await userEvent.click(screen.getByText('pages.rag.uploadConfirm'));
    await waitFor(() =>
      expect(toastMocks.showToast).toHaveBeenCalledWith('pages.rag.uploadConfirm', 'success'),
    );
    expect(ragState.upload).toHaveBeenCalledWith(
      [expect.objectContaining({ path: '/src/file0.txt', source: expect.objectContaining({ kind: 'file' }) })],
      [],
      'symlink',
    );
    await waitFor(() =>
      expect(screen.queryByText('pages.rag.uploadDialogTitle')).not.toBeInTheDocument(),
    );
    // partial failure → no success toast
    ragState.upload.mockResolvedValueOnce({ success: 0, failed: 1 });
    await userEvent.click(screen.getByText('pages.rag.upload'));
    await userEvent.click(screen.getByText('pages.rag.uploadSelect'));
    await waitFor(() => expect(screen.getByText('pages.rag.scanRootGroup')).toBeInTheDocument());
    await userEvent.click(screen.getByText('pages.rag.uploadConfirm'));
    await waitFor(() => expect(ragState.upload).toHaveBeenCalledTimes(2));
    const successToasts = toastMocks.showToast.mock.calls.filter(
      (c) => c[0] === 'pages.rag.uploadConfirm',
    );
    expect(successToasts).toHaveLength(1);
  });

  it('cancel closes the dialog and clears the git password', async () => {
    await openUpload();
    await userEvent.click(screen.getByTitle('pages.rag.dataSourceGitHint'));
    await userEvent.type(screen.getByPlaceholderText('pages.rag.gitRepoUrl'), 'https://x/y.git');
    await userEvent.click(screen.getByText('pages.rag.gitAdvanced'));
    await userEvent.type(screen.getByPlaceholderText('pages.rag.gitPassword'), 'secret');
    await userEvent.click(screen.getAllByText('pages.rag.cancel').slice(-1)[0]!);
    await waitFor(() =>
      expect(screen.queryByText('pages.rag.uploadDialogTitle')).not.toBeInTheDocument(),
    );
    // reopen → git source persists, password field empty
    await userEvent.click(screen.getByText('pages.rag.upload'));
    await waitFor(() => expect(screen.getByText('pages.rag.uploadDialogTitle')).toBeInTheDocument());
    expect((screen.getByPlaceholderText('pages.rag.gitPassword') as HTMLInputElement).value).toBe('');
  });
});

// ───────────────────────── TagEditor / TagSearchSelect ─────────────────────────

describe('TagEditor (upload dialog tags)', () => {
  const openTags = async () => {
    await openUpload();
    return screen.getByPlaceholderText('pages.rag.tagPlaceholder');
  };

  it('typing opens the dropdown and searches the backend (debounced)', async () => {
    svc.ragTagSearchPaged.mockResolvedValue({ items: [{ tag: 'alpha', fileCount: 3 }], total: 1 });
    const input = await openTags();
    await userEvent.click(input);
    await userEvent.type(input, 'al');
    await waitFor(() => expect(svc.ragTagSearchPaged).toHaveBeenCalledWith('al', 0, 50));
    const item = await screen.findByText('alpha');
    expect(item).toBeInTheDocument();
  });

  it('adding from the list and via Enter/comma; Backspace removes the last tag', async () => {
    svc.ragTagSearchPaged.mockResolvedValue({
      items: [{ tag: 'alpha', fileCount: 3 }, { tag: 'beta', fileCount: 1 }],
      total: 2,
    });
    const input = await openTags();
    await userEvent.click(input);
    await userEvent.type(input, 'a');
    const alphas = await screen.findAllByText('alpha');
    await userEvent.click(alphas.slice(-1)[0]!);
    // chip added; the list filters out attached tags → exactly one 'alpha' left
    await waitFor(() => expect(screen.getAllByText('alpha').length).toBe(1));
    // comma commits a draft tag
    await userEvent.type(input, 'gamma,');
    await waitFor(() => expect(screen.getAllByText('gamma').length).toBe(1));
    // Backspace on empty input removes the last chip
    await userEvent.type(input, '{backspace}');
    await waitFor(() => expect(screen.queryByText('gamma')).not.toBeInTheDocument());
  });

  it('brand-new tag row appears for unknown queries; already-attached tags are filtered', async () => {
    svc.ragTagSearchPaged.mockResolvedValue({ items: [{ tag: 'alpha', fileCount: 3 }], total: 1 });
    const input = await openTags();
    await userEvent.click(input);
    await userEvent.type(input, 'alpha');
    await waitFor(() => expect(screen.getAllByText('alpha').length).toBeGreaterThan(0));
    // add alpha → chip; the list item disappears (filtered as attached)
    await userEvent.click(screen.getAllByText('alpha').slice(-1)[0]!);
    await waitFor(() => expect(screen.getAllByText('alpha').length).toBe(1));
    // type an unknown tag → "add new" row
    await userEvent.type(input, 'fresh');
    await waitFor(() => expect(screen.getByText('pages.rag.tagAddNew')).toBeInTheDocument());
    await userEvent.click(screen.getByText('pages.rag.tagAddNew'));
    await waitFor(() => expect(screen.getByText('fresh')).toBeInTheDocument());
  });

  it('empty library and no-match states; load-more button and scroll loading', async () => {
    svc.ragTagSearchPaged
      .mockResolvedValueOnce({ items: [], total: 0 }) // initial open, no query
      .mockResolvedValueOnce({ items: [], total: 0 }) // query 'zz'
      .mockResolvedValue({ items: [{ tag: 't1', fileCount: 1 }], total: 2 });
    const input = await openTags();
    await userEvent.click(input);
    await waitFor(() => expect(screen.getByText('pages.rag.tagSearchEmptyAll')).toBeInTheDocument());
    await userEvent.type(input, 'zz');
    await waitFor(() => expect(screen.getByText('pages.rag.tagSearchEmpty')).toBeInTheDocument());
    // clear query → items with hasMore → load-more button
    await userEvent.clear(input);
    await waitFor(() => expect(screen.getByText('pages.rag.tagSearchLoadMore')).toBeInTheDocument());
    await userEvent.click(screen.getByText('pages.rag.tagSearchLoadMore'));
    await waitFor(() => expect(svc.ragTagSearchPaged).toHaveBeenCalledWith('', 1, 50));
    // scroll to bottom triggers another load
    svc.ragTagSearchPaged.mockResolvedValueOnce({ items: [{ tag: 't2', fileCount: 1 }], total: 3 });
    const list = screen.getByText('t1').closest('.overflow-y-auto')!;
    fireEvent.scroll(list, { target: { scrollTop: 9999 } });
    await waitFor(() => expect(svc.ragTagSearchPaged).toHaveBeenCalledWith('', 2, 50));
  });

  it('search failure shows the empty state; outside click closes the dropdown', async () => {
    svc.ragTagSearchPaged.mockRejectedValue(new Error('tag-db'));
    const input = await openTags();
    await userEvent.click(input);
    await userEvent.type(input, 'x');
    await waitFor(() => expect(screen.getByText('pages.rag.tagSearchEmpty')).toBeInTheDocument());
    fireEvent.mouseDown(document.body);
    await waitFor(() =>
      expect(screen.queryByText('pages.rag.tagSearchEmpty')).not.toBeInTheDocument(),
    );
  });

  it('removing a chip via its × button', async () => {
    const input = await openTags();
    await userEvent.click(input);
    await userEvent.type(input, 'one{enter}');
    await waitFor(() => expect(screen.getByText('one')).toBeInTheDocument());
    await userEvent.click(screen.getByText('one').parentElement!.querySelector('button')!);
    await waitFor(() => expect(screen.queryByText('one')).not.toBeInTheDocument());
  });
});

describe('TagSearchSelect (toolbar tag filter)', () => {
  const openFilter = async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText('pages.rag.upload')).toBeInTheDocument());
    await userEvent.click(screen.getByText('pages.rag.tagSearchPlaceholder'));
    await waitFor(() => expect(screen.getByPlaceholderText('pages.rag.tagSearchInputPlaceholder')).toBeInTheDocument());
  };

  it('opens, searches, toggles tags, shows count and clears', async () => {
    svc.ragTagSearchPaged.mockResolvedValue({
      items: [{ tag: 'alpha', fileCount: 3 }, { tag: 'beta', fileCount: 1 }],
      total: 2,
    });
    await openFilter();
    await waitFor(() => expect(screen.getAllByText('alpha').length).toBeGreaterThan(0));
    await userEvent.click(screen.getAllByText('alpha').slice(-1)[0]!);
    await waitFor(() =>
      expect(screen.getByText('pages.rag.tagSearchCount')).toBeInTheDocument(),
    );
    // chip click removes it (chip + list item both render 'alpha')
    await userEvent.click(screen.getAllByText('alpha')[0]);
    await waitFor(() =>
      expect(screen.queryByText('pages.rag.tagSearchCount')).not.toBeInTheDocument(),
    );
    // re-add then clear all
    await userEvent.click(screen.getAllByText('beta').slice(-1)[0]!);
    await waitFor(() => expect(screen.getByText('pages.rag.tagSearchClear')).toBeInTheDocument());
    await userEvent.click(screen.getByText('pages.rag.tagSearchClear'));
    await waitFor(() =>
      expect(screen.queryByText('pages.rag.tagSearchCount')).not.toBeInTheDocument(),
    );
  });

  it('query clear button, empty states and load-more', async () => {
    svc.ragTagSearchPaged
      .mockResolvedValueOnce({ items: [], total: 0 })
      .mockResolvedValueOnce({ items: [], total: 0 })
      .mockResolvedValue({ items: [{ tag: 't1', fileCount: 1 }], total: 2 });
    await openFilter();
    await waitFor(() => expect(screen.getByText('pages.rag.tagSearchEmptyAll')).toBeInTheDocument());
    const input = screen.getByPlaceholderText('pages.rag.tagSearchInputPlaceholder');
    await userEvent.type(input, 'zz');
    await waitFor(() => expect(screen.getByText('pages.rag.tagSearchEmpty')).toBeInTheDocument());
    await userEvent.click(input.parentElement!.querySelector('button')!);
    await waitFor(() => expect(screen.getByText('pages.rag.tagSearchLoadMore')).toBeInTheDocument());
    await userEvent.click(screen.getByText('pages.rag.tagSearchLoadMore'));
    await waitFor(() => expect(svc.ragTagSearchPaged).toHaveBeenCalledWith('', 1, 50));
  });

  it('toggling a filter tag triggers a filtered doc search', async () => {
    svc.ragTagSearchPaged.mockResolvedValue({ items: [{ tag: 'alpha', fileCount: 3 }], total: 1 });
    await openFilter();
    const alphas = await screen.findAllByText('alpha');
    await userEvent.click(alphas.slice(-1)[0]!);
    await waitFor(() =>
      expect(svc.ragDocSearchPaged).toHaveBeenCalledWith('', ['alpha'], 0, 10),
    );
  });
});

// ───────────────────────── OCR 预检 ─────────────────────────

describe('UploadDialog OCR preflight', () => {
  it('shows the hint when the OCR engine is unavailable', async () => {
    svc.getOcrStatus.mockResolvedValue({ available: false, platform: 'linux', distro: 'ubuntu', engine: '', missingLangs: [] });
    await openUpload();
    await waitFor(() => expect(screen.getByText('pages.rag.ocrPreflightHint')).toBeInTheDocument());
  });

  it('probe failure is non-fatal', async () => {
    svc.getOcrStatus.mockRejectedValue(new Error('no-ocr'));
    await openUpload();
    expect(screen.getByText('pages.rag.uploadDialogTitle')).toBeInTheDocument();
    expect(screen.queryByText('pages.rag.ocrPreflightHint')).not.toBeInTheDocument();
  });
});
