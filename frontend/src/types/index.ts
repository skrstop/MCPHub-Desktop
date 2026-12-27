// Server status types
export type ServerStatus = 'connecting' | 'connected' | 'disconnected' | 'oauth_required';

// Market server types
export interface MarketServerRepository {
  type: string;
  url: string;
}

export interface MarketServerAuthor {
  name: string;
}

export type MarketServerInstallation =
  | {
      type: 'http';
      url: string;
      headers?: Record<string, string>;
    }
  | {
      type: 'stdio' | 'npm' | 'uvx' | 'docker' | 'cli' | 'python' | 'custom';
      command: string;
      args: string[];
      env?: Record<string, string>;
    };

export interface MarketServerArgument {
  description: string;
  required: boolean;
  example: string;
}

export interface MarketServerExample {
  title: string;
  description: string;
  prompt: string;
}

export interface MarketServerTool {
  name: string;
  description: string;
  inputSchema: Record<string, any>;
}

export interface MarketServer {
  name: string;
  display_name: string;
  description: string;
  repository: MarketServerRepository;
  homepage: string;
  author: MarketServerAuthor;
  license: string;
  categories: string[];
  tags: string[];
  examples: MarketServerExample[];
  installations: {
    [key: string]: MarketServerInstallation;
  };
  arguments: Record<string, MarketServerArgument>;
  tools: MarketServerTool[];
  is_official?: boolean;
  /** #2035：能力声明（apps/skills/events）——Market 徽标 + 筛选。 */
  capabilities?: MarketServerCapability[];
}

/** #2035：Market 条目能力类型（对齐上游 MarketServerCapability）。 */
export type MarketServerCapability = 'apps' | 'skills' | 'events';

export type ChangelogCategory = 'feature' | 'fix' | 'breaking' | 'security';

export interface ChangelogEntry {
  product: 'mcphub';
  version: string;
  tagName: string;
  publishedAt: string;
  url: string;
  changelogUrl: string;
  title: string;
  summary: string;
  highlights: string[];
  fixes: string[];
  breakingChanges: string[];
  upgradeNotes: string[];
  categories: ChangelogCategory[];
  locale: 'en' | 'zh';
  bodyMarkdown: string;
  isStructured: boolean;
}

export interface ChangelogUpdateInfo {
  latestVersion: string | null;
  hasUpdate: boolean;
  entries: ChangelogEntry[];
  totalUpdateCount: number;
  /** Link to the latest release's changelog (absent on transient states). */
  changelogUrl?: string;
  /** Link to the full changelog list (absent on transient states). */
  allChangelogUrl?: string;
  /** Where the info came from. Besides the API sources, the About dialog
   *  locally uses transient states: 'checking' (check in flight), 'no-update'
   *  (check finished, up to date), 'error' (check failed), and
   *  'tauri-fallback' (constructed from the Tauri updater result without
   *  structured release notes). */
  source:
    | 'mcphub-web'
    | 'npm-fallback'
    | 'disabled'
    | 'checking'
    | 'no-update'
    | 'error'
    | 'tauri-fallback';
}

// Tool input schema types
export interface ToolInputSchema {
  type: string;
  properties?: Record<string, unknown>;
  required?: string[];
}

// Tool types
export interface Tool {
  name: string;
  description: string;
  defaultDescription?: string;
  hasDescriptionOverride?: boolean;
  hiddenParams?: string[];
  /// Per-tool result-compression opt-out (origin #1627): true skips
  /// compression for this tool; absent inherits the global setting.
  disableResultCompression?: boolean;
  inputSchema: ToolInputSchema;
  annotations?: Record<string, unknown>;
  _meta?: Record<string, unknown>;
  enabled?: boolean;
}

// Prompt types
export interface Prompt {
  name: string;
  title?: string;
  description?: string;
  arguments?: Array<{
    name: string;
    title?: string;
    description?: string;
    required?: boolean;
  }>;
  enabled?: boolean;
}

// Resource types
export interface Resource {
  uri: string;
  name?: string;
  description?: string;
  mimeType?: string;
  annotations?: Record<string, unknown>;
  _meta?: Record<string, unknown>;
  enabled?: boolean;
}

// Built-in prompt argument definition
export interface PromptArgument {
  name: string;
  title?: string;
  description?: string;
  required?: boolean;
}

// Built-in prompt defined via configuration
export interface BuiltinPrompt {
  id: string;
  name: string;
  title?: string;
  description?: string;
  template: string;
  arguments?: PromptArgument[];
  enabled?: boolean;
}

// Built-in resource defined via configuration
export interface BuiltinResource {
  id: string;
  uri: string;
  name?: string;
  description?: string;
  mimeType?: string;
  content: string;
  enabled?: boolean;
}

// --- Skills (技能) ---
// An AI coding agent (e.g. Claude Code, Cursor) with a directory where it
// stores its skills. Configured in Settings → "Agent 安装路径管理" and
// persisted to system_config.config_json.skills.agents.
export interface SkillAgent {
  id: string;
  name: string;
  skillsPath: string;
  /** false = built-in (from install.json catalog, read-only); true = user-added. */
  custom: boolean;
}

// A skill directory discovered under an agent's skillsPath during import
// scanning. name/description come from the skill's SKILL.md frontmatter.
export interface ScannedSkill {
  agentId: string;
  agentName: string;
  dirName: string;
  name: string;
  description: string;
  path: string;
  isSymlink: boolean;
  alreadyImported: boolean;
}

// A skill found in the skills.sh catalog (P4-1 remote discovery).
export interface SkillSearchResult {
  source: string;
  name: string;
  installs: number | null;
  url: string;
}

// A single export of a library skill to an agent, with the method used.
export interface SkillExport {
  agentId: string;
  agentName: string;
  method: 'symlink' | 'copy';
  createdAt?: string;
}

// A skill stored in the app's managed skills library (under $APPDATA/skills).
// exports lists which agents this skill has been exported to (for the View dialog).
export interface Skill {
  id: string;
  dirName: string;
  name: string;
  description: string;
  sourceAgent?: string;
  sourcePath?: string;
  createdAt?: string;
  exports: SkillExport[];
  /** P6 (origin #1608): ownership/sharing. */
  owner?: string;
  visibility?: 'private' | 'group' | 'public';
  sharedWithUsers?: string[];
  sharedWithUserGroups?: string[];
  /** 上游 #1587：发布到的分组 id 列表（MCP 工具投递面）。 */
  groupIds?: string[];
  /** 上游 SkillPublication.enabled：暂停/恢复发布。 */
  enabled?: boolean;
  /** 上游 SkillPublication.global：发布到全局端点（仅 admin 可改）。 */
  global?: boolean;
}

// Per (skill, agent) result of an export operation.
export interface ExportResultItem {
  skillId: string;
  agentId: string;
  success: boolean;
  message?: string;
}

// A document stored in the RAG library (under $APPDATA/rag/files).
export interface RagDoc {
  id: string;
  name: string;
  size: number;
  content: string;
  uploadedAt?: string;
  tags?: string[];
  /** Number of chunks indexed (0 if indexed before this field existed). */
  chunkCount?: number;
  fileType?: string;
  /** Import method: "symlink" | "copy" | "" (legacy). */
  method?: string;
  /** Original imported file path (empty for legacy copy docs). */
  originalPath?: string;
  /** True iff the recorded originalPath is missing on disk (both symlink +
   *  copy count — the ⚠️ badge + auto-update skip apply to both). */
  lostOriginal?: boolean;
  /** True iff the doc's originalPath is in the exclusion registry (see
   *  RagDocInfo.excluded). */
  excluded?: boolean;
  /** True iff the doc's content is readable right now (symlink = original
   *  exists; copy = the rag/files copy exists). View/open-location are gated
   *  on this — a copy doc whose original vanished still has its copy. */
  contentAvailable?: boolean;
  /** True iff `content` is only a prefix of the full document (paged read via
   *  `get_rag_doc_paged`). Drives the "load more" button in the View dialog. */
  truncated?: boolean;
  /** UTF-8 byte offset of the END of the returned `content` within the full
   *  document — pass back as the offset for the next page. */
  nextOffset?: number;
  /** Total size of the full decoded content in UTF-8 bytes (independent of how
   *  much was returned) — for the "已加载 X / 全部 Y KB" hint. */
  contentTotalBytes?: number;
  /** Data-source display fields (kind "file"|"folder"|"git"|"tool" + label +
   *  root + rel dir chain + git url/branch). Legacy docs classify as "file". */
  sourceKind?: string;
  sourceLabel?: string;
  sourceRoot?: string;
  relPath?: string;
  gitUrl?: string;
  gitBranch?: string;
}

// Document metadata for the list view (no content).
export interface RagDocInfo {
  id: string;
  name: string;
  size: number;
  uploadedAt: string;
  tags: string[];
  /** Number of chunks indexed (0 if indexed before this field existed). */
  chunkCount: number;
  /** Display label from file_support.json (ext→name); "" if unknown. */
  fileType: string;
  /** Content version. 1 on first upload, +1 each update. Legacy docs = 1. */
  version: number;
  /** The actual on-disk filename (uuid for uploads, meta.name for
   *  rag_file_create) — shown under the display name so the user can match the
   *  file when its folder is opened (reveal-in-file-manager). Empty for
   *  "symlink" docs (no copied file). */
  fileName: string;
  /** Import method: "symlink" | "copy" | "" (legacy). */
  method?: string;
  /** Original imported file path (empty for legacy copy docs). */
  originalPath?: string;
  /** MD5 (hex) of the source content captured at import time. */
  md5?: string;
  /** True iff the recorded originalPath is missing on disk (both symlink +
   *  copy count — the ⚠️ badge + auto-update skip apply to both). */
  lostOriginal?: boolean;
  /** True iff the doc's originalPath is in the exclusion registry — all
   *  update paths (batch/auto/single check + source sync add/remove) ignore
   *  it. The UI shows a badge + a toggle to re-include. */
  excluded?: boolean;
  /** True iff the doc's content is readable right now (symlink = original
   *  exists; copy = the rag/files copy exists). View/open-location are gated
   *  on this — a copy doc whose original vanished still has its copy. */
  contentAvailable?: boolean;
  /** Data-source display fields (see RagDoc) — tree-view grouping input. */
  sourceKind?: string;
  sourceLabel?: string;
  sourceRoot?: string;
  relPath?: string;
  gitUrl?: string;
  gitBranch?: string;
}

/** Git remote info attached to a doc's data source (kind = "git"). */
export interface GitSourceInfo {
  url: string;
  branch?: string;
  commit?: string;
  subdir?: string;
}

/** Where a document came from ("data source"). Sent with uploads; persisted
 *  in the doc meta by the backend. Legacy docs (no source) read back as
 *  kind "file" — the tree view groups them under the file-pick node. */
export interface DocSource {
  /** "file" | "folder" | "git" | "tool" */
  kind: string;
  /** Display label for the source node in the tree view. */
  label: string;
  /** Source root (absolute dir / clone dir). */
  root?: string;
  /** Directory chain relative to root ("/"-separated, "" = root level). */
  relPath?: string;
  git?: GitSourceInfo;
}

/** Paged searchable filter options (desktop: Tauri backend get_activity_filter_options). */
export interface FilterOptionsPage {
  options: string[];
  total: number;
  page: number;
  pageSize: number;
}

/** Single-doc update check result (drives the per-row UpdateDialog branches). */
export interface RagUpdateCheck {
  /** "symlink" | "copy" | "" (legacy). */
  method: string;
  /** False for legacy docs that predate originalPath. */
  hasOriginalPath: boolean;
  /** True iff the recorded originalPath exists on disk now. */
  originalExists: boolean;
  /** False for legacy docs that predate md5. */
  hasMd5: boolean;
  /** True iff source exists AND its current md5 differs from the stored md5
   *  (or there's no stored md5 -> treat as "has update" for legacy). */
  originalChanged: boolean;
  /** True iff symlink method + originalPath missing (UI: manual-upload only). */
  lostOriginal: boolean;
  /** True iff the doc's originalPath is in the exclusion registry — the
   *  UpdateDialog explains why auto-update is off + offers to re-include. */
  excluded?: boolean;
  /** Git source refresh failure (credentials revoked / address moved). The
   *  md5 check above may be against a stale clone. */
  gitError?: GitSourceError | null;
}

/** One git repo's refresh failure (batch preview / per-doc update check). */
export interface GitSourceError {
  url: string;
  branch: string;
  /** True = credentials problem (re-enter them); false = not found / network. */
  auth: boolean;
  message: string;
}

/** OCR capability report from the backend (get_ocr_status command). */
export interface RagOcrStatus {
  /** Whether OCR can run at all on this machine. */
  available: boolean;
  /** "macos" | "windows" | "linux". */
  platform: string;
  /** Linux distro id from /etc/os-release (drives the install-command pick). */
  distro?: string | null;
  /** Human-readable engine name ("Apple Vision" / "Windows.Media.Ocr" / "tesseract"). */
  engine: string;
  /** Missing tesseract language packs (Linux only). */
  missingLangs: string[];
}

/** Batch-update preview counts (shown in the confirm dialog). */
export interface BatchPreview {
  total: number;  toUpdate: number;
  skipped: number;
  lost: number;
  /** Files detected in folder/git sources that no doc references -> will be imported. */
  added: number;
  /** Docs whose source file vanished from a known folder/git source -> will be removed. */
  removed: number;
  /** Docs in the exclusion registry — deliberately ignored by this batch. */
  excluded?: number;
  /** Per-repo git refresh failures (credentials revoked / address moved). */
  gitErrors?: GitSourceError[];
}

// RAG search settings: weights applied to hybrid search scoring.
export interface RagSettings {
  vectorWeight: number;
  keywordWeight: number;
  maxResults: number;
  /** Minimum similarity score (0..1) for a hit to be shown. Default 0. */
  scoreThreshold: number;
  /** Chunk size in tokens. `0` = "auto" — use the loaded model's deploy.json
   * `chunkSize` (else 1024), capped by maxContext. A positive value is an
   * explicit override. Default 0 (auto). */
  chunkSize: number;
  /** Chunk overlap in tokens. `0` = "auto" — use the model's deploy.json
   * `chunkOverlap` (else 100). A positive value is an explicit override. */
  chunkOverlap: number;
  /** 分块策略 id（策略模式）：`auto` = 本地静态语义分派；后续模型分块等
   *  新策略注册后在此扩展。未知值后端归一为 auto。 */
  chunkStrategy: string;
  /** Auto doc update: periodically re-check every doc's recorded original
   *  (md5) and re-index changed docs in the background — same pass as the
   *  manual "批量更新" button. Default true. */
  autoUpdateEnabled: boolean;
  /** Auto-update interval in seconds. Default 300 (5 min); clamped to
   *  [60, 86400] by the backend. */
  autoUpdateIntervalSecs: number;
  /** Doc-detail page size in KiB: how much content each View-dialog load
   *  returns. Default 200; clamped to [10, 65536] by the backend. */
  docLoadChunkKb: number;
  /** Auto-import NEW files appearing in folder/git data sources during
   *  update checks. Default false — only files selected at import time
   *  update (removal sync always runs). */
  sourceSyncAddEnabled: boolean;
  /** Auto-remove docs whose source file vanished. Default true — off keeps
   *  docs flagged "lost original" in the UI instead of deleting them. */
  sourceSyncRemoveEnabled: boolean;
  /** Doc history retention count: how many historical versions to keep per
   *  doc. Default 3; clamped to [1, 100] by the backend. Changing this does
   *  NOT delete existing history immediately — pruning happens lazily the
   *  next time each doc is updated. */
  historyRetention: number;
}

/** One historical version of a RAG doc (snapshot taken before a content
 *  overwrite). Listed newest-first by the backend. */
export interface RagDocHistoryVersion {
  /** Snapshot version (the doc's meta.version at snapshot time). */
  version: number;
  /** When the snapshot was taken (ISO/local string). */
  savedAt: string;
  /** Snapshot content size in bytes. */
  size: number;
  /** Doc display name at snapshot time. */
  name: string;
  /** Content md5 at snapshot time (hex), when known. */
  md5?: string;
  /** What produced the snapshot: "update" | "file" | "original" | "batch". */
  source?: string;
  /** Extension (with dot) of the archived RAW original snapshot for
   *  extractable docs (PDF/Office/image) — enables 查看源文件 in the
   *  history detail dialog. Absent = text-only snapshot. */
  rawExt?: string;
}

/** Model context window (tokens), read from the model's config.json. */
export interface RagModelLimits {
  maxContext: number;
  /** Model-author-recommended chunk size (tokens) from deploy.json `chunkSize`.
   *  Undefined when the model omits it (the backend falls back to 1024). Shown
   *  by Auto mode + used to seed the manual sliders. */
  chunkSize?: number;
  /** Model-author-recommended chunk overlap (tokens) from deploy.json
   *  `chunkOverlap`. Undefined when omitted (fallback 100). */
  chunkOverlap?: number;
}

/** A single chunk of a document (for the "view chunks" dialog): its 0-based
 *  index + the text. No embedding is returned (view-only). */
export interface RagChunk {
  chunkIndex: number;
  chunkText: string;
}

/** A page of a document's chunks from the backend paginated query (the
 *  "view chunks" dialog loads 5 at a time, auto-loading more on scroll). */
export interface RagChunkPage {
  items: RagChunk[];
  /** Total chunks across all pages (NOT just this page). */
  total: number;
  /** Index of the first returned chunk (0-based). */
  offset: number;
  pageSize: number;
}

// A single search result fragment returned by a similarity search.
export interface RagSearchResult {
  docId: string;
  docName: string;
  title: string;
  snippet: string;
  score: number;
}

// RAG runtime status reported to the switch.
export interface RagStatus {
  enabled: boolean;
  initializing: boolean;
  /** True iff the vector table was recreated on the last enable because the
   *  loaded model's embedding dim differs from the on-disk table (model
   *  swapped). The frontend must trigger `reindexAll` to re-embed docs with
   *  the new model — old embeddings are gone. */
  needsReindex?: boolean;
  /** Real embedding dimension of the loaded model (from the GGUF at load
   *  time). Undefined while nothing is loaded. */
  embedDim?: number;
  /** True when the SHARED mv runtime is running (model loaded for any
   *  consumer — RAG or Smart Routing), not just RAG itself. */
  mvRunning?: boolean;
}

/** One selectable model size (scanned from runtimes/rag/model/embedding/<family>/<size>/).
 *  `status`: "ready" (selectable) | "downloadable" (has download.url, fetch
 *  first) | "unavailable". `format`: "gguf" | "" (drives the backend
 *  strategy + a dropdown badge). `fileSize`: model payload bytes (ready) or 0. */
export interface RagModelInfo {
  size: string;
  /** Unique selection key "<family>/<size>" (e.g. "statim/multilingual").
   *  Sizes can collide across families, so selections persist the key. */
  key?: string;
  label: string;
  status: string;
  ready: boolean;
  downloadable: boolean;
  format?: string;
  fileSize?: number;
  description?: string;
  /** True if this size's deploy.json has "default": true (the out-of-box +
   *  fallback model). */
  default?: boolean;
  /** Download source names (deploy.json downloadUrls keys, default first).
   *  Non-empty for downloadable sizes; >1 shows a source picker. */
  downloadSources?: string[];
}

// Result of an upload batch.
export interface RagUploadResult {
  successCount: number;
  failureCount: number;
}

// A tag with the number of documents that carry it.
export interface RagTagStat {
  tag: string;
  fileCount: number;
}

// A page of tag-search results from the backend paginated query.
export interface RagTagPage {
  items: RagTagStat[];
  total: number;
  page: number;
  pageSize: number;
}

// A page of doc-search results from the backend paginated query (the file
// list's toolbar search / tag filter).
export interface RagDocPage {
  items: RagDocInfo[];
  total: number;
  page: number;
  pageSize: number;
}

// A file picked from the OS file dialog (by path) — the backend reads bytes
// from disk, so large files never go through JSON/base64.
export interface RagPickedFile {
  path: string;
  name: string;
  /** Bytes (0/undefined if unknown — e.g. single-file picks that skipped the
   *  folder scan). Used by the import overlay to show a "large file" hint. */
  size?: number;
  /** Data-source provenance for this file (kind/label/root/relPath/git) —
   *  built by the Upload dialog from the active data source + scan group.
   *  Omitted on legacy paths (backend classifies as "file"). */
  source?: DocSource;
}

/** A scan-candidate file with its size, for the grouped folder-scan result
 *  (the Upload dialog shows sizes + a total in its summary bar). */
export interface RagScanFile {
  path: string;
  name: string;
  /** Bytes (0 if metadata failed — the file is still listed). */
  size: number;
  /** Dir chain relative to the scan root ("/"-separated, "" = root level).
   *  Carried into the imported doc's DocSource.relPath for the tree view. */
  relPath?: string;
  /** Absolute path to check/set in the exclusion registry for this file. For
   *  folder scans this equals `path`; for git scans the backend re-stamps it
   *  to the persistent-clone path (the path the doc's originalPath will
   *  record), so excluding a git file also blocks its future sync re-import.
   *  Empty for multi-file picks (no root → not part of a sync-able source). */
  matchPath?: string;
}

/** One folder group in a recursive folder-scan result: the folder's path
 *  relative to the scanned root ('' for the root itself) + its import
 *  candidates. Multi-file picks are folded into a single pseudo-group by the
 *  frontend, so all entry points share one rendering. */
export interface RagScanGroup {
  relPath: string;
  files: RagScanFile[];
}

/** Result of a folder scan (recursive or flat) for the Upload dialog's
 *  grouped tree view. Flat scans return a single root group. */
export interface RagFolderScan {
  /** Absolute path of the scanned folder ('' for multi-file picks). */
  root: string;
  /** HEAD commit sha of the scanned git clone (git data source only). */
  commit?: string;
  /** Sub-directories skipped by folder_ignore.json (recursive only). */
  skippedDirs: number;
  /** Candidate files dropped (unsupported ext / binary sniff / over cap). */
  skippedFiles: number;
  groups: RagScanGroup[];
  /** True iff the scan stopped early at the backend candidate cap. */
  truncated: boolean;
}




// Proxychains4 configuration for STDIO servers (Linux/macOS only)
export interface ProxychainsConfig {
  enabled?: boolean; // Enable/disable proxychains4 proxy routing
  type?: 'socks4' | 'socks5' | 'http'; // Proxy protocol type
  host?: string; // Proxy server hostname or IP address
  port?: number; // Proxy server port
  username?: string; // Proxy authentication username (optional)
  password?: string; // Proxy authentication password (optional)
  configPath?: string; // Path to custom proxychains4 configuration file (optional)
}

// Server config types
export interface CapabilitySummary {
  skills?: boolean;
  events?: boolean;
  apps?: boolean;
}

export interface ServerRouteConfig {
  primary: string;
  requireIdentical?: boolean;
  defaultRoute?: string;
  members: Record<string, string>;
}

export type RouteMemberCheckStatus = 'ok' | 'error' | 'unavailable';

export interface RouteMemberStatus {
  synonym: string;
  serverName?: string;
  isPrimary: boolean;
  status: RouteMemberCheckStatus;
  reason?: string;
  checkedAt: string;
}

export interface RouteValidationStatus {
  status: 'ok' | 'error';
  primary?: string;
  primarySynonym?: string;
  requireIdentical: boolean;
  defaultRoute?: string;
  reason?: string;
  checkedAt: string;
  members: RouteMemberStatus[];
}

export interface ServerConfig {
  id?: string;
  type?: 'stdio' | 'sse' | 'streamable-http' | 'openapi' | 'graphql' | 'route' | 'builtin';
  description?: string;
  tags?: string[];
  /** Optional link to the server's source repository (origin #1495). */
  repositoryUrl?: string;
  /** Optional link to the server's documentation (origin #1495). */
  documentationUrl?: string;
  url?: string;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  headers?: Record<string, string>;
  passthroughHeaders?: string[];
  /** 上游 credentialTemplate：个人凭据槽位声明（admin 配置，用户绑定值）。 */
  credentialTemplate?: CredentialSlot[];
  enabled?: boolean;
  // Per-server visibility for non-admin users.
  owner?: string;
  visibility?: 'private' | 'group' | 'public';
  sharedWithUsers?: string[];
  sharedWithUserGroups?: string[];
  /** 上游 #1646 值可见性（桌面语义）：明文回显的 env/headers 键列表——未设置=全部明文可见，显式列表外的键出口脱敏（hiddenValues 回报键名）。 */
  visibleValues?: ServerValueKeys;
  /** 出口脱敏后被剥离值的键名列表（后端计算，只读）。 */
  hiddenValues?: ServerValueKeys;
  // ── 保存请求专用（后端合并用，不回传）：
  retainValues?: ServerValueKeys;
  removeValues?: ServerValueKeys;
  expectedVisibleValues?: ServerValueKeys;
  protocolNegotiation?: 'auto' | 'legacy'; // Streamable HTTP defaults to auto; other transports remain legacy.
  proxySkills?: boolean; // 上游 #1787：streamable-http 直连路由代理上游 Skills（默认启用）
  enableKeepAlive?: boolean; // Enable remote health checks; disconnected remote servers always retry
  keepAliveInterval?: number; // Health check interval in milliseconds (default: 60000ms)
  perSessionClient?: boolean; // Create a dedicated upstream client per downstream session instead of sharing one connection (for stateful servers like Playwright)
  // On-demand spawning (stdio only): skip startup connect, spawn the process
  // lazily on the first tool call, and shut it down automatically after the
  // idle timeout. Reduces persistent memory usage for rarely-used servers.
  startOnDemand?: boolean;
  idleTimeoutMs?: number; // Milliseconds of inactivity before shutting down (default: 300000 = 5 min)
  tools?: Record<string, { enabled: boolean; description?: string; tags?: string[] }>; // Tool-specific configurations with enable/disable state, custom descriptions and tool-level tags (#1753)
  prompts?: Record<string, { enabled: boolean; description?: string }>; // Prompt-specific configurations with enable/disable state and custom descriptions
  resources?: Record<string, { enabled: boolean; description?: string }>; // Resource-specific configurations with enable/disable state and custom descriptions
  options?: {
    timeout?: number; // Request timeout in milliseconds
    resetTimeoutOnProgress?: boolean; // Reset timeout on progress notifications
    maxTotalTimeout?: number; // Maximum total timeout in milliseconds
    maxBufferSize?: number; // Stdio read buffer limit in bytes
  }; // MCP request options configuration
  // Proxychains4 proxy configuration for STDIO servers (Linux/macOS only, Windows not supported)
  proxy?: ProxychainsConfig;
  // OAuth authentication for upstream MCP servers
  oauth?: {
    enabled?: boolean; // Origin #1974: false = OAuth fully off (headers only)
    allowInsecureTokenEndpoint?: boolean; // Admin-only HTTP token endpoint exception
    clientId?: string; // OAuth client ID
    clientSecret?: string; // OAuth client secret
    scopes?: string[]; // Required OAuth scopes
    accessToken?: string; // Pre-obtained access token (if available)
    refreshToken?: string; // Refresh token for renewing access
    dynamicRegistration?: {
      enabled?: boolean; // Enable/disable dynamic registration
      issuer?: string; // OAuth issuer URL for discovery
      registrationEndpoint?: string; // Direct registration endpoint URL
      metadata?: {
        client_name?: string;
        client_uri?: string;
        logo_uri?: string;
        scope?: string;
        redirect_uris?: string[];
        grant_types?: string[];
        response_types?: string[];
        token_endpoint_auth_method?: string;
        contacts?: string[];
        software_id?: string;
        software_version?: string;
        [key: string]: any;
      };
      initialAccessToken?: string;
    };
    resource?: string; // OAuth resource parameter (RFC8707)
    /** Origin #1612: extra fixed authorize-URL params (access_type/prompt only). */
    authorizationParams?: Record<string, string>;
    authorizationEndpoint?: string; // Authorization endpoint (authorization code flow)
    tokenEndpoint?: string; // Token endpoint for exchanging authorization codes for tokens
    redirectUri?: string; // Preferred redirect URI for authorization requests and registration
    revocationEndpoint?: string; // Token revocation endpoint (RFC 7009)
    pendingAuthorization?: {
      authorizationUrl?: string;
      state?: string;
      codeVerifier?: string;
      createdAt?: number;
    };
  };
  // OpenAPI specific configuration
  openapi?: {
    url?: string; // OpenAPI specification URL
    schema?: Record<string, any>; // Complete OpenAPI JSON schema
    version?: string; // OpenAPI version (default: '3.1.0')
    security?: OpenAPISecurityConfig; // Security configuration for API calls
    // Authentication for the specification download (origin #1079/#1604).
    // Omission inherits API auth behaviour. Explicit `none` skips credentials
    // and static headers. OAuth2/OpenID Connect require a pre-obtained token.
    specSecurity?: OpenAPISecurityConfig;
    passthroughHeaders?: string[]; // Header names to pass through from tool call requests to upstream OpenAPI endpoints
  };
  // GraphQL specific configuration (#1657). Only predefined query operations
  // are exposed; mutations and subscriptions are rejected.
  graphql?: {
    schema?: string; // Inline GraphQL schema document (SDL)
    schemaPath?: string; // Schema document path, resolved inside `root`
    root?: string; // Directory boundary for `schemaPath` and operation paths
    operations?: GraphQLOperationConfig[];
    security?: OpenAPISecurityConfig;
    passthroughHeaders?: string[];
  };
  // Route-context configuration for selecting among identical MCP servers via
  // X-MCP-Route (upstream #1961/#2014).
  route?: ServerRouteConfig;
}

// One predefined GraphQL operation exposed as a tool (#1657). Exactly one of
// `document` (inline) or `path` (file inside `graphql.root`) must be set.
export interface GraphQLOperationConfig {
  document?: string;
  path?: string;
  description?: string; // Tool description override; the operation name stays the tool name
}

// OpenAPI Security Configuration
export interface OpenAPISecurityConfig {
  type: 'none' | 'apiKey' | 'http' | 'oauth2' | 'openIdConnect';
  // API Key authentication
  apiKey?: {
    name: string; // Header/query/cookie name
    in: 'header' | 'query' | 'cookie';
    value: string; // The API key value
  };
  // HTTP authentication (Basic, Bearer, etc.)
  http?: {
    scheme: 'basic' | 'bearer' | 'digest'; // HTTP auth scheme
    bearerFormat?: string; // Bearer token format (e.g., JWT)
    credentials?: string; // Base64 encoded credentials for basic auth or bearer token
  };
  // OAuth2 (simplified - mainly for bearer tokens)
  oauth2?: {
    tokenUrl?: string; // Token endpoint for client credentials flow
    clientId?: string;
    clientSecret?: string;
    scopes?: string[]; // Required scopes
    token?: string; // Pre-obtained access token
    expiresAt?: number; // Access token expiration timestamp in milliseconds
  };
  // OpenID Connect
  openIdConnect?: {
    url: string; // OpenID Connect discovery URL
    clientId?: string;
    clientSecret?: string;
    token?: string; // Pre-obtained ID token
  };
}

// Server types
export interface Server {
  name: string;
  protocolVersion?: string;
  owner?: string;
  visibility?: 'private' | 'group' | 'public';
  status: ServerStatus;
  error?: string;
  /** Origin #1385: background reconnect recovery state (remote servers). */
  recovery?: { attempts: number; lastAttemptAt?: string; nextAttemptAt?: string };
  /** Running version reported by the MCP handshake (stdio servers). */
  version?: string;
  /** Upstream serverInfo.name reported during MCP initialization (#2014). */
  serverInfoName?: string;
  /** Live member validation state for type='route' servers (#2014). */
  routeStatus?: RouteValidationStatus;
  /** Upstream capability summary (#2019): skills/events/apps declarations. */
  capabilitySummary?: CapabilitySummary;
  // Resolved npx/uvx package version + registry update hint for stdio servers
  // (#1166). Runtime state at the top level, like `version`.
  packageVersion?: string;
  latestVersion?: string;
  updateAvailable?: boolean;
  tools?: Tool[];
  prompts?: Prompt[];
  resources?: Resource[];
  config?: ServerConfig;
  enabled?: boolean;
  oauth?: {
    authorizationUrl?: string;
    state?: string;
    connected?: boolean;
    clientIdConfigured?: boolean; // A static oauth.clientId is set (dynamic registration suppressed)
  };
}

// Group types
// Group server configuration - supports tool selection
export interface IGroupServerConfig {
  name: string; // Server name
  alias?: string; // Optional exposed name for this server within the group
  preserveToolNames?: boolean; // Expose upstream tool names without a server prefix
  tools?: string[] | 'all'; // Array of specific tool names to include, or 'all' for all tools (default: 'all')
  prompts?: string[] | 'all'; // Array of specific prompt names to include, or 'all' for all prompts (default: 'all')
  resources?: string[] | 'all'; // Array of specific resource URIs to include, or 'all' for all resources (default: 'all')
  pinnedTools?: string[]; // Tool names listed next to the meta-tools on $smart/<group> (must also be selected in tools)
}

export interface Group {
  id: string;
  name: string;
  description?: string;
  instructions?: string;
  servers: string[] | IGroupServerConfig[]; // Supports both old and new format
  // 归属与可见性（多用户体系）
  owner?: string;
  visibility?: 'private' | 'group' | 'public';
  sharedWithUsers?: string[];
  sharedWithUserGroups?: string[];
  /** 上游 #1587：分组技能投递模式（native/tools/both/off）。 */
  skillsDelivery?: string;
  /** T16.3（上游 #1883）：Git 插件市场发布名（admin 可改；空 = 派生）。 */
  pluginName?: string;
  /** 发布到本分组的技能（后端 list_groups 附带；用于表单勾选回显）。 */
  skills?: Skill[];
}

// Environment variable types
export interface EnvVar {
  key: string;
  value: string;
  /** 上游 #1646：该值是否明文回显（默认隐藏）。 */
  visible?: boolean;
  /** 保留存量值：本轮未重填，提交时不携带 value，由后端从存量取回。 */
  retain?: boolean;
  /** 该键在存量配置中是隐藏值（出口脱敏，值不可读）。 */
  hidden?: boolean;
  /** 该键在存量配置中不存在（新建行）。 */
  missing?: boolean;
}

/** 上游 #1646：env/headers 的键列表（值可见性控制域）。 */
export interface ServerValueKeys {
  env?: string[];
  headers?: string[];
}

// Form data types
/** 上游 CredentialSlot parity：个人凭据槽位声明（admin 在服务器表单配置）。 */
export interface CredentialSlot {
  target: 'env' | 'headers' | 'args' | 'url';
  name: string;
  label?: string;
  /** 上游 parity：注入值前缀（如 "Bearer "，headers 槽使用）。 */
  prefix?: string;
  allowed?: string[];
}

export interface ServerFormData {
  name: string;
  description?: string;
  tags?: string[];
  repositoryUrl?: string;
  documentationUrl?: string;
  url: string;
  command: string;
  arguments: string;
  args?: string[]; // Added explicit args field
  type?: 'stdio' | 'sse' | 'streamable-http' | 'openapi' | 'graphql' | 'route'; // Added type field with openapi/graphql/route support
  env: EnvVar[];
  headers: EnvVar[];
  passthroughHeaders?: string;
  /** 上游 credentialTemplate：个人凭据槽位声明。 */
  credentialTemplate?: CredentialSlot[];
  // Visibility for non-admin users.
  visibility?: 'private' | 'group' | 'public';
  sharedWithUsers?: string[];
  sharedWithUserGroups?: string[];
  options?: {
    timeout?: number;
    resetTimeoutOnProgress?: boolean;
    maxTotalTimeout?: number;
    maxBufferSize?: number;
  };
  // Proxychains4 proxy configuration for STDIO servers (Linux/macOS only).
  // Round-tripped from the stored config so an edit does not drop it.
  proxy?: ProxychainsConfig;
  /** 上游 #1646：编辑开始时的可见键快照（乐观并发校验）。 */
  visibleValuesSnapshot?: ServerValueKeys;
  keepAlive?: {
    enabled?: boolean;
    interval?: number;
  };
  // Create a dedicated upstream client per downstream session (stateful servers)
  perSessionClient?: boolean;
  // Upstream protocol negotiation (streamable-http only): auto probes
  // server/discover (2026 modern) first; legacy skips the modern probe.
  protocolNegotiation?: 'auto' | 'legacy';
  // 上游 #1787：streamable-http 直连路由代理上游 Skills（默认启用）。
  proxySkills?: boolean;
  // On-demand spawning (stdio only): spawn lazily on first tool call, shut down after idle timeout
  startOnDemand?: boolean;
  idleTimeoutMs?: number;
  oauth?: {
    enabled?: boolean; // Origin #1974: false = OAuth fully off (headers only)
    allowInsecureTokenEndpoint?: boolean;
    clientId?: string;
    clientSecret?: string;
    scopes?: string;
    accessToken?: string;
    refreshToken?: string;
    authorizationEndpoint?: string;
    tokenEndpoint?: string;
    resource?: string;
    /** Origin #1612: extra fixed authorize-URL params (round-trip only). */
    authorizationParams?: Record<string, string>;
    // Round-trip-only OAuth sub-fields (#1193). The form has no editors for
    // them, so the edit/duplicate flows carry the stored values through
    // `ServerFormData` to the submit payload instead of dropping them.
    // Note: `dynamicRegistration` is the RFC7591 sub-object (not a boolean).
    dynamicRegistration?: NonNullable<ServerConfig['oauth']>['dynamicRegistration'];
    redirectUri?: string;
    revocationEndpoint?: string;
  };
  // OpenAPI specific fields
  openapi?: {
    url?: string;
    schema?: string; // JSON schema as string for form input
    inputMode?: 'url' | 'schema'; // Mode to determine input type
    version?: string;
    securityType?: 'none' | 'apiKey' | 'http' | 'oauth2' | 'openIdConnect';
    // API Key fields
    apiKeyName?: string;
    apiKeyIn?: 'header' | 'query' | 'cookie';
    apiKeyValue?: string;
    // HTTP auth fields
    httpScheme?: 'basic' | 'bearer' | 'digest';
    httpCredentials?: string;
    // OAuth2 fields
    oauth2TokenUrl?: string;
    oauth2ClientId?: string;
    oauth2ClientSecret?: string;
    oauth2Token?: string;
    // OpenID Connect fields
    openIdConnectUrl?: string;
    openIdConnectClientId?: string;
    openIdConnectClientSecret?: string;
    openIdConnectToken?: string;
    // Spec download security (origin #1079/#1604): '' inherits API auth,
    // 'none' downloads anonymously, others name a dedicated credential.
    specSecurityType?: '' | 'none' | 'apiKey' | 'http' | 'oauth2';
    specApiKeyName?: string;
    specApiKeyIn?: 'header' | 'query' | 'cookie';
    specApiKeyValue?: string;
    specHttpScheme?: 'basic' | 'bearer';
    specHttpCredentials?: string;
    specOauth2Token?: string;
    // Passthrough headers
    passthroughHeaders?: string; // Comma-separated list of header names
  };
  // GraphQL specific fields (#1657)
  graphql?: {
    endpoint?: string; // GraphQL endpoint URL (stored as config.url)
    schemaInputMode?: 'inline' | 'path';
    schema?: string; // Inline SDL
    schemaPath?: string;
    root?: string;
    // One entry per predefined operation. `inputMode` selects which of
    // document/path is sent, so the form can never produce both.
    operations?: Array<{
      inputMode?: 'inline' | 'path';
      document?: string;
      path?: string;
      description?: string;
    }>;
    securityType?: 'none' | 'apiKey' | 'http' | 'oauth2' | 'openIdConnect';
    apiKeyName?: string;
    apiKeyIn?: 'header' | 'query' | 'cookie';
    apiKeyValue?: string;
    httpScheme?: 'basic' | 'bearer' | 'digest';
    httpCredentials?: string;
    oauth2TokenUrl?: string;
    oauth2ClientId?: string;
    oauth2ClientSecret?: string;
    oauth2Token?: string;
    openIdConnectUrl?: string;
    openIdConnectToken?: string;
    passthroughHeaders?: string; // Comma-separated list of header names
  };
  // Route-context specific fields (#1961)
  route?: {
    primary: string;
    requireIdentical: boolean;
    defaultRoute: string;
    members: Array<{
      synonym: string;
      serverName: string;
    }>;
  };
}

// Pre-save GraphQL import preview (#1657)
export interface GraphQLToolStats {
  toolCount: number;
  definitionsBytes: number;
  estimatedTokens: number;
  warnings: string[];
}

// Group form data types
export interface GroupFormData {
  name: string;
  description: string;
  instructions: string;
  servers: string[] | IGroupServerConfig[]; // Updated to support new format
  // 归属与可见性（多用户体系）
  visibility?: 'private' | 'group' | 'public';
  sharedWithUsers?: string[];
  sharedWithUserGroups?: string[];
  /** 上游 #1587：分组技能投递模式（native/tools/both/off）。 */
  skillsDelivery?: string;
}

// API response types
/** 一等用户组摘要（#1777）：名字主键，无 id。 */
export interface UserGroupSummary {
  name: string;
  description?: string;
  memberCount: number;
  createdAt?: string;
  updatedAt?: string;
}
export interface UserGroupMemberSummary {
  username: string;
  disabled?: boolean;
  /** 成员来源；桌面恒 ['manual']，保留供外部同步 badge。 */
  sources: string[];
}

export interface ApiResponse<T = any> {
  success: boolean;
  message?: string;
  data?: T;
}

// Bearer authentication key configuration (frontend view model)
export type BearerKeyAccessType = 'all' | 'groups' | 'servers' | 'custom' | 'exclude';
export type BearerKeyKind = 'system' | 'user';

export interface BearerKey {
  id: string;
  name: string;
  token: string;
  enabled: boolean;
  kind?: BearerKeyKind;
  owner?: string;
  accessType: BearerKeyAccessType;
  allowedGroups?: string[];
  allowedServers?: string[];
  excludedGroups?: string[];
  excludedServers?: string[];
  /** Optional expiry timestamp (ISO-8601 UTC). Absent = never expires (origin #1580). */
  expiresAt?: string | null;
  /** Isolated last-used timestamp (ISO-8601 UTC). Absent = never used (origin #1580). */
  lastUsedAt?: string | null;
}

// Auth types
export interface IUser {
  username: string;
  isAdmin?: boolean;
  permissions?: string[];
  /** 权限点勾选数组（多用户体系，如 ["dashboard","servers","rag"]）；admin 隐式全权。 */
  domainPermissions?: string[];
}

// User management types
export interface User {
  username: string;
  isAdmin: boolean;
  /** 一等用户组名列表（#1777 投影）。 */
  userGroups?: string[];
  email?: string;
  suspended?: boolean;
  /** 封禁截止时间（suspended 增强）：可空 ISO 串；到点自动解封。 */
  suspendedUntil?: string | null;
  /** 权限点勾选数组。 */
  permissions?: string[];
  /** 上游 #1628：允许非 admin 安装 stdio 服务器。 */
  allowStdioInstall?: boolean;
}

export interface UserFormData {
  username: string;
  password: string;
  isAdmin: boolean;
  /** 一等用户组名列表（#1777）。 */
  userGroups?: string[];
  email?: string;
  /** 权限点勾选数组；管理员忽略。 */
  permissions?: string[];
  /** 上游 #1628：允许非 admin 安装 stdio 服务器。 */
  allowStdioInstall?: boolean;
}

export interface UserUpdateData {
  isAdmin?: boolean;
  /** 一等用户组名列表（#1777，全量替换 manual 成员）。 */
  userGroups?: string[];
  newPassword?: string;
  email?: string;
  /** 改名：新用户名（唯一即可；自改名会返回重签的会话 token）。 */
  newUsername?: string;
  /** 权限点勾选数组；管理员忽略（后端不落库）。 */
  permissions?: string[];
  /** P6 (origin #1608): allow importing skills into the shared library. */
  allowUserSkillImport?: boolean;
  /** 上游 #1628：允许非 admin 安装 stdio 服务器。 */
  allowStdioInstall?: boolean;
}

export interface UserStats {
  totalUsers: number;
  adminUsers: number;
  regularUsers: number;
}

export interface AuthState {
  isAuthenticated: boolean;
  user: IUser | null;
  loading: boolean;
  error: string | null;
  skipAuth?: boolean;
  /** Multi-user mode: login page shows an editable username field. */
  multiUser?: boolean;
}

export interface LoginCredentials {
  username: string;
  password: string;
}

export interface RegisterCredentials extends LoginCredentials {
  isAdmin?: boolean;
}

export interface ChangePasswordCredentials {
  currentPassword: string;
  newPassword: string;
}

export interface AuthResponse {
  success: boolean;
  token?: string;
  user?: IUser;
  message?: string;
  isUsingDefaultPassword?: boolean;
}

// Official Registry types (from registry.modelcontextprotocol.io)
export interface RegistryVariable {
  choices?: string[];
  default?: string;
  description?: string;
  format?: string;
  isRequired?: boolean;
  isSecret?: boolean;
  value?: string;
}

export interface RegistryVariables {
  [key: string]: RegistryVariable;
}

export interface RegistryEnvironmentVariable {
  choices?: string[];
  default?: string;
  description?: string;
  format?: string;
  isRequired?: boolean;
  isSecret?: boolean;
  name: string;
  value?: string;
  variables?: RegistryVariables;
}

export interface RegistryPackageArgument {
  choices?: string[];
  default?: string;
  description?: string;
  format?: string;
  isRepeated?: boolean;
  isRequired?: boolean;
  isSecret?: boolean;
  name: string;
  type?: string;
  value?: string;
  valueHint?: string;
  variables?: RegistryVariables;
}

export interface RegistryTransportHeader {
  choices?: string[];
  default?: string;
  description?: string;
  format?: string;
  isRequired?: boolean;
  isSecret?: boolean;
  name: string;
  value?: string;
  variables?: RegistryVariables;
}

export interface RegistryTransport {
  headers?: RegistryTransportHeader[];
  type: string;
  url?: string;
}

export interface RegistryPackage {
  environmentVariables?: RegistryEnvironmentVariable[];
  fileSha256?: string;
  identifier: string;
  packageArguments?: RegistryPackageArgument[];
  registryBaseUrl?: string;
  registryType: string;
  runtimeArguments?: RegistryPackageArgument[];
  runtimeHint?: string;
  transport?: RegistryTransport;
  version?: string;
}

export interface RegistryRemote {
  headers?: RegistryTransportHeader[];
  type: string;
  url: string;
}

export interface RegistryRepository {
  id?: string;
  source?: string;
  subfolder?: string;
  url?: string;
}

export interface RegistryIcon {
  mimeType: string;
  sizes?: string[];
  src: string;
  theme?: string;
}

export interface RegistryServerData {
  $schema?: string;
  _meta?: {
    'io.modelcontextprotocol.registry/publisher-provided'?: Record<string, any>;
  };
  description: string;
  icons?: RegistryIcon[];
  name: string;
  packages?: RegistryPackage[];
  remotes?: RegistryRemote[];
  repository?: RegistryRepository;
  title: string;
  version: string;
  websiteUrl?: string;
}

export interface RegistryOfficialMeta {
  isLatest?: boolean;
  publishedAt?: string;
  status?: string;
  updatedAt?: string;
}

export interface RegistryServerEntry {
  _meta?: {
    'io.modelcontextprotocol.registry/official'?: RegistryOfficialMeta;
  };
  server: RegistryServerData;
}

export interface RegistryMetadata {
  count: number;
  nextCursor?: string;
}

export interface RegistryServersResponse {
  metadata: RegistryMetadata;
  servers: RegistryServerEntry[];
}

export interface RegistryServerVersionsResponse {
  metadata: RegistryMetadata;
  servers: RegistryServerEntry[];
}

export interface RegistryServerVersionResponse {
  _meta?: {
    'io.modelcontextprotocol.registry/official'?: RegistryOfficialMeta;
  };
  server: RegistryServerData;
}

// Activity types for tool call tracking
export type ActivityStatus = 'success' | 'error';

export interface Activity {
  id: string;
  createdAt: string;
  server: string;
  tool: string;
  duration: number;
  status: ActivityStatus;
  input?: string;
  output?: string;
  group?: string;
  username?: string;
  keyId?: string;
  keyName?: string;
  sourceIp?: string;
  errorMessage?: string;
}

export interface ActivityStats {
  totalCalls: number;
  successCount: number;
  errorCount: number;
  avgDuration: number;
}

export interface ActivityFilter {
  server?: string;
  tool?: string;
  status?: ActivityStatus;
  group?: string;
  username?: string;
  keyId?: string;
  keyName?: string;
  startDate?: string;
  endDate?: string;
}

export interface ActivityFilterOptions {
  servers: string[];
  tools: string[];
  groups: string[];
  usernames: string[];
  keyNames: string[];
}

// Configuration template types for team sharing
export interface ConfigTemplate {
  version: string;
  name: string;
  description?: string;
  createdAt: string;
  servers: Record<string, TemplateServerConfig>;
  groups: TemplateGroup[];
  requiredEnvVars: string[];
}

export interface TemplateServerConfig {
  type?: ServerConfig['type'];
  description?: string;
  url?: string;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  headers?: Record<string, string>;
  passthroughHeaders?: string[];
  enabled?: boolean;
  proxySkills?: boolean;
  enableKeepAlive?: boolean;
  keepAliveInterval?: number;
  tools?: Record<string, { enabled: boolean; description?: string; tags?: string[] }>;
  prompts?: Record<string, { enabled: boolean; description?: string }>;
  resources?: Record<string, { enabled: boolean; description?: string }>;
  options?: ServerConfig['options'];
  proxy?: ProxychainsConfig;
  oauth?: {
    allowInsecureTokenEndpoint?: boolean;
    clientId?: string;
    clientSecret?: string;
    scopes?: string[];
    accessToken?: string;
    refreshToken?: string;
    dynamicRegistration?: {
      enabled?: boolean;
      issuer?: string;
      registrationEndpoint?: string;
      metadata?: {
        client_name?: string;
        client_uri?: string;
        logo_uri?: string;
        scope?: string;
        redirect_uris?: string[];
        grant_types?: string[];
        response_types?: string[];
        token_endpoint_auth_method?: string;
        contacts?: string[];
        software_id?: string;
        software_version?: string;
        [key: string]: any;
      };
      initialAccessToken?: string;
    };
    resource?: string;
    authorizationEndpoint?: string;
    tokenEndpoint?: string;
  };
  openapi?: {
    url?: string;
    schema?: Record<string, any>;
    version?: string;
    security?: OpenAPISecurityConfig;
    passthroughHeaders?: string[];
  };
}

export interface TemplateGroup {
  name: string;
  description?: string;
  servers: IGroupServerConfig[];
}

export interface TemplateImportResult {
  success: boolean;
  serversCreated: number;
  serversSkipped: number;
  groupsCreated: number;
  groupsSkipped: number;
  requiredEnvVars: string[];
  details: TemplateImportDetail[];
}

export interface TemplateImportDetail {
  type: 'server' | 'group';
  name: string;
  action: 'created' | 'skipped' | 'failed';
  message?: string;
  /** #2038：该服务器引用但环境无值的 ${VAR} 名——非空 = 等待凭据/环境值。 */
  missingEnvVars?: string[];
}

// Context Footprint cost DTOs
export interface ItemCost {
  kind: 'tool' | 'prompt' | 'resource';
  name: string;
  cost: number;
  enabled: boolean;
}

export interface ServerCost {
  name: string;
  connected: boolean;
  exposed: number;
  gross: number;
  items: ItemCost[];
}

export interface SmartRoutingCost {
  base: number;
  progressiveDisclosure: number;
}

export interface GroupCost {
  id: string;
  name: string;
  connectedCount: number;
  totalCount: number;
  direct: { exposed: number; gross: number };
  smartRouting: SmartRoutingCost | null;
}

// ── Backend paginated search result pages (SQL-level LIMIT/OFFSET) ──

export interface ServerPage {
  items: Server[];
  total: number;
  /** 1-based for servers (matches the dashboard list). */
  page: number;
  pageSize: number;
}

export interface GroupPage {
  items: Group[];
  total: number;
  page: number;
  pageSize: number;
}

export interface PromptPage {
  items: BuiltinPrompt[];
  total: number;
  page: number;
  pageSize: number;
}

export interface ResourcePage {
  items: BuiltinResource[];
  total: number;
  page: number;
  pageSize: number;
}

export interface SkillPage {
  items: Skill[];
  total: number;
  page: number;
  pageSize: number;
}

// Tool access policy types (origin #1399)
export interface ToolPolicyRule {
  id: string;
  effect: 'allow' | 'deny';
  username?: string;
  keyId?: string;
  groupId?: string;
  serverId?: string;
  tool?: string;
}

export interface PolicyDecision {
  decision: 'allow' | 'deny';
  reason: string;
  policyId?: string;
}
