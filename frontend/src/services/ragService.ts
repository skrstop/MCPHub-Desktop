import { apiGet, apiPost, apiPut } from '../utils/fetchInterceptor';
import type { ModelDownloadProgress } from '@/components/ui/ModelSelector';
import {
  RagDoc,
  RagDocHistoryVersion,
  RagDocInfo,
  RagChunk,
  RagChunkPage,
  RagFolderScan,
  RagPickedFile,
  RagSettings,
  RagSearchResult,
  GitSourceError,
  RagStatus,
  RagTagStat,
  RagTagPage,
  RagDocPage,
  RagModelLimits,
  RagModelInfo,
  RagUpdateCheck,
  RagOcrStatus,
  BatchPreview,
  DocSource,
  ApiResponse,
} from '@/types';

/** RAG runtime status (switch state). */
export const ragStatus = async (): Promise<RagStatus> => {
  const response: ApiResponse<RagStatus> = await apiGet('/rag/status');
  if (!response.success) throw new Error(response.message || 'Failed to get RAG status');
  return response.data ?? { enabled: false, initializing: false };
};

/** Enable/disable RAG. Enabling blocks until the model + vector DB are ready. */
export const ragToggle = async (enabled: boolean): Promise<RagStatus> => {
  const response: ApiResponse<RagStatus> = await apiPost('/rag/toggle', { enabled });
  if (!response.success) throw new Error(response.message || 'Failed to toggle RAG');
  return response.data ?? { enabled: false, initializing: false };
};

/** List all documents (metadata only). Works with RAG off. */
export const listRagDocs = async (): Promise<RagDocInfo[]> => {
  const response: ApiResponse<RagDocInfo[]> = await apiGet('/rag/docs');
  if (!response.success) throw new Error(response.message || 'Failed to list RAG docs');
  return response.data || [];
};

/** Read the exclusion registry: absolute paths (or directories) the update
 *  pipeline ignores (no re-index, no source-sync add/remove). */
export const listRagExcludedPaths = async (): Promise<string[]> => {
  const response: ApiResponse<string[]> = await apiGet('/rag/excluded-paths');
  if (!response.success) throw new Error(response.message || 'Failed to list excluded paths');
  return response.data || [];
};

/** Replace the exclusion registry wholesale. Returns the stored list. */
export const setRagExcludedPaths = async (paths: string[]): Promise<string[]> => {
  const response: ApiResponse<string[]> = await apiPost('/rag/excluded-paths/set', { paths });
  if (!response.success) throw new Error(response.message || 'Failed to set excluded paths');
  return response.data || [];
};

/** The persistent clone directory for a git source URL — the tree view's
 *  per-source exclude button adds it to the exclusion registry (a dir entry
 *  prefix-covers every doc of that repo). */
export const getRagGitCloneDir = async (url: string): Promise<string> => {
  const response: ApiResponse<string> = await apiGet(
    `/rag/git-clone-dir?url=${encodeURIComponent(url)}`,
  );
  if (!response.success) throw new Error(response.message || 'Failed to get git clone dir');
  return response.data || '';
};

/** Set (alias non-empty) or clear (alias empty) a folder/git source's display
 *  alias. `identity` = folder root path / git URL (sourceRoot / gitUrl from
 *  the doc list). */
export const setRagSourceAlias = async (
  kind: 'folder' | 'git',
  identity: string,
  alias: string,
): Promise<void> => {
  const response: ApiResponse<null> = await apiPost('/rag/source-alias', {
    kind,
    identity,
    alias,
  });
  if (!response.success) throw new Error(response.message || 'Failed to set source alias');
};

/** Get the full content of a document (for the View dialog). Unpaged — kept
 *  for the rag_get MCP path; the View dialog uses `getRagDocPaged`. */
export const getRagDoc = async (id: string): Promise<RagDoc | null> => {
  const response: ApiResponse<RagDoc | null> = await apiGet(`/rag/docs/${encodeURIComponent(id)}`);
  if (!response.success) throw new Error(response.message || 'Failed to get RAG doc');
  return response.data ?? null;
};

/** Paged doc-detail read for the View dialog: skip `offsetBytes` UTF-8 bytes
 *  of the decoded content, return up to `limitBytes` more (0 = the user's
 *  configured docLoadChunkKb page size). The result's truncated / nextOffset /
 *  contentTotalBytes drive the "load more" button. Prevents loading a huge
 *  document's whole content at once (which crashed the WebView). */
export const getRagDocPaged = async (
  id: string,
  offsetBytes: number,
  limitBytes: number,
): Promise<RagDoc | null> => {
  const response: ApiResponse<RagDoc | null> = await apiPost('/rag/docs/get-paged', {
    id,
    offsetBytes,
    limitBytes,
  });
  if (!response.success) throw new Error(response.message || 'Failed to get RAG doc');
  return response.data ?? null;
};

/** Get a document's chunks (index + text, no embeddings) for the "view
 *  chunks" dialog. Requires RAG enabled (chunks live in lancedb). Unpaged —
 *  the dialog uses `getRagChunksPaged`. */
export const getRagChunks = async (id: string): Promise<RagChunk[]> => {
  const response: ApiResponse<RagChunk[]> = await apiPost('/rag/docs/chunks', { id });
  if (!response.success) throw new Error(response.message || 'Failed to get RAG chunks');
  return response.data ?? [];
};

/** Paginated chunks for the "view chunks" dialog: `offset` chunks skipped,
 *  then up to `pageSize` returned + the total count, so the UI can auto-load
 *  the next page on scroll-to-bottom. Requires RAG enabled. */
export const getRagChunksPaged = async (
  id: string,
  offset: number,
  pageSize: number,
): Promise<RagChunkPage> => {
  const response: ApiResponse<RagChunkPage> = await apiPost('/rag/docs/chunks-paged', {
    id,
    offset,
    pageSize,
  });
  if (!response.success) throw new Error(response.message || 'Failed to get RAG chunks');
  return response.data ?? { items: [], total: 0, offset, pageSize };
};

/**
 * Open the OS multi-file picker (plain-text filter). Returns the chosen paths
 * + display names — no file bytes cross the IPC boundary; the backend reads
 * from disk at upload time (handles large files without OOM).
 */
export const pickRagFiles = async (): Promise<RagPickedFile[]> => {
  const response: ApiResponse<RagPickedFile[]> = await apiPost('/rag/docs/pick', {});
  if (!response.success) throw new Error(response.message || 'Failed to pick files');
  return response.data || [];
};

/**
 * Open the OS folder picker and scan the folder for import candidates,
 * grouped per sub-directory. `recursive=false` scans only immediate file
 * children (single root group, the pre-existing behavior); `recursive=true`
 * walks all descendant directories, skipping dev dirs (folder_ignore.json),
 * hidden entries, and symlinks, with a 500-file candidate cap. No file bytes
 * cross the IPC boundary.
 */
export const pickRagFolder = async (recursive: boolean): Promise<RagFolderScan> => {
  const response: ApiResponse<RagFolderScan> = await apiPost('/rag/docs/pick-folder', { recursive });
  if (!response.success) throw new Error(response.message || 'Failed to pick folder');
  return response.data || { root: '', skippedDirs: 0, skippedFiles: 0, groups: [], truncated: false };
};

/**
 * Upload a single plain-text document by disk path. The backend reads the
 * bytes from disk, detects + converts the encoding to UTF-8, then chunks +
 * embeds + indexes. The frontend loops over the picked paths, calling this
 * once per file for per-file progress. `method` selects the import method:
 * "symlink" (default — record original_path, no copy) or "copy".
 */
export const uploadRagDoc = async (
  filePath: string,
  tags: string[] = [],
  method: 'symlink' | 'copy' = 'symlink',
  source?: DocSource,
): Promise<void> => {
  const response: ApiResponse = await apiPost('/rag/docs/upload', { filePath, tags, method, source: source ?? null });
  if (!response.success) throw new Error(response.message || 'Failed to upload RAG doc');
};

/**
 * Bracket an import batch: `begin` before the per-file upload loop, `end`
 * when the loop finishes (or is cancelled — the caller's finally block must
 * always end it). While the session is active the backend defers git-source
 * refreshes + the auto-update tick so they can't race the in-flight imports,
 * and a window close asks the loop to stop at the next file boundary
 * (rag://import-cancel-requested).
 */
export const beginRagImportSession = async (): Promise<void> => {
  const response: ApiResponse = await apiPost('/rag/import-session/begin', {});
  if (!response.success) throw new Error(response.message || 'Failed to begin import session');
};

export const endRagImportSession = async (): Promise<void> => {
  const response: ApiResponse = await apiPost('/rag/import-session/end', {});
  if (!response.success) throw new Error(response.message || 'Failed to end import session');
};

/**
 * Git data source: clone (first time) or refresh the repo into the app-data
 * clone dir, then scan it with the same candidate rules as the folder picker.
 * `username`/`password` are optional (public repos pull anonymously). Throws
 * an `GIT_AUTH_REQUIRED:`-prefixed error when the remote demands credentials.
 */
export const pickRagGitRepo = async (
  url: string,
  branch?: string,
  username?: string,
  password?: string,
  depth: number = 1,
): Promise<RagFolderScan> => {
  const response: ApiResponse<RagFolderScan> = await apiPost('/rag/pick-git', {
    url,
    branch: branch ?? '',
    username: username ?? '',
    password: password ?? '',
    depth,
  });
  if (!response.success) throw new Error(response.message || 'Failed to fetch git repo');
  return response.data || { root: '', skippedDirs: 0, skippedFiles: 0, groups: [], truncated: false };
};

/** Cancel an in-flight git pick/clone (the "取消" button). The pending
 *  pickRagGitRepo promise then rejects with a PICK_CANCELLED error. */
export const cancelRagGitPick = async (url: string): Promise<boolean> => {
  const response: ApiResponse<boolean> = await apiPost('/rag/cancel-git-pick', { url });
  return response.success ? !!response.data : false;
};

/** Delete a document: removes its files + vector DB records. For "symlink"
 *  docs the original file is left untouched (only meta + vectors removed). */
export const deleteRagDoc = async (id: string): Promise<void> => {
  const response: ApiResponse = await apiPost('/rag/docs/delete', { id });
  if (!response.success) throw new Error(response.message || 'Failed to delete RAG doc');
};

/** Update an existing document in place.
 *  - mode='original': re-read the recorded original_path + re-index (the "from
 *    original" button). filePath is ignored.
 *  - mode='file': read a freshly-picked filePath + overwrite (the "manual
 *    upload" button). The new file becomes the recorded original_path.
 *  Returns the new chunk count. Requires RAG enabled (re-embeds). */
export const updateRagDoc = async (
  id: string,
  opts: { mode: 'original' | 'file'; filePath?: string },
): Promise<number> => {
  const response: ApiResponse<number> = await apiPost('/rag/docs/update', {
    id,
    mode: opts.mode,
    filePath: opts.filePath ?? '',
  });
  if (!response.success) throw new Error(response.message || 'Failed to update RAG doc');
  return response.data ?? 0;
};

/** Single-doc update check: classify the recorded original's state (lost /
 *  changed / no-change / legacy-no-path) so the UpdateDialog renders the right
 *  branch. Cheap (one md5 of the source, no embedding). */
export const checkRagUpdate = async (id: string): Promise<RagUpdateCheck> => {
  const response: ApiResponse<RagUpdateCheck> = await apiPost('/rag/docs/check-update', { id });
  if (!response.success) throw new Error(response.message || 'Failed to check RAG update');
  return (
    response.data ?? {
      method: '',
      hasOriginalPath: false,
      originalExists: false,
      hasMd5: false,
      originalChanged: false,
      lostOriginal: false,
    }
  );
};

/** Batch-update preview: aggregate counts (total / toUpdate / skipped / lost)
 *  over all docs, shown in the confirm dialog before the expensive re-index
 *  pass runs. No embedding. */
export const previewBatchUpdate = async (): Promise<BatchPreview> => {
  const response: ApiResponse<BatchPreview> = await apiPost('/rag/docs/batch-preview', {});
  if (!response.success) throw new Error(response.message || 'Failed to preview batch update');
  return response.data ?? { total: 0, toUpdate: 0, skipped: 0, lost: 0, added: 0, removed: 0 };
};

/** Last recorded git-source refresh failures (no network I/O). Backs the
 *  batch-update progress dialog's warning icon (click -> error list). */
export const getGitSourceErrors = async (): Promise<GitSourceError[]> => {
  const response: ApiResponse<GitSourceError[]> = await apiGet('/rag/git-errors');
  if (!response.success) throw new Error(response.message || 'Failed to query git source errors');
  return response.data ?? [];
};

/** OCR capability probe: upload-dialog pre-flight + the OCR-missing failure
 *  dialog (Linux needs the external tesseract binary + language packs). */
export const getOcrStatus = async (): Promise<RagOcrStatus> => {
  const response: ApiResponse<RagOcrStatus> = await apiGet('/rag/ocr-status');
  if (!response.success) throw new Error(response.message || 'Failed to get OCR status');
  return response.data ?? { available: true, platform: '', distro: null, engine: '', missingLangs: [] };
};

/** Run the batch update in the background: re-index every doc whose source
 *  changed. Returns immediately; progress arrives via the
 *  `rag://batch-update-progress` event. Guarded against double triggers. */
export const batchUpdateRagDocs = async (): Promise<void> => {
  const response: ApiResponse = await apiPost('/rag/docs/batch-update', {});
  if (!response.success) throw new Error(response.message || 'Failed to start batch update');
};

/** Source-level manual update (the tree view's per-source refresh button):
 *  git — force-refresh the repo's persistent clone; then (both kinds) run the
 *  source-level sync scoped to this source + re-index its changed docs.
 *  Runs INLINE (awaited) — progress arrives via the shared
 *  `rag://batch-update-progress` events. Returns (added, removed, updated). */
export const refreshRagSource = async (
  kind: 'git' | 'folder' | 'file',
  opts: { url?: string; root?: string } = {},
): Promise<{ added: number; removed: number; updated: number }> => {
  const response: ApiResponse<[number, number, number]> = await apiPost('/rag/source-update', {
    kind,
    url: opts.url ?? '',
    root: opts.root ?? '',
  });
  if (!response.success) throw new Error(response.message || 'Failed to refresh source');
  const [added = 0, removed = 0, updated = 0] = response.data || [];
  return { added, removed, updated };
};

/** Source-scoped batch preview: the confirm-dialog counts for the per-source
 *  refresh button (same shape as the batch preview, scoped to one source;
 *  git targets are force-refreshed first so counts reflect the remote). */
export const previewRagSourceUpdate = async (
  kind: 'git' | 'folder' | 'file',
  opts: { url?: string; root?: string } = {},
): Promise<BatchPreview> => {
  const response: ApiResponse<BatchPreview> = await apiPost('/rag/source-update/preview', {
    kind,
    url: opts.url ?? '',
    root: opts.root ?? '',
  });
  if (!response.success) throw new Error(response.message || 'Failed to preview source update');
  return (
    response.data || {
      total: 0,
      toUpdate: 0,
      skipped: 0,
      lost: 0,
      added: 0,
      removed: 0,
      gitErrors: [],
    }
  );
};

/** Set the absolute tag list for a document (re-indexes its chunks). */
export const setRagTags = async (id: string, tags: string[]): Promise<void> => {
  const response: ApiResponse = await apiPost('/rag/docs/set-tags', { id, tags });
  if (!response.success) throw new Error(response.message || 'Failed to set RAG tags');
};

/** Run a similarity search. Returns fragments + scores. Optional tag filter. */
export const searchRagDocs = async (query: string, tags: string[] = []): Promise<RagSearchResult[]> => {
  const response: ApiResponse<RagSearchResult[]> = await apiPost('/rag/search', { query, tags });
  if (!response.success) throw new Error(response.message || 'Failed to search RAG docs');
  return response.data || [];
};

/** List/search distinct tags in the RAG library. Empty `searchKey` returns all.
 *  Unbounded — kept for the MCP tool / legacy callers; the UI dropdowns use
 *  `ragTagSearchPaged` instead. */
export const ragTagSearch = async (searchKey: string[] = []): Promise<RagTagStat[]> => {
  const response: ApiResponse<RagTagStat[]> = await apiPost('/rag/tags/search', { searchKey });
  if (!response.success) throw new Error(response.message || 'Failed to search RAG tags');
  return response.data || [];
};

/** Paginated tag search backing the searchable dropdowns. `page` is 0-based.
 *  Returns one page of items + the total matching count so the UI can load
 *  more pages / stop fetching. */
export const ragTagSearchPaged = async (
  searchKey: string,
  page: number,
  pageSize: number,
): Promise<RagTagPage> => {
  const response: ApiResponse<RagTagPage> = await apiPost('/rag/tags/search-paged', {
    searchKey,
    page,
    pageSize,
  });
  if (!response.success) throw new Error(response.message || 'Failed to search RAG tags');
  return response.data ?? { items: [], total: 0, page, pageSize };
};

/** Paginated document search backing the file list's toolbar (name substring +
 *  ANY-match tag filter), executed in SQL over the rag_docs mirror table.
 *  `page` is 0-based; returns one page of enriched RagDocInfo + the total
 *  matching count so the UI can load more pages / stop fetching. */
export const ragDocSearchPaged = async (
  searchKey: string,
  tags: string[],
  page: number,
  pageSize: number,
): Promise<RagDocPage> => {
  const response: ApiResponse<RagDocPage> = await apiPost('/rag/docs/search-paged', {
    searchKey,
    tags,
    page,
    pageSize,
  });
  if (!response.success) throw new Error(response.message || 'Failed to search RAG docs');
  return response.data ?? { items: [], total: 0, page, pageSize };
};

/** Get RAG search settings (weights + max results + auto-update + doc page
 *  size). */
export const getRagSettings = async (): Promise<RagSettings> => {
  const response: ApiResponse<RagSettings> = await apiGet('/rag/settings');
  if (!response.success) throw new Error(response.message || 'Failed to get RAG settings');
  return (
    response.data ?? {
      vectorWeight: 0.9,
      keywordWeight: 0.1,
      maxResults: 20,
      scoreThreshold: 0.65,
      chunkSize: 0,
      chunkOverlap: 0,
      chunkStrategy: 'auto',
      autoUpdateEnabled: true,
      autoUpdateIntervalSecs: 300,
      docLoadChunkKb: 200,
      sourceSyncAddEnabled: false,
      sourceSyncRemoveEnabled: true,
      historyRetention: 3,
    }
  );
};

/** Persist RAG search settings. */
export const saveRagSettings = async (settings: RagSettings): Promise<void> => {
  const response: ApiResponse = await apiPut('/rag/settings', settings);
  if (!response.success) throw new Error(response.message || 'Failed to save RAG settings');
};

/** List a doc's historical versions, newest first. */
export const listRagDocHistory = async (docId: string): Promise<RagDocHistoryVersion[]> => {
  const response: ApiResponse<RagDocHistoryVersion[]> = await apiPost('/rag/docs/history/list', { docId });
  if (!response.success) throw new Error(response.message || 'Failed to list doc history');
  return response.data ?? [];
};

/** Read one historical version's full content (View-dialog shape). */
export const getRagDocHistory = async (docId: string, version: number): Promise<RagDoc> => {
  const response: ApiResponse<RagDoc> = await apiPost('/rag/docs/history/get', { docId, version });
  if (!response.success) throw new Error(response.message || 'Failed to read doc history');
  if (!response.data) throw new Error('History version not found');
  return response.data;
};

/** Batch-delete historical versions of a doc. */
export const deleteRagDocHistory = async (docId: string, versions: number[]): Promise<void> => {
  const response: ApiResponse = await apiPost('/rag/docs/history/delete', { docId, versions });
  if (!response.success) throw new Error(response.message || 'Failed to delete doc history');
};

/** B13/T14.3「设为主版本」：当前内容入史 + 所选历史上台 + 重嵌。
 *  返回 (归档出的新版本号, 上台后的主版本号)。 */
export const restoreRagDocHistory = async (
  docId: string,
  version: number,
): Promise<[number, number]> => {
  const response: ApiResponse<[number, number]> = await apiPost('/rag/docs/history/restore', {
    docId,
    version,
  });
  if (!response.success) throw new Error(response.message || 'Failed to restore doc history');
  return response.data ?? [0, version];
};

/** Diff two versions of a doc (toVersion omitted = current content). */
export const diffRagDocHistory = async (
  docId: string,
  fromVersion: number,
  toVersion?: number,
): Promise<string> => {
  const response: ApiResponse<string> = await apiPost('/rag/docs/history/diff', {
    docId,
    fromVersion,
    toVersion,
  });
  if (!response.success) throw new Error(response.message || 'Failed to diff doc history');
  return response.data ?? '';
};

/** Model context window (tokens), to cap chunk_size in the UI. */
export const getRagModelLimits = async (): Promise<RagModelLimits> => {
  const response: ApiResponse<RagModelLimits> = await apiGet('/rag/model-limits');
  if (!response.success) throw new Error(response.message || 'Failed to get RAG model limits');
  return response.data ?? { maxContext: 2048 };
};

/** The app-level RAG MCP tools (name/description/inputSchema). Empty if RAG off. */
export const getRagTools = async (): Promise<Record<string, unknown>[]> => {
  const response: ApiResponse<Record<string, unknown>[]> = await apiGet('/rag/tools');
  if (!response.success) throw new Error(response.message || 'Failed to get RAG tools');
  return response.data ?? [];
};

/** Reveal a document's file location in the OS file manager.
 *  `target: "source"` reveals the ORIGINAL imported file; default/omitted
 *  reveals the content file (extracted Markdown for PDF/Office/image docs). */
export const openRagFileLocation = async (id: string, target?: 'source' | 'content'): Promise<void> => {
  const response: ApiResponse = await apiPost('/rag/open-location', { id, target });
  if (!response.success) throw new Error(response.message || 'Failed to open file location');
};

/** Open a doc's ORIGINAL source file with the OS default application
 *  ("view source file" for PDF/Office/image imports). */
export const openRagSourceFile = async (id: string): Promise<void> => {
  const response: ApiResponse = await apiPost('/rag/open-source-file', { id });
  if (!response.success) throw new Error(response.message || 'Failed to open source file');
};

/** Open one HISTORY version's archived RAW original with the OS default
 *  application ("查看源文件" in the history detail dialog). */
export const openRagDocHistorySource = async (docId: string, version: number): Promise<void> => {
  const response: ApiResponse = await apiPost('/rag/open-history-source', { docId, version });
  if (!response.success) throw new Error(response.message || 'Failed to open history source file');
};

/** Reveal one HISTORY version's archived files in the OS file manager
 *  ("文件跳转" in the history dialog). */
export const openRagDocHistoryLocation = async (docId: string, version: number): Promise<void> => {
  const response: ApiResponse = await apiPost('/rag/open-history-location', { docId, version });
  if (!response.success) throw new Error(response.message || 'Failed to open history file location');
};

/**
 * Re-embed every uploaded doc with the currently-loaded model, after a model
 * swap recreated the vector table (embedding dim changed). One-shot: the
 * backend emits `rag://reindex-progress` (file-level bar) and reuses
 * `rag://upload-progress` (char-level bar) per doc. Returns the count of docs
 * successfully re-embedded.
 */
export const reindexAllRag = async (): Promise<number> => {
  const response: ApiResponse<number> = await apiPost('/rag/reindex-all', {});
  if (!response.success) throw new Error(response.message || 'Failed to reindex RAG docs');
  return response.data ?? 0;
};

/** List available model sizes (ready / downloadable) for the dropdown. */
export const listRagModels = async (): Promise<RagModelInfo[]> => {
  const response: ApiResponse<RagModelInfo[]> = await apiGet('/rag/models');
  if (!response.success) throw new Error(response.message || 'Failed to list RAG models');
  return response.data || [];
};

/** The currently-selected model size (or null if none chosen yet). */
export const currentRagModel = async (): Promise<string | null> => {
  const response: ApiResponse<string | null> = await apiGet('/rag/model');
  if (!response.success) throw new Error(response.message || 'Failed to get current RAG model');
  return response.data ?? null;
};

/** Select a model size: persist + auto-restart RAG with the new model. Returns
 *  the post-restart status (with needsReindex if the dim changed). */
export const selectRagModel = async (size: string): Promise<RagStatus> => {
  const response: ApiResponse<RagStatus> = await apiPost('/rag/select-model', { size });
  if (!response.success) throw new Error(response.message || 'Failed to select RAG model');
  return response.data ?? { enabled: false, initializing: false };
};

/** Start a background model download (deploy.json `downloadUrls`, first
 *  source). Returns immediately; progress streams on `rag://model-download`
 *  and is queryable via `modelDownloadStatus`. The file lands as `model.gguf`
 *  (temp `model.gguf.downloadtemp` renamed on success). */
export const downloadRagModel = async (size: string, source?: string): Promise<void> => {
  const response: ApiResponse = await apiPost('/rag/download-model', { size, source });
  if (!response.success) throw new Error(response.message || 'Failed to download RAG model');
};

/** In-memory progress of a background model download (null = none this
 *  session). Restores the progress bar after the settings page is revisited. */
export const modelDownloadStatus = async (
  size: string,
): Promise<ModelDownloadProgress | null> => {
  const response: ApiResponse<ModelDownloadProgress | null> = await apiGet(
    `/rag/download-status?size=${encodeURIComponent(size)}`,
  );
  if (!response.success) return null;
  return response.data ?? null;
};

/** Cancel a running background model download; the temp file is cleaned up. */
export const cancelModelDownload = async (size: string): Promise<boolean> => {
  const response: ApiResponse<boolean> = await apiPost('/rag/download-cancel', { size });
  if (!response.success) throw new Error(response.message || 'Failed to cancel download');
  return response.data ?? false;
};

/** Open a model size's directory (downloaded copy preferred, else bundled)
 *  in the OS file manager; returns the opened path. */
export const openModelDir = async (size: string): Promise<string> => {
  const response: ApiResponse<string> = await apiPost('/rag/open-model-dir', { size });
  if (!response.success) throw new Error(response.message || 'Failed to open model directory');
  return response.data ?? '';
};
