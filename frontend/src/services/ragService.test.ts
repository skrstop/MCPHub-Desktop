import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../utils/fetchInterceptor', () => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  apiPut: vi.fn(),
}));

import { apiGet, apiPost, apiPut } from '../utils/fetchInterceptor';
import * as rag from './ragService';

const mockedGet = vi.mocked(apiGet);
const mockedPost = vi.mocked(apiPost);
const mockedPut = vi.mocked(apiPut);

beforeEach(() => {
  mockedGet.mockReset();
  mockedPost.mockReset();
  mockedPut.mockReset();
});

type Method = 'get' | 'post' | 'put';

/** One table row per simple endpoint: success payload, missing-data
 *  fallback, and the two failure messages. */
interface Row {
  name: string;
  method: Method;
  wire: [string, unknown?];
  run: () => Promise<unknown>;
  data?: unknown;
  expected?: unknown;
  fallback?: unknown;
  failMsg: string;
  void?: boolean;
}

const rows: Row[] = [
  // --- GET, data-returning ---
  {
    name: 'ragStatus', method: 'get', wire: ['/rag/status'],
    run: () => rag.ragStatus(),
    data: { enabled: true, initializing: false }, expected: { enabled: true, initializing: false },
    fallback: { enabled: false, initializing: false }, failMsg: 'Failed to get RAG status',
  },
  {
    name: 'listRagDocs', method: 'get', wire: ['/rag/docs'],
    run: () => rag.listRagDocs(),
    data: [{ id: 'd1' }], expected: [{ id: 'd1' }],
    fallback: [], failMsg: 'Failed to list RAG docs',
  },
  {
    name: 'listRagExcludedPaths', method: 'get', wire: ['/rag/excluded-paths'],
    run: () => rag.listRagExcludedPaths(),
    data: ['/a'], expected: ['/a'],
    fallback: [], failMsg: 'Failed to list excluded paths',
  },
  {
    name: 'getRagGitCloneDir', method: 'get', wire: ['/rag/git-clone-dir?url=a%2Fb'],
    run: () => rag.getRagGitCloneDir('a/b'),
    data: '/clone', expected: '/clone',
    fallback: '', failMsg: 'Failed to get git clone dir',
  },
  {
    name: 'getGitSourceErrors', method: 'get', wire: ['/rag/git-errors'],
    run: () => rag.getGitSourceErrors(),
    data: [{ url: 'u', error: 'e' }], expected: [{ url: 'u', error: 'e' }],
    fallback: [], failMsg: 'Failed to query git source errors',
  },
  {
    name: 'getOcrStatus', method: 'get', wire: ['/rag/ocr-status'],
    run: () => rag.getOcrStatus(),
    data: { available: false, platform: 'linux' },
    expected: { available: false, platform: 'linux' },
    fallback: { available: true, platform: '', distro: null, engine: '', missingLangs: [] },
    failMsg: 'Failed to get OCR status',
  },
  {
    name: 'getRagSettings', method: 'get', wire: ['/rag/settings'],
    run: () => rag.getRagSettings(),
    data: { vectorWeight: 1 }, expected: { vectorWeight: 1 },
    fallback: {
      vectorWeight: 0.9, keywordWeight: 0.1, maxResults: 20, scoreThreshold: 0.65,
      chunkSize: 0, chunkOverlap: 0, chunkStrategy: 'auto', autoUpdateEnabled: true,
      autoUpdateIntervalSecs: 300,
      docLoadChunkKb: 200, sourceSyncAddEnabled: false, sourceSyncRemoveEnabled: true,
      historyRetention: 3,
    },
    failMsg: 'Failed to get RAG settings',
  },
  {
    name: 'getRagModelLimits', method: 'get', wire: ['/rag/model-limits'],
    run: () => rag.getRagModelLimits(),
    data: { maxContext: 4096 }, expected: { maxContext: 4096 },
    fallback: { maxContext: 2048 }, failMsg: 'Failed to get RAG model limits',
  },
  {
    name: 'getRagTools', method: 'get', wire: ['/rag/tools'],
    run: () => rag.getRagTools(),
    data: [{ name: 'rag_search' }], expected: [{ name: 'rag_search' }],
    fallback: [], failMsg: 'Failed to get RAG tools',
  },
  {
    name: 'listRagModels', method: 'get', wire: ['/rag/models'],
    run: () => rag.listRagModels(),
    data: [{ size: '0.6b' }], expected: [{ size: '0.6b' }],
    fallback: [], failMsg: 'Failed to list RAG models',
  },
  {
    name: 'currentRagModel', method: 'get', wire: ['/rag/model'],
    run: () => rag.currentRagModel(),
    data: '0.6b', expected: '0.6b',
    fallback: null, failMsg: 'Failed to get current RAG model',
  },
  // --- POST, data-returning ---
  {
    name: 'ragToggle', method: 'post', wire: ['/rag/toggle', { enabled: true }],
    run: () => rag.ragToggle(true),
    data: { enabled: true, initializing: true }, expected: { enabled: true, initializing: true },
    fallback: { enabled: false, initializing: false }, failMsg: 'Failed to toggle RAG',
  },
  {
    name: 'setRagExcludedPaths', method: 'post', wire: ['/rag/excluded-paths/set', { paths: ['/a'] }],
    run: () => rag.setRagExcludedPaths(['/a']),
    data: ['/a'], expected: ['/a'],
    fallback: [], failMsg: 'Failed to set excluded paths',
  },
  {
    name: 'getRagDoc', method: 'get', wire: ['/rag/docs/a%20b'],
    run: () => rag.getRagDoc('a b'),
    data: { id: 'a b', content: 'c' }, expected: { id: 'a b', content: 'c' },
    fallback: null, failMsg: 'Failed to get RAG doc',
  },
  {
    name: 'getRagDocPaged', method: 'post',
    wire: ['/rag/docs/get-paged', { id: 'd', offsetBytes: 10, limitBytes: 100 }],
    run: () => rag.getRagDocPaged('d', 10, 100),
    data: { id: 'd', content: 'page' }, expected: { id: 'd', content: 'page' },
    fallback: null, failMsg: 'Failed to get RAG doc',
  },
  {
    name: 'getRagChunks', method: 'post', wire: ['/rag/docs/chunks', { id: 'd' }],
    run: () => rag.getRagChunks('d'),
    data: [{ index: 0, text: 't' }], expected: [{ index: 0, text: 't' }],
    fallback: [], failMsg: 'Failed to get RAG chunks',
  },
  {
    name: 'getRagChunksPaged', method: 'post',
    wire: ['/rag/docs/chunks-paged', { id: 'd', offset: 2, pageSize: 10 }],
    run: () => rag.getRagChunksPaged('d', 2, 10),
    data: { items: [{ index: 2 }], total: 12, offset: 2, pageSize: 10 },
    expected: { items: [{ index: 2 }], total: 12, offset: 2, pageSize: 10 },
    fallback: { items: [], total: 0, offset: 2, pageSize: 10 },
    failMsg: 'Failed to get RAG chunks',
  },
  {
    name: 'pickRagFiles', method: 'post', wire: ['/rag/docs/pick', {}],
    run: () => rag.pickRagFiles(),
    data: [{ path: '/f', name: 'f' }], expected: [{ path: '/f', name: 'f' }],
    fallback: [], failMsg: 'Failed to pick files',
  },
  {
    name: 'pickRagFolder', method: 'post', wire: ['/rag/docs/pick-folder', { recursive: true }],
    run: () => rag.pickRagFolder(true),
    data: { root: '/r', skippedDirs: 1, skippedFiles: 2, groups: [], truncated: false },
    expected: { root: '/r', skippedDirs: 1, skippedFiles: 2, groups: [], truncated: false },
    fallback: { root: '', skippedDirs: 0, skippedFiles: 0, groups: [], truncated: false },
    failMsg: 'Failed to pick folder',
  },
  {
    name: 'pickRagGitRepo (defaults)', method: 'post',
    wire: ['/rag/pick-git', { url: 'u', branch: '', username: '', password: '', depth: 1 }],
    run: () => rag.pickRagGitRepo('u'),
    data: { root: '/r', skippedDirs: 0, skippedFiles: 0, groups: [], truncated: false },
    expected: { root: '/r', skippedDirs: 0, skippedFiles: 0, groups: [], truncated: false },
    fallback: { root: '', skippedDirs: 0, skippedFiles: 0, groups: [], truncated: false },
    failMsg: 'Failed to fetch git repo',
  },
  {
    name: 'updateRagDoc', method: 'post',
    wire: ['/rag/docs/update', { id: 'd', mode: 'file', filePath: 'f' }],
    run: () => rag.updateRagDoc('d', { mode: 'file', filePath: 'f' }),
    data: 3, expected: 3,
    fallback: 0, failMsg: 'Failed to update RAG doc',
  },
  {
    name: 'checkRagUpdate', method: 'post', wire: ['/rag/docs/check-update', { id: 'd' }],
    run: () => rag.checkRagUpdate('d'),
    data: { method: 'original', originalChanged: true },
    expected: { method: 'original', originalChanged: true },
    fallback: {
      method: '', hasOriginalPath: false, originalExists: false,
      hasMd5: false, originalChanged: false, lostOriginal: false,
    },
    failMsg: 'Failed to check RAG update',
  },
  {
    name: 'previewBatchUpdate', method: 'post', wire: ['/rag/docs/batch-preview', {}],
    run: () => rag.previewBatchUpdate(),
    data: { total: 4, toUpdate: 1, skipped: 2, lost: 1, added: 0, removed: 0 },
    expected: { total: 4, toUpdate: 1, skipped: 2, lost: 1, added: 0, removed: 0 },
    fallback: { total: 0, toUpdate: 0, skipped: 0, lost: 0, added: 0, removed: 0 },
    failMsg: 'Failed to preview batch update',
  },
  {
    name: 'previewRagSourceUpdate', method: 'post',
    wire: ['/rag/source-update/preview', { kind: 'git', url: 'u', root: '' }],
    run: () => rag.previewRagSourceUpdate('git', { url: 'u' }),
    data: { total: 1, toUpdate: 1, skipped: 0, lost: 0, added: 1, removed: 0, gitErrors: [] },
    expected: { total: 1, toUpdate: 1, skipped: 0, lost: 0, added: 1, removed: 0, gitErrors: [] },
    fallback: { total: 0, toUpdate: 0, skipped: 0, lost: 0, added: 0, removed: 0, gitErrors: [] },
    failMsg: 'Failed to preview source update',
  },
  {
    name: 'searchRagDocs', method: 'post', wire: ['/rag/search', { query: 'q', tags: [] }],
    run: () => rag.searchRagDocs('q'),
    data: [{ docId: 'd', score: 0.9 }], expected: [{ docId: 'd', score: 0.9 }],
    fallback: [], failMsg: 'Failed to search RAG docs',
  },
  {
    name: 'ragTagSearch', method: 'post', wire: ['/rag/tags/search', { searchKey: [] }],
    run: () => rag.ragTagSearch(),
    data: [{ tag: 'x', count: 1 }], expected: [{ tag: 'x', count: 1 }],
    fallback: [], failMsg: 'Failed to search RAG tags',
  },
  {
    name: 'ragTagSearchPaged', method: 'post',
    wire: ['/rag/tags/search-paged', { searchKey: 'k', page: 1, pageSize: 5 }],
    run: () => rag.ragTagSearchPaged('k', 1, 5),
    data: { items: [{ tag: 'x' }], total: 1, page: 1, pageSize: 5 },
    expected: { items: [{ tag: 'x' }], total: 1, page: 1, pageSize: 5 },
    fallback: { items: [], total: 0, page: 1, pageSize: 5 },
    failMsg: 'Failed to search RAG tags',
  },
  {
    name: 'ragDocSearchPaged', method: 'post',
    wire: ['/rag/docs/search-paged', { searchKey: 'k', tags: ['t'], page: 0, pageSize: 5 }],
    run: () => rag.ragDocSearchPaged('k', ['t'], 0, 5),
    data: { items: [{ id: 'd' }], total: 1, page: 0, pageSize: 5 },
    expected: { items: [{ id: 'd' }], total: 1, page: 0, pageSize: 5 },
    fallback: { items: [], total: 0, page: 0, pageSize: 5 },
    failMsg: 'Failed to search RAG docs',
  },
  {
    name: 'listRagDocHistory', method: 'post', wire: ['/rag/docs/history/list', { docId: 'd' }],
    run: () => rag.listRagDocHistory('d'),
    data: [{ version: 1 }], expected: [{ version: 1 }],
    fallback: [], failMsg: 'Failed to list doc history',
  },
  {
    name: 'diffRagDocHistory (toVersion omitted)', method: 'post',
    wire: ['/rag/docs/history/diff', { docId: 'd', fromVersion: 1, toVersion: undefined }],
    run: () => rag.diffRagDocHistory('d', 1),
    data: 'diff text', expected: 'diff text',
    fallback: '', failMsg: 'Failed to diff doc history',
  },
  {
    name: 'reindexAllRag', method: 'post', wire: ['/rag/reindex-all', {}],
    run: () => rag.reindexAllRag(),
    data: 5, expected: 5,
    fallback: 0, failMsg: 'Failed to reindex RAG docs',
  },
  {
    name: 'selectRagModel', method: 'post', wire: ['/rag/select-model', { size: '0.6b' }],
    run: () => rag.selectRagModel('0.6b'),
    data: { enabled: true, initializing: true, needsReindex: true },
    expected: { enabled: true, initializing: true, needsReindex: true },
    fallback: { enabled: false, initializing: false }, failMsg: 'Failed to select RAG model',
  },
  {
    name: 'cancelModelDownload', method: 'post', wire: ['/rag/download-cancel', { size: '0.6b' }],
    run: () => rag.cancelModelDownload('0.6b'),
    data: true, expected: true,
    fallback: false, failMsg: 'Failed to cancel download',
  },
  {
    name: 'openModelDir', method: 'post', wire: ['/rag/open-model-dir', { size: '0.6b' }],
    run: () => rag.openModelDir('0.6b'),
    data: '/models/0.6b', expected: '/models/0.6b',
    fallback: '', failMsg: 'Failed to open model directory',
  },
  // --- POST, void-returning ---
  {
    name: 'setRagSourceAlias', method: 'post',
    wire: ['/rag/source-alias', { kind: 'folder', identity: 'p', alias: 'a' }],
    run: () => rag.setRagSourceAlias('folder', 'p', 'a'),
    failMsg: 'Failed to set source alias', void: true,
  },
  {
    name: 'uploadRagDoc (defaults)', method: 'post',
    wire: ['/rag/docs/upload', { filePath: 'f', tags: [], method: 'symlink', source: null }],
    run: () => rag.uploadRagDoc('f'),
    failMsg: 'Failed to upload RAG doc', void: true,
  },
  {
    name: 'beginRagImportSession', method: 'post', wire: ['/rag/import-session/begin', {}],
    run: () => rag.beginRagImportSession(),
    failMsg: 'Failed to begin import session', void: true,
  },
  {
    name: 'endRagImportSession', method: 'post', wire: ['/rag/import-session/end', {}],
    run: () => rag.endRagImportSession(),
    failMsg: 'Failed to end import session', void: true,
  },
  {
    name: 'deleteRagDoc', method: 'post', wire: ['/rag/docs/delete', { id: 'd' }],
    run: () => rag.deleteRagDoc('d'),
    failMsg: 'Failed to delete RAG doc', void: true,
  },
  {
    name: 'batchUpdateRagDocs', method: 'post', wire: ['/rag/docs/batch-update', {}],
    run: () => rag.batchUpdateRagDocs(),
    failMsg: 'Failed to start batch update', void: true,
  },
  {
    name: 'setRagTags', method: 'post', wire: ['/rag/docs/set-tags', { id: 'd', tags: ['x'] }],
    run: () => rag.setRagTags('d', ['x']),
    failMsg: 'Failed to set RAG tags', void: true,
  },
  {
    name: 'deleteRagDocHistory', method: 'post',
    wire: ['/rag/docs/history/delete', { docId: 'd', versions: [1, 2] }],
    run: () => rag.deleteRagDocHistory('d', [1, 2]),
    failMsg: 'Failed to delete doc history', void: true,
  },
  {
    name: 'openRagFileLocation (default target)', method: 'post',
    wire: ['/rag/open-location', { id: 'd', target: undefined }],
    run: () => rag.openRagFileLocation('d'),
    failMsg: 'Failed to open file location', void: true,
  },
  {
    name: 'openRagSourceFile', method: 'post', wire: ['/rag/open-source-file', { id: 'd' }],
    run: () => rag.openRagSourceFile('d'),
    failMsg: 'Failed to open source file', void: true,
  },
  {
    name: 'openRagDocHistorySource', method: 'post',
    wire: ['/rag/open-history-source', { docId: 'd', version: 2 }],
    run: () => rag.openRagDocHistorySource('d', 2),
    failMsg: 'Failed to open history source file', void: true,
  },
  {
    name: 'openRagDocHistoryLocation', method: 'post',
    wire: ['/rag/open-history-location', { docId: 'd', version: 2 }],
    run: () => rag.openRagDocHistoryLocation('d', 2),
    failMsg: 'Failed to open history file location', void: true,
  },
  {
    name: 'downloadRagModel (no source)', method: 'post',
    wire: ['/rag/download-model', { size: '0.6b', source: undefined }],
    run: () => rag.downloadRagModel('0.6b'),
    failMsg: 'Failed to download RAG model', void: true,
  },
  // --- PUT ---
  {
    name: 'saveRagSettings', method: 'put',
    wire: ['/rag/settings', { vectorWeight: 0.5 }],
    run: () => rag.saveRagSettings({ vectorWeight: 0.5 } as never),
    failMsg: 'Failed to save RAG settings', void: true,
  },
];

describe('ragService — table-driven endpoint coverage', () => {
  it.each(rows)('$name returns the payload on success', async (row) => {
    const mock = row.method === 'get' ? mockedGet : row.method === 'post' ? mockedPost : mockedPut;
    mock.mockResolvedValue({ success: true, data: row.data } as never);
    const out = await row.run();
    if (row.method === 'get') {
      expect(mockedGet).toHaveBeenCalledWith(row.wire[0]);
    } else {
      expect(mock).toHaveBeenCalledWith(row.wire[0], row.wire[1]);
    }
    if (!row.void) expect(out).toEqual(row.expected);
    else expect(out).toBeUndefined();
  });

  it.each(rows.filter((r) => !r.void))(
    '$name falls back when data is missing',
    async (row) => {
      const mock = row.method === 'get' ? mockedGet : row.method === 'post' ? mockedPost : mockedPut;
      mock.mockResolvedValue({ success: true } as never);
      await expect(row.run()).resolves.toEqual(row.fallback);
    },
  );

  it.each(rows)('$name throws the server message on failure', async (row) => {
    const mock = row.method === 'get' ? mockedGet : row.method === 'post' ? mockedPost : mockedPut;
    mock.mockResolvedValue({ success: false, message: 'boom' } as never);
    await expect(row.run()).rejects.toThrow('boom');
  });

  it.each(rows)('$name throws the fallback message on failure without a message', async (row) => {
    const mock = row.method === 'get' ? mockedGet : row.method === 'post' ? mockedPost : mockedPut;
    mock.mockResolvedValue({ success: false } as never);
    await expect(row.run()).rejects.toThrow(row.failMsg);
  });
});

describe('ragService — special branches', () => {
  it('uploadRagDoc passes explicit tags/method/source', async () => {
    mockedPost.mockResolvedValue({ success: true } as never);
    const source = { type: 'git', url: 'u' } as never;
    await rag.uploadRagDoc('f', ['t'], 'copy', source);
    expect(mockedPost).toHaveBeenCalledWith('/rag/docs/upload', {
      filePath: 'f', tags: ['t'], method: 'copy', source,
    });
  });

  it('pickRagGitRepo passes explicit branch/credentials/depth', async () => {
    mockedPost.mockResolvedValue({ success: true, data: { root: '/r' } } as never);
    await rag.pickRagGitRepo('u', 'main', 'user', 'pass', 3);
    expect(mockedPost).toHaveBeenCalledWith('/rag/pick-git', {
      url: 'u', branch: 'main', username: 'user', password: 'pass', depth: 3,
    });
  });

  it('openRagFileLocation passes target "source"', async () => {
    mockedPost.mockResolvedValue({ success: true } as never);
    await rag.openRagFileLocation('d', 'source');
    expect(mockedPost).toHaveBeenCalledWith('/rag/open-location', { id: 'd', target: 'source' });
  });

  it('diffRagDocHistory passes an explicit toVersion', async () => {
    mockedPost.mockResolvedValue({ success: true, data: 'd' } as never);
    await rag.diffRagDocHistory('d', 1, 2);
    expect(mockedPost).toHaveBeenCalledWith('/rag/docs/history/diff', {
      docId: 'd', fromVersion: 1, toVersion: 2,
    });
  });

  it('updateRagDoc defaults filePath to empty string', async () => {
    mockedPost.mockResolvedValue({ success: true, data: 1 } as never);
    await rag.updateRagDoc('d', { mode: 'original' });
    expect(mockedPost).toHaveBeenCalledWith('/rag/docs/update', {
      id: 'd', mode: 'original', filePath: '',
    });
  });

  it('getRagDocHistory returns the version doc', async () => {
    const doc = { id: 'd', content: 'old' };
    mockedPost.mockResolvedValue({ success: true, data: doc } as never);
    await expect(rag.getRagDocHistory('d', 2)).resolves.toBe(doc);
    expect(mockedPost).toHaveBeenCalledWith('/rag/docs/history/get', { docId: 'd', version: 2 });
  });

  it('getRagDocHistory throws when the version is missing', async () => {
    mockedPost.mockResolvedValue({ success: true } as never);
    await expect(rag.getRagDocHistory('d', 2)).rejects.toThrow('History version not found');
  });

  it('refreshRagSource maps the tuple result', async () => {
    mockedPost.mockResolvedValue({ success: true, data: [1, 2, 3] } as never);
    await expect(rag.refreshRagSource('git', { url: 'u' })).resolves.toEqual({
      added: 1, removed: 2, updated: 3,
    });
    expect(mockedPost).toHaveBeenCalledWith('/rag/source-update', {
      kind: 'git', url: 'u', root: '',
    });
  });

  it('refreshRagSource defaults missing tuple entries to 0', async () => {
    mockedPost.mockResolvedValue({ success: true, data: [5] } as never);
    await expect(rag.refreshRagSource('folder', { root: '/r' })).resolves.toEqual({
      added: 5, removed: 0, updated: 0,
    });
  });

  it('refreshRagSource defaults a missing payload to all zeros', async () => {
    mockedPost.mockResolvedValue({ success: true } as never);
    await expect(rag.refreshRagSource('file')).resolves.toEqual({
      added: 0, removed: 0, updated: 0,
    });
  });

  it('refreshRagSource throws the server message on failure', async () => {
    mockedPost.mockResolvedValue({ success: false, message: 'nope' } as never);
    await expect(rag.refreshRagSource('git')).rejects.toThrow('nope');
  });

  it('getRagDocHistory throws the fallback message on failure without a message', async () => {
    mockedPost.mockResolvedValue({ success: false } as never);
    await expect(rag.getRagDocHistory('d', 2)).rejects.toThrow('Failed to read doc history');
  });

  it('refreshRagSource hits both url and root optional branches', async () => {
    mockedPost.mockResolvedValue({ success: true, data: [1, 1, 1] } as never);
    await rag.refreshRagSource('git', { url: 'u', root: 'r' });
    expect(mockedPost).toHaveBeenLastCalledWith('/rag/source-update', {
      kind: 'git', url: 'u', root: 'r',
    });
    await rag.refreshRagSource('folder', {});
    expect(mockedPost).toHaveBeenLastCalledWith('/rag/source-update', {
      kind: 'folder', url: '', root: '',
    });
  });

  it('previewRagSourceUpdate defaults missing url/root to empty strings', async () => {
    mockedPost.mockResolvedValue({ success: true } as never);
    await rag.previewRagSourceUpdate('folder', { root: '/r' });
    expect(mockedPost).toHaveBeenCalledWith('/rag/source-update/preview', {
      kind: 'folder', url: '', root: '/r',
    });
    await rag.previewRagSourceUpdate('file', {});
    expect(mockedPost).toHaveBeenLastCalledWith('/rag/source-update/preview', {
      kind: 'file', url: '', root: '',
    });
  });

  it('refreshRagSource throws the fallback message on failure without a message', async () => {
    mockedPost.mockResolvedValue({ success: false } as never);
    await expect(rag.refreshRagSource('git')).rejects.toThrow('Failed to refresh source');
  });

  it('cancelRagGitPick returns true on success with truthy data', async () => {
    mockedPost.mockResolvedValue({ success: true, data: true } as never);
    await expect(rag.cancelRagGitPick('u')).resolves.toBe(true);
    expect(mockedPost).toHaveBeenCalledWith('/rag/cancel-git-pick', { url: 'u' });
  });

  it('cancelRagGitPick returns false on success with falsy data', async () => {
    mockedPost.mockResolvedValue({ success: true, data: false } as never);
    await expect(rag.cancelRagGitPick('u')).resolves.toBe(false);
  });

  it('cancelRagGitPick returns false on failure instead of throwing', async () => {
    mockedPost.mockResolvedValue({ success: false, message: 'no pick' } as never);
    await expect(rag.cancelRagGitPick('u')).resolves.toBe(false);
  });

  it('modelDownloadStatus returns the progress on success', async () => {
    const progress = { percent: 10, status: 'downloading' } as never;
    mockedGet.mockResolvedValue({ success: true, data: progress } as never);
    await expect(rag.modelDownloadStatus('0.6b')).resolves.toBe(progress);
    expect(mockedGet).toHaveBeenCalledWith(
      `/rag/download-status?size=${encodeURIComponent('0.6b')}`,
    );
  });

  it('modelDownloadStatus returns null when data is missing', async () => {
    mockedGet.mockResolvedValue({ success: true } as never);
    await expect(rag.modelDownloadStatus('m')).resolves.toBeNull();
  });

  it('modelDownloadStatus returns null on failure instead of throwing', async () => {
    mockedGet.mockResolvedValue({ success: false, message: 'gone' } as never);
    await expect(rag.modelDownloadStatus('m')).resolves.toBeNull();
  });

  it('downloadRagModel passes an explicit source', async () => {
    mockedPost.mockResolvedValue({ success: true } as never);
    await rag.downloadRagModel('0.6b', 'hf');
    expect(mockedPost).toHaveBeenCalledWith('/rag/download-model', { size: '0.6b', source: 'hf' });
  });
});
