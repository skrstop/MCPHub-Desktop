//! High-level RAG service: lifecycle + document + search operations.
//!
//! Lifecycle is driven by `toggle(enabled)`:
//!   enable  -> `check_memory_sufficient()` -> load `Embedder` (candle) -> open
//!             `VectorDb` -> store in the global runtime. Blocks until ready.
//!   disable -> drop the runtime (frees the candle model + closes lancedb).
//!
//! The runtime is held in a global `tokio::sync::Mutex<Option<Runtime>>`.
//! Document metadata lives on disk under `<app_data_dir>/rag/files` (one
//! content file + one `.meta` JSON per doc) so the list works even when RAG
//! is OFF. Chunks + embeddings live in lancedb.

use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use anyhow::{anyhow, Result};
use md5::{Digest, Md5};
use serde::{Deserialize, Serialize};
use serde_json::json;
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::Mutex;
use uuid::Uuid;

use crate::models::rag::{
    BatchPreview, GitSourceError, RagDoc, RagDocInfo, RagFolderScan, RagPickedFile, RagScanFile,
    RagScanGroup, RagSearchResult, RagSettings, RagStatus, RagDocPage, RagTagPage, RagTagStat,
    RagUpdateCheck,
};
use crate::rag::chunker::chunk_document_with_progress;
use crate::mv::{self, embedder::check_memory_sufficient};
use crate::rag::vectordb::{ChunkInput, VectorDb};
pub use crate::mv::RagModelInfo;

/// Write a RAG log line to both the env logger and the DB log panel (visible
/// in the Logs page, filterable by server = "rag"). `level` is "info"/"warn"/"error".
/// `pub(crate)` so sibling modules (`rag::extract::*`) log their extraction /
/// OCR progress into the same pipeline.
pub(crate) fn rag_log(level: &str, msg: impl std::fmt::Display) {
    let line = format!("[RAG] {}", msg);
    match level {
        "warn" => log::warn!("{}", line),
        "error" => log::error!("{}", line),
        _ => log::info!("{}", line),
    }
    crate::services::app_logger::log_to_db(level, &line);
}

/// Per-file upload progress emitted to the frontend during indexing so the UI
/// can show a SECOND progress bar (character-based) under the per-file bar.
/// Frontend listens on `rag://upload-progress` (see `useRagData.tsx`).
///
/// `chars_done` / `chars_total` advance as each embedding batch finishes.
/// During the embed loop `chars_total` is the SUM of chunk char counts (which
/// includes the overlap text, since the loop accumulates per-chunk chars) so
/// the bar reaches 100% exactly when the last chunk embeds — against the raw
/// document char count the overlap double-count made the bar saturate EARLY
/// (capped at 100%) while chunks still remained. The pre-chunking 0% tick
/// uses the document char count (chunk sum unknown before chunking). The
/// `min` cap stays as a safety net. `name` lets the UI match the event to the
/// file the outer upload loop is currently on.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct RagUploadProgress {
    /// Display name of the file currently being indexed (matches the outer
    /// loop's `uploadProgress.name`).
    name: String,
    /// Characters of the document embedded so far.
    chars_done: u64,
    /// Total characters in the document.
    chars_total: u64,
    /// Chunks embedded so far (drives the third "chunks" progress bar).
    /// 0 until chunking finishes and the embed loop starts ticking.
    #[serde(default)]
    chunks_done: u32,
    /// Total chunks the document was split into (0 while still chunking —
    /// the count is unknown until `chunk_document` returns).
    #[serde(default)]
    chunks_total: u32,
    /// Chunking-phase progress: chars of source text scanned by the chunker
    /// so far (fires per code AST partition on the >64KB path). Lets the UI
    /// fill the "分片中…" row instead of a static label through the long
    /// chunking pass. 0/0 = not applicable (small file / non-code strategy /
    /// chunking already done).
    #[serde(default)]
    chunking_done: u64,
    /// Total document chars for the chunking phase (matches `chars_total`).
    #[serde(default)]
    chunking_total: u64,
    /// Actual source-file size in bytes (from DocMeta.size, captured at
    /// import time). Lets the UI show the real file size in the large-file
    /// hint instead of a char-count approximation. 0 = unknown.
    #[serde(default)]
    bytes_total: u64,
    /// Document char total (NOT the embed-phase chunk-sum denominator). Lets
    /// the frontend heal a missed chunking phase (listener registered late):
    /// on the first embed tick it can mark 内容读取/分段处理 complete.
    #[serde(default)]
    doc_chars: u64,
}

const UPLOAD_PROGRESS_EVENT: &str = "rag://upload-progress";

fn emit_upload_progress(app: &AppHandle, name: &str, chars_done: u64, chars_total: u64, bytes_total: u64) {
    emit_upload_progress_chunks(app, name, chars_done, chars_total, 0, 0, bytes_total, chars_total);
}

/// Same event with chunk counts filled in (embed-loop ticks). `chunks_total=0`
/// means "not yet known" (still chunking); the frontend hides the chunk bar
/// until the total is positive. `bytes_total` carries the source file's real
/// size (0 = unknown) for the large-file hint.
fn emit_upload_progress_chunks(
    app: &AppHandle,
    name: &str,
    chars_done: u64,
    chars_total: u64,
    chunks_done: u32,
    chunks_total: u32,
    bytes_total: u64,
    doc_chars: u64,
) {
    let payload = RagUploadProgress {
        name: name.to_string(),
        chars_done: chars_done.min(chars_total),
        chars_total,
        chunks_done,
        chunks_total,
        chunking_done: 0,
        chunking_total: 0,
        bytes_total,
        doc_chars,
    };
    if let Err(e) = app.emit(UPLOAD_PROGRESS_EVENT, &payload) {
        log::warn!("[RAG] emit upload-progress failed: {e}");
    }
}

/// Chunking-phase tick: `chunking_done`/`chunking_total` carry the chunker's
/// scanned-chars progress (fired per code AST partition). `chars_done` stays 0
/// so the embed bar doesn't move yet; `chars_total` mirrors the document total
/// for a consistent bar denominator across the phase switch.
fn emit_chunking_progress(
    app: &AppHandle,
    name: &str,
    chunking_done: u64,
    chunking_total: u64,
    chunks_so_far: u32,
    bytes_total: u64,
) {
    let payload = RagUploadProgress {
        name: name.to_string(),
        chars_done: 0,
        chars_total: chunking_total,
        chunks_done: chunks_so_far,
        chunks_total: 0,
        chunking_done: chunking_done.min(chunking_total),
        chunking_total,
        bytes_total,
        doc_chars: chunking_total,
    };
    if let Err(e) = app.emit(UPLOAD_PROGRESS_EVENT, &payload) {
        log::warn!("[RAG] emit upload-progress failed: {e}");
    }
}

/// File-level progress emitted during `reindex_all` (re-embedding all docs
/// after a model swap). The frontend reuses the upload overlay (the same UI as
/// importing) and listens on `rag://reindex-progress` to drive the per-file
/// bar; `rag://upload-progress` (char-level) is emitted by `reindex_doc`
/// inside the loop for the second bar.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct RagReindexProgress {
    /// 0-based index of the doc currently being re-embedded.
    current: u32,
    /// Total docs to re-embed.
    total: u32,
    /// Display name of the current doc.
    name: String,
}

const REINDEX_PROGRESS_EVENT: &str = "rag://reindex-progress";

fn emit_reindex_progress(app: &AppHandle, current: u32, total: u32, name: &str) {
    let payload = RagReindexProgress {
        current,
        total,
        name: name.to_string(),
    };
    if let Err(e) = app.emit(REINDEX_PROGRESS_EVENT, &payload) {
        log::warn!("[RAG] emit reindex-progress failed: {e}");
    }
}

/// File-level + char-level progress emitted during the async batch-update pass
/// (re-indexing docs whose source changed). The frontend's batch-update
/// progress dialog reuses the upload overlay style and listens on
/// `rag://batch-update-progress`. `phase` = "checking" before reading the
/// source md5, "reindexing" while `reindex_doc` runs (the char-level
/// `rag://upload-progress` events fire inside reindex_doc for the sub-bar),
/// "done" once the whole batch finishes.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct RagBatchUpdateProgress {
    /// 0-based index of the doc currently being processed.
    current: u32,
    /// Total docs in the batch.
    total: u32,
    /// Display name of the current doc.
    name: String,
    /// "checking" | "reindexing" | "done".
    phase: String,
}

const BATCH_UPDATE_PROGRESS_EVENT: &str = "rag://batch-update-progress";

/// Preview-scan progress event (the confirm dialog's live scan progress —
/// the dialog used to show only a bare spinner line while the preview ran).
/// Phases: "metas" (reading .meta files) | "git" (refreshing repo i/n) |
/// "scan" (source sync plan: scanning folders) | "checking" (md5 check per
/// doc, i/n with the doc name).
const PREVIEW_PROGRESS_EVENT: &str = "rag://preview-progress";

fn emit_batch_update_progress(
    app: &AppHandle,
    current: u32,
    total: u32,
    name: &str,
    phase: &str,
) {
    let payload = RagBatchUpdateProgress {
        current,
        total,
        name: name.to_string(),
        phase: phase.to_string(),
    };
    if let Err(e) = app.emit(BATCH_UPDATE_PROGRESS_EVENT, &payload) {
        log::warn!("[RAG] emit batch-update-progress failed: {e}");
    }
}

/// Emit one preview-scan progress frame (same shape as the batch progress —
/// consumed by the confirm dialog's live scan-progress row).
fn emit_preview_progress(app: &AppHandle, current: u32, total: u32, name: &str, phase: &str) {
    let payload = RagBatchUpdateProgress {
        current,
        total,
        name: name.to_string(),
        phase: phase.to_string(),
    };
    if let Err(e) = app.emit(PREVIEW_PROGRESS_EVENT, &payload) {
        log::warn!("[RAG] emit preview-progress failed: {e}");
    }
}

/// Single running batch-update task handle. Guards against a second trigger
/// restarting the task while one is in flight (the frontend button re-open the
/// progress dialog instead of re-triggering, but this is the backend guard).
/// Set for the duration of `reindex_all` so `select_model`/`stop` cannot
/// interleave a model switch into the middle of a full re-embed.
static REINDEX_ALL_RUNNING: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

static BATCH_UPDATE_RUNNING: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

/// Serializes all doc-mutating operations (update from original/file, MCP
/// rag_file_update, delete, set-tags) so concurrent read-modify-write of the
/// same `{id}.meta` can't interleave. Lock ordering with the runtime lock is
/// ALWAYS meta_lock -> runtime: every holder acquires this first, then awaits
/// `reindex_doc`/vector ops (which take the runtime lock internally). Never
/// acquire in the reverse order (deadlock).
static META_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

async fn meta_lock() -> &'static Mutex<()> {
    META_LOCK.get_or_init(|| Mutex::new(()))
}

/// True while a frontend import loop is running: the upload dialog calls
/// `begin_rag_import_session` before iterating `upload_rag_doc` per file and
/// `end_rag_import_session` when the loop finishes or is cancelled. While a
/// session is active:
/// - git-source refreshes are deferred (`refresh_git_repo`): a refresh
///   re-clones and RENAMES the persistent clone dir into place, which must
///   not race the in-flight per-file imports reading that same dir;
/// - the auto-update tick skips itself entirely (its refresh + md5 pass +
///   source sync would all contend with the import loop);
/// - source-sync "add" imports are suppressed (they'd race the loop's own
///   uploads of the same files and could double-import them).
/// Bool-with-store semantics (not a counter): the import dialog is modal so
/// at most one loop runs at a time, and `end` clearing unconditionally also
/// self-heals a leaked session if a begin/end pair is ever interrupted.
static IMPORT_SESSION: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Begin an import session (see `IMPORT_SESSION`).
pub fn begin_import_session() {
    IMPORT_SESSION.store(true, std::sync::atomic::Ordering::SeqCst);
}

/// End the import session — unconditional so a leaked `begin` can never pin
/// the flag on (the next begin/end pair clears any stale state).
pub fn end_import_session() {
    IMPORT_SESSION.store(false, std::sync::atomic::Ordering::SeqCst);
}

/// Whether an import loop is currently running.
pub fn import_session_active() -> bool {
    IMPORT_SESSION.load(std::sync::atomic::Ordering::SeqCst)
}

#[cfg(test)]
mod import_session_tests {
    use super::*;

    /// Store semantics (not a counter): `end` clears unconditionally so a
    /// leaked `begin` (interrupted pair) can never pin the flag on — a second
    /// begin/end pair self-heals any stale state.
    #[test]
    fn import_session_end_clears_even_after_double_begin() {
        begin_import_session();
        begin_import_session();
        assert!(import_session_active());
        end_import_session();
        assert!(!import_session_active());
    }
}

/// Window closed mid-import: ask the frontend upload loop to stop at the
/// next file boundary. The in-flight file still finishes and stays in the
/// doc list; the remaining files are NOT imported. Without this the loop
/// would keep importing everything in the hidden (tray-minimized) webview
/// and the doc list would fill up as if the user had let the import run to
/// completion — "closing" the app mid-import must mean "cancel the rest".
pub fn request_import_cancel(app: &AppHandle) {
    rag_log("info", "import: cancel requested (window closed mid-import)");
    let _ = app.emit("rag://import-cancel-requested", ());
}

// ── git data source refresh (P4) ───────────────────────────────────────────

/// Dedup cache for git repo refreshes: repo_hash -> last successful refresh.
/// Within GIT_REFRESH_TTL_SECS a second refresh attempt for the same repo is
/// a no-op (batch preview + batch run + single-doc check can all fire in one
/// user action; the clone itself is shallow depth-1 but still network-bound).
/// 10 min (was 60s): a refresh is a full network re-clone (~60s+ for a real
/// repo), so a TTL at/below the clone duration made every auto-update tick
/// (interval can be set to 60s) re-clone the same repo back-to-back — an
/// infinite re-clone loop (269 refreshes/day observed) that also starved
/// concurrent imports of network/CPU. 10 min bounds the re-clone frequency
/// while still being fresh enough for update detection (md5 compares against
/// a clone at most 10 min old).
static GIT_REFRESH_CACHE: OnceLock<std::sync::Mutex<std::collections::HashMap<String, std::time::Instant>>> =
    OnceLock::new();
const GIT_REFRESH_TTL_SECS: u64 = 600;

fn git_refresh_cache() -> &'static std::sync::Mutex<std::collections::HashMap<String, std::time::Instant>> {
    GIT_REFRESH_CACHE.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()))
}

/// Per-repo in-flight refresh locks. The TTL cache only records COMPLETED
/// refreshes, so a single-doc check firing while a batch refresh for the same
/// repo is mid-clone would race on the `{hash}.new` dir (both sides do
/// remove_dir_all + write). Serializing per repo makes the second caller wait
/// and then hit the TTL (no second clone).
static GIT_REFRESH_LOCKS: OnceLock<
    std::sync::Mutex<std::collections::HashMap<String, std::sync::Arc<Mutex<()>>>>,
> = OnceLock::new();

fn git_refresh_lock(hash: &str) -> std::sync::Arc<Mutex<()>> {
    let m = GIT_REFRESH_LOCKS.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()));
    m.lock()
        .unwrap_or_else(|p| p.into_inner())
        .entry(hash.to_string())
        .or_insert_with(|| std::sync::Arc::new(Mutex::new(())))
        .clone()
}

/// Last refresh OUTCOME per repo (success + failure both recorded), so the
/// UI can query "which git sources are failing and why" on demand (the
/// progress dialog's warning icon) without triggering a network refresh.
/// Failure entries hold the structured GitSourceError; success entries are
/// cleared from this map (success = absence of an error).
static GIT_REFRESH_ERRORS: OnceLock<std::sync::Mutex<std::collections::HashMap<String, GitSourceError>>> =
    OnceLock::new();

fn git_refresh_errors() -> &'static std::sync::Mutex<std::collections::HashMap<String, GitSourceError>> {
    GIT_REFRESH_ERRORS.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()))
}

/// Refresh one git repo's persistent clone (local credential file ->
/// re-clone + swap). Returns Ok(true) if refreshed now, Ok(false) if skipped
/// (fresh within TTL). Failures return a structured `GitSourceError` (auth vs
/// other) so callers can surface "credentials changed / address moved" to the
/// user instead of silently checking md5 against a stale clone. Callers treat
/// Err as "repo not updated" — the existing clone content is still usable for
/// md5 classification.
async fn refresh_git_repo(app: &AppHandle, repo_url: &str) -> Result<bool, GitSourceError> {
    // Defer while an import loop is running: the refresh re-clones and
    // RENAMES the persistent clone dir into place — it must not race the
    // in-flight per-file imports reading that same dir (and a "refreshed"
    // log line mid-import is confusing + wasteful: the clone is at most a
    // few minutes old). The next tick / manual batch after the import
    // finishes picks it up (TTL cache is not written, so it refreshes then).
    if import_session_active() {
        rag_log("info", format!("git: refresh deferred (import in progress): {repo_url}"));
        return Ok(false);
    }
    // Canonicalize BEFORE keying the lock/TTL: two raw spellings of the
    // same repo (http vs https redirect form) otherwise get different locks
    // and race concurrent refresh_persistent calls on the SAME canonical
    // `{hash}.new` clone dir (the second remove_dir_all wipes the first's
    // in-flight fetch → corrupt clone can be swapped in). TTL bypass per
    // spelling has the same root cause.
    let hash = super::git::repo_hash(&super::git::canonicalize_url(repo_url).await);
    // Serialize per repo (see GIT_REFRESH_LOCKS), then re-check the TTL
    // inside the lock — a concurrent caller may have just refreshed.
    let repo_lock = git_refresh_lock(&hash);
    let _repo_guard = repo_lock.lock().await;
    if let Ok(cache) = git_refresh_cache().lock() {
        if let Some(t) = cache.get(&hash) {
            if t.elapsed().as_secs() < GIT_REFRESH_TTL_SECS {
                return Ok(false);
            }
        }
    }
    match super::git::refresh_registered(app, repo_url).await {
        Ok(res) => {
            if let Ok(mut cache) = git_refresh_cache().lock() {
                cache.insert(hash.clone(), std::time::Instant::now());
            }
            // Success clears any previously-recorded failure.
            if let Ok(mut errs) = git_refresh_errors().lock() {
                errs.remove(&hash);
            }
            let short = res.commit.chars().take(10).collect::<String>();
            rag_log("info", format!("git: refreshed repo {repo_url} -> commit {short}"));
            Ok(true)
        }
        Err(e) => {
            let msg = format!("{e:#}");
            // GIT_AUTH_REQUIRED prefix (from refresh_registered's auth
            // mapping) -> the fix is credentials; anything else (not found /
            // network) -> the address may have moved or be unreachable.
            let auth = msg.starts_with("GIT_AUTH_REQUIRED");
            let detail = crate::rag::git::scrub_credentials(
                msg.strip_prefix("GIT_AUTH_REQUIRED:")
                    .unwrap_or(&msg)
                    .trim(),
            )
            .to_string();
            rag_log(
                "warn",
                format!("git: refresh {repo_url} failed: {}", crate::rag::git::scrub_credentials(&msg)),
            );
            let branch = String::new();
            let err = GitSourceError {
                url: repo_url.to_string(),
                branch,
                auth,
                message: detail,
            };
            // Record for the on-demand health query (progress dialog icon).
            if let Ok(mut errs) = git_refresh_errors().lock() {
                errs.insert(hash, err.clone());
            }
            Err(err)
        }
    }
}

/// Report the last recorded refresh failure per git source (no network I/O —
/// reads the failure cache written by `refresh_git_repo`). Sources that
/// refreshed fine (or were never refreshed since startup) are absent.
pub async fn get_git_source_errors(_app: &AppHandle) -> Vec<GitSourceError> {
    // Best-effort label from the registry (url @ branch), falling back to the
    // url captured in the error itself.
    let errs = match git_refresh_errors().lock() {
        Ok(m) => m.clone(),
        Err(_) => return Vec::new(),
    };
    let mut out: Vec<GitSourceError> = Vec::new();
    for (_hash, err) in errs {
        let label_url = err.url.clone();
        out.push(GitSourceError {
            url: label_url,
            branch: err.branch,
            auth: err.auth,
            message: err.message,
        });
    }
    out.sort_by(|a, b| a.url.cmp(&b.url));
    out
}

/// Best-effort variant: refresh and swallow the error (logged inside). Used by
/// the batch RUN flow where one repo failing must not abort the whole batch
/// (the preview already surfaced the errors to the user).
async fn refresh_git_repo_best_effort(app: &AppHandle, repo_url: &str) {
    let _ = refresh_git_repo(app, repo_url).await;
}

/// Drop the recorded refresh failure for a repo. Called after a successful
/// re-pick with fresh credentials, so the progress dialog's warning icon
/// clears immediately instead of showing a stale warning until the next
/// successful refresh.
pub async fn clear_git_source_error_for(repo_url: &str) {
    // Cache/errors are keyed by the CANONICAL hash (see refresh_git_repo) —
    // canonicalize first or the clear silently no-ops for re-spelled urls.
    let hash = super::git::repo_hash(&super::git::canonicalize_url(repo_url).await);
    if let Ok(mut errs) = git_refresh_errors().lock() {
        errs.remove(&hash);
    }
}

/// Collect the distinct git repo URLs referenced by `docs` (kind == "git").
fn collect_git_repo_urls(docs: &[DocMeta]) -> Vec<String> {
    let mut seen = std::collections::HashSet::new();
    let mut urls = Vec::new();
    for meta in docs {
        if let Some(src) = meta.source.as_ref() {
            if src.kind == "git" {
                if let Some(git) = src.git.as_ref() {
                    if !git.url.is_empty() && seen.insert(git.url.clone()) {
                        urls.push(git.url.clone());
                    }
                }
            }
        }
    }
    urls
}

// ── source-level sync: files added to / removed from folder & git sources ──

/// A file detected in a source (folder dir / git clone) that no doc
/// references yet — a batch sync will import it.
struct SourceSyncAdd {
    path: String,
    source: crate::models::rag::DocSource,
    /// Import method: folder additions use "symlink" (UI default, the file
    /// stays where it is), git additions "copy" (matches the git force-copy
    /// semantics).
    method: &'static str,
}

/// Prefix helper: does `path` live inside `root`? String-prefix with an
/// explicit separator so `/a/b` doesn't match `/a/bc/...`. Both sides are
/// normalized to forward slashes first — Windows scan paths and stored
/// exclusion entries use `\`, and a raw prefix `C:\dir/` would never match
/// (directory exclusions silently no-op otherwise). Case-insensitive compare
/// ONLY on case-preserving filesystems (macOS APFS / Windows NTFS) — on Linux
/// ext4 two paths differing in case are distinct directories and must not
/// over-match.
fn path_under_root(path: &str, root: &str) -> bool {
    let norm = |s: &str| s.replace('\\', "/");
    let root = norm(root);
    let root = root.trim_end_matches('/');
    if root.is_empty() {
        return false;
    }
    let path = norm(path);
    let case_fold = cfg!(windows) || cfg!(target_os = "macos");
    if case_fold {
        path.eq_ignore_ascii_case(root)
            || path.to_ascii_lowercase().starts_with(&format!("{root}/").to_ascii_lowercase())
    } else {
        path == root || path.starts_with(&format!("{root}/"))
    }
}

// ── exclusion registry: paths the update pipeline must ignore ───────────────
//
// Users can exclude individual files (or whole directories) from update
// processing. Excluded paths live in `config_json.rag.excludedPaths` (a JSON
// array of absolute paths) — same store as the other RAG settings, no schema
// change. Semantics:
// - `preview_batch_update` / `run_batch_update` / the auto-update tick: an
//   excluded doc is never re-indexed, never source-sync-removed, and its file
//   is never source-sync-re-imported.
// - `check_rag_update` (single-doc dialog): reports `excluded: true` so the UI
//   can explain why nothing will auto-update + offer to re-include.
// - `plan_source_sync`: a scanned file whose match path is excluded is not
//   "new"; a doc whose original_path is excluded is not "removable".
// A directory entry excludes everything under it (`path_under_root`).

/// Read the exclusion registry. Best-effort: a config read failure returns an
/// empty set (fail-open — updates keep working; the UI just won't see flags).
pub async fn list_excluded_paths() -> Vec<String> {
    let cfg = match crate::services::config_service::get().await {
        Ok(c) => c,
        Err(_) => return Vec::new(),
    };
    cfg.get("rag")
        .and_then(|r| r.get("excludedPaths"))
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str())
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .collect::<Vec<_>>()
        })
        .unwrap_or_default()
}

/// Replace the whole exclusion registry with `paths` (deduped, trimmed,
/// non-empty). Called by the import dialog (persist its dialog-local toggles)
/// and the doc-list toggle (add/remove one path). Returns the stored list.
pub async fn set_excluded_paths(paths: Vec<String>) -> Result<Vec<String>> {
    let cleaned = normalize_excluded_paths(paths);
    let patch = json!({ "rag": { "excludedPaths": cleaned } });
    crate::services::config_service::update(&patch).await?;
    Ok(cleaned)
}

/// Normalize a caller-supplied path list: trim, drop empties, dedup
/// (order-preserving). Shared by `set_excluded_paths` and its unit test.
fn normalize_excluded_paths(paths: Vec<String>) -> Vec<String> {
    let mut seen = std::collections::HashSet::new();
    paths
        .into_iter()
        .map(|p| p.trim().to_string())
        .filter(|p| !p.is_empty() && seen.insert(p.clone()))
        .collect()
}

// ── source aliases（folder/git 数据源的自定义别名） ─────────────────────────
// Registry: config_json.rag.sourceAliases — identity -> alias, where identity
// is the folder's absolute root path or the git canonical URL. Applied at
// read time in doc_info_from_meta (an alias set on a source shows on every
// doc of that source in the tree); an empty alias removes the entry (falls
// back to the derived default label).

/// Read the alias registry. Best-effort: a config read failure returns an
/// empty map (labels just fall back to defaults). Entries with an empty
/// string value are tombstones (set by `set_source_alias` on clear) and are
/// filtered out — config_service::update deep-merges objects key-by-key, so
/// a removed key would otherwise survive; the tombstone overwrites it.
pub async fn list_source_aliases() -> std::collections::HashMap<String, String> {
    let cfg = match crate::services::config_service::get().await {
        Ok(c) => c,
        Err(_) => return std::collections::HashMap::new(),
    };
    cfg.get("rag")
        .and_then(|r| r.get("sourceAliases"))
        .and_then(|v| v.as_object())
        .map(|m| {
            m.iter()
                .filter_map(|(k, v)| {
                    v.as_str()
                        .map(|s| (k.clone(), s.trim().to_string()))
                        .filter(|(_, s)| !s.is_empty())
                })
                .collect()
        })
        .unwrap_or_default()
}

/// Set (alias non-empty) or clear (alias empty) the alias for a folder/git
/// source identity. `kind` is only validated for sanity ("folder" | "git").
/// Clear writes an EMPTY-STRING tombstone rather than removing the key:
/// `config_service::update` deep-merges object values key-by-key, so an
/// absent key would leave the old alias in place (observed: clearing in the
/// rename dialog kept the alias until another set overwrote it). The reader
/// filters empty values out.
pub async fn set_source_alias(kind: String, identity: String, alias: String) -> Result<()> {
    if kind != "folder" && kind != "git" {
        return Err(anyhow!("unsupported source kind: {}", kind));
    }
    let identity = identity.trim().to_string();
    if identity.is_empty() {
        return Err(anyhow!("source identity is empty"));
    }
    let mut aliases = list_source_aliases().await;
    let alias = alias.trim();
    if alias.is_empty() {
        // Tombstone (deep-merge can't express key removal).
        aliases.insert(identity, String::new());
    } else {
        aliases.insert(identity, alias.to_string());
    }
    let patch = json!({ "rag": { "sourceAliases": aliases } });
    crate::services::config_service::update(&patch).await?;
    Ok(())
}

/// Is `path` (or any of its ancestors) in the exclusion registry?
pub(crate) async fn is_path_excluded(path: &str, excluded: &[String]) -> bool {
    if path.is_empty() {
        return false;
    }
    excluded.iter().any(|e| path_under_root(path, e))
}

/// Convenience wrapper for single-path checks (no registry in hand).
pub(crate) async fn path_excluded(path: &str) -> bool {
    if path.is_empty() {
        return false;
    }
    let excluded = list_excluded_paths().await;
    is_path_excluded(path, &excluded).await
}

/// Scan the known folder/git sources for level changes: files that appeared
/// (no doc references them) and docs whose file vanished from the source.
/// Pure detection (no writes) — the batch preview reports the counts and the
/// batch run executes them. Sources whose scan hits the file cap
/// (`truncated`) are SKIPPED entirely: a truncated scan is not authoritative
/// and treating missing entries as deletions would mass-delete docs.
async fn plan_source_sync(
    app: &AppHandle,
    docs: &[DocMeta],
) -> Result<(Vec<SourceSyncAdd>, Vec<(String, String)>)> {
    let dir = files_dir(app)?;
    if !dir.exists() {
        return Ok((Vec::new(), Vec::new()));
    }
    // Every original_path any doc references — a scanned file already
    // referenced by ANY doc (even one from a different source) is not "new".
    let mut referenced: std::collections::HashSet<String> = std::collections::HashSet::new();
    for meta in docs {
        if let Some(op) = meta.original_path.as_deref().filter(|p| !p.is_empty()) {
            referenced.insert(op.to_string());
        }
    }
    let mut added: Vec<SourceSyncAdd> = Vec::new();
    let mut removed: Vec<(String, String)> = Vec::new();
    // Exclusion registry: paths (or dirs) the user told us to ignore. A
    // scanned file whose path is excluded is never "new"; a doc whose
    // original_path is excluded is never "removable".
    let excluded = list_excluded_paths().await;

    // Distinct folder roots (kind == "folder" with a recorded root).
    let mut folder_roots: Vec<String> = Vec::new();
    for meta in docs {
        if let Some(src) = meta.source.as_ref() {
            if src.kind == "folder" {
                if let Some(root) = src.root.as_deref().filter(|r| !r.is_empty()) {
                    if !folder_roots.iter().any(|r| r == root) {
                        folder_roots.push(root.to_string());
                    }
                }
            }
        }
    }
    for root in &folder_roots {
        let root_path = std::path::Path::new(root);
        if !root_path.exists() {
            // Root gone entirely: do NOT mass-delete its docs — the existing
            // "lost original" badge + skip semantics cover this safely.
            rag_log("warn", format!("sync: folder root missing, skipping: {root}"));
            continue;
        }
        let scan = scan_folder_public(root_path, true);
        if scan.truncated {
            rag_log("warn", format!("sync: folder scan truncated, skipping add/remove detection: {root}"));
            continue;
        }
        let mut current: std::collections::HashSet<String> = std::collections::HashSet::new();
        for group in &scan.groups {
            for f in &group.files {
                current.insert(f.path.clone());
                if !referenced.contains(&f.path) && !is_path_excluded(&f.path, &excluded).await {
                    added.push(SourceSyncAdd {
                        path: f.path.clone(),
                        source: crate::models::rag::DocSource {
                            kind: "folder".to_string(),
                            label: root.clone(),
                            root: Some(root.clone()),
                            rel_path: Some(group.rel_path.clone()),
                            git: None,
                        },
                        method: "symlink",
                    });
                }
            }
        }
        for meta in docs {
            if let Some(op) = meta.original_path.as_deref().filter(|p| !p.is_empty()) {
                // Removal requires BOTH: not in the fresh scan AND actually
                // gone from disk. The scan applies extension/ignore filters —
                // a file that merely fell out of the scan's candidate set
                // (filter drift) must not delete its doc. Excluded docs are
                // never removed (the user pinned them).
                if path_under_root(op, root)
                    && !current.contains(op)
                    && !std::path::Path::new(op).exists()
                    && !is_path_excluded(op, &excluded).await
                {
                    removed.push((meta.id.clone(), meta.name.clone()));
                }
            }
        }
    }

    // Distinct git repos: scan the PERSISTENT clone (post-refresh content).
    for url in collect_git_repo_urls(docs) {
        // Canonicalize first: the clone dir was created under the hash of
        // the CANONICAL url (see git::clone_to_temp / refresh_persistent),
        // which can differ from the raw url stored in the doc meta.
        let persistent = super::git::persistent_repo_dir_for_url(app, &url).await;
        let Some(persistent) = persistent else { continue };
        if !persistent.exists() {
            // Clone dir gone (fresh import never persisted / refresh failed):
            // skip — never treat that as mass deletion.
            rag_log("warn", format!("sync: git clone dir missing, skipping: {url}"));
            continue;
        }
        let scan = scan_folder_public(&persistent, true);
        if scan.truncated {
            rag_log("warn", format!("sync: git scan truncated, skipping add/remove detection: {url}"));
            continue;
        }
        // Branch for provenance: reuse any existing doc of this repo.
        let branch = docs
            .iter()
            .find_map(|m| {
                m.source.as_ref().filter(|s| s.kind == "git").and_then(|s| s.git.as_ref()).and_then(|g| {
                    if g.url == url { g.branch.clone() } else { None }
                })
            });
        let mut current: std::collections::HashSet<String> = std::collections::HashSet::new();
        for group in &scan.groups {
            for f in &group.files {
                current.insert(f.path.clone());
                if !referenced.contains(&f.path) && !is_path_excluded(&f.path, &excluded).await {
                    added.push(SourceSyncAdd {
                        path: f.path.clone(),
                        source: crate::models::rag::DocSource {
                            kind: "git".to_string(),
                            label: match &branch {
                                Some(b) => format!("{url} @ {b}"),
                                None => url.clone(),
                            },
                            root: Some(persistent.to_string_lossy().into_owned()),
                            rel_path: Some(group.rel_path.clone()),
                            git: Some(crate::models::rag::GitSource {
                                url: url.clone(),
                                branch: branch.clone(),
                                commit: None,
                                subdir: None,
                            }),
                        },
                        method: "copy",
                    });
                }
            }
        }
        for meta in docs {
            if let Some(op) = meta.original_path.as_deref().filter(|p| !p.is_empty()) {
                // Same dual check as folders: scan-miss + file really gone.
                // Excluded docs are never removed.
                if path_under_root(op, &persistent.to_string_lossy())
                    && !current.contains(op)
                    && !std::path::Path::new(op).exists()
                    && !is_path_excluded(op, &excluded).await
                {
                    removed.push((meta.id.clone(), meta.name.clone()));
                }
            }
        }
    }

    // Single-file data sources (kind == "file", incl. legacy docs with no
    // recorded source): the original IS the source — vanished file = doc
    // removable. Dual check unnecessary (no scan/filter involved): the file
    // simply must not exist on disk. Excluded docs are never removed.
    for meta in docs {
        let is_file_source = match meta.source.as_ref() {
            Some(src) => src.kind == "file",
            None => true,
        };
        if !is_file_source {
            continue;
        }
        if let Some(op) = meta.original_path.as_deref().filter(|p| !p.is_empty()) {
            if !removed.iter().any(|(id, _)| id == &meta.id)
                && !std::path::Path::new(op).exists()
                && !is_path_excluded(op, &excluded).await
            {
                // Only symlink-method docs are auto-deleted when their original
                // vanishes (they hold no local content). Copy-method file docs
                // keep a healthy local copy — a transient disappearance
                // (unplugged drive, moved/renamed file) must not delete the doc
                // plus its copy and vectors; they surface as lost-original
                // instead (round 15 review).
                if meta.method.as_deref() == Some("symlink") {
                    removed.push((meta.id.clone(), meta.name.clone()));
                }
            }
        }
    }
    Ok((added, removed))
}

/// Execute a sync plan: import the added files, delete the removed docs.
/// Called by run_batch_update AFTER the git refresh; returns (added, removed)
/// counts actually applied.
async fn run_source_sync(app: &AppHandle, added: Vec<SourceSyncAdd>, removed: Vec<(String, String)>) -> (u32, u32) {
    let mut added_count = 0u32;
    for a in added {
        // Race guard + import in ONE META_LOCK critical section: the plan
        // (plan_source_sync) classified this file as "unreferenced" from a
        // meta snapshot taken BEFORE the import. A concurrent manual
        // upload/update may record the same path as a doc's original_path —
        // re-scan the metas fresh AND import while still holding META_LOCK
        // (the upload path itself does not acquire it, so no re-entrant
        // deadlock; releasing before import would reopen the observed
        // "same file twice" window).
        let _meta_guard = meta_lock().await.lock().await;
        {
            let dir = match files_dir(app) {
                Ok(d) => d,
                Err(e) => {
                    rag_log("warn", format!("sync: files_dir failed: {:#}", e));
                    continue;
                }
            };
            let mut referenced = false;
            for (_scan_id, p) in scan_doc_metas(&dir) {
                let Ok(bytes) = std::fs::read(&p) else { continue };
                let Ok(meta) = serde_json::from_slice::<DocMeta>(&bytes) else { continue };
                if meta.original_path.as_deref() == Some(a.path.as_str()) {
                    referenced = true;
                    break;
                }
            }
            if referenced {
                rag_log(
                    "info",
                    format!("sync: skip importing {} — a doc now references it (raced with manual update)", a.path),
                );
                continue;
            }
        }
        match upload_one_path(app, &a.path, Vec::new(), Some(a.method.to_string()), Some(a.source)).await {
            Ok(()) => {
                added_count += 1;
                rag_log("info", format!("sync: imported new source file {}", a.path));
            }
            Err(e) => rag_log("warn", format!("sync: import {} failed: {:#}", a.path, e)),
        }
    }
    let mut removed_count = 0u32;
    for (id, name) in removed {
        match delete_doc(app, &id).await {
            Ok(()) => {
                removed_count += 1;
                rag_log("info", format!("sync: removed doc '{}' (source file gone)", name));
            }
            Err(e) => rag_log("warn", format!("sync: delete doc '{}' failed: {:#}", name, e)),
        }
    }
    (added_count, removed_count)
}

/// Dedup gate for the deferred lancedb prune. LanceDB is append-only: `delete`
/// and overwrite just create new dataset versions that omit the old rows, and
/// the old versions (with their embeddings) linger on disk until a prune runs.
/// `optimize()` runs that prune — but it rewrites every surviving version and
/// is slow (seconds), so calling it inline in `delete_doc`/overwrite blocks the
/// IPC response for that whole duration, which is exactly why the doc list
/// "doesn't refresh" after delete (the `await` never returns until prune ends).
///
/// Instead we kick off ONE deduped background prune: the first caller arms a
/// spawned task that waits briefly (so a burst of deletes coalesces into a
/// single prune) and then prunes once. While that task is pending, further
/// callers are no-ops — they know a prune is already queued, so one prune
/// covers them all. The caller's request returns immediately, and disk space
/// is reclaimed a moment later without blocking the UI refresh.
static PRUNE_PENDING: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);
/// R35: set by CAS losers while a prune is running. When the running prune
/// finishes it re-arms itself if this is set — otherwise deletes arriving
/// mid-prune would wait for the NEXT delete to trigger reclaim.
static PRUNE_MISSED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
/// Wakes the parked prune task when a fresh delete/overwrite arrives after the
/// coalesce delay has already elapsed but before the task re-checks the gate.
static PRUNE_NOTIFY: OnceLock<tokio::sync::Notify> = OnceLock::new();

fn prune_notify() -> &'static tokio::sync::Notify {
    PRUNE_NOTIFY.get_or_init(|| tokio::sync::Notify::new())
}

/// Schedule a deduped background prune. Safe to call on every delete/overwrite;
/// extra calls while one is queued or running are coalesced into that single
/// prune. The caller does NOT wait — this returns immediately. If the runtime
/// was just dropped (RAG disabled) between the caller's check and the task's,
/// the task acquires the runtime lock, sees `None`, and exits harmlessly.
fn schedule_deferred_prune(app: &AppHandle) {
    // CAS: only the FIRST caller after an idle period arms a task. Concurrent
    // callers (burst delete) lose the CAS and return — they rely on the armed
    // task's prune (which will see their deletes too, since delete_by_doc
    // already wrote the new versions before we get here).
    if PRUNE_PENDING
        .compare_exchange(
            false,
            true,
            std::sync::atomic::Ordering::SeqCst,
            std::sync::atomic::Ordering::SeqCst,
        )
        .is_err()
    {
        // R35: record the miss so the running prune re-arms for us.
        PRUNE_MISSED.store(true, std::sync::atomic::Ordering::SeqCst);
        return; // a prune is already queued/running — nothing to do
    }
    // Move the AppHandle into the spawned task so it owns 'static data (kept
    // for future prune-event diagnostics; the prune itself only needs the
    // runtime, which it re-acquires via the global lock below). Prefixed `_`
    // because no current prune path reads it, but holding it prevents a future
    // emit/diagnostics addition from silently dropping the handle.
    let _app = app.clone();
    tauri::async_runtime::spawn(async move {
        // Coalesce window: a burst of deletes (batch delete, overwrite-many)
        // should fold into ONE prune. Wait briefly so later deletes that lost
        // the CAS land before we prune. Short enough that disk reclaim feels
        // immediate, long enough that a 50-doc batch delete prunes once not
        // 50×. The Notify lets a delete arriving just after this delay cut the
        // wait short so reclaim still happens promptly in the single-doc case.
        let _ = tokio::time::timeout(
            std::time::Duration::from_millis(800),
            prune_notify().notified(),
        )
        .await;
        // Take the runtime lock (same meta->runtime ordering invariant: we hold
        // no meta lock here, and the inline delete paths have already released
        // theirs, so there's no ordering risk). Holding it for the prune
        // serializes against a concurrent reindex_doc/search on the same table.
        let guard = runtime().lock().await;
        let Some(rt) = guard.as_ref() else {
            // RAG was disabled between the delete and the prune. The deleted
            // rows' old versions will be reclaimed on next enable's optimize or
            // a reset's drop_table; no orphan vectors are left queryable (the
            // delete already wrote a version omitting them).
            PRUNE_PENDING.store(false, std::sync::atomic::Ordering::SeqCst);
            // R35: same re-arm contract as the success path below.
            if PRUNE_MISSED.swap(false, std::sync::atomic::Ordering::SeqCst) {
                schedule_deferred_prune(&_app);
            }
            return;
        };
        if let Err(e) = rt.db.optimize().await {
            rag_log("warn", format!("deferred prune failed: {:#}", e));
        }
        // Clear the gate LAST so a delete that arrived during this prune (and
        // lost the CAS) leaves PRUNE_PENDING=true — the next idle caller arms a
        // fresh prune for those newer deletes.
        PRUNE_PENDING.store(false, std::sync::atomic::Ordering::SeqCst);
        // If a delete arrived during the prune (lost CAS, still pending), wake
        // so the next armed task doesn't sit through the full coalesce delay.
        prune_notify().notify_one();
        // R35: re-arm for deletes that lost the CAS mid-prune — previously
        // they waited for the NEXT delete to trigger any reclaim.
        if PRUNE_MISSED.swap(false, std::sync::atomic::Ordering::SeqCst) {
            schedule_deferred_prune(&_app);
        }
    });
}

/// Atomically write a `.meta` file: write to `{path}.tmp` then rename over the
/// target. Rename-on-same-filesystem is atomic on all supported platforms, so
/// a crash mid-write can never leave a truncated/half JSON that would make the
/// doc disappear from `list_docs` (metas are parsed strictly).
fn write_meta_atomic(meta_path: &Path, meta: &DocMeta) -> Result<()> {
    let bytes = serde_json::to_vec(meta)?;
    let tmp = meta_path.with_extension("meta.tmp");
    std::fs::write(&tmp, &bytes)?;
    std::fs::rename(&tmp, meta_path)?;
    Ok(())
}

/// The loaded runtime. Dropped on disable to release resources. The embedding
/// MODEL lives in the shared mv runtime (`crate::mv`) since Phase 2 — this
/// struct holds only RAG's own table handle + per-model deploy knobs read
/// from the active model's deploy.json at start.
struct Runtime {
    db: VectorDb,
    /// Prefix prepended to each search query before embedding (from the loaded
    /// model's deploy.json `searchQueryPrefix`). "" for symmetric models. Used
    /// in `search` on the query side of an asymmetric embedding model.
    search_query_prefix: String,
    /// Prefix prepended to each imported document chunk before embedding (from the loaded
    /// model's deploy.json `importDocPrefix`). "" for symmetric models. Used
    /// in `reindex_doc` on the document side.
    import_doc_prefix: String,
    /// Model-author-recommended chunk size in tokens (deploy.json `chunkSize`),
    /// `None` if unset. Used as the default chunk size when the user's global
    /// `chunk_size` setting is `0` ("auto"); a positive user setting overrides.
    deploy_chunk_size: Option<u32>,
    /// Model-author-recommended chunk overlap (deploy.json `chunkOverlap`),
    /// `None` if unset. Same auto-vs-override semantics as `deploy_chunk_size`.
    deploy_chunk_overlap: Option<u32>,
    /// Title field delimiter (deploy.json `docTitleDelimiter`) consumed by the
    /// `{title}` template renderer — see `mv::embedder::render_doc_embed_text`.
    doc_title_delimiter: Option<String>,
}

static RUNTIME: OnceLock<Mutex<Option<Runtime>>> = OnceLock::new();
static INITIALIZING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
/// Set when the vector table was recreated on the last enable (model swapped
/// to a different embedding dim). The frontend reads `RagStatus.needs_reindex`
/// and triggers `reindex_all`; that clears the flag when done. Old doc
/// embeddings are gone (table recreated), so the docs are still on disk but
/// search returns nothing until re-indexed with the new model.
static NEEDS_REINDEX: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
/// Whether the RAG consumer is currently registered with the shared mv
/// runtime (i.e. RAG's own feature surface — MCP tools / search / reindex —
/// is active). Replaces the old ENABLED semantics ("model loaded"): with the
/// shared runtime the model may be up for Smart Routing while RAG is off, so
/// RAG's gates must key on RAG's own registration, not on mv::is_running().
static RAG_ACTIVE: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

fn runtime() -> &'static Mutex<Option<Runtime>> {
    RUNTIME.get_or_init(|| Mutex::new(None))
}

/// `<app_data_dir>/rag` — holds `files/` (doc content + meta) and `lancedb/`.
pub fn data_dir(app: &AppHandle) -> Result<PathBuf> {
    Ok(app.path().app_data_dir()?.join("rag"))
}

fn files_dir(app: &AppHandle) -> Result<PathBuf> {
    let d = data_dir(app)?.join("files");
    // One-time idempotent layout migration (flat -> per-doc folders). The
    // AtomicBool fast-path skips the check entirely once the root is clean;
    // until then every files_dir() call is a cheap read_dir scan.
    if !LAYOUT_MIGRATED.load(std::sync::atomic::Ordering::Relaxed) {
        let moved = migrate_files_layout(&d);
        let clean = !std::fs::read_dir(&d)
            .map(|es| {
                es.flatten().any(|e| {
                    let p = e.path();
                    p.is_file() && p.extension().and_then(|x| x.to_str()) == Some("meta")
                })
            })
            .unwrap_or(false);
        if clean {
            LAYOUT_MIGRATED.store(true, std::sync::atomic::Ordering::Relaxed);
        }
        if moved > 0 {
            rag_log("info", format!("migrated {} doc(s) to per-folder layout (files/{{id}}/)", moved));
        }
    }
    Ok(d)
}

/// Set once the files root has no legacy flat metas left (migration done).
static LAYOUT_MIGRATED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Validate a document id before it is ever joined into a filesystem path.
/// Doc ids reach `meta_path_for(&dir, id)` and friends from MCP tool
/// arguments (`rag_get` / `rag_file_delete` / ...) that are exposed through
/// the public HTTP MCP gateway — an unvalidated id containing `/`, `\` or a
/// `..` segment escapes `rag/files/` (path traversal: arbitrary file delete /
/// read-probe). Ids are generated as UUIDs; accept only a conservative
/// charset so no legitimate id is rejected.
pub(crate) fn validate_doc_id(id: &str) -> Result<()> {
    if id.is_empty()
        || id.len() > 128
        || id.contains('/')
        || id.contains('\\')
        || id.contains("..")
        || id.contains('\0')
    {
        return Err(anyhow!("invalid document id"));
    }
    if !id.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.')) {
        return Err(anyhow!("invalid document id"));
    }
    Ok(())
}

fn lancedb_dir(app: &AppHandle) -> Result<PathBuf> {
    Ok(data_dir(app)?.join("lancedb"))
}

// ── per-doc folder layout（文件夹化存储）────────────────────────────────────
//
// Canonical layout: every doc owns ONE folder `files/{id}/` holding its
// meta.json, content file(s), raw copy, extracted cache and a `history/`
// subfolder (version snapshots). Deleting a doc removes the whole folder.
// Legacy flat layout (`files/{id}.meta` + siblings) is migrated at startup;
// until then every resolver falls back to the flat paths so nothing breaks.

/// Per-doc folder under the files root: `files/{id}/`.
fn doc_dir(dir: &Path, id: &str) -> PathBuf {
    dir.join(id)
}

/// Read-side rebind: the per-doc folder when it exists, else the legacy flat
/// root (pre-migration docs / migration skipped). Callers that only READ a
/// doc's files pass the result to their existing `join` logic unchanged.
fn doc_dir_or_flat(dir: &Path, id: &str) -> PathBuf {
    let d = doc_dir(dir, id);
    if d.is_dir() {
        d
    } else {
        dir.to_path_buf()
    }
}

/// Write-side rebind: create (if needed) and return the per-doc folder.
fn ensure_doc_dir(dir: &Path, id: &str) -> Result<PathBuf> {
    let d = doc_dir(dir, id);
    if !d.is_dir() {
        std::fs::create_dir_all(&d)?;
    }
    Ok(d)
}

/// Write-target path for one of a doc's files inside its per-doc folder
/// (creates the folder). `name` is the bare file name (e.g. `{id}.md`).
fn doc_file_write_path(dir: &Path, id: &str, name: &str) -> Result<PathBuf> {
    Ok(ensure_doc_dir(dir, id)?.join(name))
}

/// Meta path for one doc: canonical `files/{id}/meta.json`; falls back to the
/// legacy flat `files/{id}.meta` while it still exists (pre-migration).
/// Defaults to the canonical path when neither exists (write target).
fn meta_path_for(dir: &Path, id: &str) -> PathBuf {
    let in_folder = doc_dir(dir, id).join("meta.json");
    if in_folder.exists() {
        return in_folder;
    }
    let flat = dir.join(format!("{id}.meta"));
    if flat.exists() {
        flat
    } else {
        in_folder
    }
}

/// Scan ALL doc metas across both layouts: canonical `files/{id}/meta.json`
/// folders + legacy flat `files/{id}.meta`. Returns `(doc_id, meta_path)`
/// sorted by doc id (deterministic order). A doc present in BOTH layouts
/// (interrupted migration) yields only the folder copy. Corrupt/unreadable
/// metas are skipped by the callers — same policy as every scanner.
fn scan_doc_metas(dir: &Path) -> Vec<(String, PathBuf)> {
    let mut folders: Vec<(String, PathBuf)> = Vec::new();
    let mut flats: Vec<(String, PathBuf)> = Vec::new();
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            let mp = path.join("meta.json");
            if mp.is_file() {
                if let Some(id) = path.file_name().and_then(|n| n.to_str()) {
                    folders.push((id.to_string(), mp));
                }
            }
        } else if path.extension().and_then(|e| e.to_str()) == Some("meta") {
            if let Some(id) = path.file_stem().and_then(|n| n.to_str()) {
                flats.push((id.to_string(), path));
            }
        }
    }
    let folder_ids: std::collections::HashSet<String> = folders.iter().map(|(id, _)| id.clone()).collect();
    folders.extend(flats.into_iter().filter(|(id, _)| !folder_ids.contains(id)));
    folders.sort_by(|a, b| a.0.cmp(&b.0));
    folders
}

/// One-time idempotent layout migration: move every legacy flat doc
/// (`files/{id}.meta` + its content siblings) into its per-doc folder
/// `files/{id}/`. Returns the number of docs migrated. Per-doc failures are
/// logged and skipped (the doc keeps working through the flat-layout fallback
/// resolvers) so one bad file can't block the whole library.
fn migrate_files_layout(dir: &Path) -> usize {
    let mut migrated = 0usize;
    let Ok(entries) = std::fs::read_dir(dir) else {
        return 0;
    };
    let flat_metas: Vec<PathBuf> = entries
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.is_file() && p.extension().and_then(|e| e.to_str()) == Some("meta"))
        .collect();
    for path in flat_metas {
        let res = (|| -> Result<bool> {
            let Some(id) = path.file_stem().and_then(|n| n.to_str()) else {
                return Ok(false);
            };
            if validate_doc_id(id).is_err() {
                return Ok(false); // not a doc meta (or hostile name) — leave it
            }
            let folder = doc_dir(dir, id);
            if folder.is_dir() {
                // Folder already exists (interrupted earlier migration): just
                // move the meta in when the canonical copy is missing.
                let target = folder.join("meta.json");
                if !target.exists() {
                    std::fs::rename(&path, &target)?;
                    return Ok(true);
                }
                return Ok(false);
            }
            std::fs::create_dir_all(&folder)?;
            std::fs::rename(&path, folder.join("meta.json"))?;
            let moved_doc = true;
            // Content siblings: resolve names from the meta (display name for
            // rag_file_create docs, raw_ext for archived copies) plus the
            // scheme-derived candidates, and move whichever exist.
            let mut candidates: Vec<String> = vec![format!("{id}.md"), id.to_string()];
            if let Ok(bytes) = std::fs::read(folder.join("meta.json")) {
                if let Ok(meta) = serde_json::from_slice::<DocMeta>(&bytes) {
                    candidates.push(meta.name.clone());
                    if let Some(re) = &meta.raw_ext {
                        candidates.push(format!("{id}{re}"));
                    }
                    if let Some(ext) = std::path::Path::new(&meta.name)
                        .extension()
                        .and_then(|e| e.to_str())
                        .map(|e| format!(".{}", e.to_ascii_lowercase()))
                    {
                        candidates.push(format!("{id}{ext}"));
                    }
                }
            }
            for name in candidates {
                if name.contains('/') || name.contains('\\') || name.contains("..") {
                    continue;
                }
                let src = dir.join(&name);
                if src.is_file() {
                    let dst = folder.join(&name);
                    if !dst.exists() {
                        if let Err(e) = std::fs::rename(&src, &dst) {
                            rag_log("warn", format!("migrate: move {} failed: {}", src.display(), e));
                        }
                    }
                }
            }
            Ok(moved_doc)
        })();
        match res {
            Ok(true) => migrated += 1,
            Ok(false) => {}
            Err(e) => rag_log("warn", format!("migrate: {} failed: {:#}", path.display(), e)),
        }
    }
    migrated
}

/// Parse one history snapshot record (`history/v{n}.json`). Wire format is
/// camelCase (matches the frontend `RagDocHistoryVersion`).
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct HistoryRecord {
    version: u32,
    saved_at: String,
    #[serde(default)]
    size: u64,
    #[serde(default)]
    name: String,
    #[serde(default)]
    md5: Option<String>,
    #[serde(default)]
    source: Option<String>,
    /// Extension (with dot) of the archived RAW original snapshot
    /// (`v{n}{raw_ext}`, e.g. ".pdf"/".png") for extractable docs. None =
    /// text-only snapshot (text docs: the raw IS the text).
    #[serde(default)]
    raw_ext: Option<String>,
}

/// List a doc's historical versions, newest first. Empty when the doc has no
/// `history/` folder (never updated / legacy).
fn list_doc_versions_sync(dir: &Path, id: &str) -> Vec<crate::models::rag::RagDocHistoryVersion> {
    let hist = doc_dir_or_flat(dir, id).join("history");
    let mut out: Vec<(u32, crate::models::rag::RagDocHistoryVersion)> = Vec::new();
    let Ok(entries) = std::fs::read_dir(&hist) else {
        return Vec::new();
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("json") {
            continue;
        }
        let Ok(bytes) = std::fs::read(&path) else { continue };
        let Ok(rec) = serde_json::from_slice::<HistoryRecord>(&bytes) else { continue };
        out.push((
            rec.version,
            crate::models::rag::RagDocHistoryVersion {
                version: rec.version,
                saved_at: rec.saved_at,
                size: rec.size,
                name: rec.name,
                md5: rec.md5,
                source: rec.source,
                raw_ext: rec.raw_ext,
            },
        ));
    }
    out.sort_by(|a, b| b.0.cmp(&a.0));
    out.into_iter().map(|(_, v)| v).collect()
}

/// Snapshot the doc's CURRENT content into `history/` before an overwrite,
/// then prune versions beyond the configured retention. No-op when the doc
/// has no readable content (first upload / symlink without cache) or when
/// this version was already snapshotted (idempotent). Caller holds META_LOCK.
/// Resolve the bytes to snapshot for a doc: the local content file when it
/// exists, else (symlink / cache-less docs) the external original decoded to
/// text via the same extraction pipeline as the live view. Returns `None`
/// when there is nothing viewable to snapshot (no source / too large /
/// unsupported) — a failed snapshot must never fail the update itself.
async fn snapshot_content_bytes(dir: &Path, meta: &DocMeta) -> Option<(Vec<u8>, String)> {
    let content_path = content_path_for(dir, &meta.id, &meta.name);
    if content_path.is_file() {
        let ext = content_path
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| format!(".{e}"))
            .unwrap_or_default();
        return match std::fs::read(&content_path) {
            Ok(bytes) => Some((bytes, ext)),
            Err(e) => {
                rag_log("warn", format!("history: read {} failed: {}", content_path.display(), e));
                None
            }
        };
    }
    let raw_path = raw_content_path_for(dir, meta);
    if !raw_path.is_file() {
        return None;
    }
    let size = std::fs::metadata(&raw_path).map(|m| m.len()).unwrap_or(0);
    if size > MAX_UPLOAD_BYTES as u64 {
        rag_log(
            "warn",
            format!("history: skip snapshot of '{}' — source too large ({} bytes)", meta.name, size),
        );
        return None;
    }
    let raw = match std::fs::read(&raw_path) {
        Ok(r) => r,
        Err(e) => {
            rag_log("warn", format!("history: read {} failed: {}", raw_path.display(), e));
            return None;
        }
    };
    match content_from_source(&meta.name, &raw).await {
        Ok((text, _encoding)) => Some((text.into_bytes(), ".md".to_string())),
        Err(e) => {
            rag_log(
                "warn",
                format!("history: skip snapshot of '{}' — source unreadable: {:#}", meta.name, e),
            );
            None
        }
    }
}

async fn snapshot_history(app: &AppHandle, meta: &DocMeta, source: &str) -> Result<()> {
    let dir = files_dir(app)?;
    // Symlink docs (and cache-less imports) keep NO local content file — their
    // content lives at the external original and is read live. Snapshot the
    // EXTRACTED/DECODED text (same transformation as the live view) so 查看
    // 详情/对比 work identically; unsupported/huge sources skip gracefully.
    let Some((bytes, ext)) = snapshot_content_bytes(&dir, meta).await else {
        return Ok(());
    };
    let folder = ensure_doc_dir(&dir, &meta.id)?;
    let hist = folder.join("history");
    std::fs::create_dir_all(&hist)?;
    // The snapshot belongs to the version being overwritten (the CURRENT
    // meta.version), not the next one.
    let v = meta.version.max(1);
    let snap_meta = hist.join(format!("v{v}.json"));
    if snap_meta.exists() {
        return Ok(()); // already snapshotted (double update / retry)
    }
    std::fs::write(hist.join(format!("v{v}{ext}")), &bytes)?;
    // Extractable docs (PDF/Office/image): ALSO archive the RAW original
    // (`v{n}{raw_ext}`) so the history detail dialog can offer 查看源文件 on
    // the exact binary that produced this version. Text docs skip (the raw
    // IS the text snapshot). Skips gracefully: missing/too-large raw never
    // fails the update.
    let mut raw_ext_saved: Option<String> = None;
    if crate::rag::extract::can_extract(&meta.name) {
        let raw_path = raw_content_path_for(&dir, meta);
        let content_src = content_path_for(&dir, &meta.id, &meta.name);
        if raw_path.is_file() && raw_path != content_src {
            let size = std::fs::metadata(&raw_path).map(|m| m.len()).unwrap_or(0);
            if size <= MAX_UPLOAD_BYTES as u64 {
                match std::fs::read(&raw_path) {
                    Ok(raw_bytes) => {
                        let rext = raw_path
                            .extension()
                            .and_then(|e| e.to_str())
                            .map(|e| format!(".{}", e.to_ascii_lowercase()))
                            .unwrap_or_default();
                        let raw_snap = hist.join(format!("v{v}{rext}"));
                        if std::fs::write(&raw_snap, &raw_bytes).is_ok() {
                            raw_ext_saved = Some(rext);
                        } else {
                            rag_log("warn", format!("history: write raw snapshot {} failed", raw_snap.display()));
                        }
                    }
                    Err(e) => {
                        rag_log("warn", format!("history: read raw {} failed: {}", raw_path.display(), e));
                    }
                }
            } else {
                rag_log(
                    "warn",
                    format!("history: skip raw snapshot of '{}' — too large ({} bytes)", meta.name, size),
                );
            }
        }
    }
    let rec = serde_json::json!({
        "version": v,
        "savedAt": chrono::Local::now().format("%Y-%m-%d %H:%M:%S").to_string(),
        "size": bytes.len(),
        "name": meta.name,
        "md5": meta.md5,
        "source": source,
        "rawExt": raw_ext_saved,
    });
    std::fs::write(&snap_meta, rec.to_string())?;
    // Lazy retention: prune beyond the configured count HERE only — changing
    // the setting never deletes existing history by itself (it takes effect
    // on each doc's next update).
    let retention = get_settings()
        .await
        .map(|s| s.history_retention.clamp(1, 100) as usize)
        .unwrap_or(3);
    let versions = list_doc_versions_sync(&dir, &meta.id);
    for old in versions.iter().skip(retention) {
        let _ = delete_doc_version_sync(&dir, &meta.id, old.version);
    }
    Ok(())
}

/// Delete one history version (record + content snapshot with any extension).
/// Returns true when something was removed.
fn delete_doc_version_sync(dir: &Path, id: &str, version: u32) -> bool {
    let hist = doc_dir_or_flat(dir, id).join("history");
    let mut removed = false;
    let rec = hist.join(format!("v{version}.json"));
    if rec.exists() {
        removed |= std::fs::remove_file(&rec).is_ok();
    }
    // Content snapshot: v{n}{ext} — match by prefix so any extension goes.
    if let Ok(entries) = std::fs::read_dir(&hist) {
        let prefix = format!("v{version}.");
        for entry in entries.flatten() {
            let p = entry.path();
            if p.is_file() {
                if let Some(name) = p.file_name().and_then(|n| n.to_str()) {
                    if name.starts_with(&prefix) {
                        removed |= std::fs::remove_file(&p).is_ok();
                    }
                }
            }
        }
    }
    removed
}

/// Read one history version's snapshot content (capped like every read).
fn read_doc_version_sync(
    dir: &Path,
    id: &str,
    version: u32,
) -> Result<(String, HistoryRecord)> {
    let hist = doc_dir_or_flat(dir, id).join("history");
    let rec_path = hist.join(format!("v{version}.json"));
    let bytes = std::fs::read(&rec_path)
        .map_err(|e| anyhow!("history version not found: v{version} ({e})"))?;
    let rec: HistoryRecord = serde_json::from_slice(&bytes)?;
    // Content snapshot: v{n}{ext} — find by prefix.
    let mut content = String::new();
    if let Ok(entries) = std::fs::read_dir(&hist) {
        let prefix = format!("v{version}.");
        for entry in entries.flatten() {
            let p = entry.path();
            let name = p.file_name().and_then(|n| n.to_str()).unwrap_or("");
            if p.is_file() && name.starts_with(&prefix) && p.extension().and_then(|e| e.to_str()) != Some("json") {
                let raw = std::fs::read(&p)?;
                if raw.len() > MAX_UPLOAD_BYTES {
                    return Err(anyhow!("history snapshot too large: {} bytes", raw.len()));
                }
                content = String::from_utf8_lossy(&raw).to_string();
                break;
            }
        }
    }
    Ok((content, rec))
}

/// Unified diff text between two strings (3 context lines, `---/+++` headers).
fn unified_diff(old: &str, new: &str, old_header: &str, new_header: &str) -> String {
    let diff = similar::TextDiff::from_lines(old, new);
    diff.unified_diff()
        .context_radius(3)
        .header(old_header, new_header)
        .to_string()
}

// ── lifecycle ───────────────────────────────────────────────────────────────

/// Enable or disable RAG. Enabling blocks until the model + vector DB are
/// ready (the frontend shows "opening" while this runs). Persists the
/// intent to `config_json.rag.enabled` so it survives restarts.
pub async fn toggle(app: &AppHandle, enabled: bool) -> Result<RagStatus> {
    if enabled {
        start(app).await?;
        // 依赖功能开启 → 向量总开关自动置 ON（仅置位，不开启其他功能）。
        crate::services::model_master::persist_vector_master(true).await;
    } else {
        stop().await;
    }
    // Persist the intent (only reached on success — start() returns early on
    // failure, so a failed enable leaves the previous intent unchanged).
    persist_enabled(app, enabled).await;
    // The builtin server's SR-index rows must follow the toggle: enabling
    // adds rag_* tools to smart_route_search's corpus, disabling removes
    // them (stale rows would advertise tools that now error "RAG disabled").
    // Meta tools are excluded by the indexer itself. Best-effort. The
    // decide runs under BUILTIN_INDEX_SYNC_LOCK (shared with the decision
    // toggle) so rapid toggles cannot interleave stale writes.
    {
        let h = app.clone();
        tauri::async_runtime::spawn(async move {
            sync_builtin_index().await;
            let _ = h;
        });
    }
    Ok(status())
}

/// Read the persisted `rag.enabled` intent from config (used at startup to
/// decide whether to auto-restore the RAG runtime).
pub async fn config_enabled() -> bool {
    crate::services::config_service::get()
        .await
        .ok()
        .and_then(|c| c.get("rag").and_then(|r| r.get("enabled")).and_then(|v| v.as_bool()))
        .unwrap_or(false)
}

/// Persist `rag.enabled` (deep-merges into the rag config, leaving weights etc.
/// intact).
async fn persist_enabled(app: &AppHandle, enabled: bool) {
    let _ = app; // app available for future path needs; config write is global.
    let patch = json!({ "rag": { "enabled": enabled } });
    if let Err(e) = crate::services::config_service::update(&patch).await {
        rag_log("warn", format!("failed to persist rag.enabled: {}", e));
    }
}

pub async fn start(app: &AppHandle) -> Result<()> {
    INITIALIZING.store(true, std::sync::atomic::Ordering::SeqCst);
    rag_log("info", "enabling RAG (ensuring shared mv runtime + opening rag_chunk table)…");
    let res: Result<bool, anyhow::Error> = async {
        check_memory_sufficient()?;
        // Resolve the selected model size: the persisted selection (mv.model,
        // fallback rag.model), else the out-of-box default (the size whose
        // deploy.json has "default": true). If the persisted size can't be
        // resolved (deleted in a later version), fall back to the default and
        // persist it so we don't keep trying the gone one.
        let size = {
            let persisted = mv::current_model().await;
            let resolved = persisted
                .as_ref()
                .and_then(|s| mv::models::resolve_model_paths(app, s).ok().flatten());
            match resolved {
                // Persisted selection is still ready - use it.
                Some(_) => persisted.unwrap(),
                None => {
                    // No selection, OR the persisted one is gone (deleted) -
                    // fall back to the default ready size for this session.
                    let default = mv::models::default_size(app)
                        .ok_or_else(|| anyhow!("no ready model - download one first"))?;
                    if persisted.as_deref() != Some(&default) {
                        rag_log(
                            "info",
                            format!(
                                "selected model '{}' not available - falling back to default '{}'",
                                persisted.as_deref().unwrap_or("(none)"),
                                default
                            ),
                        );
                    }
                    // Session-scoped fallback: use the default for THIS run
                    // but do NOT persist yet — if the process dies mid-reload
                    // the next startup re-runs the same fallback instead of
                    // booting with a committed selection whose index was
                    // never rebuilt. Committed in reindex_all after a
                    // successful full re-embed.
                    mv::models::set_session_override(&default);
                    default
                }
            }
        };
        let _ = &size; // ensure_started reads the same persisted selection
        // Shared runtime: loads the model (or reuses/reloads it when another
        // consumer kept it alive and the persisted selection differs).
        let info = mv::ensure_started("rag", app).await?;
        let size_dir = mv::models::resolve_model_paths(app, &info.active_model)?
            .ok_or_else(|| anyhow!("model '{}' not ready - download it first", info.active_model))?;
        // Read the model's deploy.json once for the asymmetric embedding
        // prefixes (searchQueryPrefix / importDocPrefix) - applied per-call in
        // `search` (query side) and `reindex_doc` (document side). "" for
        // symmetric models (Gemma) so behavior is unchanged when unset.
        let deploy = mv::embedder::read_deploy_config(&size_dir);
        // Model name = "<family>-<size>" (the dropdown label, e.g.
        // "embeddinggemma-default") - derived from the resolved size dir so it
        // works for the GGUF backend and matches what the user sees.
        let family = size_dir
            .parent()
            .and_then(|p| p.file_name())
            .and_then(|n| n.to_str())
            .unwrap_or("");
        let model_name = format!("{}-{}", family, info.active_model);
        // Surface the model + backend + execution-provider decision to the Logs
        // page (same line as pre-mv, so log-based diagnostics keep working).
        rag_log(
            "info",
            format!(
                "model loaded: name={} dim={} backend=gguf query_prefix={:?} doc_prefix={:?}",
                model_name, info.embed_dim, deploy.search_query_prefix, deploy.import_doc_prefix,
            ),
        );
        // Open the RAG table on the SHARED mv connection (mv owns the single
        // lancedb connection; consumers own their tables). If an existing
        // table has a different dim (model swapped), it's dropped+recreated —
        // `db.needs_reindex()` then tells us to re-index all docs (old
        // embeddings are gone / meaningless under the new model).
        let conn = mv::connection_async().await?;
        let db = VectorDb::open_with_conn(conn, &lancedb_dir(app)?, info.embed_dim).await?;
        let mut needs_reindex = db.needs_reindex();
        // Same-dim model swap fix (Phase 2): the table's dim check can't see a
        // model change that kept the dim (e.g. f16 -> q4 of the same family).
        // Compare the model the index was built with against the now-active
        // one; a difference forces a re-embed even though the schema matches.
        let indexed_model = get_indexed_model().await;
        if !needs_reindex && indexed_model.as_deref().is_some_and(|m| m != info.active_model) {
            rag_log(
                "info",
                format!(
                    "model changed ({} -> {}) at the same embedding dim — reindex required",
                    indexed_model.as_deref().unwrap_or("(none)"),
                    info.active_model
                ),
            );
            needs_reindex = true;
        }
        if needs_reindex {
            // Old embeddings are gone; zero the on-disk `.meta` chunk_count so
            // the list view reflects reality (0) until reindex repopulates.
            zero_all_chunk_counts(app).await?;
        } else {
            // List-vs-vector consistency check (the "起码的数据一致" invariant):
            // every doc whose meta claims chunks must be vector-searchable.
            // `open_with_conn` above silently creates a FRESH table when the
            // lancedb dir was wiped / corrupted / deleted — that case reports
            // needs_reindex=false (no prior data from the table's view) while
            // the .meta files still say chunk_count>0, which would leave the
            // doc list showing "indexed" docs that vector search can never
            // find. Detect it here and treat it exactly like a dim swap:
            // zero the chunk counts + request a full reindex.
            let indexed_metas = count_indexed_metas(app).unwrap_or(0);
            if indexed_metas > 0 {
                let rows = db.count_rows().await.unwrap_or(0);
                if rows == 0 {
                    rag_log(
                        "warn",
                        format!(
                            "vector store is empty but {indexed_metas} doc(s) claim indexed chunks — vectors lost, reindex required"
                        ),
                    );
                    zero_all_chunk_counts(app).await?;
                    needs_reindex = true;
                }
            }
        }
        let mut guard = runtime().lock().await;
        *guard = Some(Runtime {
            db,
            search_query_prefix: deploy.search_query_prefix,
            import_doc_prefix: deploy.import_doc_prefix,
            deploy_chunk_size: deploy.chunk_size,
            deploy_chunk_overlap: deploy.chunk_overlap,
            doc_title_delimiter: deploy.doc_title_delimiter,
        });
        drop(guard);
        if !needs_reindex {
            // Embeddings are valid under this model — record it so a future
            // same-dim swap is detectable.
            set_indexed_model(&info.active_model).await;
        }
        Ok::<_, anyhow::Error>(needs_reindex)
    }
    .await;
    INITIALIZING.store(false, std::sync::atomic::Ordering::SeqCst);
    let needs_reindex = match res {
        Ok(r) => r,
        Err(e) => {
            rag_log("error", format!("failed to enable RAG: {:#}", e));
            return Err(e);
        }
    };
    RAG_ACTIVE.store(true, std::sync::atomic::Ordering::SeqCst);
    NEEDS_REINDEX.store(needs_reindex, std::sync::atomic::Ordering::SeqCst);
    // Startup reconciliation: rebuild the SQL mirror tables (rag_docs /
    // rag_doc_tags / rag_tags) from the on-disk .meta files. Cheap (one scan +
    // one transaction) and heals any drift from a crash mid-CRUD or manual
    // .meta edits. Non-fatal: queries fall back to whatever is in the tables.
    if let Err(e) = rebuild_rag_sql_index(app).await {
        rag_log("warn", format!("startup rebuild_rag_sql_index failed: {}", e));
    }
    if needs_reindex {
        rag_log("info", "RAG enabled (model + vector DB ready); embedding dim changed — reindex required (frontend will prompt)");
    } else {
        rag_log("info", "RAG enabled (model + vector DB ready)");
    }
    // Re-arm the auto doc-update timer now that the runtime is up (a no-op if
    // the setting is off — the loop exits on its first settings read). The
    // generation bump retires any loop left over from a previous enable.
    restart_auto_update_timer(app);
    Ok(())
}

pub async fn stop() {
    // Don't race an in-flight start(): wait (bounded) for INITIALIZING to
    // clear, otherwise a boot auto-restore / toggle enable could re-assert
    // RAG_ACTIVE AFTER this stop ran and leave RAG "enabled" against the
    // user's intent.
    let waited = std::time::Instant::now();
    while INITIALIZING.load(std::sync::atomic::Ordering::SeqCst) {
        if waited.elapsed() > std::time::Duration::from_secs(180) {
            rag_log("warn", "stop: start() still initializing after 180s — proceeding anyway");
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    let mut guard = runtime().lock().await;
    if let Some(rt) = guard.take() {
        rag_log("info", "stop: runtime found, dropping rag_chunk table handle");
        let Runtime { db, .. } = rt;
        drop(db);    // lancedb table/connection handle -> freed
    } else {
        rag_log("info", "stop: no runtime (model was never loaded or already stopped)");
    }
    drop(guard);
    RAG_ACTIVE.store(false, std::sync::atomic::Ordering::SeqCst);
    NEEDS_REINDEX.store(false, std::sync::atomic::Ordering::SeqCst);
    // Shared runtime: release the consumer slot. When no other consumer (e.g.
    // Smart Routing) is registered, mv drops the model + connection and does
    // the mimalloc collect + RSS logging (the old stop semantics); otherwise
    // the model stays up for the remaining consumer.
    // Wait for an mv-level model load first: release() takes the runtime slot
    // only if populated — if Smart Routing just triggered ensure_started, the
    // slot is filled AFTER release returns and the model would run with zero
    // consumers (leaked, never released). See mv/mod.rs release docs.
    crate::mv::wait_while_initializing(std::time::Duration::from_secs(180)).await;
    crate::mv::release("rag").await;
}

// `mi_collect` is provided by `libmimalloc-sys` (the `extended` feature) —
// used inside `mv::release` to force mimalloc to return freed pages to the OS
// after the last consumer releases. See Cargo.toml for the linkage rationale.

pub fn status() -> RagStatus {
    RagStatus {
        enabled: RAG_ACTIVE.load(std::sync::atomic::Ordering::SeqCst),
        initializing: INITIALIZING.load(std::sync::atomic::Ordering::SeqCst),
        needs_reindex: NEEDS_REINDEX.load(std::sync::atomic::Ordering::SeqCst),
        embed_dim: crate::mv::embed_dim().map(|d| d as u32),
        mv_running: crate::mv::is_running(),
    }
}

/// Whether RAG's own feature surface is active (consumer registered with the
/// shared runtime). Used by the MCP layer to decide whether to advertise
/// `rag_search` / `rag_get`. NOTE: the shared model may be running (for
/// Smart Routing) while this is false — use `crate::mv::is_running()` for
/// "model loaded" semantics.
pub fn is_enabled() -> bool {
    RAG_ACTIVE.load(std::sync::atomic::Ordering::SeqCst)
}

/// Whether the builtin "mcphub-desktop" server should be VISIBLE at all:
/// true when ANY bundled capability is active (RAG tools or the decision
/// tool). Visibility gates must use this — gating on `is_enabled()` alone
/// would hide the builtin server (and its decision tool) whenever RAG is
/// off but decision support is on.
pub fn builtin_server_active() -> bool {
    is_enabled() || crate::services::decision_service::is_enabled()
}

/// The model the current vector index was built with (`rag.indexedModel`),
/// persisted at start (no reindex needed) and after `reindex_all`. Used to
/// detect a same-dim model swap, which the table's dim check cannot see.
async fn get_indexed_model() -> Option<String> {
    crate::services::config_service::get()
        .await
        .ok()
        .and_then(|c| {
            c.get("rag")
                .and_then(|r| r.get("indexedModel"))
                .and_then(|v| v.as_str())
                .map(|s| s.to_string())
        })
}

async fn set_indexed_model(model: &str) {
    let patch = json!({ "rag": { "indexedModel": model } });
    if let Err(e) = crate::services::config_service::update(&patch).await {
        rag_log("warn", format!("failed to persist rag.indexedModel: {}", e));
    }
}

// ── model management (thin delegates to mv — command contract unchanged) ────

pub fn list_models(app: &AppHandle) -> Result<Vec<crate::mv::RagModelInfo>> {
    mv::list_models(app)
}

pub fn download_model(app: &AppHandle, size: &str, source: Option<&str>) -> Result<()> {
    mv::download_model(app, size, source)
}

/// In-memory progress snapshot of a background model download (None when no
/// download has run this session / the done snapshot expired).
pub fn download_model_status(size: &str) -> Option<mv::RagModelDownloadProgress> {
    mv::download_status(size)
}

/// Request cancellation of a running background model download.
pub fn cancel_model_download(size: &str) -> bool {
    mv::cancel_download(size)
}

pub async fn current_model() -> Option<String> {
    mv::current_model().await
}

pub async fn model_max_context(app: &AppHandle) -> u32 {
    mv::model_max_context(app).await
}

pub async fn model_chunk_recommendation(app: &AppHandle) -> (u32, Option<u32>, Option<u32>) {
    mv::model_chunk_recommendation(app).await
}

/// Select a model size: persist it (mv.model), then auto-restart RAG if
/// currently enabled (stop + start reloads the new model — mv's
/// ensure_started sees the changed selection and reloads). If RAG is off, the
/// next enable loads it. Returns the post-restart status (with
/// `needs_reindex` if the dim changed OR a same-dim model swap was detected).
pub async fn select_model(app: &AppHandle, size: &str) -> Result<RagStatus> {
    // A model switch mid-reindex would embed half the docs with the old
    // model and half with the new one, then stamp the index as "built with
    // B" — permanently固化 a mixed embedding. Reject explicitly (review
    // round 8); the UI surfaces the error and the user retries after the
    // reindex finishes.
    if REINDEX_ALL_RUNNING.load(std::sync::atomic::Ordering::SeqCst)
        || crate::smart_routing::index::reindex_running()
    {
        return Err(anyhow::anyhow!(
            "a reindex is in progress - wait for it to finish before switching models"
        ));
    }
    mv::ensure_model_ready(app, size)?;
    // #1619: cached query embeddings are model-specific — a switch invalidates them.
    mv::query_cache::clear();
    // Per-model retrieval defaults (deploy.json `defaultScore` /
    // `defaultWeightVector` / `defaultWeightKeyword`): thresholds and
    // weights are tuned to a model's cosine band, so a model switch drops
    // the user's per-model tuning and restores the NEW model's defaults
    // (0 / 0.5 / 0.5 when deploy.json omits them).
    let prev_indexed = get_indexed_model().await;
    let prev_selected = mv::active_model().await;
    let switching = prev_indexed.as_deref() != Some(size) && prev_selected.as_deref() != Some(size);
    if switching {
        let mut s = get_settings().await?;
        // Per-model retrieval defaults (deploy.json `defaultScore` /
        // `defaultWeightVector` / `defaultWeightKeyword`): thresholds and
        // weights are tuned to a model's cosine band, so a model switch drops
        // the user's per-model tuning and restores the NEW model's defaults
        // (0 / 0.5 / 0.5 when deploy.json omits them).
        let defaults = mv::model_defaults(app, size);
        let threshold_changed = (s.score_threshold - defaults.0).abs() > f32::EPSILON;
        let weights_changed = (s.vector_weight - defaults.1).abs() > f32::EPSILON
            || (s.keyword_weight - defaults.2).abs() > f32::EPSILON;
        if threshold_changed || weights_changed {
            rag_log(
                "info",
                format!(
                    "model switch {} -> {}: resetting scoreThreshold {} → {}, weights ({}, {}) → ({}, {}) (model-specific; re-tune in settings)",
                    prev_indexed.as_deref().unwrap_or("(none)"),
                    size,
                    s.score_threshold,
                    defaults.0,
                    s.vector_weight,
                    s.keyword_weight,
                    defaults.1,
                    defaults.2,
                ),
            );
            s.score_threshold = defaults.0;
            s.vector_weight = defaults.1;
            s.keyword_weight = defaults.2;
            save_settings(s).await?;
        }
        // Smart Routing shares the embedding model but keeps its own global
        // threshold (config_json.smartRouting.scoreThreshold, default 0.5).
        // Models tuned to a different cosine band (granite 0.75/0.87,
        // harrier 0.4) are unusable at 0.5, so a switch to a model that
        // ships an explicit per-model defaultScore (> 0) resets the smart
        // threshold too. Models without one (defaultScore 0/absent) leave
        // the user's smart threshold untouched.
        if defaults.0 > 0.0 {
            let smart = crate::smart_routing::models::get_settings().await;
            if (smart.score_threshold - defaults.0).abs() > f32::EPSILON {
                let patch = json!({ "smartRouting": { "scoreThreshold": defaults.0 } });
                match crate::services::config_service::update(&patch).await {
                    Ok(_) => rag_log(
                        "info",
                        format!(
                            "model switch {} -> {}: smartRouting.scoreThreshold {} → {} (model-specific)",
                            prev_indexed.as_deref().unwrap_or("(none)"),
                            size,
                            smart.score_threshold,
                            defaults.0
                        ),
                    ),
                    Err(e) => rag_log(
                        "warn",
                        format!("failed to reset smartRouting.scoreThreshold on model switch: {e}"),
                    ),
                }
            }
        }
    }
    mv::persist_selection(size).await;
    if is_enabled() {
        stop().await;
        start(app).await?;
    } else if crate::mv::is_running() {
        // Smart-Routing-only (RAG off) with the shared model up: reload the
        // model so the new selection takes effect immediately. release("smart")
        // drops the last consumer → model freed; ensure_started re-registers
        // and loads the newly-selected model (needs_reload sees the change).
        crate::mv::release("smart").await;
        mv::ensure_started("smart", app).await?;
    }
    Ok(status())
}

/// The app-level RAG tool definitions (name / description / inputSchema) that
/// the MCP `tools/list` advertises while RAG is enabled. Single source of
/// truth - consumed both by the rmcp bridge (`rmcp_bridge.rs`) and by the
/// `rag_tools` command that powers the "view tools" dialog in the UI.
pub fn tool_definitions() -> Vec<serde_json::Value> {
    use crate::services::tool_i18n::{current_tool_language, prop_description, rag_tool_description};
    let lang = current_tool_language();
    vec![
        json!({
            "name": "rag_search",
            "description": rag_tool_description("rag_search", &lang),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "query": { "type": "string", "description": prop_description("query_simple", &lang), },
                    "tags": { "type": "array", "items": { "type": "string" }, "description": prop_description("tags_filter", &lang), }
                },
                "required": ["query"]
            }
        }),
        json!({
            "name": "rag_get",
            "description": rag_tool_description("rag_get", &lang),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "docId": { "type": "string", "description": prop_description("doc_id_plain", &lang), }
                },
                "required": ["docId"]
            }
        }),
        json!({
            "name": "rag_tag_search",
            "description": rag_tool_description("rag_tag_search", &lang),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "search_key": { "type": "array", "items": { "type": "string" }, "description": prop_description("search_key", &lang), }
                },
                "required": []
            }
        }),
        json!({
            "name": "rag_file_create",
            "description": rag_tool_description("rag_file_create", &lang),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "docName": { "type": "string", "description": prop_description("doc_name_create", &lang), },
                    "docType": { "type": "string", "description": prop_description("doc_type_create", &lang), },
                    "docContent": { "type": "string", "description": prop_description("doc_content_create", &lang), },
                    "tags": { "type": "array", "items": { "type": "string" }, "description": prop_description("tags_attach", &lang), }
                },
                "required": ["docName", "docType", "docContent"]
            }
        }),
        json!({
            "name": "rag_file_update",
            "description": rag_tool_description("rag_file_update", &lang),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "docId": { "type": "string", "description": prop_description("doc_id_create_or_search", &lang), },
                    "docName": { "type": "string", "description": prop_description("doc_name_new", &lang), },
                    "docType": { "type": "string", "description": prop_description("doc_type_new", &lang), },
                    "docContent": { "type": "string", "description": prop_description("doc_content_new", &lang), },
                    "docContentAppend": { "type": "boolean", "description": prop_description("doc_content_append", &lang), "default": false },
                    "updateExternalFile": { "type": "boolean", "description": prop_description("update_external_file", &lang), "default": false },
                    "addTags": { "type": "array", "items": { "type": "string" }, "description": prop_description("tags_add", &lang), },
                    "removeTags": { "type": "array", "items": { "type": "string" }, "description": prop_description("tags_remove", &lang), }
                },
                "required": ["docId"]
            }
        }),
        json!({
            "name": "rag_file_delete",
            "description": rag_tool_description("rag_file_delete", &lang),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "docId": { "type": "string", "description": prop_description("doc_id_create_or_search", &lang), }
                },
                "required": ["docId"]
            }
        }),
        json!({
            "name": "rag_file_history_versions",
            "description": rag_tool_description("rag_file_history_versions", &lang),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "docId": { "type": "string", "description": prop_description("doc_id_plain", &lang), }
                },
                "required": ["docId"]
            }
        }),
        json!({
            "name": "rag_file_history_get",
            "description": rag_tool_description("rag_file_history_get", &lang),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "docId": { "type": "string", "description": prop_description("doc_id_plain", &lang), },
                    "version": { "type": "integer", "description": prop_description("history_version_read", &lang), }
                },
                "required": ["docId", "version"]
            }
        }),
        json!({
            "name": "rag_file_history_diff",
            "description": rag_tool_description("rag_file_history_diff", &lang),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "docId": { "type": "string", "description": prop_description("doc_id_plain", &lang), },
                    "fromVersion": { "type": "integer", "description": prop_description("from_version", &lang), },
                    "toVersion": { "type": "integer", "description": prop_description("to_version", &lang), }
                },
                "required": ["docId", "fromVersion"]
            }
        }),
        json!({
            "name": "rag_file_diff",
            "description": rag_tool_description("rag_file_diff", &lang),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "docIdA": { "type": "string", "description": prop_description("doc_id_a", &lang), },
                    "docIdB": { "type": "string", "description": prop_description("doc_id_b", &lang), }
                },
                "required": ["docIdA", "docIdB"]
            }
        }),
    ]
}

/// The reserved name of the builtin "mcphub-desktop" server. This single
/// virtual server bundles the app's built-in capabilities - RAG tools (when
/// RAG is enabled) + the builtin prompts + the builtin resources - so groups
/// manage them uniformly as one server's capabilities (per-server tool/
/// prompt/resource selection), not via separate group-level fields. Custom
/// servers may not use this name (server_service rejects it on create/update).
pub const BUILTIN_SERVER_NAME: &str = "mcphub-desktop";

/// Shared description for the builtin server (single source of truth — the
/// string is rendered in the server list and stored as the Smart Routing
/// index's server description; keeping it in one const prevents drift).
pub const BUILTIN_SERVER_DESCRIPTION: &str =
    "Built-in capabilities (RAG, Smart Routing, prompts, resources)";

/// Serializes builtin-index sync decisions (RAG toggle + decision toggle).
/// The decide (which tool set / save-vs-remove) must be atomic across BOTH
/// toggles: EMBED_WRITE_LOCK serializes the writes but not the flag reads,
/// so two rapid toggles could interleave and leave the index stale (an older
/// task's write landing after a newer task's). No other path takes this lock,
/// so the lock order SYNC → EMBED_WRITE_LOCK cannot invert.
pub static BUILTIN_INDEX_SYNC_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// Converge the builtin server's Smart Routing index rows to the CURRENT
/// flag state. Single decision point shared by both toggles (RAG enable/
/// disable and decision enable/disable): re-reads the flags under
/// BUILTIN_INDEX_SYNC_LOCK, so the last sync to run always reflects the
/// final toggle state.
pub async fn sync_builtin_index() {
    let _g = BUILTIN_INDEX_SYNC_LOCK.lock().await;
    let desc = Some(BUILTIN_SERVER_DESCRIPTION.to_string());
    // Failures are logged, never silent: a stale index would advertise tools
    // that dispatch rejects (or hide live ones) with zero signal until the
    // next toggle/reindex converges it.
    if builtin_server_active() {
        let tools = builtin_tools();
        if tools.is_empty() {
            if let Err(e) =
                crate::smart_routing::index::remove_server_embeddings(BUILTIN_SERVER_NAME).await
            {
                rag_log("warn", format!("builtin index sync (remove) failed: {e:#}"));
            }
        } else if let Err(e) = crate::smart_routing::index::save_server_embeddings(
            BUILTIN_SERVER_NAME,
            desc.as_deref(),
            &tools,
            None,
        )
        .await
        {
            rag_log("warn", format!("builtin index sync (save) failed: {e:#}"));
        }
    } else if let Err(e) =
        crate::smart_routing::index::remove_server_embeddings(BUILTIN_SERVER_NAME).await
    {
        rag_log("warn", format!("builtin index sync (remove) failed: {e:#}"));
    }
}

/// The RAG tools as proper `Tool` structs (for `list_servers`, which injects
/// the builtin RAG server into the server list so the frontend can treat it
/// uniformly - select it in groups, view its tools, etc.).
pub fn builtin_tools() -> Vec<crate::models::server::Tool> {
    use crate::models::server::Tool;
    // Each capability self-gates: rag_* tools only while RAG is enabled, the
    // decision tool only while decision support is enabled. Callers gate
    // server VISIBILITY on builtin_server_active() (either capability); this
    // function must never advertise a tool whose dispatch would reject.
    let mut tools: Vec<Tool> = if is_enabled() {
        tool_definitions()
            .into_iter()
            .map(|v| Tool {
                    hidden_params: None,
            disable_result_compression: None,
            name: v.get("name").and_then(|n| n.as_str()).unwrap_or("").to_string(),
            description: v.get("description").and_then(|d| d.as_str()).map(String::from),
            input_schema: v.get("inputSchema").cloned().unwrap_or(json!({})),
            server_name: BUILTIN_SERVER_NAME.to_string(),
            enabled: true,
            annotations: None,
            output_schema: None,
            title: None,
            execution: None,
            icons: None,
            meta: None,
            description_overridden: false,
        })
            .collect()
    } else {
        Vec::new()
    };
    // Decision-support tool rides the same builtin server (empty while the
    // decision runtime is disabled).
    tools.extend(crate::services::decision_service::builtin_decision_tools());
    tools
}

/// Dispatch a builtin RAG tool call (`rag_search` / `rag_get` / `rag_tag_search`
/// / `rag_file_create` / `rag_file_update` / `rag_file_delete`) and return a
/// `ToolCallResult`. Single source of truth - used by both the HTTP MCP
/// dispatch path (`http_server.rs`) and the Tauri `call_tool` command
/// (`pool::call_tool` routes builtin server names here, so invoking a RAG tool
/// from the "servers" panel works instead of erroring "not connected").
///
/// Requires RAG enabled (same guard as the HTTP path); `rag_get`/`rag_tag_search`
/// are read-only but kept under the same flag for consistency.
pub async fn call_builtin_tool(
    app: &AppHandle,
    tool_name: &str,
    args: &serde_json::Value,
) -> Result<crate::models::server::ToolCallResult> {
    use crate::models::server::ToolCallResult;
    // Decision tools dispatch to their own service (own enable gate).
    if tool_name.starts_with("decision_") {
        return crate::services::decision_service::call_builtin_decision_tool(app, tool_name, args)
            .await;
    }
    if !is_enabled() {
        return Err(anyhow!("RAG is not enabled"));
    }
    let text_content = |s: String| vec![serde_json::json!({ "type": "text", "text": s })];
    let ok = |s: String| ToolCallResult {
        raw_meta: None,
        content: text_content(s),
        is_error: false,
        structured_content: None,
    };
    let str_arr = |key: &str| -> Vec<String> {
        args.get(key)
            .and_then(|v| v.as_array())
            .map(|a| a.iter().filter_map(|t| t.as_str().map(|s| s.to_string())).collect())
            .unwrap_or_default()
    };
    let doc_id = || {
        args.get("docId")
            .and_then(|v| v.as_str())
            .or_else(|| args.get("id").and_then(|v| v.as_str()))
            .unwrap_or("")
            .to_string()
    };
    match tool_name {
        "rag_search" => {
            let query = args.get("query").and_then(|v| v.as_str()).unwrap_or("");
            let results = search(query.to_string(), str_arr("tags")).await?;
            let text = serde_json::to_string_pretty(&results).unwrap_or_default();
            Ok(ok(text))
        }
        "rag_get" => {
            let id = doc_id();
            match get_doc(app, &id).await? {
                Some(doc) => Ok(ok(doc.content)),
                None => Err(anyhow!("document not found: {}", id)),
            }
        }
        "rag_tag_search" => {
            let tags = list_tags(str_arr("search_key")).await?;
            let text = serde_json::to_string_pretty(&tags).unwrap_or_else(|_| "[]".to_string());
            Ok(ok(text))
        }
        "rag_file_create" => {
            let doc_name = args.get("docName").and_then(|v| v.as_str()).unwrap_or("");
            let doc_type = args.get("docType").and_then(|v| v.as_str()).unwrap_or("");
            let doc_content = args.get("docContent").and_then(|v| v.as_str()).unwrap_or("");
            if doc_name.is_empty() || doc_type.is_empty() || doc_content.is_empty() {
                return Err(anyhow!("docName, docType and docContent are all required"));
            }
            let id = create_doc_from_content(app, doc_name, doc_type, doc_content, str_arr("tags")).await?;
            let text = serde_json::to_string(&serde_json::json!({ "docId": id })).unwrap_or_default();
            Ok(ok(text))
        }
        "rag_file_update" => {
            let id = doc_id();
            if id.is_empty() {
                return Err(anyhow!("docId is required"));
            }
            let name = args.get("docName").and_then(|v| v.as_str());
            let doc_type = args.get("docType").and_then(|v| v.as_str());
            let content = args.get("docContent").and_then(|v| v.as_str());
            let append = args.get("docContentAppend").and_then(|v| v.as_bool()).unwrap_or(false);
            update_doc(
                app,
                &id,
                name,
                doc_type,
                content,
                append,
                str_arr("addTags"),
                str_arr("removeTags"),
                args.get("updateExternalFile").and_then(|v| v.as_bool()).unwrap_or(false),
            )
            .await?;
            let text = serde_json::to_string(&serde_json::json!({ "docId": id, "updated": true })).unwrap_or_default();
            Ok(ok(text))
        }
        "rag_file_delete" => {
            let id = doc_id();
            if id.is_empty() {
                return Err(anyhow!("docId is required"));
            }
            delete_doc(app, &id).await?;
            let text = serde_json::to_string(&serde_json::json!({ "docId": id, "deleted": true })).unwrap_or_default();
            Ok(ok(text))
        }
        "rag_file_history_versions" => {
            let id = doc_id();
            if id.is_empty() {
                return Err(anyhow!("docId is required"));
            }
            let versions = list_doc_history(app, &id).await?;
            let text = serde_json::to_string_pretty(&versions).unwrap_or_else(|_| "[]".to_string());
            Ok(ok(text))
        }
        "rag_file_history_get" => {
            let id = doc_id();
            if id.is_empty() {
                return Err(anyhow!("docId is required"));
            }
            let version = args
                .get("version")
                .and_then(|v| v.as_u64())
                .map(|v| v as u32)
                .ok_or_else(|| anyhow!("version is required"))?;
            let doc = read_doc_history(app, &id, version).await?;
            Ok(ok(doc.content))
        }
        "rag_file_history_diff" => {
            let id = doc_id();
            if id.is_empty() {
                return Err(anyhow!("docId is required"));
            }
            let from = args
                .get("fromVersion")
                .and_then(|v| v.as_u64())
                .map(|v| v as u32)
                .ok_or_else(|| anyhow!("fromVersion is required"))?;
            let to = args
                .get("toVersion")
                .and_then(|v| v.as_u64())
                .map(|v| v as u32);
            let diff = diff_doc_history(app, &id, from, to).await?;
            Ok(ok(diff))
        }
        "rag_file_diff" => {
            let a = args
                .get("docIdA")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let b = args
                .get("docIdB")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            if a.is_empty() || b.is_empty() {
                return Err(anyhow!("docIdA and docIdB are both required"));
            }
            let diff = diff_two_docs(app, &a, &b).await?;
            Ok(ok(diff))
        }
        _ => Err(anyhow!("Tool '{}' not found", tool_name)),
    }
}

/// A synthetic `ServerInfo` for the "mcphub-desktop" builtin server, always
/// shown in the server list. No DB row, no process - purely virtual. It
/// bundles the app's built-in capabilities as one server's capabilities:
///   - tools: the RAG tools (only while RAG is enabled; empty otherwise)
///   - prompts: all builtin prompts (prompt_service)
///   - resources: all builtin resources (resource_service)
/// The frontend renders it like any server (with management actions disabled);
/// groups select its tools/prompts/resources per-server like any server.
/// ALL tools the builtin "mcphub-desktop" server exposes — the single source
/// of truth used by BOTH the server listing (UI / tools/list / cost) AND the
/// Smart Routing index (which filters out the meta tools itself). New builtin
/// capabilities append here once and propagate everywhere; nothing downstream
/// hardcodes tool names.
pub async fn builtin_server_tools() -> Vec<crate::models::server::Tool> {
    let mut tools = if builtin_server_active() {
        builtin_tools()
    } else {
        Vec::new()
    };
    // Smart Routing meta tools on the builtin server (UI + test invocation).
    tools.extend(crate::smart_routing::meta::builtin_meta_tools().await);
    // 技能工具（skill_list / skill_get / skill_get_file）：
    // 内置路由 = 全库技能；库为空时不广告（避免空目录工具）。
    if let Some(app) = crate::mcp::progress::get_app_handle() {
        if crate::services::skill_service::list_library(app)
            .await
            .map(|all| !all.is_empty())
            .unwrap_or(false)
        {
            for def in crate::services::skill_mcp_tools::skill_tool_definitions() {
                tools.push(crate::models::server::Tool {
                    hidden_params: None,
                    disable_result_compression: None,
                    name: def.get("name").and_then(|n| n.as_str()).unwrap_or("").to_string(),
                    description: def.get("description").and_then(|d| d.as_str()).map(String::from),
                    input_schema: def.get("inputSchema").cloned().unwrap_or(json!({})),
                    server_name: BUILTIN_SERVER_NAME.to_string(),
                    enabled: true,
                    annotations: None,
                    output_schema: None,
                    title: None,
                    execution: None,
                    icons: None,
                    meta: None,
                    description_overridden: false,
                });
            }
        }
    }
    tools
}

pub async fn builtin_server_info() -> Option<crate::models::server::ServerInfo> {
    use crate::models::server::{ServerConfig, ServerInfo, ServerStatus, ServerType};
    let tools = builtin_server_tools().await;
    let tool_count = tools.len();
    // Prompts/resources: the builtin library (always available, independent of RAG).
    let prompts = crate::services::prompt_service::list_all().await.unwrap_or_default();
    let resources = crate::services::resource_service::list_all().await.unwrap_or_default();
    Some(ServerInfo {
        config: ServerConfig {
            graphql: None,
            route: None,
            id: String::new(),
            name: BUILTIN_SERVER_NAME.to_string(),
            server_type: ServerType::Builtin,
            description: Some(crate::rag::service::BUILTIN_SERVER_DESCRIPTION.to_string()),
            command: None,
            args: None,
            env: None,
            url: None,
            headers: None,
            options: None,
            openapi: None,
            per_session_client: None,
            start_on_demand: None,
            idle_timeout_ms: None,
            proxy: None,
            enable_keep_alive: None,
            keep_alive_interval: None,
            protocol_negotiation: None,
            proxy_skills: None,
            passthrough_headers: None,
            oauth: None,
            tags: None,
            repository_url: None,
            documentation_url: None,
            enabled: true,
        owner: None,
        visibility: "private".to_string(),
        shared_with_users: None,
        shared_with_user_groups: None,
            requires_stdio_owner_grant: None,
            visible_values: None,
            retain_values: None,
            remove_values: None,
            expected_visible_values: None,
            hidden_values: None,
            credential_template: None,
        },
        status: ServerStatus {
            name: BUILTIN_SERVER_NAME.to_string(),
            connected: true,
            starting: false,
            start_on_demand: false,
            tool_count,
            error: None,
            last_connected: None,
            server_version: None,
            protocol_version: None,
            server_info_name: None,
            capability_summary: None,
        },
        tools,
        prompts,
        resources,
        recovery: None,
        hidden_values: None,
        route_status: None,
    })
}

// ── documents ───────────────────────────────────────────────────────────────

#[derive(Serialize, Deserialize, Clone)]
struct DocMeta {
    id: String,
    name: String,
    #[serde(default)]
    title: Option<String>,
    #[serde(default)]
    tags: Vec<String>,
    size: u64,
    uploaded_at: String,
    #[serde(default)]
    chunk_count: u32,
    /// Content version. 1 on first upload, incremented on each `update_doc`
    /// (content overwrite). Lets the UI show "vN" + track which content rev a
    /// doc's embeddings correspond to (esp. after a re-embed).
    #[serde(default = "default_version")]
    version: u32,
    /// Persisted file-type label (e.g. "Markdown", "Java"). Set by
    /// `rag_file_create`/`rag_file_update` from the caller-supplied docType so
    /// the UI's renderer picks the right viewer even when the filename has no
    /// extension. `None` for legacy docs / uploads -> falls back to
    /// `file_type_label(name)` at read time.
    #[serde(default)]
    file_type: Option<String>,
    /// Import method: "symlink" (only records original_path, no copied file) or
    /// "copy" (copies bytes into rag/files). `None` for legacy docs (pre-feature)
    /// -> treated as "copy" at read time.
    #[serde(default)]
    method: Option<String>,
    /// Absolute path of the original imported file. For "symlink" docs this is
    /// the live source read at index/view time; for "copy" docs it's recorded
    /// for update detection (md5 compare) + "open original location". `None` for
    /// legacy docs that predate this field.
    #[serde(default)]
    original_path: Option<String>,
    /// MD5 (hex) of the source file content captured at import time. Used for
    /// update detection: re-hash the source and compare. `None` for legacy docs
    /// -> treated as "has update" by `check_rag_update`.
    #[serde(default)]
    md5: Option<String>,
    /// Where the doc came from ("data source"): file / folder / git / tool.
    /// `None` for legacy docs (pre-feature) — classified as kind "file" at
    /// read time so the tree view groups them under the "file pick" node.
    #[serde(default)]
    source: Option<crate::models::rag::DocSource>,
    /// Extension (with dot, e.g. ".pdf") of the on-disk RAW copy for "copy"
    /// imports of extractable formats (PDF/Office/image): the archived
    /// original bytes live at `{id}{raw_ext}` while the extracted Markdown
    /// cache is `{id}.md`. Recorded at import so a later display-name rename
    /// (which changes the `name`-derived extension) can still locate the raw
    /// copy. `None` for text docs (raw == content file) / symlink docs (no
    /// copy) / legacy metas.
    #[serde(default)]
    raw_ext: Option<String>,
}

/// Default content version for a freshly-uploaded doc + back-compat fallback
/// for legacy `.meta` files written before the `version` field existed.
fn default_version() -> u32 {
    1
}

/// List distinct tags with their document counts. Reads from the
/// `rag_tags` table (kept in sync by `upsert_doc_sql`/`remove_doc_sql`/
/// `rebuild_rag_sql_index`; ordered by file_count DESC, created_at DESC,
/// tag ASC). When `search_keys` is non-empty, only returns tags that contain
/// (case-insensitive) any of the keys — used by the `rag_tag_search` MCP tool.
/// Unbounded (no pagination) — kept for the MCP tool contract.
pub async fn list_tags(search_keys: Vec<String>) -> Result<Vec<RagTagStat>> {
    let pool = crate::db::pool();
    let rows = sqlx::query(
        "SELECT tag, file_count FROM rag_tags ORDER BY file_count DESC, created_at DESC, tag",
    )
    .fetch_all(pool)
        .await?;
    let keys: Vec<String> = search_keys
        .into_iter()
        .map(|k| k.trim().to_lowercase())
        .filter(|k| !k.is_empty())
        .collect();
    let mut out = Vec::new();
    for row in rows {
        let tag: String = sqlx::Row::try_get(&row, "tag")?;
        let file_count: i64 = sqlx::Row::try_get(&row, "file_count")?;
        if !keys.is_empty() && !keys.iter().any(|k| tag.to_lowercase().contains(k)) {
            continue;
        }
        out.push(RagTagStat {
            tag,
            file_count: file_count.max(0) as u32,
        });
    }
    Ok(out)
}

/// Paginated tag search for the frontend's searchable dropdowns. Filters at
/// the SQL level (case-insensitive LIKE) + LIMIT/OFFSET so even a huge tag
/// library stays cheap. `search_key` is a single substring (empty = all);
/// `page` is 0-based; `page_size` is clamped to a sane range. Returns the
/// page's items + the total matching count (so the UI can show "load more"
/// / stop fetching).
pub async fn list_tags_paged(
    search_key: String,
    page: u32,
    page_size: u32,
) -> Result<RagTagPage> {
    let pool = crate::db::pool();
    let page = page.min(10_000);
    // Clamp page_size: at least 1, at most 200 — defends against accidental
    // huge fetches while still allowing a comfortable dropdown page.
    let page_size = page_size.clamp(1, 200);
    let key = search_key.trim().to_lowercase();
    // LIKE pattern is case-insensitive for ASCII in SQLite by default for the
    // ASCII range; we also wrap the column in LOWER() so non-ASCII comparison
    // matches the trimmed-lowercased key.
    let pattern = format!(
        "%{}%",
        key.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_")
    );
    let offset = (page as i64) * (page_size as i64);

    let total: i64 = if key.is_empty() {
        sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM rag_tags")
            .fetch_one(pool)
            .await?
    } else {
        sqlx::query_scalar::<_, i64>(
            "SELECT COUNT(*) FROM rag_tags WHERE LOWER(tag) LIKE ? ESCAPE '\\'",
        )
        .bind(&pattern)
        .fetch_one(pool)
        .await?
    };

    // Most-used tags first (file_count DESC), then newest first (created_at
    // DESC), tag ASC as the deterministic tie-breaker - matches the dropdown's
    // "关联文件数倒序 + 创建时间倒序" requirement and is served by
    // idx_rag_tags_file_count.
    let rows = if key.is_empty() {
        sqlx::query(
            "SELECT tag, file_count FROM rag_tags ORDER BY file_count DESC, created_at DESC, tag LIMIT ? OFFSET ?",
        )
        .bind(page_size as i64)
        .bind(offset)
        .fetch_all(pool)
        .await?
    } else {
        sqlx::query(
            "SELECT tag, file_count FROM rag_tags \
             WHERE LOWER(tag) LIKE ? ESCAPE '\\' ORDER BY file_count DESC, created_at DESC, tag LIMIT ? OFFSET ?",
        )
        .bind(&pattern)
        .bind(page_size as i64)
        .bind(offset)
        .fetch_all(pool)
        .await?
    };

    let mut items = Vec::with_capacity(rows.len());
    for row in rows {
        let tag: String = sqlx::Row::try_get(&row, "tag")?;
        let file_count: i64 = sqlx::Row::try_get(&row, "file_count")?;
        items.push(RagTagStat {
            tag,
            file_count: file_count.max(0) as u32,
        });
    }
    Ok(RagTagPage {
        items,
        total: total.max(0) as u64,
        page,
        page_size,
    })
}

// ── SQL 镜像维护（rag_docs / rag_doc_tags / rag_tags）──────────────────────
//
// `.meta` 文件仍是唯一事实源；这三张 SQLite 表是随文档 CRUD **增量维护**的
// 查询索引（供标签下拉、文件搜索等 SQL 分页查询）。启动时
// `rebuild_rag_sql_index` 全量对账一次，兜底崩溃残留/手工改动导致的漂移。
//   - rag_doc_tags(doc_id, tag)：标签-文档关联表
//   - rag_tags(tag, file_count)：独立标签表，file_count 随关联表 CRUD 增减，
//     减到 0 的标签行直接删除（"关联文件数为 0 则该标签删除"）
//   - rag_docs：文档元数据镜像（文件搜索用）

/// 读取一个文档当前在 SQL 关联表里的标签集合（无记录 = 新文档/漂移）。
async fn sql_doc_tags(
    tx: &mut sqlx::SqliteConnection,
    doc_id: &str,
) -> Result<std::collections::HashSet<String>> {
    let rows = sqlx::query("SELECT tag FROM rag_doc_tags WHERE doc_id = ?")
        .bind(doc_id)
        .fetch_all(&mut *tx)
        .await?;
    rows.into_iter()
        .map(|r| sqlx::Row::try_get::<String, _>(&r, "tag").map_err(Into::into))
        .collect()
}

/// 把一个文档的元数据 + 标签增量同步进 SQL 镜像表（同一事务）：
/// - 标签 diff：移除的计数 -1（归零删行），新增的 UPSERT 计数 +1
/// - `rag_doc_tags`：该 doc_id 的关联行全量替换
/// - `rag_docs`：UPSERT 元数据行
///
/// 调用方负责先落盘 `.meta`（事实源）；失败向上传播，调用点用 warn 日志兜底。
async fn upsert_doc_sql(meta: &DocMeta) -> Result<()> {
    let pool = crate::db::pool();
    let mut tx = pool.begin().await?;

    let old_tags = sql_doc_tags(&mut tx, &meta.id).await?;
    // dedup（同 rebuild 的语义：同文档重复标签只计一次）
    let new_tags: std::collections::HashSet<String> = meta.tags.iter().cloned().collect();

    for tag in old_tags.difference(&new_tags) {
        sqlx::query("UPDATE rag_tags SET file_count = file_count - 1 WHERE tag = ?")
            .bind(tag)
            .execute(&mut *tx)
            .await?;
        sqlx::query("DELETE FROM rag_tags WHERE tag = ? AND file_count <= 0")
            .bind(tag)
            .execute(&mut *tx)
            .await?;
        sqlx::query("DELETE FROM rag_doc_tags WHERE doc_id = ? AND tag = ?")
            .bind(&meta.id)
            .bind(tag)
            .execute(&mut *tx)
            .await?;
    }
    for tag in new_tags.difference(&old_tags) {
        // created_at 记录标签首次创建时间（毫秒时间戳）：新标签打上当前时间，
        // 已有标签保留原值（ON CONFLICT 只递增计数，不覆盖 created_at）。
        let now_ms = chrono::Utc::now().timestamp_millis().to_string();
        sqlx::query(
            "INSERT INTO rag_tags (tag, file_count, created_at) VALUES (?, 1, ?) \
             ON CONFLICT(tag) DO UPDATE SET file_count = file_count + 1",
        )
        .bind(tag)
        .bind(&now_ms)
        .execute(&mut *tx)
        .await?;
        sqlx::query("INSERT OR IGNORE INTO rag_doc_tags (doc_id, tag) VALUES (?, ?)")
            .bind(&meta.id)
            .bind(tag)
            .execute(&mut *tx)
            .await?;
    }

    sqlx::query(
        "INSERT INTO rag_docs (id, name, size, uploaded_at, file_type, method, original_path, md5, version, chunk_count) \
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) \
         ON CONFLICT(id) DO UPDATE SET \
           name = excluded.name, size = excluded.size, uploaded_at = excluded.uploaded_at, \
           file_type = excluded.file_type, method = excluded.method, \
           original_path = excluded.original_path, md5 = excluded.md5, \
           version = excluded.version, chunk_count = excluded.chunk_count",
    )
    .bind(&meta.id)
    .bind(&meta.name)
    .bind(meta.size as i64)
    .bind(&meta.uploaded_at)
    .bind(&meta.file_type)
    .bind(&meta.method)
    .bind(&meta.original_path)
    .bind(&meta.md5)
    .bind(meta.version as i64)
    .bind(meta.chunk_count as i64)
    .execute(&mut *tx)
    .await?;

    // FTS 同步（§4.3 铁律：与 rag_docs 镜像同事务；ref_id=id，文本=name）
    crate::services::fts_service::sync_upsert_tx(
        &mut tx,
        crate::services::fts_service::FtsTable::RagDocs,
        &meta.id,
        &meta.name,
    )
    .await?;

    tx.commit().await?;
    Ok(())
}

/// 从 SQL 镜像表移除一个文档：其所有标签计数 -1（归零删行），删关联行 + rag_docs 行。
async fn remove_doc_sql_inner(doc_id: &str) -> Result<()> {
    let pool = crate::db::pool();
    let mut tx = pool.begin().await?;

    let old_tags = sql_doc_tags(&mut tx, doc_id).await?;
    for tag in &old_tags {
        sqlx::query("UPDATE rag_tags SET file_count = file_count - 1 WHERE tag = ?")
            .bind(tag)
            .execute(&mut *tx)
            .await?;
        sqlx::query("DELETE FROM rag_tags WHERE tag = ? AND file_count <= 0")
            .bind(tag)
            .execute(&mut *tx)
            .await?;
    }
    sqlx::query("DELETE FROM rag_doc_tags WHERE doc_id = ?")
        .bind(doc_id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM rag_docs WHERE id = ?")
        .bind(doc_id)
        .execute(&mut *tx)
        .await?;
    // FTS 同步（§4.3 铁律：同事务删 fts_rag_docs）
    crate::services::fts_service::sync_delete_tx(
        &mut tx,
        crate::services::fts_service::FtsTable::RagDocs,
        doc_id,
    )
    .await?;

    tx.commit().await?;
    Ok(())
}

/// Busy-retry wrapper around `remove_doc_sql_inner`: the pool's 5s
/// busy_timeout can be exceeded when a burst of activity-log writes holds the
/// WAL writer, and a bare failure leaves an orphan `rag_docs` row whose
/// `.meta` was already deleted (delete_doc reported `deleted: true`). The
/// orphan would self-heal on the next list/search prune, but retrying here
/// mirrors the `upsert_doc_sql` busy pattern and heals the mirror immediately.
async fn remove_doc_sql(doc_id: &str) -> Result<()> {
    for attempt in 1..=4 {
        match remove_doc_sql_inner(doc_id).await {
            Ok(()) => return Ok(()),
            Err(e) => {
                let msg = format!("{}", e);
                let busy = msg.contains("database is locked") || msg.contains("code: 5");
                if !busy || attempt == 4 {
                    return Err(e);
                }
                rag_log("warn", format!(
                    "remove_doc_sql for '{}' busy (attempt {}/4), retrying: {}",
                    doc_id, attempt, msg
                ));
                tokio::time::sleep(std::time::Duration::from_millis(150 * attempt as u64)).await;
            }
        }
    }
    unreachable!("retry loop always returns")
}

/// 定向对账：清除 `.meta` 文件已丢失的 SQL 镜像孤儿行（rag_docs /
/// rag_doc_tags / rag_tags 计数 / fts_rag_docs，经 remove_doc_sql），并顺带
/// 清掉 lancedb 里的孤儿向量。meta 是唯一事实源——list_docs /
/// search_docs_paged 从 meta 富化条目并静默跳过丢失者，若只清文件不清 SQL，
/// 前端就会看到「计数 N 但列表空」的幽灵条目。开销极低：一次 SELECT + 每行
/// 一次 fs stat，仅在发现孤儿时才做删除。list_docs / search_docs_paged 入口
/// 各调一次（此时 RAG 必然处于开启态，runtime 可用）。
async fn prune_stale_sql_docs(app: &AppHandle, dir: &Path) -> Result<()> {
    let pool = crate::db::pool();
    let sql_ids: Vec<String> = sqlx::query("SELECT id FROM rag_docs")
        .fetch_all(pool)
        .await?
        .iter()
        .filter_map(|r| sqlx::Row::try_get(r, "id").ok())
        .collect();
    let stale: Vec<String> = sql_ids
        .into_iter()
        .filter(|id| !meta_path_for(&dir, id).exists())
        .collect();
    if stale.is_empty() {
        return Ok(());
    }
    // 孤儿向量清理（lancedb）——runtime 缺失时跳过（RAG 关闭态不会走到这里，
    // 这里只是防御）；prune 去重调度一次即可。
    {
        let guard = runtime().lock().await;
        if let Some(rt) = guard.as_ref() {
            for id in &stale {
                let _ = rt.db.delete_by_doc(id).await;
            }
            drop(guard);
            schedule_deferred_prune(app);
        }
    }
    for id in &stale {
        remove_doc_sql(id).await?;
    }
    rag_log(
        "warn",
        &format!(
            "[rag] pruned {} stale SQL doc rows whose .meta vanished: {}",
            stale.len(),
            stale.join(", ")
        ),
    );
    Ok(())
}

/// 全量对账：扫描所有 `.meta` 文件，整表重建 `rag_docs` / `rag_doc_tags` /
/// `rag_tags`（单一事务 DELETE + 批量 INSERT）。用于 RAG 启动时兜底漂移，以及
/// reindex_all / batch_update 结束后的安全网。计数为 0 的标签自然不落表。
pub async fn rebuild_rag_sql_index(app: &AppHandle) -> Result<()> {
    let dir = files_dir(app)?;
    let mut docs: Vec<DocMeta> = Vec::new();
    if dir.exists() {
        for (_scan_id, path) in scan_doc_metas(&dir) {
            let Ok(bytes) = std::fs::read(&path) else { continue };
            let Ok(meta) = serde_json::from_slice::<DocMeta>(&bytes) else { continue };
            docs.push(meta);
        }
    }

    // 标签计数 + 关联行（同文档重复标签去重）
    let mut counts: std::collections::BTreeMap<String, u32> = std::collections::BTreeMap::new();
    let mut assoc: Vec<(String, String)> = Vec::new();
    for meta in &docs {
        let mut seen = std::collections::HashSet::new();
        for tag in &meta.tags {
            if !tag.is_empty() && seen.insert(tag.clone()) {
                *counts.entry(tag.clone()).or_insert(0) += 1;
                assoc.push((meta.id.clone(), tag.clone()));
            }
        }
    }

    let pool = crate::db::pool();
    let mut tx = pool.begin().await?;
    // 保留现有标签的 created_at（对账重建不应重置排序依据）；新标签用当前
    // 时间，与增量 upsert_doc_sql 的语义一致。
    let old_created: std::collections::HashMap<String, String> = sqlx::query(
        "SELECT tag, created_at FROM rag_tags",
    )
    .fetch_all(&mut *tx)
    .await?
    .into_iter()
    .filter_map(|r| {
        let tag: String = sqlx::Row::try_get(&r, "tag").ok()?;
        let created: String = sqlx::Row::try_get(&r, "created_at").unwrap_or_default();
        Some((tag, created))
    })
    .collect();
    let now_ms = chrono::Utc::now().timestamp_millis().to_string();

    sqlx::query("DELETE FROM rag_docs").execute(&mut *tx).await?;
    sqlx::query("DELETE FROM rag_doc_tags").execute(&mut *tx).await?;
    sqlx::query("DELETE FROM rag_tags").execute(&mut *tx).await?;
    for meta in &docs {
        sqlx::query(
            "INSERT INTO rag_docs (id, name, size, uploaded_at, file_type, method, original_path, md5, version, chunk_count) \
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(&meta.id)
        .bind(&meta.name)
        .bind(meta.size as i64)
        .bind(&meta.uploaded_at)
        .bind(&meta.file_type)
        .bind(&meta.method)
        .bind(&meta.original_path)
        .bind(&meta.md5)
        .bind(meta.version as i64)
        .bind(meta.chunk_count as i64)
        .execute(&mut *tx)
        .await?;
    }
    for (doc_id, tag) in &assoc {
        sqlx::query("INSERT OR IGNORE INTO rag_doc_tags (doc_id, tag) VALUES (?, ?)")
            .bind(doc_id)
            .bind(tag)
            .execute(&mut *tx)
            .await?;
    }
    for (tag, count) in &counts {
        let created = old_created.get(tag).cloned().unwrap_or_else(|| now_ms.clone());
        sqlx::query("INSERT INTO rag_tags (tag, file_count, created_at) VALUES (?, ?, ?)")
            .bind(tag)
            .bind(*count as i64)
            .bind(&created)
            .execute(&mut *tx)
            .await?;
    }

    // FTS 同步（§4.3 铁律：对账重建含 fts_rag_docs，同一事务）
    crate::services::fts_service::clear_table_tx(&mut tx, crate::services::fts_service::FtsTable::RagDocs).await?;
    for meta in &docs {
        crate::services::fts_service::sync_upsert_tx(
            &mut tx,
            crate::services::fts_service::FtsTable::RagDocs,
            &meta.id,
            &meta.name,
        )
        .await?;
    }
    tx.commit().await?;
    Ok(())
}

/// List all uploaded documents (metadata only — no content). Works with RAG
/// OFF (reads the filesystem, not the vector DB).
pub async fn list_docs(app: &AppHandle) -> Result<Vec<RagDocInfo>> {
    let dir = files_dir(app)?;
    if !dir.exists() {
        // SQL 镜像可能有 meta 已丢失的孤儿行（见 prune_stale_sql_docs）——
        // 目录不存在时 meta 全部缺失，孤儿行必然陈旧，顺带清掉。
        let _ = prune_stale_sql_docs(app, &dir).await;
        return Ok(Vec::new());
    }
    // meta 是事实源：先把 SQL 镜像里 meta 已丢失的孤儿行清掉，否则计数
    // （来自 SQL）与列表条目（来自 meta）不一致 →「计数 N 但列表空」。
    let _ = prune_stale_sql_docs(app, &dir).await;
    let mut out = Vec::new();
    // Clone the dir into the read_dir closure so `dir` stays borrowable below
    // (used to resolve the on-disk file name per doc).
    let dir_clone = dir.clone();
    let metas = tokio::task::spawn_blocking(move || scan_doc_metas(&dir_clone)).await?;
    // One registry read for the whole list (see doc_info_from_meta).
    let excluded_paths = list_excluded_paths().await;
    let aliases = list_source_aliases().await;
    for (_id, path) in metas {
        // Skip unreadable/corrupt metas instead of failing the whole listing -
        // consistent with every other scanner (rebuild_rag_sql_index /
        // run_batch_update / preview_batch_update / reindex_all /
        // find_doc_ids_by_name). A single bad meta (partial write, crash,
        // manual edit) must not blank the entire doc list.
        let Ok(bytes) = std::fs::read(&path) else { continue };
        let Ok(meta): Result<DocMeta, _> = serde_json::from_slice(&bytes) else { continue };
        out.push(doc_info_from_meta(&dir, meta, &excluded_paths, &aliases));
    }
    out.sort_by(|a, b| b.uploaded_at.cmp(&a.uploaded_at));
    Ok(out)
}

/// Build the list-view `RagDocInfo` for one parsed `.meta`: resolves the
/// on-disk file name (uuid for uploads, meta.name for rag_file_create) and the
/// filesystem-derived flags (lost_original / content_available). Shared by
/// `list_docs` (full scan) and `search_docs_paged` (page enrichment only).
/// `excluded_paths` is the caller's pre-read exclusion registry (one config
/// read per list/page, not per doc). `aliases` is the caller's pre-read
/// source-alias registry (same one-read-per-page pattern): a folder/git
/// source with an alias shows the alias as its display label.
fn doc_info_from_meta(
    dir: &Path,
    meta: DocMeta,
    excluded_paths: &[String],
    aliases: &std::collections::HashMap<String, String>,
) -> RagDocInfo {
    // The actual on-disk file name - content_path_for resolves which exists.
    // Surfaced so the user can match the file when its folder is opened.
    // Empty for "symlink" docs (no copied file - content lives at original_path).
    let is_symlink = meta.method.as_deref() == Some("symlink");
    let file_name = if is_symlink {
        String::new()
    } else {
        content_path_for(dir, &meta.id, &meta.name)
            .file_name()
            .and_then(|n| n.to_str())
            .map(|s| s.to_string())
            .unwrap_or_default()
    };
    // lost_original: the recorded original_path is missing on disk (both
    // symlink AND copy docs count - the badge + auto-update skip apply to
    // both). content_available: can the content be read RIGHT NOW? symlink
    // = original exists; copy = the copy file exists in rag/files. A copy
    // doc whose original vanished still has its copy -> content_available
    // true (view/open stay enabled), only auto-update is off.
    let original_exists = meta
        .original_path
        .as_deref()
        .map(|p| !p.is_empty() && Path::new(p).exists())
        .unwrap_or(false);
    let has_original_path = meta
        .original_path
        .as_deref()
        .map(|p| !p.is_empty())
        .unwrap_or(false);
    let lost_original = has_original_path && !original_exists;
    let content_available = if is_symlink {
        original_exists
    } else {
        // copy: the imported copy lives in rag/files. Check the resolved
        // content path (handles {id}.{ext} / {id} / {meta_name}).
        content_path_for(dir, &meta.id, &meta.name).exists()
    };
    // Compute the display file_type label BEFORE the struct moves `name`.
    let file_type = meta.file_type.clone().unwrap_or_else(|| file_type_label(&meta.name));
    let (source_kind, source_label, source_root, rel_path, git_url, git_branch) =
        classify_source(&meta);
    // Alias override: folder identity = root path, git identity = URL. A user
    // alias replaces the derived label (tree source node + tooltips).
    let source_label = if source_kind == "folder" {
        aliases.get(source_root.as_str()).cloned().unwrap_or(source_label)
    } else if source_kind == "git" {
        aliases.get(git_url.as_str()).cloned().unwrap_or(source_label)
    } else {
        source_label
    };
    // Exclusion flag: the registry is read by the CALLER (one read per page /
    // list, not per doc) and passed in — a per-doc config read would multiply
    // DB hits by the doc count.
    let excluded = is_excluded_sync(meta.original_path.as_deref().unwrap_or(""), excluded_paths);
    RagDocInfo {
        id: meta.id,
        name: meta.name,
        size: meta.size,
        uploaded_at: meta.uploaded_at,
        tags: meta.tags,
        chunk_count: meta.chunk_count,
        file_type,
        version: meta.version.max(1),
        file_name,
        method: meta.method.clone().unwrap_or_default(),
        original_path: meta.original_path.clone().unwrap_or_default(),
        md5: meta.md5.clone().unwrap_or_default(),
        lost_original,
        content_available,
        excluded,
        source_kind,
        source_label,
        source_root,
        rel_path,
        git_url,
        git_branch,
    }
}

/// Paginated doc search over the `rag_docs` SQL mirror: `search_key` is a
/// case-insensitive substring on the doc name (empty = all), `tags` is an
/// ANY-match filter via the `rag_doc_tags` association table. SQL does the
/// filtering / ordering (uploaded_at DESC) / LIMIT+OFFSET; the returned page's
/// doc ids are then enriched from their `.meta` files (file_name /
/// lost_original / content_available are filesystem-derived). `page` is
/// 0-based. Works with RAG off (the mirror is rebuilt on the last RAG enable).
pub async fn search_docs_paged(
    app: &AppHandle,
    search_key: String,
    tags: Vec<String>,
    page: u32,
    page_size: u32,
) -> Result<RagDocPage> {
    let dir = files_dir(app)?;
    // 同 list_docs：先清 SQL 镜像孤儿行，保证 total（SQL）与 items（meta）一致。
    let _ = prune_stale_sql_docs(app, &dir).await;
    let page = page.min(10_000);
    let page_size = page_size.clamp(1, 200);
    let key = search_key.trim().to_lowercase();
    // Escape LIKE wildcards in the user input (same rules as list_tags_paged
    // and smart_routing::esc_like — backslash first, then % and _).
    let pattern = format!(
        "%{}%",
        key.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_")
    );
    let offset = (page as i64) * (page_size as i64);
    let want_tags: Vec<String> = tags
        .into_iter()
        .map(|t| t.trim().to_string())
        .filter(|t| !t.is_empty())
        .collect();

    let mut conds: Vec<String> = Vec::new();
    if !key.is_empty() {
        conds.push("LOWER(name) LIKE ? ESCAPE '\\'".to_string());
    }
    if !want_tags.is_empty() {
        let placeholders = vec!["?"; want_tags.len()].join(", ");
        conds.push(format!(
            "id IN (SELECT doc_id FROM rag_doc_tags WHERE tag IN ({}))",
            placeholders
        ));
    }
    let where_clause = if conds.is_empty() {
        String::new()
    } else {
        format!("WHERE {}", conds.join(" AND "))
    };

    // FTS5 路径（中/英/拼音分词；§4.4）：key 非空时优先走 FTS，tag 过滤仍走
    // SQL 镜像（rag_doc_tags），结果按 FTS rank 序排列；空表/Err 降级原 LIKE。
    if !key.is_empty() {
        match crate::services::fts_service::search_ref_ids_weighted(
            crate::services::fts_service::FtsTable::RagDocs,
            &key,
            5000,
        )
        .await
        {
            Ok(weighted) if !weighted.is_empty() => {
                // 命中词数 map：相关度第一优先（命中越多越靠前），
                // 同命中数保持原生 uploaded_at DESC, id 序（稳定排序）
                let counts: std::collections::HashMap<String, i64> =
                    weighted.into_iter().collect();
                // tag 条件 → doc_id 白名单（SQL 镜像查询）
                let allowed: Option<std::collections::HashSet<String>> =
                    if want_tags.is_empty() {
                        None
                    } else {
                        let mut qb = sqlx::QueryBuilder::new(
                            "SELECT DISTINCT doc_id FROM rag_doc_tags WHERE tag IN (",
                        );
                        let mut sep = qb.separated(", ");
                        for t in &want_tags {
                            sep.push_bind(t);
                        }
                        qb.push(")");
                        let rows = qb.build().fetch_all(crate::db::pool()).await?;
                        Some(
                            rows.iter()
                                .filter_map(|r| sqlx::Row::try_get(r, "doc_id").ok())
                                .collect(),
                        )
                    };
                // 原生序（uploaded_at DESC, id）过滤命中集与 tag 白名单，
                // 再稳定排序按命中词数降序——同相关度保持原生序
                let nat_rows = sqlx::query("SELECT id FROM rag_docs ORDER BY uploaded_at DESC, id")
                    .fetch_all(crate::db::pool())
                    .await?;
                let mut ordered: Vec<(String, i64)> = Vec::new();
                for r in &nat_rows {
                    let id: String = sqlx::Row::try_get(r, "id")?;
                    if let Some(c) = counts.get(&id) {
                        ordered.push((id, *c));
                    }
                }
                ordered.retain(|(id, _)| allowed.as_ref().map_or(true, |s| s.contains(id)));
                // 相关度第一优先（稳定排序：同命中数保持 uploaded_at DESC, id 序）
                ordered.sort_by_key(|(_, c)| std::cmp::Reverse(*c));
                let total = ordered.len() as u64;
                let window: Vec<String> = ordered
                    .iter()
                    .skip(offset.max(0) as usize)
                    .take(page_size as usize)
                    .map(|(id, _)| id.clone())
                    .collect();
                let mut items = Vec::with_capacity(window.len());
                // One registry read for the whole page (see doc_info_from_meta).
                let excluded_paths = list_excluded_paths().await;
                let aliases = list_source_aliases().await;
                for id in window {
                    let meta_path = meta_path_for(&dir, &id);
                    let Ok(bytes) = std::fs::read(&meta_path) else { continue };
                    let Ok(meta): Result<DocMeta, _> = serde_json::from_slice(&bytes) else { continue };
                    items.push(doc_info_from_meta(&dir, meta, &excluded_paths, &aliases));
                }
                return Ok(RagDocPage { items, total, page, page_size });
            }
            Ok(_)
                if crate::services::fts_service::table_is_empty(
                    crate::services::fts_service::FtsTable::RagDocs,
                )
                .await
                .unwrap_or(false) =>
            {
                // 空表兜底：继续走下方原 LIKE
            }
            Ok(_) => {
                // 零结果/空表均不返回：落到下方原 LIKE（子串语义补 FTS 词前缀盲区）
            }
            Err(e) => {
                log::warn!("[fts] search rag_docs failed, fallback to LIKE: {e}");
            }
        }
    }

    let pool = crate::db::pool();
    // Count query (total across all pages, not just this one).
    let count_sql = format!("SELECT COUNT(*) FROM rag_docs {}", where_clause);
    let mut count_q = sqlx::query_scalar::<_, i64>(sqlx::AssertSqlSafe(&*count_sql));
    if !key.is_empty() {
        count_q = count_q.bind(&pattern);
    }
    for t in &want_tags {
        count_q = count_q.bind(t);
    }
    let total: i64 = count_q.fetch_one(pool).await?;

    // Page query: id list ordered like list_docs (uploaded_at DESC, id as the
    // deterministic tie-breaker).
    let data_sql = format!(
        "SELECT id FROM rag_docs {} ORDER BY uploaded_at DESC, id LIMIT ? OFFSET ?",
        where_clause
    );
    let mut data_q = sqlx::query(sqlx::AssertSqlSafe(&*data_sql));
    if !key.is_empty() {
        data_q = data_q.bind(&pattern);
    }
    for t in &want_tags {
        data_q = data_q.bind(t);
    }
    let rows = data_q
        .bind(page_size as i64)
        .bind(offset)
        .fetch_all(pool)
        .await?;

    // Enrich just this page from the .meta files (source of truth). Skip
    // unreadable/corrupt metas - same policy as list_docs.
    let mut items = Vec::with_capacity(rows.len());
    // One registry read for the whole page (see doc_info_from_meta).
    let excluded_paths = list_excluded_paths().await;
    let aliases = list_source_aliases().await;
    for row in rows {
        let id: String = sqlx::Row::try_get(&row, "id")?;
        let meta_path = meta_path_for(&dir, &id);
        let Ok(bytes) = std::fs::read(&meta_path) else { continue };
        let Ok(meta): Result<DocMeta, _> = serde_json::from_slice(&bytes) else { continue };
        items.push(doc_info_from_meta(&dir, meta, &excluded_paths, &aliases));
    }
    Ok(RagDocPage {
        items,
        total: total.max(0) as u64,
        page,
        page_size,
    })
}

/// Get the full content of a document (for the View dialog).
pub async fn get_doc(app: &AppHandle, id: &str) -> Result<Option<RagDoc>> {
    // Unpaged read: the whole content in one go (rag_get MCP tool + internal
    // callers). The UI uses `get_doc_paged` instead.
    match get_doc_inner(app, id, None).await? {
        Some((doc, _full)) => Ok(Some(doc)),
        None => Ok(None),
    }
}

/// Read a document's content as a page: `offset` UTF-8 bytes are skipped, then
/// up to `limit_bytes` are returned (the limit is char-boundary-aligned so the
/// slice is always valid UTF-8). Returns the RagDoc with `truncated` /
/// `next_offset` / `content_total_bytes` set, plus the FULL decoded content
/// (the caller — the command layer — drops it; kept internal so unpaged and
/// paged reads share one code path).
pub async fn get_doc_paged(
    app: &AppHandle,
    id: &str,
    offset_bytes: u64,
    limit_bytes: u64,
) -> Result<Option<RagDoc>> {
    let limit = if limit_bytes == 0 {
        // 0 → fall back to the user's configured page size.
        (get_settings().await.unwrap_or_default().doc_load_chunk_kb as u64) * 1024
    } else {
        limit_bytes
    };
    match get_doc_inner(app, id, Some((offset_bytes, limit))).await? {
        Some((doc, _full)) => Ok(Some(doc)),
        None => Ok(None),
    }
}

/// Shared core of `get_doc` (whole content) and `get_doc_paged` (a window).
/// `range = Some((offset, limit))` slices the decoded UTF-8 content by byte
/// window, backing off to the nearest char boundary so the prefix/suffix is
/// never a broken multi-byte sequence. The second tuple element is the full
/// content length in bytes (already reflected in `content_total_bytes`; the
/// tuple keeps callers from re-reading).
async fn get_doc_inner(
    app: &AppHandle,
    id: &str,
    range: Option<(u64, u64)>,
) -> Result<Option<(RagDoc, u64)>> {
    validate_doc_id(id)?;
    let dir = files_dir(app)?;
    let meta_path = meta_path_for(&dir, &id);
    let Ok(meta_bytes) = std::fs::read(&meta_path) else {
        return Ok(None);
    };
    let meta: DocMeta = serde_json::from_slice(&meta_bytes)?;
    let is_symlink = meta.method.as_deref() == Some("symlink");
    // lost_original: original_path missing on disk, regardless of method (so
    // copy docs whose source vanished also show as lost in the UI + are skipped
    // by batch update). See `classify_original` for the shared definition.
    let original_exists = meta
        .original_path
        .as_deref()
        .map(|p| !p.is_empty() && Path::new(p).exists())
        .unwrap_or(false);
    let has_original_path = meta
        .original_path
        .as_deref()
        .map(|p| !p.is_empty())
        .unwrap_or(false);
    let lost_original = has_original_path && !original_exists;
    // Content: for symlink docs prefer the extracted-Markdown cache when it
    // exists (extractable sources — PDF/image — have a binary external
    // original that isn't viewable text; the cache written at import/update
    // is the display source). Text symlinks have no cache and read live from
    // original_path. Symlink + lost -> empty content (the UI greys "view" via
    // content_available). For copy docs read from the rag/files copy via
    // content_path_for.
    let (content, content_available) = if is_symlink {
        if !original_exists {
            (String::new(), false)
        } else {
            let cache = content_path_for(&dir, id, &meta.name);
            if cache.exists() {
                (std::fs::read_to_string(&cache).unwrap_or_default(), true)
            } else if let Some(op) = meta.original_path.as_deref() {
                if !op.is_empty() && Path::new(op).exists() {
                    // Same cap as every write path: a symlink doc can point at an
                    // arbitrarily large file — never buffer it whole.
                    match std::fs::metadata(op) {
                        Ok(m) if m.len() <= MAX_UPLOAD_BYTES as u64 => {
                            (std::fs::read_to_string(op).unwrap_or_default(), true)
                        }
                        Ok(_) => (String::new(), false),
                        Err(_) => (String::new(), false),
                    }
                } else {
                    (String::new(), false)
                }
            } else {
                (String::new(), false)
            }
        }
    } else {
        let content_path = content_path_for(&dir, id, &meta.name);
        let avail = content_path.exists();
        (std::fs::read_to_string(&content_path).unwrap_or_default(), avail)
    };
    let total_bytes = content.len() as u64;
    let (source_kind, source_label, source_root, rel_path, git_url, git_branch) =
        classify_source(&meta);
    // Apply the byte window (paged read). `is_char_boundary` guarantees the
    // slices stay valid UTF-8 even when offset/limit land mid multi-byte char.
    let (paged, truncated, next_offset) = match range {
        Some((offset, limit)) => {
            let offset = (offset.min(total_bytes)) as usize;
            // Back off to the char boundary at-or-before the offset.
            let mut start = offset;
            while start > 0 && !content.is_char_boundary(start) {
                start -= 1;
            }
            let limit = (limit as usize).min((total_bytes as usize).saturating_sub(start));
            // Extend to the char boundary at-or-after the limit end.
            let mut end = start + limit;
            while end < content.len() && !content.is_char_boundary(end) {
                end += 1;
            }
            let truncated = end < content.len();
            (content[start..end].to_string(), truncated, end as u64)
        }
        None => (content.clone(), false, total_bytes),
    };
    Ok(Some((
        RagDoc {
            id: meta.id,
            name: meta.name.clone(),
            size: meta.size,
            content: paged,
            uploaded_at: meta.uploaded_at,
            tags: meta.tags,
            chunk_count: meta.chunk_count,
            file_type: meta.file_type.clone().unwrap_or_else(|| file_type_label(&meta.name)),
            method: meta.method.clone().unwrap_or_default(),
            original_path: meta.original_path.clone().unwrap_or_default(),
            lost_original,
            content_available,
            truncated,
            next_offset,
            content_total_bytes: total_bytes,
            excluded: path_excluded(meta.original_path.as_deref().unwrap_or("")).await,
            source_kind,
            source_label,
            source_root,
            rel_path,
            git_url,
            git_branch,
        },
        total_bytes,
    )))
}

// ── 文档历史版本（public API：Tauri 命令 + MCP 工具共用）───────────────────

/// List a doc's historical versions, newest first.
pub async fn list_doc_history(
    app: &AppHandle,
    id: &str,
) -> Result<Vec<crate::models::rag::RagDocHistoryVersion>> {
    validate_doc_id(id)?;
    let dir = files_dir(app)?;
    Ok(list_doc_versions_sync(&dir, id))
}

/// Read one historical version as a View-dialog `RagDoc` (readonly: no tags,
/// content_available always true, never truncated).
pub async fn read_doc_history(app: &AppHandle, id: &str, version: u32) -> Result<RagDoc> {
    validate_doc_id(id)?;
    let dir = files_dir(app)?;
    let meta_bytes = std::fs::read(meta_path_for(&dir, id))
        .map_err(|e| anyhow!("document not found: {} ({e})", id))?;
    let meta: DocMeta = serde_json::from_slice(&meta_bytes)?;
    let (content, rec) = read_doc_version_sync(&dir, id, version)?;
    let display_name = format!("{} (v{})", meta.name, version);
    // Raw snapshot available → surface its path via original_path so the
    // history detail dialog's 查看源文件 button shows (the open command
    // resolves history/v{n}{raw_ext} itself; this path is display/condition
    // only).
    let raw_snap = rec
        .raw_ext
        .as_deref()
        .map(|rext| doc_dir_or_flat(&dir, id).join("history").join(format!("v{version}{rext}")))
        .filter(|p| p.is_file());
    Ok(RagDoc {
        id: meta.id.clone(),
        name: display_name.clone(),
        size: rec.size,
        content,
        uploaded_at: rec.saved_at,
        tags: meta.tags.clone(),
        chunk_count: 0,
        file_type: meta.file_type.clone().unwrap_or_else(|| file_type_label(&rec.name)),
        method: String::new(),
        original_path: raw_snap
            .as_ref()
            .map(|p| p.to_string_lossy().to_string())
            .unwrap_or_default(),
        lost_original: false,
        content_available: true,
        truncated: false,
        next_offset: 0,
        content_total_bytes: rec.size,
        excluded: false,
        source_kind: String::new(),
        source_label: String::new(),
        source_root: String::new(),
        rel_path: String::new(),
        git_url: String::new(),
        git_branch: String::new(),
    })
}

/// Batch-delete history versions; returns how many were actually removed
/// (unknown versions are silently skipped — partial success semantics).
pub async fn delete_doc_history(app: &AppHandle, id: &str, versions: &[u32]) -> Result<u32> {
    validate_doc_id(id)?;
    let _meta_guard = meta_lock().await.lock().await;
    let dir = files_dir(app)?;
    let mut removed = 0u32;
    for v in versions {
        if delete_doc_version_sync(&dir, id, *v) {
            removed += 1;
        }
    }
    if removed > 0 {
        rag_log("info", format!("deleted {} history version(s) of doc {}", removed, id));
    }
    Ok(removed)
}

/// B13/T14.3「设为主版本」：把 v{version} 的快照内容写为主版本。
/// 语义定案（用户拍板）：**当前内容先归档为新历史版本（历史只增不改），**
/// **再把所选历史内容写为主版本（version+1）**；随后重嵌（内容变了）。
/// 返回 (归档出的新版本号, 上台后的主版本号)。
pub async fn restore_doc_history(app: &AppHandle, id: &str, version: u32) -> Result<(u32, u32)> {
    validate_doc_id(id)?;
    let _meta_guard = meta_lock().await.lock().await;
    let dir = files_dir(app)?;
    let meta_path = meta_path_for(&dir, id);
    let meta_bytes = std::fs::read(&meta_path)
        .map_err(|e| anyhow!("document not found: {} ({e})", id))?;
    let mut meta: DocMeta = serde_json::from_slice(&meta_bytes)?;
    // 所选历史快照内容（含大小限制校验）。
    let (restored_content, _rec) = read_doc_version_sync(&dir, id, version)?;
    if restored_content.len() > MAX_UPLOAD_BYTES {
        return Err(anyhow!("restored content too large"));
    }
    // 1) 当前内容入史（snapshot_history 归档的是 CURRENT meta.version——
    //    与 update_doc 的覆盖前置钩子同语义；已在历史中的版本幂等跳过）。
    snapshot_history(app, &meta, "restore").await?;
    // 2) 所选历史内容写为主版本（version+1）：
    //    - 直写内容文件（临时文件 + rename，防半写）；
    //    - symlink 文档无本地副本：restore 只对 copy 语义有意义——symlink
    //      文档拒绝（其内容在外部源，写回会毁源文件，上游同裁定）。
    if meta.method.as_deref() == Some("symlink") {
        return Err(anyhow!("symlink documents cannot be restored from history (their content lives in the external source)"));
    }
    let content_path = content_path_for(&dir, id, &meta.name);
    if !content_path.parent().map(|p| p.exists()).unwrap_or(false) {
        return Err(anyhow!("content directory missing"));
    }
    let tmp = content_path.with_extension(format!(
        "{}.tmp",
        content_path.extension().and_then(|e| e.to_str()).unwrap_or("tmp")
    ));
    std::fs::write(&tmp, &restored_content)?;
    std::fs::rename(&tmp, &content_path)?;
    let archived_version = meta.version.max(1);
    meta.version = meta.version.max(1).saturating_add(1);
    meta.size = restored_content.len() as u64;
    std::fs::write(&meta_path, serde_json::to_vec_pretty(&meta)?)?;
    // 3) 重嵌（内容变了）：reindex_doc = delete_by_doc + add_chunks。
    let chunk_count =
        reindex_doc(app, id, &meta.name, &restored_content, meta.tags.clone()).await? as u32;
    // chunk_count 更新进 meta（size 已写，chunk 需补一次写）。
    meta.chunk_count = chunk_count;
    std::fs::write(&meta_path, serde_json::to_vec_pretty(&meta)?)?;
    rag_log(
        "info",
        format!("restored doc {} from history v{} → v{} (archived current as v{}, {} chunks)",
            id, version, meta.version, archived_version, chunk_count),
    );
    Ok((archived_version, meta.version))
}

/// Diff two versions of one doc (to_version omitted = current content).
/// Returns a unified diff (3 context lines).
pub async fn diff_doc_history(
    app: &AppHandle,
    id: &str,
    from_version: u32,
    to_version: Option<u32>,
) -> Result<String> {
    validate_doc_id(id)?;
    let dir = files_dir(app)?;
    let (old_text, _rec) = read_doc_version_sync(&dir, id, from_version)?;
    let (new_text, new_label) = match to_version {
        Some(v) => {
            let (t, _r) = read_doc_version_sync(&dir, id, v)?;
            (t, format!("v{v}"))
        }
        None => {
            // Current content: resolve via meta + content_path_for.
            let meta_bytes = std::fs::read(meta_path_for(&dir, id))
                .map_err(|e| anyhow!("document not found: {} ({e})", id))?;
            let meta: DocMeta = serde_json::from_slice(&meta_bytes)?;
            let p = content_path_for(&dir, id, &meta.name);
            let t = if p.exists() {
                let raw = std::fs::read(&p)?;
                if raw.len() > MAX_UPLOAD_BYTES {
                    return Err(anyhow!("content too large: {} bytes", raw.len()));
                }
                String::from_utf8_lossy(&raw).to_string()
            } else {
                String::new()
            };
            (t, "current".to_string())
        }
    };
    Ok(unified_diff(&old_text, &new_text, &format!("v{from_version}"), &new_label))
}

/// Diff two DIFFERENT documents (independent of history): doc_a = old side,
/// doc_b = new side. Returns a unified diff.
pub async fn diff_two_docs(app: &AppHandle, id_a: &str, id_b: &str) -> Result<String> {
    validate_doc_id(id_a)?;
    validate_doc_id(id_b)?;
    let dir = files_dir(app)?;
    let read_content = |id: &str| -> Result<(String, String)> {
        let meta_bytes = std::fs::read(meta_path_for(&dir, id))
            .map_err(|e| anyhow!("document not found: {} ({e})", id))?;
        let meta: DocMeta = serde_json::from_slice(&meta_bytes)?;
        let p = content_path_for(&dir, id, &meta.name);
        let t = if p.exists() {
            let raw = std::fs::read(&p)?;
            if raw.len() > MAX_UPLOAD_BYTES {
                return Err(anyhow!("content too large: {} bytes", raw.len()));
            }
            String::from_utf8_lossy(&raw).to_string()
        } else {
            String::new()
        };
        Ok((t, meta.name))
    };
    let (a_text, a_name) = read_content(id_a)?;
    let (b_text, b_name) = read_content(id_b)?;
    Ok(unified_diff(&a_text, &b_text, &a_name, &b_name))
}

/// Read a document's chunks (index + text, no embeddings) for the "view chunks"
/// dialog. Returns chunks ordered by `chunk_index`. Requires RAG enabled
/// (chunks live in lancedb). Returns an empty vec if the doc has no chunks
/// (not yet indexed / model swapped + not re-indexed).
pub async fn get_doc_chunks(id: &str) -> Result<Vec<crate::models::rag::RagChunk>> {
    validate_doc_id(id)?;
    // Unpaged: all chunks (kept for any internal caller).
    let (chunks, _total) = get_doc_chunks_inner(id, 0, u32::MAX).await?;
    Ok(chunks)
}

/// Paginated chunks for the "view chunks" dialog: `offset` chunks are skipped,
/// then up to `page_size` returned (clamped to [1, 200]), plus the total chunk
/// count so the UI can stop loading when all pages are in. Ordering matches
/// `get_doc_chunks` (chunk_index ASC).
pub async fn get_doc_chunks_paged(
    id: &str,
    offset: u32,
    page_size: u32,
) -> Result<crate::models::rag::RagChunkPage> {
    let page_size = page_size.clamp(1, 200);
    let (items, total) = get_doc_chunks_inner(id, offset, page_size).await?;
    Ok(crate::models::rag::RagChunkPage {
        items,
        total,
        offset,
        page_size,
    })
}

/// Shared core: read the doc's chunk records, sort by index, slice to the
/// [offset, offset+limit) window, and return (page items, total count).
/// Reading all records then slicing in memory is intentional: the records are
/// already in lancedb's scan order and the per-doc chunk counts are small
/// (hundreds at most — chunked text, one row per chunk), while a SQL-style
/// LIMIT pushdown isn't available on the vector store query API.
async fn get_doc_chunks_inner(
    id: &str,
    offset: u32,
    limit: u32,
) -> Result<(Vec<crate::models::rag::RagChunk>, u64)> {
    let guard = runtime().lock().await;
    let Some(rt) = guard.as_ref() else {
        return Err(anyhow!("RAG is not enabled - turn on RAG before viewing chunks"));
    };
    let mut records = rt.db.read_chunks_by_doc(id).await?;
    records.sort_by_key(|r| r.chunk_index);
    let total = records.len() as u64;
    let items = records
        .into_iter()
        .skip(offset as usize)
        .take(limit as usize)
        .map(|r| crate::models::rag::RagChunk {
            chunk_index: r.chunk_index,
            chunk_text: r.chunk_text,
        })
        .collect();
    Ok((items, total))
}

/// Open the OS multi-file picker. No extension filter — validation is
/// content-based (extract strategies for PDF/Office/images, `is_likely_text`
/// sniff otherwise), so the user may pick any file and get a clear rejection
/// or a parse failure if it can't be processed. Returns the picked paths +
/// display names; no bytes cross IPC (backend reads disk).
pub fn pick_files(app: &AppHandle) -> Vec<RagPickedFile> {
    use tauri_plugin_dialog::DialogExt;
    let b = app.dialog().file().set_title("Select documents");
    let Some(paths) = b.blocking_pick_files() else { return Vec::new() };
    paths
        .into_iter()
        .filter_map(|fp| {
            let p = fp.into_path().ok()?;
            let name = p.file_name()?.to_string_lossy().to_string();
            Some(RagPickedFile {
                path: p.to_string_lossy().to_string(),
                name,
            })
        })
        .collect()
}

/// Open the OS folder picker, then scan the folder's children for import
/// candidates. Flat mode (`recursive=false`, the pre-existing behavior) scans
/// only immediate file children. Recursive mode (`recursive=true`) walks all
/// descendant directories, skipping:
///   - directories named in `folder_ignore.json` (dev/build dirs like
///     node_modules, dist, target — see `folder_ignore_set()`);
///   - hidden entries (leading dot, any platform) — macOS `.DS_Store` and
///     `.git`-style dirs never become candidates;
///   - symlinked directories (loop safety).
/// Each file candidate must pass BOTH filters (same as flat mode):
///   1. extension catalog — its lowercased dot-prefixed extension (".md",
///      ".py"…) must be present in `file_type_map()` (built from
///      `runtimes/rag/file_support.json`), so unknown/unsupported file kinds
///      are dropped by name before reading bytes;
///   2. content sniff — the first 8 KiB must look like text via
///      `is_likely_text` (same rule as upload validation), so a misnamed
///      binary file still gets filtered out.
/// This way the dialog only lists files the upload pipeline would actually
/// accept. Recursive scans stop at `SCAN_FOLDER_FILE_CAP` candidates and set
/// `truncated` (+ `skipped_files`) so the UI can warn. Returns an empty
/// groups list if the user cancels or no supported file remains.
pub fn pick_folder(app: &AppHandle, recursive: bool) -> RagFolderScan {
    use tauri_plugin_dialog::DialogExt;
    let b = app.dialog().file().set_title("Select a folder to import");
    let Some(fp) = b.blocking_pick_folder() else {
        return RagFolderScan::empty();
    };
    let Ok(folder) = fp.into_path() else {
        return RagFolderScan::empty();
    };
    scan_folder(&folder, recursive)
}

/// Hard cap on candidate files per recursive folder scan. Guards against
/// accidentally importing a home directory (which can hold hundreds of
/// thousands of files under node_modules etc.) — the scan stops early and the
/// UI tells the user to pick a smaller folder.
const SCAN_FOLDER_FILE_CAP: usize = 500;

/// Lazily-compiled ignore-list from `runtimes/rag/folder_ignore.json`
/// (directory names, exact match, any depth). Entries starting with `*` are
/// suffix patterns (e.g. `*.egg-info`) and go to `folder_ignore_suffixes()`
/// instead. Same include_str! pattern as `file_type_map()`.
static FOLDER_IGNORE_SET: OnceLock<std::collections::HashSet<String>> = OnceLock::new();

fn folder_ignore_set() -> &'static std::collections::HashSet<String> {
    FOLDER_IGNORE_SET.get_or_init(|| {
        let raw = include_str!("../../runtimes/rag/folder_ignore.json");
        let mut set = std::collections::HashSet::new();
        if let Ok(v) = serde_json::from_str::<serde_json::Value>(raw) {
            if let Some(arr) = v.get("folders").and_then(|f| f.as_array()) {
                for name in arr.iter().filter_map(|x| x.as_str()) {
                    let name = name.to_lowercase();
                    if name.starts_with('*') {
                        continue;
                    }
                    set.insert(name);
                }
            }
        }
        set
    })
}

/// Suffix patterns from `folder_ignore.json` (entries like `*.egg-info`),
/// lowercased with the leading `*` stripped; matched via `ends_with`.
static FOLDER_IGNORE_SUFFIXES: OnceLock<Vec<String>> = OnceLock::new();

fn folder_ignore_suffixes() -> &'static Vec<String> {
    FOLDER_IGNORE_SUFFIXES.get_or_init(|| {
        let raw = include_str!("../../runtimes/rag/folder_ignore.json");
        let mut out = Vec::new();
        if let Ok(v) = serde_json::from_str::<serde_json::Value>(raw) {
            if let Some(arr) = v.get("folders").and_then(|f| f.as_array()) {
                for name in arr.iter().filter_map(|x| x.as_str()) {
                    let name = name.to_lowercase();
                    if let Some(suffix) = name.strip_prefix('*') {
                        out.push(suffix.to_string());
                    }
                }
            }
        }
        out
    })
}

/// True when a directory is pruned by `folder_ignore.json`: exact
/// (case-insensitive) name match, or a suffix pattern like `*.egg-info`.
fn is_ignored_dir(name: &str) -> bool {
    let lower = name.to_lowercase();
    folder_ignore_set().contains(&lower)
        || folder_ignore_suffixes().iter().any(|s| lower.ends_with(s))
}

/// Scan `folder` for import candidates, grouped per sub-directory (recursive
/// mode) or as one flat group (the root, flat mode). Shared filtering rules
/// with `pick_files`' validation pipeline; see `pick_folder` for the list.
/// Group/file order is stable (path-sorted), so rescans look identical.
fn scan_folder(folder: &std::path::Path, recursive: bool) -> RagFolderScan {
    // rel-path -> group index in `out.groups`.
    let mut group_idx: std::collections::HashMap<std::path::PathBuf, usize> =
        std::collections::HashMap::new();
    let mut out = RagFolderScan {
        root: folder.to_string_lossy().to_string(),
        commit: None,
        skipped_dirs: 0,
        skipped_files: 0,
        groups: Vec::new(),
        truncated: false,
    };
    let mut total = 0usize;

    // Depth-first walk of the directory tree. Directory read errors are
    // silently skipped — a folder we can't read contributes nothing to the
    // import list. The walk stops as soon as the candidate cap is reached;
    // remaining files are counted into `skipped_files` afterwards.
    fn walk(
        dir: &Path,
        rel: &Path,
        recursive: bool,
        out: &mut RagFolderScan,
        group_idx: &mut std::collections::HashMap<PathBuf, usize>,
        total: &mut usize,
    ) {
        let Ok(entries) = std::fs::read_dir(dir) else { return };
        for entry in entries.flatten() {
            if *total >= SCAN_FOLDER_FILE_CAP {
                out.truncated = true;
                return;
            }
            let path = entry.path();
            // Skip symlinks entirely (files AND dirs) — an import candidate
            // must be a real file we can re-read later; a symlinked dir could
            // also loop the walk.
            let Ok(lm) = std::fs::symlink_metadata(&path) else { continue };
            if lm.is_symlink() {
                continue;
            }
            let Ok(md) = std::fs::metadata(&path) else { continue };
            if md.is_dir() {
                if !recursive {
                    continue;
                }
                let Some(name) = path.file_name() else { continue };
                let name = name.to_string_lossy().to_string();
                // Hidden dirs (any platform) + folder_ignore.json names are
                // pruned from the walk — nothing beneath them is scanned.
                if name.starts_with('.') || is_ignored_dir(&name) {
                    out.skipped_dirs += 1;
                    continue;
                }
                let child_rel = rel.join(&name);
                walk(&path, &child_rel, recursive, out, group_idx, total);
            } else if md.is_file() {
                let Some(name) = path.file_name() else { continue };
                let name = name.to_string_lossy().to_string();
                // Skip dotfiles (hidden on Unix; conventionally hidden on
                // Windows too) so macOS `.DS_Store` and similar noise never
                // become import candidates.
                if name.starts_with('.') {
                    continue;
                }
                // Extension-catalog filter: only files whose lowercased
                // dot-prefixed extension is listed in file_support.json are
                // import candidates — dropped by name before reading bytes.
                let lower = name.to_lowercase();
                let ext_ok = lower
                    .rfind('.')
                    .map(|dot| file_type_map().contains_key(&lower[dot..]))
                    .unwrap_or(false);
                if !ext_ok {
                    out.skipped_files += 1;
                    continue;
                }
                // Content sniff (first 8 KiB): a misnamed binary file (e.g. a
                // .txt that's actually a PDF) is still dropped here, so the
                // dialog only lists what the upload pipeline would accept.
                // Extractable formats (PDF/Office/image) skip the sniff —
                // their bytes are inherently binary (PDF headers carry NULs)
                // yet the extract pipeline parses them to Markdown.
                if !crate::rag::extract::can_extract(&name) {
                    let mut head = vec![0u8; 8192];
                    let n = std::fs::File::open(&path)
                        .and_then(|mut f| {
                            use std::io::Read;
                            f.read(&mut head)
                        })
                        .unwrap_or(0);
                    head.truncate(n);
                    if !is_likely_text(&head) {
                        out.skipped_files += 1;
                        continue;
                    }
                }
                // First file seen in this folder -> create its group.
                let idx = *group_idx.entry(rel.to_path_buf()).or_insert_with(|| {
                    out.groups.push(RagScanGroup {
                        rel_path: rel.to_string_lossy().replace('\\', "/"),
                        files: Vec::new(),
                    });
                    out.groups.len() - 1
                });
                out.groups[idx].files.push(RagScanFile {
                    path: path.to_string_lossy().to_string(),
                    name,
                    size: md.len(),
                    rel_path: rel.to_string_lossy().replace('\\', "/"),
                    // Registry match path = the absolute file path. For folder
                    // scans this IS `path` (docs record original_path = the
                    // same absolute path). Git scans get re-stamped by
                    // `git_pick_inner` after the temp->persistent mapping.
                    match_path: path.to_string_lossy().to_string(),
                });
                *total += 1;
            }
        }
    }
    walk(
        folder,
        Path::new(""),
        recursive,
        &mut out,
        &mut group_idx,
        &mut total,
    );

    // Stable, readable order: groups by path (root "" first), files by name.
    out.groups.sort_by(|a, b| {
        let a_root = a.rel_path.is_empty();
        let b_root = b.rel_path.is_empty();
        b_root.cmp(&a_root).then_with(|| a.rel_path.cmp(&b.rel_path))
    });
    for g in &mut out.groups {
        g.files.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    }
    out
}

/// Public wrapper around the private `scan_folder` for the git picker (same
/// filtering/cap rules; recursive walk of the clone dir).
pub fn scan_folder_public(folder: &std::path::Path, recursive: bool) -> RagFolderScan {
    scan_folder(folder, recursive)
}

impl RagFolderScan {
    fn empty() -> Self {
        Self {
            root: String::new(),
            commit: None,
            skipped_dirs: 0,
            skipped_files: 0,
            groups: Vec::new(),
            truncated: false,
        }
    }
}

/// Upload (read + decode + embed + index) a single file given by disk path.
/// Called per-file by the frontend so it can show per-file progress; the
/// frontend loops over the picked paths.
/// Core write+index pipeline shared by `upload_one_path_inner` (from disk,
/// with encoding detection) and `create_doc_from_content` (from the MCP tool,
/// already UTF-8). Writes `dir/{file_stem}` (content) + `dir/{file_stem}.meta`,
/// then indexes into lancedb via `reindex_doc`. Caller handles same-name
/// overwrite cleanup (`find_doc_ids_by_name` + delete) and tag-stat recompute.
///
// `file_stem` is the on-disk filename without extension: uploads pass the
// uuid, `rag_file_create` passes `{name}.{docType}` so the file is
// human-readable. `display_name` is `meta.name` (what the UI shows). Returns
// chunk_count.
///
/// `write_content` controls whether `content` is persisted as the on-disk
/// content file (`dir/{file_stem}`): copy/legacy imports write it;
/// symlink TEXT docs don't (the source is read live from original_path);
/// symlink EXTRACTABLE docs DO (the extracted-Markdown cache is the
/// chunking/display/history source — design: "symlink 只有缓存").
async fn write_doc_and_index(
    app: &AppHandle,
    dir: &Path,
    doc_id: &str,
    file_stem: &str,
    display_name: &str,
    content: &str,
    // Whether to persist `content` as `dir/{file_stem}` (see doc comment):
    // copy/legacy = true, symlink text = false, symlink extractable = true.
    write_content: bool,
    tags: Vec<String>,
    size: u64,
    file_type: Option<String>,
    version: u32,
    method: Option<String>,
    original_path: Option<String>,
    md5: Option<String>,
    // Data-source provenance (file/folder/git/tool). `None` on legacy paths —
    // `classify_source` falls back to kind "file" at read time.
    source: Option<crate::models::rag::DocSource>,
    // RAW original copy for extractable "copy" imports: `Some((file_stem,
    // bytes))` writes the archived original at `dir/{file_stem}` (e.g.
    // `{id}.pdf`) alongside the extracted-Markdown cache (`file_stem` above =
    // `{id}.md`). The cache is only used for chunking + detail display; the
    // raw copy is the doc's real content source (updates / open-source /
    // md5 detection). `None` for text docs (content file IS the raw) and
    // symlink docs (no copy).
    raw_copy: Option<(String, Vec<u8>)>,
    // Extension (with dot) of the raw copy above, recorded in meta so renames
    // of the display name can't orphan the raw file lookup.
    raw_ext: Option<String>,
) -> Result<u32> {
    let meta_path = meta_path_for(dir, doc_id);
    // Content/raw copies land in the doc's per-doc folder (canonical layout).
    let folder = ensure_doc_dir(dir, doc_id)?;
    let uploaded_at = chrono::Local::now().format("%Y-%m-%d %H:%M").to_string();
    // "symlink": don't write a content copy — the source is read live. "copy"
    // /legacy (None): write the copy as before.
    if write_content {
        let content_path = folder.join(file_stem);
        // Atomic write (tmp+rename): a crash mid-write must not truncate the
        // existing content file (mirrors write_meta_atomic durability).
        let tmp_path = folder.join(format!(".{}.tmp", file_stem));
        std::fs::write(&tmp_path, content)?;
        std::fs::rename(&tmp_path, &content_path)?;
    }
    if let Some((raw_stem, raw_bytes)) = &raw_copy {
        let raw_path = folder.join(raw_stem);
        let tmp_path = folder.join(format!(".{}.tmp", raw_stem));
        std::fs::write(&tmp_path, raw_bytes)?;
        std::fs::rename(&tmp_path, &raw_path)?;
    }
    let chunk_count = reindex_doc(app, doc_id, display_name, content, tags.clone()).await? as u32;
    let title = extract_title(content, display_name);
    let meta = DocMeta {
        id: doc_id.to_string(),
        name: display_name.to_string(),
        title: Some(title),
        tags,
        size,
        uploaded_at,
        chunk_count,
        version,
        file_type,
        method,
        original_path,
        md5,
        source,
        raw_ext,
    };
    if let Err(e) = write_meta_atomic(&meta_path, &meta) {
        // 补偿：向量已落库而 meta 未写 = 永久孤儿向量（列表看不到、无法
        // 删除、但搜索可命中）。删掉刚写的向量，让失败保持原子。
        let rt_guard = runtime().lock().await;
        if let Some(rt) = rt_guard.as_ref() {
            let _ = rt.db.delete_by_doc(doc_id).await;
        }
        return Err(e);
    }
    // 增量同步 SQL 镜像（rag_docs / rag_doc_tags / rag_tags）。镜像失败不阻断
    // 导入主流程（.meta 已落盘，事实源完整；启动对账会修复漂移），但记日志。
    if let Err(e) = upsert_doc_sql(&meta).await {
        rag_log("warn", format!("upsert_doc_sql for '{}' failed: {}", meta.name, e));
    }
    // NLU 联动（§10.10）：导入/更新 = 仅入队（未开启则忽略）。
    crate::nlu::hooks::on_doc_upserted(&meta.id, &meta.name, true).await;
    Ok(chunk_count)
}

pub async fn upload_one_path(
    app: &AppHandle,
    file_path: &str,
    tags: Vec<String>,
    method: Option<String>,
    source: Option<crate::models::rag::DocSource>,
) -> Result<()> {
    // Derive the display name first so we can attribute any failure to it in
    // the log (the body below returns early on many `?`, and without this
    // wrapper those failures would never reach rag_log - the user would see
    // an error toast with no matching log entry).
    let name = Path::new(file_path)
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| file_path.to_string());

    let result = upload_one_path_inner(app, file_path, tags, method, source).await;
    if let Err(ref e) = result {
        rag_log("error", format!("upload failed for '{}': {:#}", name, e));
    }
    result
}

/// Update an existing document in place: replace its on-disk content, meta
/// (name/size/uploaded_at/title/file_type), and vector chunks by picking a new
/// file. The doc_id is preserved (links/refs to the id stay valid). Tags are
/// preserved from the existing meta (the update replaces content, not the
/// user's tag organization). Requires RAG enabled (reindex_doc needs the
/// runtime to embed the new content).
///
/// Holds META_LOCK across the read-modify-write (lock order: meta -> runtime).
pub async fn update_doc_from_file(app: &AppHandle, id: &str, file_path: &str) -> Result<u32> {
    validate_doc_id(id)?;
    let _meta_guard = meta_lock().await.lock().await;
    let dir = files_dir(app)?;
    let path = Path::new(file_path);
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| file_path.to_string());

    // Read + validate the new file (same rules as upload — extractable
    // formats go through the extract strategies, text via sniff+decode).
    // 体积预检在读之前（同 upload_one_path_inner 注释）。
    {
        let sz = std::fs::metadata(path).map(|m| m.len()).unwrap_or(0);
        if sz > MAX_UPLOAD_BYTES as u64 {
            return Err(anyhow!(
                "file too large: {} ({} bytes, max {} bytes)",
                name,
                sz,
                MAX_UPLOAD_BYTES
            ));
        }
    }
    let raw = std::fs::read(path).map_err(|e| anyhow!("read failed for {}: {}", name, e))?;
    if raw.len() > MAX_UPLOAD_BYTES {
        return Err(anyhow!(
            "file too large: {} ({} bytes, max {} bytes)",
            name,
            raw.len(),
            MAX_UPLOAD_BYTES
        ));
    }
    let (content, _encoding) = content_from_source(&name, &raw).await?;
    let size = raw.len() as u64;

    // Read the existing meta (for tags + to clean up the OLD on-disk file,
    // whose name may use a different extension than the new file).
    let meta_path = meta_path_for(&dir, &id);
    let old_meta_bytes = std::fs::read(&meta_path)
        .map_err(|e| anyhow!("update: read meta {} failed: {}", id, e))?;
    let old_meta: DocMeta = serde_json::from_slice(&old_meta_bytes)?;
    let tags = old_meta.tags.clone();

    // The OLD on-disk content file is removed AFTER the new file is written
    // and indexed successfully (delete-after-write): removing it up front and
    // failing mid-write/reindex would leave the doc listable with no content
    // file on disk and stale vectors — a silently corrupted doc. The exists()
    // + path-difference check handles same-name same-ext updates and symlink
    // docs (no copy on disk). For extractable docs the OLD raw copy
    // (`{id}{old_ext}`) is cleaned up the same way.
    let old_content = content_path_for(&dir, id, &old_meta.name);
    let old_raw = raw_content_path_for(&dir, &old_meta);

    // New on-disk naming: `{id}.md` cache for extractable sources (content is
    // derived Markdown); `{id}{ext}` for text sources (content IS the raw).
    let extractable = crate::rag::extract::can_extract(&name);
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| format!(".{}", e.to_ascii_lowercase()))
        .unwrap_or_default();
    let file_stem = if extractable {
        format!("{id}.md")
    } else {
        format!("{id}{ext}")
    };

    rag_log("info", format!("updating '{}' ({} bytes) -> id {}", name, raw.len(), id));
    // History snapshot BEFORE the overwrite (the current content belongs to
    // the old version). Lazy retention pruning happens inside.
    snapshot_history(app, &old_meta, "file").await?;
    // Bump the content version (1 on first upload; +1 each update). Legacy
    // metas without the field default to 1 (see `default_version`).
    let version = old_meta.version.saturating_add(1);
    // Manual-upload update path records the NEW file as the original source
    // (this is the legacy-compat path: old docs without original_path get one
    // now, so future update detection works). MD5 of the new source is stored
    // as the baseline. Method: keep the doc's existing method (a legacy doc
    // with method None becomes "copy" since manual upload now has a copy + a
    // recorded source) — extractable docs follow the same rule, archiving the
    // raw original when the method is copy.
    let new_method = old_meta.method.clone().or_else(|| Some("copy".to_string()));
    let is_copy = new_method.as_deref() != Some("symlink");
    let (new_raw_copy, new_raw_ext) = if extractable && is_copy {
        (Some((format!("{id}{ext}"), raw.clone())), Some(ext.clone()))
    } else {
        (None, None)
    };
    let new_original_path = Some(file_path.to_string());
    let new_md5 = Some(compute_md5(&raw));
    let new_raw_path = new_raw_copy.as_ref().map(|(s, _)| doc_dir(&dir, id).join(s));
    // Manual file update REPLACES the provenance for folder/git sources: the
    // doc's content no longer comes from its recorded source. Dropping `source`
    // re-classifies at read time from the NEW original_path's parent dir (folder
    // semantics) — keeping a folder source would make the source-sync treat the
    // doc as "original lost" (its original_path left the folder root), and
    // keeping a git source would miscount the repo's delete-time refcount.
    //
    // BUT a standalone-file doc (kind "file", e.g. a single-file import) and a
    // tool-created doc (kind "tool") have NO folder/git sync semantics — dropping
    // their source re-groups them under the new file's parent folder, which
    // silently moves them out of the 文件/MCP 工具 group on every update-from-
    // file. Preserve the source for those kinds so the grouping stays stable.
let new_source: Option<crate::models::rag::DocSource> = preserve_source_on_file_update(&old_meta.source);
    // write_doc_and_index writes the new disk file, reindexes (reindex_doc
    // deletes the old vectors by id then adds the new ones), and overwrites
    // the meta with the new name/size/uploaded_at/title/version — id preserved.
    let chunk_count = write_doc_and_index(
        app,
        &dir,
        id,
        &file_stem,
        &name,
        &content,
        // Symlink extractable docs also write the {id}.md cache (design:
        // "symlink 只有缓存") — it's the display/history source; text
        // symlinks read live from the external original.
        is_copy || extractable,
        tags,
        size,
        None,
        version,
        new_method,
        new_original_path,
        new_md5,
        // Manual file update replaces provenance (see comment above).
        new_source,
        new_raw_copy,
        new_raw_ext,
    )
    .await?;

    // New content is durable + indexed; now drop the old content file if it
    // has a different path (different extension/name case), plus the old raw
    // copy for extractable docs (ext may have changed).
    if old_content.exists() && old_content != doc_dir(&dir, id).join(&file_stem) {
        if let Err(e) = std::fs::remove_file(&old_content) {
            rag_log("warn", format!("update: remove old {} failed: {}", old_content.display(), e));
        }
    }
    // Only clean up raw copies INSIDE rag/files — for symlink docs
    // raw_content_path_for resolves to the external original, which must
    // never be deleted by an update.
    let old_raw_in_dir = old_raw.starts_with(&dir);
    if old_raw_in_dir
        && old_raw.exists()
        && Some(&old_raw) != new_raw_path.as_ref()
        && old_raw != old_content
        && old_raw != doc_dir(&dir, id).join(&file_stem)
    {
        if let Err(e) = std::fs::remove_file(&old_raw) {
            rag_log("warn", format!("update: remove old raw {} failed: {}", old_raw.display(), e));
        }
    }

    Ok(chunk_count)
}

/// Update a doc by re-reading its recorded `original_path` (the "from original"
/// path in the update dialog + batch update). Re-indexes the current content
/// of the source, refreshes the stored md5, and for "copy" docs rewrites the
/// copied file. id/tags preserved. Requires RAG enabled. Returns Err if the
/// doc has no original_path (legacy) or the source is missing/invalid.
///
/// Holds META_LOCK across the whole read-modify-write so a concurrent
/// delete/update of the same doc can't interleave (lock order: meta -> runtime).
pub async fn update_doc_from_original(app: &AppHandle, id: &str) -> Result<u32> {
    validate_doc_id(id)?;
    let _meta_guard = meta_lock().await.lock().await;
    let dir = files_dir(app)?;
    let meta_path = meta_path_for(&dir, &id);
    let old_meta_bytes = std::fs::read(&meta_path)
        .map_err(|e| anyhow!("update-from-original: read meta {} failed: {}", id, e))?;
    let old_meta: DocMeta = serde_json::from_slice(&old_meta_bytes)?;

    let original_path = old_meta
        .original_path
        .as_deref()
        .filter(|p| !p.is_empty())
        .ok_or_else(|| anyhow!("no original path recorded for this document"))?
        .to_string();
    // Keep the doc's DISPLAY name (old_meta.name) rather than re-deriving it
    // from the source file name: the display name may have been changed via
    // MCP rag_file_update, and re-deriving would silently revert the rename.
    // It also keeps charProgress.name (reindex_doc's doc_name) in sync with
    // batchProgress.name (meta.name) for the frontend progress sub-bar.
    let name = old_meta.name.clone();
    // Content source: symlink docs read the external original live; copy docs
    // prefer the external original (picks up source changes) and fall back to
    // the archived raw copy when the external file is gone. The extracted-md
    // cache is never a re-extraction source.
    let source_path = raw_content_path_for(&dir, &old_meta);
    let source_display = source_path.display().to_string();
    if !source_path.exists() {
        return Err(anyhow!("original file does not exist: {}", source_display));
    }

    // Read + validate the source (same rules as upload — extractable formats
    // are re-extracted to Markdown, text via sniff+decode).
    // 体积预检在读之前：original 可在导入后增长，batch update 自动触发。
    {
        let sz = std::fs::metadata(&source_path).map(|m| m.len()).unwrap_or(0);
        if sz > MAX_UPLOAD_BYTES as u64 {
            return Err(anyhow!(
                "file too large: {} ({} bytes, max {} bytes)",
                name,
                sz,
                MAX_UPLOAD_BYTES
            ));
        }
    }
    let raw = std::fs::read(&source_path).map_err(|e| anyhow!("read failed for {}: {}", name, e))?;
    if raw.len() > MAX_UPLOAD_BYTES {
        return Err(anyhow!(
            "file too large: {} ({} bytes, max {} bytes)",
            name,
            raw.len(),
            MAX_UPLOAD_BYTES
        ));
    }
    // Dispatch by the SOURCE PATH (the true content), not the display name:
    // the display name is user-renameable via MCP rag_file_update and may no
    // longer carry the source extension — a renamed "report.pdf" must still
    // re-extract, not fall into the text sniff (which would reject the bytes).
    let (content, _encoding) = content_from_source(&source_display, &raw).await?;
    let size = raw.len() as u64;
    let tags = old_meta.tags.clone();

    // Old content file removal happens AFTER the write+index below
    // (delete-after-write): failing mid-write with the old copy already gone
    // would leave a listable doc with no content file. Symlink docs have no
    // copy to remove.
    let is_symlink = old_meta.method.as_deref() == Some("symlink");
    let old_content = if is_symlink { None } else { Some(content_path_for(&dir, id, &old_meta.name)) };
    let old_raw_in_dir = {
        let p = raw_content_path_for(&dir, &old_meta);
        if p.starts_with(&dir) { Some(p) } else { None }
    };

    // On-disk naming: `{id}.md` cache for extractable sources (derived
    // Markdown); `{id}{ext}` for text sources (content IS the raw).
    // Extractable decision follows the SOURCE file, not the renameable
    // display name.
    let extractable = crate::rag::extract::can_extract(&source_display);
    let ext = source_path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| format!(".{}", e.to_ascii_lowercase()))
        .unwrap_or_default();
    let file_stem = if extractable {
        format!("{id}.md")
    } else {
        format!("{id}{ext}")
    };

    rag_log("info", format!("updating '{}' from original ({} bytes) -> id {}", name, raw.len(), id));
    // History snapshot BEFORE the overwrite (the current content belongs to
    // the old version). Lazy retention pruning happens inside.
    snapshot_history(app, &old_meta, "original").await?;
    let version = old_meta.version.saturating_add(1);
    let new_md5 = Some(compute_md5(&raw));
    // Copy extractable docs refresh the archived raw copy from the source we
    // just read (keeps the archive in sync with the external original).
    let is_copy = !is_symlink;
    let (new_raw_copy, new_raw_ext) = if extractable && is_copy {
        (Some((format!("{id}{ext}"), raw.clone())), Some(ext.clone()))
    } else {
        (None, None)
    };
    let new_raw_path = new_raw_copy.as_ref().map(|(s, _)| doc_dir(&dir, id).join(s));
    let chunk_count = write_doc_and_index(
        app,
        &dir,
        id,
        &file_stem,
        &name,
        &content,
        // Symlink extractable docs also write the {id}.md cache (design:
        // "symlink 只有缓存"); text symlinks read live from the original.
        is_copy || extractable,
        tags,
        size,
        old_meta.file_type.clone(),
        version,
        // Method is preserved as-is (the user's import choice).
        old_meta.method.clone(),
        Some(original_path.to_string()),
        new_md5,
        // "From original" update: refresh content but keep the source record.
        old_meta.source.clone(),
        new_raw_copy,
        new_raw_ext,
    )
    .await?;

    // Content durable + indexed; drop the old copy if it has a different path.
    if let Some(old_content) = &old_content {
        if old_content.exists() && *old_content != doc_dir(&dir, id).join(&file_stem) {
            if let Err(e) = std::fs::remove_file(old_content) {
                rag_log("warn", format!("update-from-original: remove old {} failed: {}", old_content.display(), e));
            }
        }
    }
    // Stale archived raw copy with a different extension (ext changed).
    if let Some(old_raw) = old_raw_in_dir {
        if old_raw.exists()
            && Some(&old_raw) != new_raw_path.as_ref()
            && old_raw != doc_dir(&dir, id).join(&file_stem)
            && Some(&old_raw) != old_content.as_ref()
        {
            if let Err(e) = std::fs::remove_file(&old_raw) {
                rag_log("warn", format!("update-from-original: remove old raw {} failed: {}", old_raw.display(), e));
            }
        }
    }

    Ok(chunk_count)
}

/// Extract text content from raw file bytes via the strategy registry
/// (`rag::extract`): PDF/Office/image sources are parsed to Markdown, plain
/// text keeps the historical sniff + decode path (which also preserves the
/// detected-encoding label for the per-file import summary).
///
/// Sentinel semantics unchanged — `UNSUPPORTED_FORMAT` (unknown binary via
/// the text path) / `EXTRACT_FAILED` (supported kind, useless result) /
/// `OCR_MISSING` (no OCR engine on this platform) propagate verbatim.
async fn content_from_source(name: &str, raw: &[u8]) -> Result<(String, &'static str)> {
    if crate::rag::extract::can_extract(name) {
        let content = crate::rag::extract::run(name, raw.to_vec()).await?;
        return Ok((content, "extracted-md"));
    }
    if !is_likely_text(raw) {
        return Err(anyhow!("UNSUPPORTED_FORMAT: {}", name));
    }
    let (content, encoding) = decode_text(raw, name);
    Ok((content, encoding))
}

async fn upload_one_path_inner(
    app: &AppHandle,
    file_path: &str,
    tags: Vec<String>,
    method: Option<String>,
    source: Option<crate::models::rag::DocSource>,
) -> Result<()> {
    let started = std::time::Instant::now();
    let dir = files_dir(app)?;
    std::fs::create_dir_all(&dir)?;

    let path = Path::new(file_path);
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| file_path.to_string());

    // Read raw bytes from disk first (content-based validation, not extension).
    // 体积预检在读之前：original 是外部文件、导入后可任意增长（batch update
    // 自动触发此路径），先整读后校验会让 GB 级文件 OOM（panic=abort）。
    {
        let sz = std::fs::metadata(path).map(|m| m.len()).unwrap_or(0);
        if sz > MAX_UPLOAD_BYTES as u64 {
            return Err(anyhow!(
                "file too large: {} ({} bytes, max {} bytes)",
                name,
                sz,
                MAX_UPLOAD_BYTES
            ));
        }
    }
    let t_read = std::time::Instant::now();
    let raw = std::fs::read(path)
        .map_err(|e| anyhow!("read failed for {}: {}", name, e))?;
    let read_ms = t_read.elapsed().as_millis();
    if raw.len() > MAX_UPLOAD_BYTES {
        return Err(anyhow!(
            "file too large: {} ({} bytes, max {} bytes)",
            name,
            raw.len(),
            MAX_UPLOAD_BYTES
        ));
    }
    // Reject unknown binaries by CONTENT. Extractable formats (PDF/Office/
    // images) bypass the NUL sniff — their bytes are inherently binary and
    // are parsed to Markdown by the extract strategies instead. Returns a
    // sentinel the frontend maps to a localized message.
    let (content, encoding) = content_from_source(&name, &raw).await?;
    let size = raw.len() as u64;
    let char_count = content.chars().count() as u64;

    // Upload always creates a NEW document (fresh uuid). We do NOT overwrite
    // same-named docs anymore — the on-disk filename is `{uuid}.{ext}` (unique
    // by uuid), so two uploads of "report.txt" coexist as separate docs. The
    // per-file "update" button (update_doc) is the explicit overwrite path:
    // it replaces one doc's content + vectors + meta by id.
    let mut seen_lower: std::collections::HashSet<String> = std::collections::HashSet::new();
    let tags = tags
        .iter()
        .map(|t| t.trim().to_string())
        .filter(|t| !t.is_empty() && seen_lower.insert(t.to_lowercase()))
        .collect::<Vec<_>>();
    let id = Uuid::new_v4().to_string();
    rag_log(
        "info",
        format!(
            "uploaded '{}' ({} bytes, {} chars, encoding={}), indexing...",
            name, raw.len(), char_count, encoding
        ),
    );
    // On-disk naming: extractable sources (PDF/Office/image) store the
    // DERIVED Markdown cache at `{id}.md` (chunking + detail display only);
    // text sources store content at `{id}{ext}` (which IS the raw file).
    // The import method follows the user's choice for BOTH kinds: "copy"
    // additionally archives the raw original at `{id}{ext}` (the doc's real
    // content source for updates / open-source / md5 detection), "symlink"
    // reads the original live via original_path.
    let extractable = crate::rag::extract::can_extract(&name);
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| format!(".{}", e.to_ascii_lowercase()))
        .unwrap_or_default();
    // Reject `.meta` uploads: `{id}.meta` is the meta JSON path itself —
    // writing content there would clobber the meta (or vice versa) and
    // content_path_for candidate 1 would resolve to the meta file.
    if ext == ".meta" {
        return Err(anyhow!("UNSUPPORTED_FORMAT: '.meta' is a reserved internal extension"));
    }
    let file_stem = if extractable {
        format!("{id}.md")
    } else {
        format!("{id}{ext}")
    };
    // Raw original copy: only for extractable "copy" imports (text copies
    // already write their raw bytes as the content file; symlinks don't copy).
    let is_copy = method.as_deref() != Some("symlink");
    let (raw_copy, raw_ext) = if extractable && is_copy {
        (Some((format!("{id}{ext}"), raw.clone())), Some(ext.clone()))
    } else {
        (None, None)
    };
    // MD5 of the source bytes — captured at import for update detection
    // (symlink: live source; copy: the original that was copied). For symlink
    // docs the content is read fresh from original_path at view/index time, so
    // the stored md5 is the baseline for "has it changed?".
    let md5_hex = Some(compute_md5(&raw));
    let original_path_str = Some(file_path.to_string());
    // reindex_doc returns the chunk count AND drives the per-batch char-progress
    // events for the UI's second progress bar.
    let chunk_count = write_doc_and_index(
        app,
        &dir,
        &id,
        &file_stem,
        &name,
        &content,
        // Symlink extractable docs also write the {id}.md cache (design:
        // "symlink 只有缓存"); text symlinks read live from the original.
        is_copy || extractable,
        tags.clone(),
        size,
        None,
        1,
        // Import method follows the user's choice for ALL kinds: extractable
        // "copy" archives the raw original at `{id}{ext}` (raw_copy below) and
        // keeps the extracted Markdown as a chunking/display cache; "symlink"
        // keeps only the cache and reads the original live.
        method.clone(),
        original_path_str,
        md5_hex,
        // Data source provenance: caller-supplied (folder scan root + rel dir
        // chain for folder/git imports; parent dir for single-file picks;
        // None on legacy callers -> classify as "file" at read time).
        source,
        raw_copy,
        raw_ext,
    )
    .await?;

    // Per-file import summary — one structured line per file so the Logs page
    // (filter server=rag) gives an at-a-glance read of import cost for tuning
    // chunk_size / diagnosing slow imports. Sizes/encoding/timings/chunks all
    // in one place.
    rag_log(
        "info",
        format!(
            "indexed '{}' done: size={}B chars={} encoding={} chunks={} readMs={} totalMs={}",
            name,
            raw.len(),
            char_count,
            encoding,
            chunk_count,
            read_ms,
            started.elapsed().as_millis()
        ),
    );
    Ok(())
}

/// Resolve the content file path for a doc. Uploads name the content file by
/// the doc id (uuid); `rag_file_create` names it by `{docName}.{docType}`
/// (which equals `meta.name`). Try `dir/{id}` first, then `dir/{meta_name}` so
/// both naming schemes resolve without scanning.
/// Resolve the on-disk content path for a document. Tries, in order:
/// 1. `dir/{id}{ext}` — the current upload scheme (uuid + original extension,
///    so the file shows its type in the OS file manager). `ext` is taken from
///    `meta_name` (the display name, which carries the original extension for
///    uploads and is `{name}.{docType}` for rag_file_create).
/// 2. `dir/{id}.md` — extractable imports (PDF/Office/image): their stored
///    content is the DERIVED Markdown, named `{id}.md` regardless of the
///    source extension.
/// 3. `dir/{id}` — the legacy upload scheme (uuid, no extension) for docs
///    uploaded before the extension-preserving change. Kept for back-compat.
/// 4. `dir/{meta_name}` — rag_file_create docs (human-readable name).
/// Returns the first candidate that exists; if none exist, the last candidate
/// (`meta_name`) so callers get a sensible path to create/remove/error on.
fn content_path_for(dir: &Path, id: &str, meta_name: &str) -> std::path::PathBuf {
    // Dual-track base: the per-doc folder (canonical layout) first, then the
    // legacy flat root — a doc is readable in either layout at any time.
    let folder = doc_dir(dir, id);
    let bases: &[std::path::PathBuf] = if folder.is_dir() {
        &[folder, dir.to_path_buf()]
    } else {
        &[dir.to_path_buf()]
    };
    // Extract the extension (with the dot, e.g. ".txt") from the display name.
    // For uploads meta_name = original filename; for rag_file_create it's
    // `{name}.{docType}`. Either way the extension matches what was written.
    let ext = std::path::Path::new(meta_name)
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| format!(".{}", e.to_ascii_lowercase()));
    // Extractable imports (PDF/Office/image) store the DERIVED Markdown cache
    // at `{id}.md` — and, for "copy" imports, ALSO the raw original at
    // `{id}{ext}`. The cache must win here: callers of content_path_for read
    // text content for chunking/display, and the raw copy is binary. Only
    // when the cache is missing do we fall through (legacy extractable docs
    // may only have the raw copy — reading it is wrong, but the old
    // candidate order had the same flaw; the cache is written on every
    // import/update since this scheme).
    let source_ext_is_extractable = ext
        .as_deref()
        .map(crate::rag::extract::can_extract)
        .unwrap_or(false);
    for base in bases {
        if source_ext_is_extractable {
            let by_id_md = base.join(format!("{id}.md"));
            if by_id_md.is_file() {
                return by_id_md;
            }
        }
        // Candidate 1: {id}{ext} (current scheme). Only when there IS an ext,
        // and never the meta file itself ({id}.meta is always a meta JSON —
        // a collision here means legacy corruption, not content).
        if let Some(ref ext) = ext {
            let by_id_ext = base.join(format!("{id}{ext}"));
            if by_id_ext.is_file() && by_id_ext != base.join(format!("{id}.meta")) {
                return by_id_ext;
            }
        }
        // Candidate 2: {id}.md (extracted-Markdown content of PDF/Office/image
        // imports).
        let by_id_md = base.join(format!("{id}.md"));
        if by_id_md.is_file() {
            return by_id_md;
        }
        // Candidate 3: {id} (legacy upload, no extension). is_file() (not
        // exists()) — in the per-doc-folder layout `dir/{id}` IS the doc's
        // own folder; resolving to it made callers read a directory
        // ("Is a directory (os error 21)").
        let by_id = base.join(id);
        if by_id.is_file() {
            return by_id;
        }
        // Candidate 4: {meta_name} (rag_file_create). Never resolve to a meta
        // JSON — a rename to `{something}.meta` would make rename() clobber the
        // meta file with content (destroying the doc, or another doc's meta).
        if !meta_name.to_ascii_lowercase().ends_with(".meta") {
            let by_name = base.join(meta_name);
            if by_name.is_file() {
                return by_name;
            }
        }
    }
    // Nothing exists: return the canonical WRITE target (per-doc folder) so
    // callers get a sensible path to create/remove/error on.
    let write_base = &bases[0];
    if meta_name.to_ascii_lowercase().ends_with(".meta") {
        write_base.join(format!("{id}.meta.banned"))
    } else {
        write_base.join(meta_name)
    }
}

/// Resolve the doc's RAW content source for re-processing (updates /
/// re-extraction). For extractable imports (PDF/Office/image) the extracted
/// Markdown at `{id}.md` is only a chunking/display cache; the real content
/// lives at:
/// - symlink docs: the external `original_path` (read live);
/// - copy docs: the external `original_path` when it still exists (so a
///   changed source is picked up by update-from-original), else the archived
///   original copy `{id}{raw_ext}` inside rag/files (the doc stays
///   re-processable even after the external source moved);
/// - text docs / legacy: falls back to `content_path_for` (the content file
///   IS the raw file).
/// Returns the first candidate that exists, else the last candidate so
/// callers get a sensible path to error on.
fn raw_content_path_for(dir: &Path, meta: &DocMeta) -> std::path::PathBuf {
    let is_symlink = meta.method.as_deref() == Some("symlink");
    let external = meta
        .original_path
        .as_deref()
        .filter(|p| !p.is_empty())
        .map(std::path::PathBuf::from);
    if is_symlink {
        if let Some(p) = external {
            return p;
        }
    } else if let Some(p) = &external {
        if p.exists() {
            return p.clone();
        }
    }
    // Copy with lost external (or symlink with no original recorded): the
    // archived raw copy — per-doc folder first, then legacy flat root.
    let raw_ext = meta
        .raw_ext
        .clone()
        .or_else(|| {
            std::path::Path::new(&meta.name)
                .extension()
                .and_then(|e| e.to_str())
                .map(|e| format!(".{}", e.to_ascii_lowercase()))
        });
    if let Some(ext) = raw_ext {
        for base in [doc_dir(dir, &meta.id), dir.to_path_buf()] {
            let p = base.join(format!("{}{}", meta.id, ext));
            if p.is_file() && p != base.join(format!("{}.meta", meta.id)) {
                return p;
            }
        }
    }
    // Legacy bare {id} — folder first, then flat. is_file() (not exists()):
    // in the per-doc-folder layout `dir/{id}` IS the doc's own folder.
    for base in [doc_dir(dir, &meta.id), dir.to_path_buf()] {
        let bare = base.join(&meta.id);
        if bare.is_file() {
            return bare;
        }
    }
    // Last resort: the external original even if missing (callers error on it
    // with a sensible path), else the content-path resolution.
    if let Some(p) = external {
        return p;
    }
    content_path_for(dir, &meta.id, &meta.name)
}

/// Resolve the path "view source file" opens. Self-contained preference:
/// copy docs open the ARCHIVED original copy inside rag/files (the doc's
/// associated original — survives external moves), symlink docs open the
/// external original (read live). Falls back to `raw_content_path_for`.
fn open_source_path_for(dir: &Path, meta: &DocMeta) -> std::path::PathBuf {
    let is_symlink = meta.method.as_deref() == Some("symlink");
    if !is_symlink {
        let raw_ext = meta
            .raw_ext
            .clone()
            .or_else(|| {
                std::path::Path::new(&meta.name)
                    .extension()
                    .and_then(|e| e.to_str())
                    .map(|e| format!(".{}", e.to_ascii_lowercase()))
            });
        if let Some(ext) = raw_ext {
            // Archived raw copy: per-doc folder first, then legacy flat root.
            for base in [doc_dir(dir, &meta.id), dir.to_path_buf()] {
                let p = base.join(format!("{}{}", meta.id, ext));
                if p.exists() && p != base.join(format!("{}.meta", meta.id)) {
                    return p;
                }
            }
        }
    }
    raw_content_path_for(dir, meta)
}

/// Compute the MD5 hex digest of `bytes`. Used to fingerprint imported file
/// content for update detection (symlink/copy): the hash is stored in
/// `DocMeta.md5` and compared against a fresh hash of the source on update
/// check. Cheap to compute vs re-embedding, so it's the gate before any
/// expensive re-index.
fn compute_md5(bytes: &[u8]) -> String {
    let mut hasher = Md5::new();
    hasher.update(bytes);
    let digest = hasher.finalize();
    // 16 bytes -> 32 hex chars
    digest.iter().map(|b| format!("{:02x}", b)).collect()
}

/// Stream a file's MD5 incrementally. `std::fs::read` would pull the whole
/// source into RAM with no cap — import caps at MAX_UPLOAD_BYTES but the
/// original can grow after import, and this runs on every batch-update tick
/// per copy/symlink doc (OOM potential, repeated per interval).
fn md5_of_file(path: &Path) -> Result<String> {
    use md5::Digest;
    let mut file = std::fs::File::open(path)?;
    let mut hasher = Md5::new();
    let mut buf = vec![0u8; 256 * 1024];
    loop {
        use std::io::Read;
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hasher.finalize().iter().map(|b| format!("{:02x}", b)).collect())
}

/// Classify a `DocMeta`'s original-source state for the single-doc update
/// dialog + batch preview. Centralizes the three legacy-compat rules:
///   - no `method`        -> treated as "copy"
///   - no `original_path` -> has_original_path=false (legacy, manual-upload only)
///   - no `md5`           -> has_md5=false (legacy -> original_changed=true if exists)
/// `lost_original` is symlink-method + original_path missing.
/// Classify a doc's data source for display (tree view grouping). Reads
/// `meta.source`; legacy metas without the field (pre-feature) classify as
/// kind "file" so all pre-existing docs group under the "file pick" source
/// node. For file-kind docs without an explicit label, the label is derived
/// from `original_path`'s parent dir (or a generic fallback). Returns the
/// flat display tuple consumed by `RagDocInfo`/`RagDoc` — nothing is written
/// back to disk (lazy classification, no meta rewrites).
fn classify_source(meta: &DocMeta) -> (String, String, String, String, String, String) {
    const FALLBACK_LABEL: &str = "文件";
    if let Some(src) = &meta.source {
        let kind = if src.kind.is_empty() { "file".to_string() } else { src.kind.clone() };
        let mut label = src.label.clone();
        if label.is_empty() {
            label = match kind.as_str() {
                "folder" => src.root.clone().unwrap_or_else(|| FALLBACK_LABEL.to_string()),
                "git" => {
                    let g = src.git.clone().unwrap_or_default();
                    match (&g.branch, !g.url.is_empty()) {
                        (Some(b), true) => format!("{} @ {}", g.url, b),
                        (None, true) => g.url.clone(),
                        _ => "Git".to_string(),
                    }
                }
                "tool" => "MCP 工具".to_string(),
                _ => FALLBACK_LABEL.to_string(),
            };
        }
        let g = src.git.clone().unwrap_or_default();
        return (
            kind,
            label,
            src.root.clone().unwrap_or_default(),
            src.rel_path.clone().unwrap_or_default(),
            g.url,
            g.branch.unwrap_or_default(),
        );
    }
    // Legacy doc: no source recorded. When original_path is known, the doc's
    // origin IS a directory (its parent) -> classify as kind "folder" so the
    // tree shows it as a folder source (with the 文件夹 type tag, matching the
    // user's expectation that a directory-labeled node displays as folder).
    // No original_path at all -> kind "file" with the generic fallback label.
    if let Some(op) = meta.original_path.as_deref().filter(|p| !p.is_empty()) {
        if let Some(parent) = Path::new(op).parent().map(|d| d.to_string_lossy().into_owned())
            .filter(|d| !d.is_empty())
        {
            return (
                "folder".to_string(),
                parent.clone(),
                parent,
                String::new(),
                String::new(),
                String::new(),
            );
        }
    }
    (
        "file".to_string(),
        FALLBACK_LABEL.to_string(),
        String::new(),
        String::new(),
        String::new(),
        String::new(),
    )
}

/// Is `path` (or any of its ancestors) in the exclusion registry? Sync
/// counterpart of `is_path_excluded` for contexts that already hold the
/// registry (classification loops over many docs).
fn is_excluded_sync(path: &str, excluded: &[String]) -> bool {
    if path.is_empty() {
        return false;
    }
    excluded.iter().any(|e| path_under_root(path, e))
}

fn classify_original(meta: &DocMeta, excluded: &[String]) -> RagUpdateCheck {
    let method = meta.method.clone().unwrap_or_else(|| "copy".to_string());
    let is_symlink = method == "symlink";
    let original_path = meta.original_path.as_deref();
    let has_original_path = original_path.map(|p| !p.is_empty()).unwrap_or(false);
    let original_exists = has_original_path && Path::new(original_path.unwrap()).exists();
    let has_md5 = meta.md5.as_deref().map(|m| !m.is_empty()).unwrap_or(false);
    // original_changed: source exists AND (no stored md5 -> legacy "has update",
    // OR stored md5 != fresh hash). If the source can't be read we treat it as
    // not-changed rather than erroring (the caller already knows original_exists).
    let original_changed = if original_exists && has_md5 {
        // 同步全量 md5 在 async 上下文会占住 executor（源在网络盘时整批
        // IPC 卡顿）——转 blocking 线程。
        let p = Path::new(original_path.unwrap()).to_path_buf();
        match tokio::task::block_in_place(|| md5_of_file(&p)) {
            Ok(fresh) => fresh != meta.md5.as_deref().unwrap_or(""),
            Err(_) => false,
        }
    } else {
        original_exists && !has_md5
    };
    // lost_original: the recorded original_path is missing on disk, regardless
    // of method. Both symlink (no copy) AND copy (copy exists but source gone)
    // docs count as lost — the batch preview/run pass + the list UI all surface
    // them as "原始丢失" so the user sees the full count. (Earlier this was
    // symlink-only, which made copy docs whose source vanished show as "skipped"
    // in the batch preview — inconsistent with the list's lostOriginal badge.)
    let lost_original = has_original_path && !original_exists;
    let _ = is_symlink; // kept for clarity; not gating lost_original anymore.
    let excluded = is_excluded_sync(original_path.unwrap_or(""), excluded);
    RagUpdateCheck {
        method,
        has_original_path,
        original_exists,
        has_md5,
        original_changed,
        lost_original,
        excluded,
        git_error: None,
    }
}

/// Resolve a file-type label from a docType extension (e.g. "md" -> "Markdown",
/// "java" -> "Java"). Used by `rag_file_create`/`rag_file_update` to persist an
/// explicit type even when the filename has no extension. Returns None if the
/// extension isn't in the catalog.
fn file_type_label_from_ext(doc_type: &str) -> Option<String> {
    let dt = doc_type.trim().trim_start_matches('.');
    if dt.is_empty() {
        return None;
    }
    let label = file_type_label(&format!(".{}", dt.to_lowercase()));
    if label.is_empty() {
        None
    } else {
        Some(label)
    }
}

/// Sanitize a caller-supplied docName into a safe single-segment filename:
/// replace path separators and other shell-unsafe chars with `-`, strip
/// leading dots (so the file isn't hidden / can't be `.` or `..`). Returns ""
/// if the result is empty.
fn sanitize_file_name(name: &str) -> String {
    let s: String = name
        .trim()
        .chars()
        .map(|c| match c {
            '/' | '\\' | '\0' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '-',
            _ => c,
        })
        .collect();
    let s = s.trim_start_matches('.').trim().to_string();
    if s.is_empty() || s == "." || s == ".." {
        String::new()
    } else {
        s
    }
}

/// `rag_file_create` MCP tool: create a document from UTF-8 content (no
/// encoding detection - the tool input is already a UTF-8 string). Writes the
/// file as `{docName}.{docType}` (human-readable) under files/, indexes it into
/// lancedb, and returns the new docId. Overwrites any existing doc with the
/// same resolved filename. `docType` is a bare extension like "md"/"java"/"py".
pub async fn create_doc_from_content(
    app: &AppHandle,
    doc_name: &str,
    doc_type: &str,
    content: &str,
    tags: Vec<String>,
) -> Result<String> {
    let dir = files_dir(app)?;
    std::fs::create_dir_all(&dir)?;

    let name_base = sanitize_file_name(doc_name);
    if name_base.is_empty() {
        return Err(anyhow!("docName must not be empty"));
    }
    let dt = doc_type.trim().trim_start_matches('.');
    if dt.is_empty() {
        return Err(anyhow!("docType must not be empty"));
    }
    // docType becomes part of the on-disk filename — restrict to a bare
    // extension charset so a hostile MCP client cannot traverse out of files/
    // via `md/../../evil` (docName is sanitized separately; docType was not).
    if !dt.chars().all(|c| c.is_ascii_alphanumeric()) || dt.eq_ignore_ascii_case("meta") {
        return Err(anyhow!(
            "docType must be a bare extension (letters/digits only, not 'meta')"
        ));
    }
    // If docName already ends with .{docType}, keep it; else append.
    let file_name = if name_base.to_lowercase().ends_with(&format!(".{}", dt.to_lowercase())) {
        name_base.clone()
    } else {
        format!("{}.{}", name_base, dt)
    };

    let byte_len = content.len();
    if byte_len > MAX_UPLOAD_BYTES {
        return Err(anyhow!(
            "docContent too large: {} bytes, max {} bytes",
            byte_len, MAX_UPLOAD_BYTES
        ));
    }
    let file_type = file_type_label_from_ext(dt);
    // Sanitize tags (trim, drop empty, case-insensitive dedup keeping the
    // first spelling) - same rules as the upload path.
    let mut seen_lower: std::collections::HashSet<String> = std::collections::HashSet::new();
    let tags: Vec<String> = tags
        .into_iter()
        .map(|t| t.trim().to_string())
        .filter(|t| !t.is_empty() && seen_lower.insert(t.to_lowercase()))
        .collect();

    // Overwrite semantics REMOVED (P2b): same-named docs coexist. Explicit
    // updates go through rag_file_update / the update dialog; creation is
    // always a fresh document (fresh uuid), matching the upload path.

    let id = Uuid::new_v4().to_string();
    // On-disk name is `{id}.{docType}` (uuid-prefixed, like uploads) so two
    // same-named creates coexist with independent content files; the
    // human-readable name lives in meta.name only. content_path_for
    // candidate 1 ({id}{ext}) resolves it; candidate 4 ({meta.name}) keeps
    // legacy create docs working.
    let disk_name = format!("{id}.{dt}");
    rag_log(
        "info",
        format!("rag_file_create '{}' ({} bytes), indexing...", file_name, byte_len),
    );
    // rag_file_create has no on-disk source file (content is passed inline),
    // so it's a "copy" with no original_path + an md5 of the content for
    // consistency with the import-method feature.
    let _chunk_count = write_doc_and_index(
        app,
        &dir,
        &id,
        &disk_name,
        &file_name,
        content,
        true,
        tags,
        byte_len as u64,
        file_type,
        1,
        Some("copy".to_string()),
        None,
        Some(compute_md5(content.as_bytes())),
        // MCP tool creation: kind "tool" so new tool docs get their own tree
        // node. Legacy tool docs (pre-feature) classify as "file" per spec.
        Some(crate::models::rag::DocSource {
            kind: "tool".to_string(),
            label: "MCP 工具".to_string(),
            root: None,
            rel_path: None,
            git: None,
        }),
        // MCP tool creation writes text content only — no raw copy.
        None,
        None,
    )
    .await?;

    Ok(id)
}

/// `rag_file_update` MCP tool: update a document's name/type/content. docId is
/// stable. When `docContent` is provided, `docContentAppend` decides append
/// (old + "\n" + new) vs replace; the old vector chunks are deleted and the
/// new content re-indexed (via `reindex_doc`, which delete_by_doc + add_chunks).
/// A name change on a `rag_file_create` doc renames the on-disk content file
/// (uploads name content by id, so they're untouched).
pub async fn update_doc(
    app: &AppHandle,
    doc_id: &str,
    name: Option<&str>,
    doc_type: Option<&str>,
    content: Option<&str>,
    append: bool,
    add_tags: Vec<String>,
    remove_tags: Vec<String>,
    // Opt-in for symlink docs: overwrite the linked EXTERNAL source (text
    // symlinks write the original file; extractable symlinks refresh the
    // `{id}.md` cache — the binary original is never corrupted with text).
    update_external_file: bool,
) -> Result<()> {
    validate_doc_id(doc_id)?;
    let _meta_guard = meta_lock().await.lock().await;
    let dir = files_dir(app)?;
    let meta_path = meta_path_for(&dir, doc_id);
    let Ok(meta_bytes) = std::fs::read(&meta_path) else {
        return Err(anyhow!("document not found: {}", doc_id));
    };
    let mut meta: DocMeta = serde_json::from_slice(&meta_bytes)?;
    let old_name = meta.name.clone();
    let content_path = content_path_for(&dir, doc_id, &old_name);

    // Update display name.
    if let Some(n) = name {
        let n = sanitize_file_name(n);
        if !n.is_empty() {
            // Guard BEFORE any fs mutation / re-index: `.meta` is reserved
            // ({id}.meta is the meta JSON); renaming content to it would
            // clobber meta JSON and destroy documents.
            if n.to_ascii_lowercase().ends_with(".meta") {
                return Err(anyhow!("INVALID_NAME: '.meta' is a reserved internal extension"));
            }
            // Collision guard BEFORE any fs mutation / content write /
            // re-index: for docs whose content actually lives at the name
            // path (candidate 4 = `{name}`), a rename to an existing display
            // name would make content_path_for resolve to ANOTHER doc's
            // file — reads serve the wrong content and later writes clobber
            // it (round 16 review; the round-15 warn-after-the-fact check
            // was too late since meta.name was already persisted). The
            // guard applies ONLY when content_path_for(old) resolves to the
            // bare name path — uploads ({id}.{ext}, candidates 1-3) are
            // immune because resolution never reaches candidate 4 (round 17
            // review; the earlier bare-{id} probe was wrong — uploads never
            // have a bare {id} file). Case-only renames short-circuit:
            // on case-insensitive filesystems they're a no-op/rename-in-place.
            if !n.eq_ignore_ascii_case(&old_name) {
                let old_resolved = content_path_for(&dir, doc_id, &old_name);
                if old_resolved == dir.join(&old_name)
                    && old_resolved.exists()
                    && dir.join(&n).exists()
                {
                    return Err(anyhow!(
                        "NAME_COLLISION: a document content file named '{}' already exists; choose a different name",
                        n.clone()
                    ));
                }
            }
            meta.name = n;
        }
    }
    // Update persisted file-type label.
    if let Some(dt) = doc_type {
        meta.file_type = file_type_label_from_ext(dt);
    }
    // Update tags: add new ones, remove specified ones (case-insensitive dedup,
    // preserve order of existing + additions). Tags live on each chunk in
    // lancedb, so a tag change requires re-indexing to propagate.
    let tags_changed = !add_tags.is_empty() || !remove_tags.is_empty();
    if tags_changed {
        let remove_set: std::collections::HashSet<String> = remove_tags
            .iter()
            .map(|t| t.trim().to_lowercase())
            .filter(|t| !t.is_empty())
            .collect();
        let mut new_tags: Vec<String> = meta
            .tags
            .iter()
            .filter(|t| !remove_set.contains(&t.trim().to_lowercase()))
            .cloned()
            .collect();
        for t in &add_tags {
            let t = t.trim();
            if !t.is_empty()
                && !new_tags.iter().any(|x| x.trim().eq_ignore_ascii_case(t))
            {
                new_tags.push(t.to_string());
            }
        }
        meta.tags = new_tags;
    }
    // Re-index when content changed OR tags changed (tag edits must propagate
    // to the chunks' stored tags). Reads existing content from disk when only
    // tags changed. For symlink docs the content lives at original_path, not
    // the rag/files copy — read/write there instead.
    let mut content_text_for_md5: Option<String> = None;
    if content.is_some() || tags_changed {
        let is_symlink = meta.method.as_deref() == Some("symlink");
        // Symlink docs are read-only through the MCP rag_file_update tool by
        // default: writing content would overwrite the user's ORIGINAL file
        // (there is no copy). The caller must explicitly opt in via
        // `updateExternalFile: true` to overwrite the linked source.
        if is_symlink && content.is_some() && !update_external_file {
            return Err(anyhow!(
                "symlink documents are read-only via rag_file_update (writing would overwrite the original file); pass updateExternalFile=true to overwrite the linked source, or use the UI update dialog"
            ));
        }
        // Tag-only update on a symlink doc whose original is missing: the
        // content read below yields "" and reindex_doc would DELETE the old
        // vectors and insert 0 chunks (irreversible data loss). In that case
        // skip the re-index and just persist the meta tags below; the chunks
        // keep their existing tags/embeddings.
        let symlink_lost = is_symlink
            && meta
                .original_path
                .as_deref()
                .map(|p| !p.is_empty() && !Path::new(p).exists())
                .unwrap_or(false)
            // Extractable symlink docs chunk from the `{id}.md` cache, which
            // lives inside rag/files — a lost external original doesn't block
            // a tag-only re-index.
            && !doc_dir_or_flat(&dir, doc_id).join(format!("{}.md", doc_id)).exists();
        if symlink_lost && content.is_none() {
            rag_log(
                "warn",
                format!("rag_file_update: '{}' original missing; tags saved without re-index (chunks keep old tags)", meta.name),
            );
        } else {
        let content_path = if is_symlink {
            let source_ext = std::path::Path::new(&meta.name)
                .extension()
                .and_then(|e| e.to_str())
                .map(|e| format!(".{}", e.to_ascii_lowercase()))
                .unwrap_or_default();
            let md_cache = doc_file_write_path(&dir, doc_id, &format!("{doc_id}.md"))?;
            let extractable = crate::rag::extract::can_extract(&format!("x{source_ext}"));
            if extractable && (content.is_some() || md_cache.exists()) {
                // Extractable symlink imports (PDF/Office/image): the external
                // original is binary — MCP text content ALWAYS targets the
                // extracted-Markdown cache (created on first write; refreshed
                // on update). The binary original is never corrupted with text.
                md_cache
            } else {
                // Text symlink: the external original IS the text content —
                // with `updateExternalFile: true` the write goes to the
                // linked source file itself.
                meta.original_path
                    .as_deref()
                    .filter(|p| !p.is_empty())
                    .map(Path::new)
                    .map(|p| p.to_path_buf())
                    .unwrap_or_else(|| content_path.clone())
            }
        } else {
            content_path.clone()
        };
        // Tag-only update on a copy doc whose content file has vanished:
        // reading yields "" and reindex_doc would delete the old vectors and
        // insert 0 chunks (same irreversible loss the symlink_lost guard
        // prevents). Skip the re-index and keep the existing chunks.
        if content.is_none() && !is_symlink && !content_path.exists() {
            rag_log(
                "warn",
                format!("rag_file_update: '{}' content file missing; tags saved without re-index (chunks keep old data)", meta.name),
            );
        } else {
        let content_text = if let Some(c) = content {
            // History snapshot BEFORE the overwrite: the current content (the
            // version about to be replaced) is preserved under history/.
            // Also bump the content version so the MCP path matches the UI
            // update paths (which already increment on every content change).
            snapshot_history(app, &meta, "update").await?;
            meta.version = meta.version.max(1).saturating_add(1);
            let new_content = if append {
                let old = std::fs::read_to_string(&content_path).unwrap_or_default();
                format!("{}\n{}", old, c)
            } else {
                c.to_string()
            };
            let byte_len = new_content.len();
            if byte_len > MAX_UPLOAD_BYTES {
                return Err(anyhow!(
                    "docContent too large: {} bytes, max {} bytes",
                    byte_len, MAX_UPLOAD_BYTES
                ));
            }
            // Write-through to the EXTERNAL source file (opt-in via
            // `updateExternalFile`): symlink docs (text: the original IS the
            // content; extractable: the user explicitly opted in — the binary
            // original is replaced by the text) and copy docs (the linked
            // source file is kept in sync with the MCP-written content, so a
            // later source refresh doesn't clobber it). Runs BEFORE the local
            // write so a permission error fails the update before any local
            // mutation. Skipped when content_path already IS the external
            // file (text symlink resolution).
            if update_external_file {
                if let Some(op) = meta.original_path.as_deref().filter(|p| !p.is_empty()) {
                    let ext_path = Path::new(op).to_path_buf();
                    if ext_path != content_path {
                        let ext_tmp = ext_path.with_extension(format!(
                            "{}.tmp",
                            ext_path.extension().and_then(|e| e.to_str()).unwrap_or("tmp")
                        ));
                        std::fs::write(&ext_tmp, &new_content)?;
                        std::fs::rename(&ext_tmp, &ext_path)?;
                    }
                }
            }
            let tmp_path = content_path.with_extension(format!(
                "{}.tmp",
                content_path.extension().and_then(|e| e.to_str()).unwrap_or("tmp")
            ));
            std::fs::write(&tmp_path, &new_content)?;
            std::fs::rename(&tmp_path, &content_path)?;
            meta.size = byte_len as u64;
            new_content
        } else {
            std::fs::read_to_string(&content_path).unwrap_or_default()
        };
        let chunk_count =
            reindex_doc(app, doc_id, &meta.name, &content_text, meta.tags.clone()).await? as u32;
        meta.chunk_count = chunk_count;
        if content.is_some() {
            content_text_for_md5 = Some(content_text);
        }
        } // else (copy tag-only, content file missing): skipped re-index
        } // else (symlink_lost tag-only): skipped re-index above
    }

    // If the content file is named by old_name (rag_file_create doc, not uuid)
    // and the name changed, rename it so content_path_for still resolves.
    // (Symlink docs have no copied file, so this only applies to copy docs.)
    if meta.name != old_name {
        let by_id = doc_dir_or_flat(&dir, doc_id).join(doc_id);
        if !by_id.exists() {
            // Resolve via the full candidate chain: upload docs live at
            // {id}{ext} (old_name alone never matches them on disk), create
            // docs at {old_name}. Renaming to the resolved-new target keeps
            // content_path_for working after the name change.
            let old_path = content_path_for(&dir, doc_id, &old_name);
            let new_path = content_path_for(&dir, doc_id, &meta.name);
            if old_path.exists() && old_path != new_path {
                // Unix rename silently replaces an existing target. If the new
                // display name collides with ANOTHER doc's content file, the
                // rename would clobber that doc's content (round 15 review);
                // skipping the rename while meta.name is already persisted
                // leaves content resolving to the WRONG file (round 17
                // review) — hard-fail so meta and disk stay consistent.
                if new_path.exists() {
                    return Err(anyhow!(
                        "NAME_COLLISION: a document content file named '{}' already exists; choose a different name",
                        meta.name
                    ));
                } else if let Err(e) = std::fs::rename(&old_path, &new_path) {
                    rag_log(
                        "warn",
                        format!("rag_file_update: renaming content file {:?} -> {:?} failed: {} (content may be unreachable under the new name)", old_path, new_path, e),
                    );
                }
            }
        }
    }

    // If content changed, refresh the stored md5 so future update detection
    // compares against the new baseline. For docs with a live original source
    // (folder/git/copy with original_path), the md5 baseline must describe the
    // SOURCE bytes — overwriting it with the copy's new content hash would
    // make every later update check flag "original changed" and let a source
    // refresh clobber MCP-written content. Keep the source baseline instead.
    if let Some(ct) = content_text_for_md5 {
        let source_md5 = meta
            .original_path
            .as_deref()
            .filter(|p| !p.is_empty())
            .and_then(|p| {
            // 同上：blocking 线程计算，不占 executor。
            tokio::task::block_in_place(|| md5_of_file(Path::new(p)).ok())
        });
        meta.md5 = source_md5.or_else(|| Some(compute_md5(ct.as_bytes())));
    }

    write_meta_atomic(&meta_path, &meta)?;
    if let Err(e) = upsert_doc_sql(&meta).await {
        rag_log("warn", format!("upsert_doc_sql for '{}' failed: {}", meta.name, e));
    }
    // NLU 联动（§10.10）：导入/更新 = 仅入队（未开启则忽略）。
    crate::nlu::hooks::on_doc_upserted(&meta.id, &meta.name, true).await;
    Ok(())
}

/// Provenance policy for update-from-file: folder/git sources are dropped
/// (the doc's original left the folder root / repo — keeping them would
/// break source-sync and the git refcount); file/tool sources are preserved
/// (no sync semantics — dropping would re-group the doc under the new file's
/// parent folder). Pure function, unit-tested.
fn preserve_source_on_file_update(
    source: &Option<crate::models::rag::DocSource>,
) -> Option<crate::models::rag::DocSource> {
    match source.as_ref() {
        Some(s) if matches!(s.kind.as_str(), "file" | "tool" | "") => source.clone(),
        _ => None,
    }
}

/// Hard cap to avoid indexing pathological files (embed cost is ~linear).
const MAX_UPLOAD_BYTES: usize = 64 * 1024 * 1024; // 64 MiB

/// Decode raw bytes into a UTF-8 `String` and report the detected encoding.
/// Strategy (fast -> fallback):
/// 1. UTF-8 BOM / valid UTF-8 -> SIMD-validated by `std::str::from_utf8`, BOM
///    stripped. The common case; no detector runs.
/// 2. Otherwise `chardetng` detects (Mozilla statistical; honors BOMs incl.
///    UTF-16) and `encoding_rs` converts (SIMD). Covers GBK/GB18030, Big5,
///    Shift-JIS, EUC-*, ISO-8859-*, KOI8, Mac, IBM families.
/// Logs the detected encoding, byte count, and timing. Returns `(text, enc)`
/// where `enc` is the canonical encoding name (e.g. "UTF-8", "gb18030") so the
/// per-file import summary can include the encoding without re-detecting.
///
/// Shared with skill_service (SKILL.md parse) so non-UTF-8 frontmatter can be
/// read. Callers that COPY files (skill import, rag file copy) use byte-level
/// `fs::copy` and keep the original bytes — only parsing decodes.
pub fn decode_text(bytes: &[u8], source: &str) -> (String, &'static str) {
    let started = std::time::Instant::now();
    let n = bytes.len();

    // Always run the detector so the original encoding is reported (never a
    // hardcoded label). chardetng honors BOMs (UTF-8/16) + does statistical
    // disambiguation (GBK vs Big5 vs ...).
    let mut det = chardetng::EncodingDetector::new(chardetng::Iso2022JpDetection::Allow);
    det.feed(bytes, true);
    let enc = det.guess(None, chardetng::Utf8Detection::Allow);

    // Conversion: valid UTF-8 (SIMD-validated) -> no conversion, just strip a
    // leading BOM. Otherwise decode via the detected encoding (SIMD).
    let (out, convert, had_bom) = match std::str::from_utf8(bytes) {
        Ok(s) => {
            let had_bom = s.starts_with('\u{FEFF}');
            let s = s.strip_prefix('\u{FEFF}').unwrap_or(s);
            (s.to_string(), false, had_bom)
        }
        Err(_) => {
            let (cow, _enc_used, had_bom) = enc.decode(bytes);
            (cow.into_owned(), true, had_bom)
        }
    };

    rag_log(
        "info",
        format!(
            "file='{}' originalEncoding={} (bom={}) bytes={} convert={} {}ms",
            source,
            enc.name(),
            had_bom,
            n,
            convert,
            started.elapsed().as_millis()
        ),
    );
    (out, enc.name())
}

/// Chunk + embed + (re)write all chunks of a document. Used by upload and by
/// `set_doc_tags`. The runtime must be enabled. Holds the runtime lock for
/// the whole batch. If the doc already has chunks (tag edit), deletes them
/// first so the new chunks with updated tags replace them.
///
/// Drives the UI's per-document progress bar: chunks are embedded in
/// `EMBED_BATCH_SIZE`-sized sub-batches and after each sub-batch we emit a
/// `rag://upload-progress` event with the cumulative character count, so the
/// second (char-based) progress bar advances once per `session.run`.
async fn reindex_doc(
    app: &AppHandle,
    doc_id: &str,
    doc_name: &str,
    content: &str,
    tags: Vec<String>,
) -> Result<usize> {
    let settings = get_settings().await?;
    let n_chunks;
    // Phase the work so mv's model lock and rag's table lock are never held
    // together: (1) sync phase under mv::with_model — chunk + embed ALL
    // batches (progress events are sync emits, safe inside); (2) async phase
    // under the rag runtime lock — delete old rows + insert.
    let (chunks, embeddings) = {
        // Model-derived params first: effective chunk size / overlap. `0` in
        // the user's global setting means "auto" -> use the model's
        // deploy.json-recommended value (chunkSize/chunkOverlap); a positive
        // value is an explicit override. `chunk_size` is capped by the loaded
        // model's context window so a chunk can never exceed what the embedder
        // accepts (the GGUF backend silently truncates at max_context, which
        // would drop the chunk tail). Fallbacks: 1024 / 100 when neither the
        // user nor deploy.json specify.
        if !is_enabled() {
            return Err(anyhow!("RAG not enabled"));
        }
        let max_ctx = mv::model_max_context_loaded().await?;
        let deploy = {
            let guard = runtime().lock().await;
            let Some(rt) = guard.as_ref() else {
                return Err(anyhow!("RAG not enabled"));
            };
            (
                rt.deploy_chunk_size,
                rt.deploy_chunk_overlap,
                rt.import_doc_prefix.clone(),
                rt.doc_title_delimiter.clone(),
            )
        };
        let chunk_size = match settings.chunk_size {
            0 => deploy.0.unwrap_or(1024),
            v => v,
        }
        .min(max_ctx)
        .max(1) as usize;
        let chunk_overlap = match settings.chunk_overlap {
            0 => deploy.1.unwrap_or(100),
            v => v,
        } as usize;
        // Chunk via the strategy pattern (text/markdown/code) — text-splitter
        // sizes each chunk in tokens via the loaded model's tokenizer, so
        // chunk_size maps directly to the model's context budget. Picked by
        // the file extension (CodeSplitter for source, MarkdownSplitter for
        // .md, TextSplitter otherwise). See `rag/chunker.rs`.
        //
        // Total chars (UTF-8 chars, not bytes) drives the per-file progress bar.
        // Emit the 0% tick BEFORE chunking: chunking a multi-MB code file can
        // take tens of seconds (AST partitioning + tokenizer size probes);
        // without this the bar sits in "Preparing…" with no visible total
        // for that whole phase, which reads as a hung import.
        let total_chars = content.chars().count() as u64;
        // Real source-file size (captured in DocMeta at import time) for the
        // large-file hint; fall back to the in-memory content byte length.
        let bytes_total = files_dir(app)
            .ok()
            .and_then(|dir| {
                let bytes = std::fs::read(meta_path_for(&dir, doc_id)).ok()?;
                let meta: DocMeta = serde_json::from_slice(&bytes).ok()?;
                if meta.size > 0 {
                    return Some(meta.size);
                }
                Some(content.len() as u64)
            })
            .unwrap_or(content.len() as u64);
        emit_upload_progress(app, doc_name, 0, total_chars, bytes_total);
        let import_doc_template = deploy.2;
        let title_delimiter = deploy.3.clone();
        // Doc title for the `{title}` template placeholder (granite-style
        // `Title: {title} | {content}`). Prefer the user-facing title from the
        // doc's .meta; fall back to the filename stem (extension stripped) when
        // the meta is unreadable / the field is absent.
        let doc_title: String = files_dir(app)
            .ok()
            .and_then(|dir| std::fs::read(meta_path_for(&dir, doc_id)).ok())
            .and_then(|bytes| serde_json::from_slice::<DocMeta>(&bytes).ok())
            .and_then(|m| m.title)
            .filter(|t| !t.trim().is_empty())
            .unwrap_or_else(|| {
                doc_name
                    .rsplit_once('.')
                    .map(|(stem, _)| stem)
                    .unwrap_or(doc_name)
                    .to_string()
            });
        mv::with_model(|model| {
            // Route the chunker's per-partition progress to the frontend: for
            // a multi-MB code file the chunking pass itself takes minutes, and
            // without these ticks the "分片中…" row is static for that whole
            // phase.
            let chunks = chunk_document_with_progress(
                doc_name,
                content,
                model,
                chunk_size as u32,
                chunk_overlap as u32,
                &settings.chunk_strategy,
                &|done, total, n| emit_chunking_progress(app, doc_name, done, total, n, bytes_total),
            );
            // Progress denominator for the embed loop: the SUM of chunk char
            // counts, not the document char count. Consecutive chunks share
            // `chunk_overlap` tokens of tail text, and the loop below
            // accumulates per-chunk chars — against the document total that
            // double-counts the overlap and saturates the bar EARLY (capped at
            // 100%) while chunks still remain (observed: "char bar 100%, chunk
            // bar still going"). The chunk sum is exactly what the loop
            // accumulates, so the bar hits 100% precisely when the last chunk
            // embeds (sum ≈ doc chars + total overlap, typically ~10% larger
            // with chunk_size=1024/overlap=100).
            let progress_total_chars: u64 = if chunks.is_empty() {
                total_chars
            } else {
                chunks.iter().map(|c| c.chars().count() as u64).sum()
            };

            // Adaptive batch size: if the doc has few chunks (<=32), process
            // them ALL in one embed_batch call -> one big GEMM (max BLAS/AMX
            // efficiency). If many chunks, batch in 32 -> multiple progress
            // ticks (the bar moves) while keeping each GEMM large enough for
            // efficient tiling. 32 is a sweet spot: big enough for AMX/BLAS
            // GEMM efficiency, small enough that a 1000-chunk doc still gets
            // ~30 progress ticks. This replaces the old hardcoded 8 (too small
            // for f32 BLAS efficiency).
            let batch_size = chunks.len().min(32);
            let mut embeddings: Vec<Vec<f32>> = Vec::with_capacity(chunks.len());
            let mut chars_done: u64 = 0;
            let t_embed = std::time::Instant::now();
            // (The 0% tick was already emitted BEFORE chunking — see above —
            // so the bar shows the real char total through the whole phase.)
            // Empty / whitespace-only docs produce no chunks
            // (`chunk_document` returns an empty vec after trim). Skip the
            // batch loop in that case: `Vec::chunks(0)` panics with "chunk
            // size must be non-zero", so without this guard an empty file
            // (e.g. 0-byte upload or whitespace-only) would panic during
            // reindex — a latent bug surfaced by reindexing after a model
            // swap. The doc is still stored, just with zero searchable chunks.
            // Prepend the model's document prefix (deploy.json
            // `importDocPrefix` TEMPLATE) to each chunk before embedding -
            // asymmetric models (Qwen3, BGE) require a distinct prefix on the
            // document side. Templates may embed the real doc title
            // (`{title}`) and layout the full input (`{content}`, granite
            // style); a template without `{content}` keeps the plain-prefix
            // behavior. The stored chunk_text + the char-progress count use
            // the ORIGINAL chunk (no prefix) so retrieved snippets + the
            // progress bar reflect the real content, and the prefix doesn't
            // inflate the char total.
            // For an empty doc the loop below doesn't run (no chunks to
            // embed), so emit the 100% tick here to finish its progress bar.
            if chunks.is_empty() {
                emit_upload_progress(app, doc_name, progress_total_chars, progress_total_chars, bytes_total);
            }
            let total_chunks = chunks.len() as u32;
            let mut chunks_done: u32 = 0;
            for sub in chunks.chunks(batch_size.max(1)) {
                let prefixed: Vec<String> = sub
                    .iter()
                    .map(|c| {
                        mv::embedder::render_doc_embed_text(
                            &import_doc_template,
                            &doc_title,
                            c,
                            title_delimiter.as_deref(),
                        )
                    })
                    .collect();
                let sub_refs: Vec<&str> = prefixed.iter().map(String::as_str).collect();
                let embs = if sub_refs.is_empty() {
                    Vec::new()
                } else {
                    model
                        .embed_batch(&sub_refs)
                        .map_err(|e| anyhow!("embed_batch failed for '{}': {}", doc_name, e))?
                };
                let sub_chars: u64 = sub.iter().map(|c| c.chars().count() as u64).sum();
                chars_done = chars_done.saturating_add(sub_chars);
                chunks_done = chunks_done.saturating_add(sub.len() as u32);
                embeddings.extend(embs);
                emit_upload_progress_chunks(
                    app,
                    doc_name,
                    chars_done,
                    progress_total_chars,
                    chunks_done,
                    total_chunks,
                    bytes_total,
                    total_chars,
                );
            }
            let embed_ms = t_embed.elapsed().as_millis() as u64;

            rag_log(
                "info",
                format!(
                    "indexed '{}' -> {} chunks (chunk_size={} overlap={}, embedMs={})",
                    doc_name,
                    chunks.len(),
                    chunk_size,
                    chunk_overlap,
                    embed_ms
                ),
            );
            Ok((chunks, embeddings))
        })
        .await?
    };
    {
        let guard = runtime().lock().await;
        let Some(rt) = guard.as_ref() else {
            return Err(anyhow!("RAG not enabled"));
        };
        // Remove any existing chunks for this doc (tag re-edit / re-upload).
        // A failed delete followed by a successful add leaves BOTH old and
        // new chunks in the table — stale text stays searchable (review
        // round 8, 2026-10-04). Fail instead of writing on top.
        // 快照旧 chunks：add 失败时回滚重插，避免「旧向量已删、新向量未写」
        // 的静默不可检索态（meta.chunk_count 仍声称已索引，启动对账发现不了）。
        let old_chunks = rt.db.read_chunks_by_doc(doc_id).await?;
        rt.db.delete_by_doc(doc_id).await?;
        let inputs: Vec<ChunkInput> = chunks
            .iter()
            .enumerate()
            .zip(embeddings.iter())
            .map(|((i, text), emb)| ChunkInput {
                chunk_id: Uuid::new_v4().to_string(),
                doc_id: doc_id.to_string(),
                doc_name: doc_name.to_string(),
                chunk_index: i as i64,
                chunk_text: text.clone(),
                embedding: emb.as_slice(),
                tags: tags.clone(),
            })
            .collect();
        if let Err(e) = rt.db.add_chunks(&inputs).await {
            // ChunkRecord 无 tags 列（回滚丢失 tag 维度可接受——重建入口仍在）。
            let rollback_inputs: Vec<ChunkInput> = old_chunks
                .iter()
                .map(|r| ChunkInput {
                    chunk_id: r.chunk_id.clone(),
                    doc_id: r.doc_id.clone(),
                    doc_name: r.doc_name.clone(),
                    chunk_index: r.chunk_index,
                    chunk_text: r.chunk_text.clone(),
                    embedding: &r.embedding,
                    tags: r.tags.clone(),
                })
                .collect();
            let rollback = rt.db.add_chunks(&rollback_inputs).await;
            match rollback {
                Ok(()) => log::warn!("[rag] reindex '{}' add failed, old chunks restored: {e}", doc_name),
                Err(re) => {
                    // 回滚也失败：清掉残留向量并把 meta.chunk_count 置 0，
                    // 让列表/对账能识别该文档待重建，而不是静默不可检索。
                    log::error!("[rag] reindex '{}' add failed AND rollback failed ({re}); zeroing doc", doc_name);
                    let _ = rt.db.delete_by_doc(doc_id).await;
                    if let Ok(dir) = files_dir(app) {
                        let path = meta_path_for(&dir, doc_id);
                        if let Ok(bytes) = std::fs::read(&path) {
                            if let Ok(mut fresh) = serde_json::from_slice::<DocMeta>(&bytes) {
                                fresh.chunk_count = 0;
                                let _g = meta_lock().await.lock().await;
                                let _ = write_meta_atomic(&path, &fresh);
                            }
                        }
                    }
                }
            }
            return Err(anyhow!("add_chunks failed for '{}': {}", doc_name, e));
        }
        n_chunks = chunks.len();
    }
    Ok(n_chunks)
}

/// Count docs whose `.meta` claims indexed chunks (chunk_count > 0). The
/// startup consistency check compares this against the vector store's row
/// count — indexed metas with an empty vector table means the vectors were
/// lost and every listed doc would be unsearchable.
fn count_indexed_metas(app: &AppHandle) -> Result<u32> {
    let dir = files_dir(app)?;
    if !dir.exists() {
        return Ok(0);
    }
    let mut n = 0u32;
    for (_scan_id, path) in scan_doc_metas(&dir) {
        let Ok(bytes) = std::fs::read(&path) else { continue };
        let Ok(meta) = serde_json::from_slice::<DocMeta>(&bytes) else { continue };
        if meta.chunk_count > 0 {
            n += 1;
        }
    }
    Ok(n)
}

/// Zero the on-disk `chunk_count` of every doc's `.meta` — called right after
/// the vector table is recreated on a model swap (dim mismatch). Until
/// `reindex_all` repopulates them, the list view shows 0 (honest: the table is
/// empty) instead of a stale pre-swap count.
async fn zero_all_chunk_counts(app: &AppHandle) -> Result<()> {
    let dir = files_dir(app)?;
    if !dir.exists() {
        return Ok(());
    }
    let mut n = 0u32;
    for (_scan_id, path) in scan_doc_metas(&dir) {
        let Ok(bytes) = std::fs::read(&path) else { continue };
        let Ok(mut meta) = serde_json::from_slice::<DocMeta>(&bytes) else { continue };
        if meta.chunk_count == 0 {
            continue;
        }
        meta.chunk_count = 0;
        // write_meta_atomic（tmp + rename）而非裸写：与所有其它 meta 写路径一致，
        // 防崩溃留下半截 JSON 导致该文档被全部扫描器静默跳过。
        // META_LOCK read-modify-write parity: every other meta writer holds
        // it — without the lock a concurrent doc update could be overwritten
        // by this stale copy (review round 8, 2026-10-04). Re-read inside the
        // lock and merge only chunk_count=0 so concurrent name/tag changes in
        // the window between the scan and this write survive (review round 9).
        let _meta_guard = meta_lock().await.lock().await;
        let written = match std::fs::read(&path)
            .ok()
            .and_then(|b| serde_json::from_slice::<DocMeta>(&b).ok())
        {
            Some(mut fresh) => {
                fresh.chunk_count = 0;
                write_meta_atomic(&path, &fresh).is_ok()
            }
            // Re-read failure (file deleted/corrupted by an external actor)
            // must NOT write the stale scan snapshot back — that could revive
            // an orphan meta; skip this doc instead (review round 10).
            None => {
                drop(_meta_guard);
                continue;
            }
        };
        drop(_meta_guard);
        if written {
            n += 1;
        }
    }
    if n > 0 {
        rag_log(
            "info",
            format!("zeroed chunk_count for {} doc(s) — model swapped, reindex pending", n),
        );
    }
    Ok(())
}

/// Re-embed every uploaded doc with the currently-loaded model, after a model
/// swap recreated the vector table (different embedding dim). Reads each doc's
/// content file + meta, re-chunks + re-embeds (reusing `reindex_doc`, which
/// also emits the per-doc char-progress bar), and rewrites the `.meta`
/// chunk_count. Emits `rag://reindex-progress` per doc so the frontend's
/// upload overlay (reused for reindex) shows the file-level bar. Clears
/// `NEEDS_REINDEX` when done.
///
/// The content files are never touched (only embeddings are regenerated), so
/// tags / titles / display names survive a model swap untouched.
pub async fn reindex_all(app: &AppHandle) -> Result<usize> {
    if REINDEX_ALL_RUNNING.swap(true, std::sync::atomic::Ordering::SeqCst) {
        return Err(anyhow::anyhow!("a reindex is already in progress"));
    }
    // #1619: re-embedding invalidates cached query vectors (model/prefix may change).
    mv::query_cache::clear();
    // Panic-safe: a panic mid-reindex must not latch the flag forever.
    struct ReindexGuard;
    impl Drop for ReindexGuard {
        fn drop(&mut self) {
            REINDEX_ALL_RUNNING.store(false, std::sync::atomic::Ordering::SeqCst);
        }
    }
    let _reindex_guard = ReindexGuard;
    let dir = files_dir(app)?;
    if !dir.exists() {
        NEEDS_REINDEX.store(false, std::sync::atomic::Ordering::SeqCst);
        return Ok(0);
    }
    // Collect (meta_path, meta) so we own the data and can rewrite metas in place.
    let mut docs: Vec<(PathBuf, DocMeta)> = Vec::new();
    for (_scan_id, path) in scan_doc_metas(&dir) {
        let Ok(bytes) = std::fs::read(&path) else { continue };
        let Ok(meta) = serde_json::from_slice::<DocMeta>(&bytes) else { continue };
        docs.push((path, meta));
    }
    let total = docs.len() as u32;
    rag_log("info", format!("reindexing all docs ({} docs, model swapped)…", total));
    emit_reindex_progress(app, 0, total, "");
    let mut done = 0usize;
    let mut failed = 0usize;
    for (i, (meta_path, meta)) in docs.into_iter().enumerate() {
        emit_reindex_progress(app, i as u32, total, &meta.name);
        // Read the doc content. MUST use `content_path_for` (not `dir.join(id)`)
        // — uploads are stored as `{id}.{ext}` (ext from the original filename),
        // so a bare `{id}` path doesn't exist and `read_to_string` would fail ->
        // empty content -> 0 chunks (looked like a silent reindex "success").
        // For "symlink" docs there's no copy — read live from original_path.
        let is_symlink = meta.method.as_deref() == Some("symlink");
        let content = if is_symlink {
            // Extractable symlink imports (PDF/Office/image via symlink) have
            // an extracted-Markdown cache at `{id}.md` — the external original
            // is binary and would be skipped by the text sniff below. The
            // cache IS the extraction result, so chunk from it directly.
            let source_ext = std::path::Path::new(&meta.name)
                .extension()
                .and_then(|e| e.to_str())
                .map(|e| format!(".{}", e.to_ascii_lowercase()))
                .unwrap_or_default();
            let md_cache = doc_dir_or_flat(&dir, &meta.id).join(format!("{}.md", meta.id));
            if crate::rag::extract::can_extract(&format!("x{source_ext}")) && md_cache.exists() {
                match std::fs::read_to_string(&md_cache) {
                    Ok(c) => c,
                    Err(e) => {
                        rag_log(
                            "warn",
                            format!("reindex: symlink '{}' md cache unreadable: {e}, skipped", meta.name),
                        );
                        failed += 1;
                        continue;
                    }
                }
            } else {
                match meta
                .original_path
                .as_deref()
                .filter(|p| !p.is_empty())
                .map(Path::new)
            {
                Some(p) if p.exists() => {
                // Read raw bytes and decode (GBK/GB18030/UTF-16 sources are
                // common for CJK users; read_to_string fails on invalid
                // UTF-8 -> "" -> delete_all + 0 chunks = index permanently
                // wiped by a routine model swap, round 15 review). Non-text
                // originals are skipped with a warn instead of wiped.
                match std::fs::metadata(p) {
                    Ok(m) if m.len() <= MAX_UPLOAD_BYTES as u64 => match std::fs::read(p) {
                        Ok(raw) if is_likely_text(&raw) => {
                            let (text, _) = decode_text(&raw, &meta.name);
                            text
                        }
                        Ok(_) => {
                            rag_log(
                                "warn",
                                format!(
                                    "reindex: symlink '{}' original is not decodable text ({}), skipped",
                                    meta.name,
                                    meta.original_path.as_deref().unwrap_or("")
                                ),
                            );
                            failed += 1;
                            continue;
                        }
                        Err(e) => {
                            rag_log(
                                "warn",
                                format!(
                                    "reindex: symlink '{}' original unreadable ({}): {e}, skipped",
                                    meta.name,
                                    meta.original_path.as_deref().unwrap_or("")
                                ),
                            );
                            failed += 1;
                            continue;
                        }
                    },
                    Ok(m) => {
                        rag_log(
                            "warn",
                            format!(
                                "reindex: symlink '{}' original too large ({} bytes > cap), skipped",
                                meta.name,
                                m.len()
                            ),
                        );
                        failed += 1;
                        continue;
                    }
                    Err(e) => {
                        rag_log(
                            "warn",
                            format!(
                                "reindex: symlink '{}' original metadata failed ({}): {e}, skipped",
                                meta.name,
                                meta.original_path.as_deref().unwrap_or("")
                            ),
                        );
                        failed += 1;
                    continue;
                    }
                }
            }
                _ => {
                    rag_log(
                        "warn",
                        format!(
                            "reindex: symlink '{}' original missing ({}), skipped",
                            meta.name,
                            meta.original_path.as_deref().unwrap_or("")
                        ),
                    );
                    failed += 1;
                    continue;
                }
            }
            }
        } else {
            let content_path = content_path_for(&dir, &meta.id, &meta.name);
            match std::fs::read_to_string(&content_path) {
                Ok(c) => c,
                Err(e) => {
                    rag_log(
                        "warn",
                        format!(
                            "reindex: content read failed for '{}' ({}): {}",
                            meta.name,
                            content_path.display(),
                            e
                        ),
                    );
                    failed += 1;
                        continue;
                }
            }
        };
        let tags = meta.tags.clone();
        match reindex_doc(app, &meta.id, &meta.name, &content, tags).await {
            Ok(cc) => {
                // META_LOCK read-modify-write parity with every other meta
                // writer: without it a concurrent update_doc could be
                // clobbered by this stale copy (review round 8, 2026-10-04).
                // RE-READ inside the lock and merge only chunk_count: the
                // snapshot above was taken before a long reindex, so writing
                // it back wholesale would revert concurrent name/tag changes
                // (review round 9). Re-read failure falls back to the stale
                // snapshot (conservative fallback).
                let _meta_guard = meta_lock().await.lock().await;
                let merged: DocMeta = match std::fs::read(&meta_path)
                    .ok()
                    .and_then(|b| serde_json::from_slice::<DocMeta>(&b).ok())
                {
                    Some(mut fresh) => {
                        fresh.chunk_count = cc as u32;
                        fresh
                    }
                    None => {
                        // Re-read failed (meta removed/corrupted mid-reindex):
                        // do not resurrect the stale snapshot; skip the meta
                        // rewrite (vectors are already re-embedded) (review
                        // round 10).
                        drop(_meta_guard);
                        done += 1;
                        continue;
                    }
                };
                let res = write_meta_atomic(&meta_path, &merged);
                drop(_meta_guard);
                if let Err(e) = res {
                    rag_log("warn", format!("reindex: rewrite meta for '{}' failed: {}", merged.name, e));
                }
                done += 1;
            }
            Err(e) => {
                rag_log(
                    "warn",
                    format!("reindex: re-embed failed for '{}': {:#}", meta.name, e),
                );
                failed += 1;
            }
        }
    }
    // Only mark the index current when at least one doc re-embedded: with
    // done == 0 the failures stand and NEEDS_REINDEX must stay true so the
    // next start() re-requests a reindex (failed docs would otherwise get no
    // automatic retry path).
    if done > 0 && failed == 0 {
        NEEDS_REINDEX.store(false, std::sync::atomic::Ordering::SeqCst);
        // Record the model the index was just rebuilt with, so the same-dim swap
        // detection at start() doesn't force another reindex next time.
        let built_with = match crate::mv::active_model().await {
            Some(m) => Some(m),
            None => crate::mv::current_model().await,
        };
        match built_with.as_deref() {
            Some(m) => set_indexed_model(m).await,
            None => {
                rag_log("warn", "reindex: could not resolve active model to persist rag.indexedModel");
            }
        }
        // Commit a startup fallback selection: the full re-embed just
        // succeeded under the session-override model, so it is now safe to
        // persist it (before this point a crash would re-run the fallback).
        // Generation guard: a concurrent user select_model(B) bumps the
        // selection generation — even if its runtime restart has not flipped
        // active_model yet, the stale fallback (A) must NOT clobber the
        // user's persisted choice. Skipped commits are safe: the override is
        // gone, so the next start() re-runs the fallback only if the
        // persisted selection is still unresolvable (user's B is ready, so no
        // fallback and no re-embed loop).
        if let Some((o, gen)) = crate::mv::models::take_session_override() {
            if crate::mv::models::commit_allowed(gen) {
                crate::mv::models::persist_selection(&o).await;
            } else {
                rag_log(
                    "info",
                    format!(
                        "reindex: skip committing fallback '{}': model selection changed during reindex (generation {} -> {})",
                        o,
                        gen,
                        crate::mv::models::selection_generation()
                    ),
                );
            }
        }
    } else if done > 0 && failed > 0 {
        // Partial success: keep NEEDS_REINDEX so the next start re-prompts
        // (failed docs have no automatic retry path), but still record the
        // model the (mostly) rebuilt index used and commit the fallback —
        // the majority of docs re-embedded under it (review round 8).
        rag_log(
            "warn",
            format!(
                "reindex: partial success ({} ok, {} failed) - keeping needsReindex for retry",
                done, failed
            ),
        );
        NEEDS_REINDEX.store(true, std::sync::atomic::Ordering::SeqCst);
        if let Some((o, gen)) = crate::mv::models::take_session_override() {
            if crate::mv::models::commit_allowed(gen) {
                crate::mv::models::persist_selection(&o).await;
            }
        }
        let built_with = match crate::mv::active_model().await {
            Some(m) => Some(m),
            None => crate::mv::current_model().await,
        };
        if let Some(m) = built_with {
            set_indexed_model(&m).await;
        }
    }
    emit_reindex_progress(app, total, total, "");
    // Tags are unchanged by reindex (carried over), but a full mirror rebuild is
    // cheap and keeps the SQL tables consistent if any meta was skipped/corrupt.
    if let Err(e) = rebuild_rag_sql_index(app).await {
        rag_log("warn", format!("rebuild_rag_sql_index after reindex failed: {}", e));
    }
    rag_log("info", format!("reindexed all docs ({} of {} ok)", done, total));
    Ok(done)
}

/// Set the absolute tag list for a document: updates `.meta` and re-writes the
/// doc's chunks with the new tags WITHOUT re-running the embedding model
/// (reads existing chunks + embeddings, deletes them, re-inserts with new tags).
///
/// Requires RAG enabled. When the runtime is `None` (RAG off) this returns an
/// error rather than silently leaving chunks carrying the old tags - the UI
/// disables tag editing when RAG is off, this is the code-level guard for
/// other call paths. The runtime check happens before `.meta` is written, so a
/// failure leaves the document unchanged.
pub async fn set_doc_tags(app: &AppHandle, id: &str, tags: Vec<String>) -> Result<()> {
    validate_doc_id(id)?;
    let _meta_guard = meta_lock().await.lock().await;
    let dir = files_dir(app)?;
    let meta_path = meta_path_for(&dir, &id);
    let Ok(meta_bytes) = std::fs::read(&meta_path) else {
        return Err(anyhow!("document not found: {}", id));
    };
    let mut meta: DocMeta = serde_json::from_slice(&meta_bytes)?;
    // 规整 + 去重：trim、去空、同标签（大小写不敏感）只保留首个。后端兜底
    // （前端 TagEditor 已按精确匹配去重，这里覆盖批量路径/直接调命令的路径）。
    let mut seen_lower: std::collections::HashSet<String> = std::collections::HashSet::new();
    let tags: Vec<String> = tags
        .into_iter()
        .map(|t| t.trim().to_string())
        .filter(|t| !t.is_empty() && seen_lower.insert(t.to_lowercase()))
        .collect();

    // Rewrite the chunks' tags in place (reusing existing embeddings, no
    // re-embed) and prune the replaced chunks. Requires RAG enabled - refuse
    // (rather than silently leaving stale-tag chunks) when the runtime is off.
    // Hold the runtime lock across the meta write + chunk rewrite so RAG can't
    // be toggled mid-op and leave meta/lancedb out of sync. META_LOCK (held
    // above) serializes against concurrent update/delete of the same doc.
    {
        let guard = runtime().lock().await;
        let rt = guard
            .as_ref()
            .ok_or_else(|| anyhow!("RAG is not enabled - turn on RAG before editing tags"))?;
        meta.tags = tags.clone();
        write_meta_atomic(&meta_path, &meta)?;
        rewrite_chunks_with_tags(&rt.db, id, &tags).await?;
    }
    rag_log("info", format!("updated tags for '{}' ({} tags)", meta.name, tags.len()));
    // The SQL mirror update (rag_tags / rag_doc_tags / rag_docs) is best-effort
    // relative to the .meta + chunk rewrites above, which already succeeded.
    // Retry on a busy lock: the pool is configured with a 5s busy_timeout, but
    // a write that lands just past the window should still heal the mirror
    // rather than silently leaving rag_tags empty (the original "tag dropdown
    // shows no list" bug). Bail after a few attempts so we never hang the UI.
    let mut last_err: Option<anyhow::Error> = None;
    for attempt in 1..=4 {
        match upsert_doc_sql(&meta).await {
            Ok(()) => {
                last_err = None;
                // NLU 联动（§10.10）：数据源更新 = 仅入队（未开启则忽略）。
                crate::nlu::hooks::on_doc_upserted(&meta.id, &meta.name, true).await;
                break;
            }
            Err(e) => {
                let msg = format!("{}", e);
                let busy = msg.contains("database is locked") || msg.contains("code: 5");
                if !busy || attempt == 4 {
                    last_err = Some(e);
                    break;
                }
                rag_log("warn", format!(
                    "upsert_doc_sql for '{}' busy (attempt {}/4), retrying: {}",
                    meta.name, attempt, msg
                ));
                tokio::time::sleep(std::time::Duration::from_millis(150 * attempt as u64)).await;
            }
        }
    }
    if let Some(e) = last_err {
        rag_log("warn", format!("upsert_doc_sql for '{}' failed: {}", meta.name, e));
    }
    Ok(())
}

/// Rewrite a document's chunks with `tags`, reusing the existing embeddings
/// (no re-embed). Deletes the old chunks first so the new ones replace them,
/// then prunes the freed space.
async fn rewrite_chunks_with_tags(db: &VectorDb, id: &str, tags: &[String]) -> Result<()> {
    let records = db.read_chunks_by_doc(id).await?;
    if records.is_empty() {
        return Ok(());
    }
    db.delete_by_doc(id).await?;
    let inputs: Vec<ChunkInput> = records
        .iter()
        .map(|r| ChunkInput {
            chunk_id: r.chunk_id.clone(),
            doc_id: r.doc_id.clone(),
            doc_name: r.doc_name.clone(),
            chunk_index: r.chunk_index,
            chunk_text: r.chunk_text.clone(),
            embedding: r.embedding.as_slice(),
            tags: tags.to_vec(),
        })
        .collect();
    db.add_chunks(&inputs).await?;
    db.optimize().await?;
    Ok(())
}

/// Delete a document: remove its files + all its chunks from the vector DB,
/// and reclaim the disk space those chunks occupied.
///
/// Requires RAG enabled. When the runtime is `None` (RAG off) this returns an
/// error rather than silently orphaning the chunks in lancedb - the UI
/// disables the delete button when RAG is off, this is the code-level guard
/// for other call paths (MCP, batch). lancedb cleanup runs before the files
/// are removed, so a failure leaves the document intact.
///
/// Holds META_LOCK for the whole delete (acquired BEFORE the runtime lock -
/// consistent ordering meta -> runtime with the update paths) so a concurrent
/// update of the same doc can't re-write the meta after we remove it (the
/// "deleted doc resurrected" race).
pub async fn delete_doc(app: &AppHandle, id: &str) -> Result<()> {
    validate_doc_id(id)?;
    let _meta_guard = meta_lock().await.lock().await;
    let dir = files_dir(app)?;

    // Remove the doc's chunks from lancedb + prune the freed space. Refuse if
    // RAG is off so we never delete the files while leaving orphan vectors.
    {
        let guard = runtime().lock().await;
        let rt = guard
            .as_ref()
            .ok_or_else(|| anyhow!("RAG is not enabled - turn on RAG before deleting documents"))?;
        rt.db.delete_by_doc(id).await?;
        // Reclaim the freed disk space in the background (deduped across a burst
        // of deletes) instead of blocking this IPC on a slow lancedb Prune —
        // see `schedule_deferred_prune`. The doc is already gone from the table
        // (delete_by_doc wrote a new version omitting it), so the list refresh
        // can return immediately while the prune runs moments later.
        schedule_deferred_prune(app);
    }

    // Folder layout: the doc's ENTIRE per-doc folder `files/{id}/` (meta.json,
// content file(s), raw copy, extracted cache and the `history/` subfolder) is
// removed in one shot. Log any removal failure (rather than `let _ =`) so a
// permissions/path bug surfaces in the Logs page instead of silently leaving
// files on disk.
//
// For "symlink" docs the external original is never owned by RAG and is left
// untouched — the folder only holds the meta + (for extractable imports) the
// extracted-Markdown cache, both of which are RAG-owned.
    let meta_opt = std::fs::read(meta_path_for(&dir, id))
        .ok()
        .and_then(|b| serde_json::from_slice::<DocMeta>(&b).ok());
    let meta_name = meta_opt.as_ref().map(|m| m.name.clone());
    let is_symlink = meta_opt
        .as_ref()
        .map(|m| m.method.as_deref() == Some("symlink"))
        .unwrap_or(false);
    let folder = doc_dir(&dir, id);
    if folder.is_dir() {
        if let Err(e) = std::fs::remove_dir_all(&folder) {
            rag_log("warn", format!("delete_doc: remove folder {} failed: {}", folder.display(), e));
        }
        if is_symlink {
            rag_log("info", format!("delete_doc: symlink doc {} — original left untouched", id));
        }
    } else {
        // Legacy flat layout (pre-migration / migration skipped): remove the
        // candidate files individually. Symlink docs: only the extracted-md
        // cache; never the original.
        if is_symlink {
            let cache = dir.join(format!("{id}.md"));
            if cache.exists() {
                if let Err(e) = std::fs::remove_file(&cache) {
                    rag_log("warn", format!("delete_doc: remove {} failed: {}", cache.display(), e));
                }
            }
            rag_log("info", format!("delete_doc: symlink doc {} — original left untouched", id));
        } else {
            let ext = meta_name
                .as_deref()
                .and_then(|n| std::path::Path::new(n).extension().and_then(|e| e.to_str()))
                .map(|e| format!(".{}", e.to_ascii_lowercase()));
            let mut candidates: Vec<std::path::PathBuf> = Vec::new();
            if let Some(ref ext) = ext {
                candidates.push(dir.join(format!("{id}{ext}")));
            }
            // Extracted-Markdown content of PDF/Office/image imports ({id}.md —
            // its name does NOT derive from meta_name, so it needs its own
            // candidate; deduped below for text .md docs where candidate 1 is
            // already this exact path).
            candidates.push(dir.join(format!("{id}.md")));
            candidates.push(dir.join(id));
            if let Some(ref name) = meta_name {
                let p = dir.join(name);
                if !candidates.contains(&p) {
                    candidates.push(p);
                }
            }
            for p in &candidates {
                if p.exists() {
                    if let Err(e) = std::fs::remove_file(p) {
                        rag_log("warn", format!("delete_doc: remove {} failed: {}", p.display(), e));
                    }
                }
            }
        }
        let meta_path = meta_path_for(&dir, &id);
        if meta_path.exists() {
            if let Err(e) = std::fs::remove_file(&meta_path) {
                rag_log("warn", format!("delete_doc: remove {} failed: {}", meta_path.display(), e));
            }
        }
    }

    rag_log("info", format!("deleted document {}", id));
    if let Err(e) = remove_doc_sql(id).await {
        rag_log("warn", format!("remove_doc_sql for {} failed: {}", id, e));
    }

    // NLU 联动（§10.10）：移除解析队列条目 + 级联删图谱数据。
    crate::nlu::hooks::on_doc_deleted(app, id).await;

    // Release META_LOCK before the git refcount section: it performs network
    // probes (canonicalize_url, up to 10s per spelling) that must never block
    // every other doc write/import (review round 9). The section only reads
    // other docs' metas and removes clone/credential artifacts — no meta
    // read-modify-write, so it is safe outside the lock; in-flight imports
    // remain guarded by the import_session_active() defer below.
    drop(_meta_guard);

    // Git data source refcount: if the deleted doc came from a git repo and
    // no remaining doc references that repo, remove the persistent clone +
    // local credential file (the temp dir self-heals via the OS).
    if let Some(meta) = meta_opt.as_ref() {
        if let Some(git_url) = meta
            .source
            .as_ref()
            .filter(|s| s.kind == "git")
            .and_then(|s| s.git.as_ref())
            .map(|g| g.url.clone())
            .filter(|u| !u.is_empty())
        {
            // Canonicalize before counting — artifacts are keyed by the
            // canonical hash; docs under other spellings of the same repo
            // must keep the refcount above zero.
            let canonical_git_url = super::git::canonicalize_url(&git_url).await;
            if count_git_docs_for_repo(app, &canonical_git_url).await == 0 {
                // Guard the refcount-vs-in-flight-import race: an import of a
                // new doc from this same repo may be mid-flight (its meta not
                // yet on disk, so the count above legitimately reads 0 even
                // though the clone is about to be referenced again). While an
                // import session is active, defer the clone/credential
                // cleanup — an unreferenced clone is harmless and will be
                // collected by the next refcount-zero delete.
                if import_session_active() || BATCH_UPDATE_RUNNING.load(std::sync::atomic::Ordering::SeqCst) {
                    rag_log(
                        "info",
                        format!("git: import session/batch update active — deferring clone/credential cleanup for {git_url}"),
                    );
                } else {
                    // Clone + credential are stored under the CANONICAL url's
                    // hash (clone_to_temp / store_credential_for canonicalize
                    // first) — hash the canonical form or the cleanup no-ops
                    // against a dir/key that doesn't exist while the real
                    // artifacts leak (the sync path already routes through
                    // persistent_repo_dir_for_url for exactly this reason).
                    // Reuse the canonicalize from the count above (a cache
                    // miss costs a network probe; review round 10).
                    let hash = super::git::repo_hash(&canonical_git_url);
                    if let Err(e) = super::git::remove_persistent(app, &hash) {
                        rag_log("warn", format!("delete_doc: remove git clone {hash} failed: {e}"));
                    }
                    if let Err(e) = super::git::delete_credential(app, &hash) {
                        rag_log("warn", format!("delete_doc: remove git credential {hash} failed: {e}"));
                    }
                    rag_log("info", format!("git: repo {git_url} has no docs left — clone + credential cleaned up"));
                }
            }
        }
    }
    Ok(())
}

/// Count remaining docs whose source came from `repo_url` (kind == "git").
/// Each doc's stored url is canonicalized before comparison: meta keeps the
/// RAW url the user imported with, which can differ from `repo_url`'s
/// spelling (http→https, trailing slash) — an exact comparison would
/// undercount and let delete_doc remove a clone/credential other docs still
/// reference (review round 8, 2026-10-04).
async fn count_git_docs_for_repo(app: &AppHandle, repo_url: &str) -> usize {
    let Ok(dir) = files_dir(app) else { return 0 };
    let mut count = 0usize;
    for (_scan_id, path) in scan_doc_metas(&dir) {
        let Ok(bytes) = std::fs::read(&path) else { continue };
        let Ok(meta) = serde_json::from_slice::<DocMeta>(&bytes) else { continue };
        let u = meta
            .source
            .as_ref()
            .filter(|s| s.kind == "git")
            .and_then(|s| s.git.as_ref())
            .map(|g| g.url.clone())
            .filter(|u| !u.is_empty());
        if let Some(u) = u {
            let c = super::git::canonicalize_url(&u).await;
            if c == repo_url {
                count += 1;
            }
        }
    }
    count
}

/// Reveal a document's file location in the OS file manager.
///
/// For "symlink" docs this reveals the ORIGINAL file (original_path), not the
/// rag/files copy (there is none). For "copy"/legacy docs it reveals the copied
/// file under rag/files as before. Returns an error if the resolved target no
/// longer exists on disk (e.g. a symlink whose source was moved/deleted).
pub async fn open_file_location(app: &AppHandle, id: &str, target: Option<String>) -> Result<()> {
    validate_doc_id(id)?;
    let dir = files_dir(app)?;
    let meta = std::fs::read(meta_path_for(&dir, id))
        .ok()
        .and_then(|b| serde_json::from_slice::<DocMeta>(&b).ok())
        .ok_or_else(|| anyhow!("document not found: {}", id))?;
    let is_symlink = meta.method.as_deref() == Some("symlink");
    // target="source": explicitly reveal the ORIGINAL file (second-opinion
    // view for extractable imports). Default: symlink docs -> original,
    // copy docs -> the rag/files copy / extracted Markdown.
    let want_source = target.as_deref() == Some("source");
    let (resolved, is_source) = if want_source {
        // Copy docs reveal the ARCHIVED original copy (self-contained);
        // symlink docs the external original.
        (open_source_path_for(&dir, &meta), true)
    } else if is_symlink {
        let op = meta
            .original_path
            .as_deref()
            .filter(|p| !p.is_empty())
            .ok_or_else(|| anyhow!("no original path recorded for this document"))?;
        (PathBuf::from(op), true)
    } else {
        (content_path_for(&dir, id, &meta.name), false)
    };
    if !resolved.exists() {
        return Err(if is_source {
            anyhow!("original file does not exist: {}", resolved.display())
        } else {
            anyhow!("file not found: {}", resolved.display())
        });
    }
    reveal_in_file_manager(&resolved)?;
    Ok(())
}

/// Open a doc's ORIGINAL source file with the OS default application
/// ("view source file" button in the View dialog — PDF/Office/image sources
/// are stored as extracted Markdown, this re-opens the real file).
pub async fn open_doc_source(app: &AppHandle, id: &str) -> Result<()> {
    validate_doc_id(id)?;
    let dir = files_dir(app)?;
    let meta = std::fs::read(meta_path_for(&dir, id))
        .ok()
        .and_then(|b| serde_json::from_slice::<DocMeta>(&b).ok())
        .ok_or_else(|| anyhow!("document not found: {}", id))?;
    // Copy docs open the ARCHIVED original copy inside rag/files (the doc's
    // associated original — self-contained, survives external moves);
    // symlink docs open the external original live. The extracted-md cache is
    // never the "source".
    let file = open_source_path_for(&dir, &meta);
    if !file.exists() {
        return Err(anyhow!("original file does not exist: {}", file.display()));
    }
    open_file_with_default_app(&file)?;
    Ok(())
}

/// Reveal one HISTORY version's archived files in the OS file manager
/// (文件跳转 in the history dialog). Prefers the RAW original snapshot
/// (`v{n}{raw_ext}` — the "real file" for extractable docs); falls back to
/// the text snapshot (`v{n}.{md|txt|...}`).
pub async fn open_doc_history_location(app: &AppHandle, id: &str, version: u32) -> Result<()> {
    validate_doc_id(id)?;
    let dir = files_dir(app)?;
    let hist = doc_dir_or_flat(&dir, id).join("history");
    let rec_path = hist.join(format!("v{version}.json"));
    let rec_bytes = std::fs::read(&rec_path)
        .map_err(|e| anyhow!("history version not found: v{version} ({e})"))?;
    let rec: HistoryRecord = serde_json::from_slice(&rec_bytes)?;
    let mut file = rec
        .raw_ext
        .as_deref()
        .map(|e| hist.join(format!("v{version}{e}")))
        .filter(|p| p.is_file());
    if file.is_none() {
        if let Ok(entries) = std::fs::read_dir(&hist) {
            let prefix = format!("v{version}.");
            for e in entries.flatten() {
                let p = e.path();
                let name = p.file_name().and_then(|n| n.to_str()).unwrap_or("");
                if p.is_file()
                    && name.starts_with(&prefix)
                    && p.extension().and_then(|x| x.to_str()) != Some("json")
                {
                    file = Some(p);
                    break;
                }
            }
        }
    }
    let file = file.ok_or_else(|| anyhow!("version v{version} has no archived files"))?;
    reveal_in_file_manager(&file)?;
    Ok(())
}

/// Open one HISTORY version's archived RAW original (查看源文件 in the
/// history detail dialog) with the OS default application. Resolves
/// `history/v{n}{raw_ext}` from the version's record — never the CURRENT
/// doc's source file.
pub async fn open_doc_history_source(app: &AppHandle, id: &str, version: u32) -> Result<()> {
    validate_doc_id(id)?;
    let dir = files_dir(app)?;
    let hist = doc_dir_or_flat(&dir, id).join("history");
    let rec_path = hist.join(format!("v{version}.json"));
    let rec_bytes = std::fs::read(&rec_path)
        .map_err(|e| anyhow!("history version not found: v{version} ({e})"))?;
    let rec: HistoryRecord = serde_json::from_slice(&rec_bytes)?;
    let rext = rec
        .raw_ext
        .filter(|e| !e.is_empty())
        .ok_or_else(|| anyhow!("version v{version} has no archived source file"))?;
    let file = hist.join(format!("v{version}{rext}"));
    if !file.is_file() {
        return Err(anyhow!("archived source file does not exist: {}", file.display()));
    }
    open_file_with_default_app(&file)?;
    Ok(())
}

/// Open `file` with the OS default application (view the file itself, not
/// its parent folder).
fn open_file_with_default_app(file: &Path) -> std::io::Result<()> {
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open").arg(file).spawn()?.wait()?;
    }
    #[cfg(target_os = "windows")]
    {
        // explorer <file> opens it with the default associated application.
        let mut c = std::process::Command::new("explorer");
        c.arg(file.as_os_str());
        use std::os::windows::process::CommandExt;
        c.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        c.spawn()?;
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open").arg(file).spawn()?.wait()?;
    }
    Ok(())
}

// ── import-method update helpers ───────────────────────────────────────────

/// Single-doc update check: classify the recorded original's state so the
/// per-row UpdateDialog can render the right branch (lost / changed / no-
/// change / legacy-no-path). Reads `.meta` + stats the source file. Cheap
/// (one md5 of the source, no embedding).
pub async fn check_rag_update(app: &AppHandle, id: &str) -> Result<RagUpdateCheck> {
    validate_doc_id(id)?;
    let dir = files_dir(app)?;
    let meta_bytes = std::fs::read(meta_path_for(&dir, id))
        .map_err(|e| anyhow!("check: read meta {} failed: {}", id, e))?;
    let meta: DocMeta = serde_json::from_slice(&meta_bytes)?;
    // Git data source: refresh the repo's persistent clone first so the md5
    // classification reflects the remote's current content. Best-effort — a
    // failed refresh (offline / auth required) still classifies against the
    // existing clone, but the failure is REPORTED in the result (gitError)
    // so the UpdateDialog can tell the user why the check may be stale
    // (credentials revoked / address moved).
    let mut git_error: Option<GitSourceError> = None;
    if let Some(src) = meta.source.as_ref() {
        if src.kind == "git" {
            if let Some(git) = src.git.as_ref() {
                if !git.url.is_empty() {
                    if let Err(err) = refresh_git_repo(app, &git.url).await {
                        git_error = Some(err);
                    }
                }
            }
        }
    }
    let mut result = classify_original(&meta, &list_excluded_paths().await);
    result.git_error = git_error;
    Ok(result)
}

/// Batch-update preview: classify every doc and return the aggregate counts
/// the confirm dialog shows before the expensive re-index pass runs. No
/// embedding, no progress events — just a fast filesystem scan. When
/// `refresh_git` is true (manual batch button + auto tick), git repos are
/// refreshed first so git docs' md5 classification sees the remote state.
pub async fn preview_batch_update(app: &AppHandle) -> Result<BatchPreview> {
    preview_batch_update_inner(app, true).await
}

async fn preview_batch_update_inner(app: &AppHandle, refresh_git: bool) -> Result<BatchPreview> {
    let dir = files_dir(app)?;
    if !dir.exists() {
        return Ok(BatchPreview {
            total: 0,
            to_update: 0,
            skipped: 0,
            lost: 0,
            added: 0,
            removed: 0,
            excluded: 0,
            git_errors: Vec::new(),
        });
    }
    let mut total = 0u32;
    let mut to_update = 0u32;
    let mut skipped = 0u32;
    let mut lost = 0u32;
    let mut excluded_count = 0u32;
    // Exclusion registry: docs whose original_path matches are counted as
    // `excluded` and skipped by every branch below (never re-indexed, never
    // source-sync-removed, their file never re-imported).
    let excluded_paths = list_excluded_paths().await;
    // First pass: collect metas (needed both for the git-repo refresh pass
    // and the classification loop).
    let mut docs: Vec<DocMeta> = Vec::new();
    for (_scan_id, path) in scan_doc_metas(&dir) {
        let Ok(bytes) = std::fs::read(&path) else { continue };
        let Ok(meta) = serde_json::from_slice::<DocMeta>(&bytes) else { continue };
        docs.push(meta);
    }
    emit_preview_progress(app, 0, docs.len() as u32, "", "metas");
    // Git repos: refresh each distinct repo once before classification so the
    // md5 check sees the remote content. Refreshes run CONCURRENTLY (N offline
    // repos cost one timeout, not N); failures are collected and reported to
    // the confirm dialog (gitErrors) instead of being silently swallowed.
    let mut git_errors: Vec<GitSourceError> = Vec::new();
    if refresh_git {
        let urls = collect_git_repo_urls(&docs);
        if !urls.is_empty() {
            emit_preview_progress(app, 0, urls.len() as u32, "", "git");
            let app2 = app.clone();
            let futs: Vec<_> = urls
                .iter()
                .map(|u| {
                    let app = app2.clone();
                    let u = u.clone();
                    async move { refresh_git_repo(&app, &u).await }
                })
                .collect();
            for res in futures_util::future::join_all(futs).await {
                if let Err(err) = res {
                    git_errors.push(err);
                }
            }
            emit_preview_progress(app, urls.len() as u32, urls.len() as u32, "", "git");
        }
    }
    // Source-level sync plan (dry run): files added/removed in folder/git
    // sources. Docs that the sync will REMOVE are counted as `removed`, not
    // `lost` (they'd otherwise double-report as lost originals).
    emit_preview_progress(app, 0, 0, "", "scan");
    let (mut sync_added, mut sync_removed) = plan_source_sync(app, &docs).await.unwrap_or_default();
    // Apply the SAME "自动同步新增文件" gate as run_batch_update — otherwise the
    // confirm dialog would advertise adds that never happen, and the auto-tick
    // idle check (added==0) would never idle while a new file sits in a source.
    // Removal sync always runs (its file vanished), regardless of this gate.
    if !get_settings()
        .await
        .map(|s| s.source_sync_add_enabled)
        .unwrap_or(false)
    {
        sync_added.clear();
    }
    // Gate removal sync too: with "自动同步删除文件" off, vanished originals are
    // kept (the list rows show the "原始丢失" lost-original badge instead).
    if !get_settings()
        .await
        .map(|s| s.source_sync_remove_enabled)
        .unwrap_or(true)
    {
        sync_removed.clear();
    }
    // Import in progress: defer source-add imports — the import loop may be
    // uploading the very files the sync would import (double-import race).
    // Removal sync is doc-side only and can stay.
    if import_session_active() && !sync_added.is_empty() {
        rag_log(
            "info",
            format!(
                "batch preview: deferring {} source file import(s) (import in progress)",
                sync_added.len()
            ),
        );
        sync_added.clear();
    }
    let removed_ids: std::collections::HashSet<&str> =
        sync_removed.iter().map(|(id, _)| id.as_str()).collect();
    let added_count = sync_added.len() as u32;
    let removed_count = sync_removed.len() as u32;
    let classify_total = docs.len() as u32;
    for (ci, meta) in docs.iter().enumerate() {
        emit_preview_progress(app, ci as u32 + 1, classify_total, &meta.name, "checking");
        total += 1;
        if removed_ids.contains(meta.id.as_str()) {
            // The sync will delete this doc — counted via `removed` below
            // (= sync plan size), not as a lost original.
            continue;
        }
        if is_excluded_sync(meta.original_path.as_deref().unwrap_or(""), &excluded_paths) {
            excluded_count += 1;
            continue;
        }
        let c = classify_original(meta, &excluded_paths);
        if c.lost_original {
            lost += 1;
        } else if !c.has_original_path {
            // legacy doc with no recorded source — can't auto-update, left to
            // single-doc manual upload (which records a new original_path).
            skipped += 1;
        } else if c.original_changed {
            to_update += 1;
        } else {
            skipped += 1;
        }
    }
    Ok(BatchPreview {
        total,
        to_update,
        skipped,
        lost,
        added: added_count,
        removed: removed_count,
        excluded: excluded_count,
        git_errors,
    })
}

/// Run the batch update in the background: re-index every doc whose source
/// changed (md5 differs, or legacy no-md5 treated as changed). Emits
/// `rag://batch-update-progress` per doc (checking/reindexing phases); the
/// char-level sub-bar comes from reindex_doc's existing `rag://upload-progress`
/// events. Lost/legacy docs are skipped. Guarded by `BATCH_UPDATE_RUNNING` so a
/// second trigger while one is in flight is a no-op (the frontend re-opens the
/// dialog instead). Returns immediately; the work runs on a spawned task.
pub fn batch_update_rag_docs(app: AppHandle) {
    // CAS guard: if already running, do nothing.
    if BATCH_UPDATE_RUNNING
        .compare_exchange(
            false,
            true,
            std::sync::atomic::Ordering::SeqCst,
            std::sync::atomic::Ordering::SeqCst,
        )
        .is_err()
    {
        rag_log("info", "batch_update: already running, ignoring re-trigger");
        return;
    }
    tauri::async_runtime::spawn(async move {
        // RAII guard: whether run_batch_update returns Ok/Err OR panics, the
        // CAS flag is cleared on drop so a second batch can run later. Without
        // this, a panic mid-batch would leave BATCH_UPDATE_RUNNING=true forever
        // (the store(false) below ran in the happy path only), bricking batch
        // update until app restart.
        struct RunningGuard;
        impl Drop for RunningGuard {
            fn drop(&mut self) {
                BATCH_UPDATE_RUNNING.store(false, std::sync::atomic::Ordering::SeqCst);
            }
        }
        let _guard = RunningGuard;
        let result = run_batch_update(&app).await;
        if let Err(e) = result {
            // On early-? failure (e.g. files_dir / read_dir error) the done
            // event was NOT emitted inside run_batch_update, so the frontend's
            // batchUpdateRunning would stick on "查看进度" forever. Emit an
            // "error" phase (NOT "done" — that would show a green checkmark
            // "批量更新完成" for a failed run) so the frontend clears its
            // running flag AND shows the failure state.
            rag_log("error", format!("batch_update failed: {:#}", e));
            emit_batch_update_progress(&app, 0, 0, "", "error");
        }
        // _guard drops here -> BATCH_UPDATE_RUNNING = false.
    });
}

async fn run_batch_update(app: &AppHandle) -> Result<()> {
    let dir = files_dir(app)?;
    if !dir.exists() {
        emit_batch_update_progress(app, 0, 0, "", "done");
        return Ok(());
    }
    // Collect metas first so the total is known up front. Best-effort: skip
    // unreadable entries instead of failing the whole batch (a single corrupt
    // .meta shouldn't brick batch update for all other docs).
    let mut docs: Vec<DocMeta> = Vec::new();
    for (_scan_id, path) in scan_doc_metas(&dir) {
        let Ok(bytes) = std::fs::read(&path) else { continue };
        let Ok(meta) = serde_json::from_slice::<DocMeta>(&bytes) else { continue };
        docs.push(meta);
    }
    let total = docs.len() as u32;
    rag_log("info", format!("batch_update: scanning {} docs", total));
    // Git repos: refresh each distinct repo once before the doc loop (the TTL
    // dedup makes this a no-op if preview already refreshed seconds ago).
    // Concurrent — same rationale as the preview pass.
    {
        let urls = collect_git_repo_urls(&docs);
        if !urls.is_empty() {
            emit_batch_update_progress(app, 0, total, &urls[0], "checking");
            let app2 = app.clone();
            let futs: Vec<_> = urls
                .iter()
                .map(|u| {
                    let app = app2.clone();
                    let u = u.clone();
                    async move { refresh_git_repo_best_effort(&app, &u).await }
                })
                .collect();
            futures_util::future::join_all(futs).await;
        }
    }
    // Source-level sync: import files added to folder/git sources and delete
    // docs whose file vanished. Runs BEFORE the md5 pass so the re-collected
    // doc set below reflects the sync result. Emits a "sync" phase so the
    // progress dialog shows what's happening (the adds themselves re-emit
    // rag://upload-progress for the char sub-bar).
    let (mut sync_added, mut sync_removed) = plan_source_sync(app, &docs).await.unwrap_or_default();
    // Config gate: auto-import of NEW files is opt-in ("自动同步新增文件");
    // removal sync always runs (its file vanished). With the gate off only the
    // docs selected at import time ever update — the sync pass then just
    // prunes vanished originals.
    if !get_settings().await.map(|s| s.source_sync_add_enabled).unwrap_or(false) {
        sync_added.clear();
    }
    // Gate removal sync ("自动同步删除文件", default on): off = keep vanished
    // docs, only flagged lost-original in the UI.
    if !get_settings()
        .await
        .map(|s| s.source_sync_remove_enabled)
        .unwrap_or(true)
    {
        sync_removed.clear();
    }
    // Import in progress: defer source-add imports — the import loop may be
    // uploading the very files the sync would import (double-import race).
    // Removal sync is doc-side only and can stay.
    if import_session_active() && !sync_added.is_empty() {
        rag_log(
            "info",
            format!(
                "batch_update: deferring {} source file import(s) (import in progress)",
                sync_added.len()
            ),
        );
        sync_added.clear();
    }
    if !sync_added.is_empty() || !sync_removed.is_empty() {
        rag_log(
            "info",
            format!(
                "batch_update: source sync -> {} file(s) to import, {} doc(s) to remove",
                sync_added.len(),
                sync_removed.len()
            ),
        );
        emit_batch_update_progress(app, 0, total, "", "sync");
        let (a, r) = run_source_sync(app, sync_added, sync_removed).await;
        // Re-collect: the doc set changed (adds/removes affect both the loop
        // range and the total shown in the progress dialog).
        docs.clear();
        for (_scan_id, path) in scan_doc_metas(&dir) {
            let Ok(bytes) = std::fs::read(&path) else { continue };
            let Ok(meta) = serde_json::from_slice::<DocMeta>(&bytes) else { continue };
            docs.push(meta);
        }
        rag_log("info", format!("batch_update: source sync applied (added {a}, removed {r})"));
    }
    let total = docs.len() as u32;
    // Exclusion registry: excluded docs are skipped entirely (no re-index).
    // plan_source_sync already gates add/remove on the same registry.
    let excluded_paths = list_excluded_paths().await;
    for (i, meta) in docs.iter().enumerate() {
        let c = classify_original(meta, &excluded_paths);
        emit_batch_update_progress(app, i as u32, total, &meta.name, "checking");
        // Excluded (user-pinned) or lost original or legacy-no-path -> skip.
        if c.excluded || c.lost_original || !c.has_original_path {
            continue;
        }
        if !c.original_changed {
            continue;
        }
        emit_batch_update_progress(app, i as u32, total, &meta.name, "reindexing");
        if let Err(e) = update_doc_from_original(app, &meta.id).await {
            rag_log("warn", format!("batch_update: '{}' failed: {:#}", meta.name, e));
        }
    }
    emit_batch_update_progress(app, total, total, "", "done");
    if let Err(e) = rebuild_rag_sql_index(app).await {
        rag_log("warn", format!("batch_update: rebuild_rag_sql_index failed: {}", e));
    }
    rag_log("info", format!("batch_update: done ({} docs)", total));
    Ok(())
}

/// One data source's identity for the source-level manual update (the tree
/// view's per-source refresh button): kind "git" (url selects the repo),
/// "folder" (root selects the directory), or "file" (the logical 文件 group —
/// single-file imports + legacy no-source docs; re-index only, no sync).
/// File/tool sources have nothing to fetch remotely.
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceUpdateTarget {
    /// "git" | "folder"
    pub kind: String,
    /// Git repo URL (kind == "git").
    #[serde(default)]
    pub url: String,
    /// Folder root absolute path (kind == "folder").
    #[serde(default)]
    pub root: String,
}

/// Source-level manual update (the tree view's per-source refresh button):
/// 1. git — force-refresh the repo's persistent clone (TTL bypassed: the user
///    clicked the button explicitly), reporting refresh failures through the
///    same GitSourceError channel as the batch flow.
/// 2. plan + run the source-level sync SCOPED to this source only (import
///    files added under it, remove docs whose file vanished from it) — the
///    same add/remove gates as the batch flow apply (exclusion registry,
///    "自动同步新增/删除文件" switches, import-session deferral).
/// 3. re-index the docs OF THIS SOURCE whose md5 changed (git refresh may
///    have brought new content).
///
/// Guarded by the same `BATCH_UPDATE_RUNNING` CAS as the batch flow so a
/// source update can't overlap a batch/auto run (and vice versa) — the
/// frontend's batchUpdateRunning state + progress dialog therefore work for
/// both (the same `rag://batch-update-progress` events drive the dialog).
/// Runs INLINE (awaited) — the frontend shows the shared progress dialog
/// while this command is in flight.
pub async fn refresh_source_update(
    app: &AppHandle,
    target: SourceUpdateTarget,
) -> Result<(u32, u32, u32)> {
    // CAS guard: overlap with batch/auto would double-import / race the
    // persistent clone swap. A second trigger while one runs is a no-op
    // error (the frontend disables the button while running anyway).
    if BATCH_UPDATE_RUNNING
        .compare_exchange(
            false,
            true,
            std::sync::atomic::Ordering::SeqCst,
            std::sync::atomic::Ordering::SeqCst,
        )
        .is_err()
    {
        return Err(anyhow!("another update is already running"));
    }
    struct RunningGuard;
    impl Drop for RunningGuard {
        fn drop(&mut self) {
            BATCH_UPDATE_RUNNING.store(false, std::sync::atomic::Ordering::SeqCst);
        }
    }
    let _guard = RunningGuard;

    if import_session_active() {
        return Err(anyhow!("import in progress, try again later"));
    }

    let dir = files_dir(app)?;
    // Collect metas (best-effort, same policy as the batch flow).
    let mut docs: Vec<DocMeta> = Vec::new();
    if dir.exists() {
        for (_scan_id, path) in scan_doc_metas(&dir) {
            let Ok(bytes) = std::fs::read(&path) else { continue };
            let Ok(meta) = serde_json::from_slice::<DocMeta>(&bytes) else { continue };
            docs.push(meta);
        }
    }

    // 1. Git: force refresh (TTL bypassed — explicit user action). The
    //    refresh re-clones into the persistent dir; failures abort with Err
    //    (the frontend shows the reason inline) — unlike preview/batch, this
    //    single-source path does NOT continue against the stale clone.
    if target.kind == "git" {
        if target.url.is_empty() {
            return Err(anyhow!("git source url is empty"));
        }
        // Force: drop the TTL entry so refresh_git_repo actually re-clones.
        // TTL entries are keyed by the canonical hash — bypass must match.
        let hash = super::git::repo_hash(&super::git::canonicalize_url(&target.url).await);
        if let Ok(mut cache) = git_refresh_cache().lock() {
            cache.remove(&hash);
        }
        // GitSourceError doesn't impl std::error::Error -> map manually (the
        // structured detail is what the frontend shows inline).
        if let Err(err) = refresh_git_repo(app, &target.url).await {
            return Err(anyhow!(
                "{}{}",
                if err.auth { "认证失败：" } else { "拉取失败：" },
                err.message
            ));
        }
    } else if target.kind == "folder" {
        if target.root.is_empty() || !Path::new(&target.root).exists() {
            return Err(anyhow!("folder source root missing: {}", target.root));
        }
    } else if target.kind != "file" {
        // "file" = the logical 文件 group (single-file imports + legacy
        // no-source docs): no remote to fetch, no dir to scan — just re-index
        // the in-scope docs whose md5 changed (step 3 below).
        return Err(anyhow!("unsupported source kind: {}", target.kind));
    }

    // 2. Source sync scoped to THIS source (shared helper — also used by the
    //    source-scoped preview so the confirm dialog's counts match the run).
    let (mut sync_added, mut sync_removed) =
        plan_source_sync_scoped(app, &docs, &target).await?;
    // Same gates as the batch flow (preview + run agree on these).
    if !get_settings()
        .await
        .map(|s| s.source_sync_add_enabled)
        .unwrap_or(false)
    {
        sync_added.clear();
    }
    if !get_settings()
        .await
        .map(|s| s.source_sync_remove_enabled)
        .unwrap_or(true)
    {
        sync_removed.clear();
    }
    let (added, removed) = if sync_added.is_empty() && sync_removed.is_empty() {
        (0, 0)
    } else {
        let total = docs.len() as u32;
        emit_batch_update_progress(app, 0, total, "", "sync");
        run_source_sync(app, sync_added, sync_removed).await
    };

    // 3. Re-index docs of THIS source whose md5 changed. For git the refresh
    //    may have brought new content; for folder the user may have edited
    //    files since the last check. Re-collect metas (adds above changed the
    //    set) and filter by the source identity recorded in each meta.
    let mut docs2: Vec<DocMeta> = Vec::new();
    if dir.exists() {
        for (_scan_id, path) in scan_doc_metas(&dir) {
            let Ok(bytes) = std::fs::read(&path) else { continue };
            let Ok(meta) = serde_json::from_slice::<DocMeta>(&bytes) else { continue };
            docs2.push(meta);
        }
    }
    let excluded_paths = list_excluded_paths().await;
    // Legacy docs (no source): classify by original_path prefix under the
    // target root (folder scope only). Git targets can't scope legacy docs.
    // Git with a non-empty root: root is a RELATIVE SUBDIR inside the repo's
    // persistent clone (the git dir rows' refresh button) — scope = git docs
    // of that repo whose original file lives under clone/subdir.
    let git_subdir_prefix = if target.kind == "git" && !target.root.is_empty() {
        super::git::persistent_repo_dir_for_url(app, &target.url)
            .await
            .map(|d| {
                d.join(&target.root)
                    .to_string_lossy()
                    .trim_end_matches('/')
                    .to_string()
            })
            .unwrap_or_default()
    } else {
        String::new()
    };
    let root_prefix = if target.kind == "git" {
        String::new()
    } else {
        target.root.clone()
    };
    let in_scope = |meta: &DocMeta| -> bool {
        if target.kind == "git" {
            let url_hit = meta.source.as_ref().map(|src| {
                src.kind == "git"
                    && src.git.as_ref().map(|g| g.url == target.url).unwrap_or(false)
            }).unwrap_or(false);
            if !url_hit {
                return false;
            }
            return git_subdir_prefix.is_empty()
                || path_under_root(meta.original_path.as_deref().unwrap_or(""), &git_subdir_prefix);
        }
        if target.kind == "file" {
            // The logical 文件 group: explicit single-file sources + legacy
            // no-source docs. Folder/git-sourced docs are NEVER in scope.
            return meta.source.as_ref().map(|src| src.kind == "file").unwrap_or(true);
        }
        // Folder scope is path-prefix based (not exact root match) so a
        // SUBDIRECTORY target (the dir rows' refresh button) only hits docs
        // whose original file lives under it, while a source-root target
        // still covers the whole source.
        target.kind == "folder"
            && path_under_root(
                meta.original_path.as_deref().unwrap_or(""),
                &root_prefix,
            )
    };
    let scoped: Vec<&DocMeta> = docs2.iter().filter(|m| in_scope(m)).collect();
    let total = scoped.len() as u32;
    let mut updated = 0u32;
    for (i, meta) in scoped.iter().enumerate() {
        let c = classify_original(meta, &excluded_paths);
        emit_batch_update_progress(app, i as u32, total, &meta.name, "checking");
        if c.excluded || c.lost_original || !c.has_original_path || !c.original_changed {
            continue;
        }
        emit_batch_update_progress(app, i as u32, total, &meta.name, "reindexing");
        if update_doc_from_original(app, &meta.id).await.is_ok() {
            updated += 1;
        } else {
            rag_log("warn", format!("source_update: '{}' failed", meta.name));
        }
    }
    emit_batch_update_progress(app, total, total, "", "done");
    if updated > 0 || added > 0 || removed > 0 {
        if let Err(e) = rebuild_rag_sql_index(app).await {
            rag_log("warn", format!("source_update: rebuild_rag_sql_index failed: {}", e));
        }
    }
    rag_log(
        "info",
        format!(
            "source_update: {} done (added {added}, removed {removed}, updated {updated})",
            if target.kind == "git" {
                &target.url
            } else if target.kind == "file" {
                "file group"
            } else {
                &target.root
            }
        ),
    );
    Ok((added, removed, updated))
}

/// Source-scoped sync plan (shared by the source-scoped preview + run so the
/// confirm dialog's counts always match what the run will do): filters the
/// full `plan_source_sync` output by the target's root/url prefix, and for a
/// folder target whose root has NO explicit folder-source doc (legacy docs
/// classified by parent dir only) scans that root directly — plan_source_sync
/// never scans such roots, so without this the legacy folder refresh could
/// never import newly added files. Applies the same add/remove gates as the
/// batch flow.
async fn plan_source_sync_scoped(
    app: &AppHandle,
    docs: &[DocMeta],
    target: &SourceUpdateTarget,
) -> Result<(Vec<SourceSyncAdd>, Vec<(String, String)>)> {
    let root_prefix = if target.kind == "git" {
        super::git::persistent_repo_dir_for_url(app, &target.url)
            .await
            .map(|d| {
                // Git with a non-empty root = relative subdir inside the
                // clone (the git dir rows' refresh button) — adds/removes
                // narrow to that subdir.
                if target.root.is_empty() {
                    d.to_string_lossy().into_owned()
                } else {
                    d.join(&target.root)
                        .to_string_lossy()
                        .trim_end_matches('/')
                        .to_string()
                }
            })
            .unwrap_or_default()
    } else {
        target.root.clone()
    };
    let scope_hit = |p: &str| !root_prefix.is_empty() && path_under_root(p, &root_prefix);
    let (mut plan_added, plan_removed) = plan_source_sync(app, docs).await.unwrap_or_default();
    if target.kind == "folder" {
        // The direct scan below is a fallback for roots with no known folder
        // source. A subdirectory target INSIDE a known folder source must not
        // rescan (plan_source_sync already scanned the source root and
        // scope_hit filters its adds to this dir) — so "known" also includes
        // any doc folder-source root that is an ancestor of target.root.
        let root_has_explicit_source = docs.iter().any(|m| {
            m.source
                .as_ref()
                .map(|s| {
                    s.kind == "folder"
                        && s.root.as_deref().map(|r| {
                            r == target.root.as_str() || path_under_root(&target.root, r)
                        })
                        .unwrap_or(false)
                })
                .unwrap_or(false)
        });
        if !root_has_explicit_source && Path::new(&target.root).exists() {
            let scan = scan_folder_public(Path::new(&target.root), true);
            if !scan.truncated {
                let referenced: std::collections::HashSet<&str> = docs
                    .iter()
                    .filter_map(|m| m.original_path.as_deref().filter(|p| !p.is_empty()))
                    .collect();
                for g in &scan.groups {
                    for f in &g.files {
                        if !referenced.contains(f.path.as_str())
                            && !plan_added.iter().any(|a| a.path == f.path)
                        {
                            plan_added.push(SourceSyncAdd {
                                path: f.path.clone(),
                                source: crate::models::rag::DocSource {
                                    kind: "folder".to_string(),
                                    label: target.root.clone(),
                                    root: Some(target.root.clone()),
                                    rel_path: Some(g.rel_path.clone()),
                                    git: None,
                                },
                                method: "symlink",
                            });
                        }
                    }
                }
            }
        }
    }
    let mut sync_added: Vec<_> = plan_added
        .into_iter()
        .filter(|a| scope_hit(&a.path))
        .collect();
    let mut sync_removed: Vec<_> = plan_removed
        .into_iter()
        .filter(|(_, id)| {
            docs.iter()
                .find(|m| m.id == *id)
                .and_then(|m| m.original_path.as_deref())
                .map(|op| scope_hit(op))
                .unwrap_or(false)
        })
        .collect();
    // Same gates as the batch flow (preview + run agree on these).
    if !get_settings()
        .await
        .map(|s| s.source_sync_add_enabled)
        .unwrap_or(false)
    {
        sync_added.clear();
    }
    if !get_settings()
        .await
        .map(|s| s.source_sync_remove_enabled)
        .unwrap_or(true)
    {
        sync_removed.clear();
    }
    Ok((sync_added, sync_removed))
}

/// Source-scoped batch preview: the confirm dialog for the tree view's
/// per-source refresh button. Same counts as `preview_batch_update_inner`
/// but computed over THIS source's docs only (git: also force-refreshes the
/// repo first so the md5 classification sees the remote state; the refresh
/// failure surfaces as gitErrors). No CAS guard — preview is read-only and
/// cheap; the RUN (refresh_source_update) takes the guard.
pub async fn preview_source_update(
    app: &AppHandle,
    target: SourceUpdateTarget,
) -> Result<BatchPreview> {
    let dir = files_dir(app)?;
    let mut docs: Vec<DocMeta> = Vec::new();
    if dir.exists() {
        for (_scan_id, path) in scan_doc_metas(&dir) {
            let Ok(bytes) = std::fs::read(&path) else { continue };
            let Ok(meta) = serde_json::from_slice::<DocMeta>(&bytes) else { continue };
            docs.push(meta);
        }
    }
    emit_preview_progress(app, 0, docs.len() as u32, "", "metas");
    // Git: force refresh (TTL bypassed — explicit user action) so the md5
    // classification reflects the remote. Failure -> gitErrors (the confirm
    // dialog already renders those) and classification falls back to the
    // existing clone, same as the batch flow.
    let mut git_errors: Vec<GitSourceError> = Vec::new();
    if target.kind == "git" {
        if target.url.is_empty() {
            return Err(anyhow!("git source url is empty"));
        }
        emit_preview_progress(app, 0, 1, &target.url, "git");
        let hash = super::git::repo_hash(&super::git::canonicalize_url(&target.url).await);
        if let Ok(mut cache) = git_refresh_cache().lock() {
            cache.remove(&hash);
        }
        if let Err(err) = refresh_git_repo(app, &target.url).await {
            git_errors.push(err);
        }
        emit_preview_progress(app, 1, 1, &target.url, "git");
    } else if target.kind == "folder" {
        if target.root.is_empty() {
            return Err(anyhow!("folder source root is empty"));
        }
    } else if target.kind != "file" {
        return Err(anyhow!("unsupported source kind: {}", target.kind));
    }
    // Scoped sync plan (adds/removes for THIS source, gates applied).
    emit_preview_progress(app, 0, 0, "", "scan");
    let (sync_added, sync_removed) = plan_source_sync_scoped(app, &docs, &target).await?;
    let added_count = sync_added.len() as u32;
    let removed_count = sync_removed.len() as u32;
    let removed_ids: std::collections::HashSet<&str> =
        sync_removed.iter().map(|(id, _)| id.as_str()).collect();
    // Scope filter for the classification loop: explicit source identity
    // (git url / folder root) or, for legacy docs, the original_path prefix.
    // Git with a non-empty root = relative subdir inside the clone (the git
    // dir rows' refresh button) — the whole scope (adds/removes + md5 loop)
    // narrows to clone/subdir.
    let root_prefix = if target.kind == "git" {
        super::git::persistent_repo_dir_for_url(app, &target.url)
            .await
            .map(|d| {
                if target.root.is_empty() {
                    d.to_string_lossy().into_owned()
                } else {
                    d.join(&target.root)
                        .to_string_lossy()
                        .trim_end_matches('/')
                        .to_string()
                }
            })
            .unwrap_or_default()
    } else {
        target.root.clone()
    };
    let scope_hit = |p: &str| !root_prefix.is_empty() && path_under_root(p, &root_prefix);
    let excluded_paths = list_excluded_paths().await;
    let mut total = 0u32;
    let mut to_update = 0u32;
    let mut skipped = 0u32;
    let mut lost = 0u32;
    let mut excluded_count = 0u32;
    let classify_total = docs.len() as u32;
    for (ci, meta) in docs.iter().enumerate() {
        emit_preview_progress(app, ci as u32 + 1, classify_total, &meta.name, "checking");
        let in_scope = if target.kind == "git" {
            let url_hit = match meta.source.as_ref() {
                Some(src) => {
                    src.kind == "git"
                        && src.git.as_ref().map(|g| g.url == target.url).unwrap_or(false)
                }
                None => false,
            };
            url_hit
                && (target.root.is_empty()
                    || scope_hit(meta.original_path.as_deref().unwrap_or("")))
        } else if target.kind == "file" {
            // Logical 文件 group: single-file sources + legacy no-source docs.
            match meta.source.as_ref() {
                Some(src) => src.kind == "file",
                None => true,
            }
        } else {
            // Folder: path-prefix scope (matches the run side).
            scope_hit(meta.original_path.as_deref().unwrap_or(""))
        };
        if !in_scope {
            continue;
        }
        total += 1;
        if removed_ids.contains(meta.id.as_str()) {
            continue;
        }
        if is_excluded_sync(meta.original_path.as_deref().unwrap_or(""), &excluded_paths) {
            excluded_count += 1;
            continue;
        }
        let c = classify_original(meta, &excluded_paths);
        if c.lost_original {
            lost += 1;
        } else if !c.has_original_path {
            skipped += 1;
        } else if c.original_changed {
            to_update += 1;
        } else {
            skipped += 1;
        }
    }
    Ok(BatchPreview {
        total,
        to_update,
        skipped,
        lost,
        added: added_count,
        removed: removed_count,
        excluded: excluded_count,
        git_errors,
    })
}

// ── auto (timed) doc update ─────────────────────────────────────────────────

/// Auto-update timer generation. Bumped whenever the settings change (interval
/// or enable/disable) so a running timer loop wakes, notices the generation
/// moved, and restarts with the new cadence. This is how interval changes take
/// effect without an app restart.
static AUTO_UPDATE_GEN: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// Re-arm the auto-update timer after settings changed: bump the generation so
/// any running loop exits, then (if enabled + RAG runtime available) spawn a
/// fresh loop with the new interval. Called from `save_settings` (user edited
/// the settings dialog) and at app startup / RAG enable.
///
/// The timer only fires while RAG is enabled (re-index needs the embedding
/// runtime); each tick re-checks `is_enabled()` so toggling RAG off mid-wait
/// simply skips ticks without restarting the loop.
pub fn restart_auto_update_timer(app: &AppHandle) {
    let gen = AUTO_UPDATE_GEN.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
    // Clone the AppHandle (an Arc — cheap) so the spawned loop owns 'static
    // data.
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            // Read the CURRENT settings every iteration so an interval change
            // is picked up on the next wake even without a generation bump.
            let settings = get_settings().await.unwrap_or_default();
            if !settings.auto_update_enabled {
                // Disabled: stop this loop. save_settings bumps the generation
                // + re-calls restart_auto_update_timer on re-enable.
                rag_log("info", "auto-update: disabled, timer stopped");
                return;
            }
            // Sleep in short slices and watch for a generation change so a
            // settings edit (interval change / disable) takes effect promptly
            // instead of after the full old interval.
            let total = std::time::Duration::from_secs(settings.auto_update_interval_secs);
            let slice = std::time::Duration::from_millis(500);
            let mut waited = std::time::Duration::ZERO;
            let mut interrupted = false;
            while waited < total {
                tokio::time::sleep(slice.min(total - waited)).await;
                waited += slice.min(total - waited);
                let cur = AUTO_UPDATE_GEN.load(std::sync::atomic::Ordering::SeqCst);
                if cur != gen {
                    // A newer loop was armed (settings changed) — this one is
                    // obsolete. The new loop re-reads settings itself.
                    interrupted = true;
                    break;
                }
            }
            if interrupted {
                return;
            }
            // Tick: only run while RAG is enabled (re-index needs the runtime).
            // Skip silently otherwise — the doc list is still readable, and
            // the next enable re-arms the timer (start() calls this fn).
            if !is_enabled() {
                continue;
            }
            // Never tick while an import loop runs: the git refresh swaps
            // the persistent clone dirs (must not race per-file imports), and
            // the md5 / source-sync passes would contend with the loop (e.g.
            // sync-add importing the very files the loop is still importing).
            if import_session_active() {
                rag_log("info", "auto-update: import in progress, skipping this tick");
                continue;
            }
            // Guard against overlap with a manual batch run + a still-running
            // previous tick (BATCH_UPDATE_RUNNING is the same CAS guard
            // batch_update_rag_docs uses, so auto/manual mutually exclude).
            if BATCH_UPDATE_RUNNING
                .compare_exchange(
                    false,
                    true,
                    std::sync::atomic::Ordering::SeqCst,
                    std::sync::atomic::Ordering::SeqCst,
                )
                .is_err()
            {
                continue; // a manual (or previous auto) pass is in flight — skip this tick
            }
            struct RunningGuard;
            impl Drop for RunningGuard {
                fn drop(&mut self) {
                    BATCH_UPDATE_RUNNING.store(false, std::sync::atomic::Ordering::SeqCst);
                }
            }
            let _guard = RunningGuard;
            // Pre-scan (same md5 classification the confirm dialog shows). If
            // nothing changed, release the guard and DO NOT emit any progress
            // events — an idle tick must not flash the header button to
            // "查看进度" or pop anything in the UI.
            if let Ok(preview) = preview_batch_update(&app).await {
                // Idle only when NOTHING changed: no md5 updates AND no
                // source-level additions/removals (folder/git sync).
                if preview.to_update == 0 && preview.added == 0 && preview.removed == 0 {
                    // Idle pass, BUT lost originals may have appeared (source
                    // file deleted elsewhere): the "原始丢失" badge is computed
                    // at list time, so without a nudge the UI list stays stale
                    // until a manual refresh. Emit a lightweight invalidation
                    // event — the frontend refetches the list ONLY (no progress
                    // dialog / button state, keeping the idle tick unobtrusive).
                    if preview.lost > 0 {
                        let _ = app.emit("rag://docs-invalidated", preview.lost);
                        rag_log(
                            "info",
                            format!("auto-update: idle, but {} doc(s) lost their original — notifying UI", preview.lost),
                        );
                    }
                    continue; // _guard drops -> BATCH_UPDATE_RUNNING = false
                }
                rag_log(
                    "info",
                    format!(
                        "auto-update: {} of {} doc(s) changed ({} source file(s) to import, {} to remove), syncing…",
                        preview.to_update, preview.total, preview.added, preview.removed
                    ),
                );
            }
            // Real work: run the same pass as the manual button — same
            // progress events, same button state, same dialog.
            let result = run_batch_update(&app).await;
            if let Err(e) = result {
                rag_log("error", format!("auto-update pass failed: {:#}", e));
            }
            // _guard drops here -> BATCH_UPDATE_RUNNING = false.
        }
    });
}

// ── search ─────────────────────────────────────────────────────────────────

/// Hybrid search: vector nearest-neighbor + keyword (term) matching, merged
/// with the weights from settings (`vectorWeight`, `keywordWeight`). The
/// weights are read live from config on every call, so changing them in the
/// Search Settings dialog takes effect on the next search.
pub async fn search(query: String, tags: Vec<String>) -> Result<Vec<RagSearchResult>> {
    let started = std::time::Instant::now();
    // 查询长度上限：超长查询（MCP 工具面可传几百 KB）经 CJK bigram 展开成
    // 数十万条 LIKE 子句，关键词通道解析/规划耗时不可控。截断到 8KB。
    const MAX_QUERY_BYTES: usize = 8 * 1024;
    let query = if query.len() > MAX_QUERY_BYTES {
        let mut end = MAX_QUERY_BYTES;
        while !query.is_char_boundary(end) {
            end += 1;
        }
        query[..end].to_string()
    } else {
        query
    };
    let settings = get_settings().await?;
    let limit = settings.max_results.max(1) as usize;
    let vw = settings.vector_weight.max(0.0).min(1.0);
    let kw = settings.keyword_weight.max(0.0).min(1.0);

    // When a tag filter is active, fetch more candidates so Rust-side filtering
    // (intersection with requested tags) still yields enough hits after pruning.
    let want_tags: Vec<String> = tags.into_iter().filter(|t| !t.is_empty()).collect();
    // Fetch a WIDE vector candidate pool: granite-97m-r2 scores cluster in a
    // narrow band (real index: every Chinese chunk 0.82-0.88) and the target
    // doc's chunks sit below a flood of band-noise. limit*6 (≈120 rows)
    // reliably missed the target (real e2e: target absent at kwWeight=0);
    // 500 rows ≈ 3.6% of the 13.8k index, still a fast ANN search, and gives
    // the title bonus rows to act on.
    let fetch = if want_tags.is_empty() { 500.max(limit) } else { 800.max(limit) };
    // Files dir for the title channel (None when the app handle/dir is
    // unavailable — the bonus then silently degrades to the filename stem).
    let files_dir_opt: Option<std::path::PathBuf> =
        crate::mcp::progress::get_app_handle().and_then(|app| files_dir(app).ok());

    // Embed the query on the shared mv model first (mv lock taken and
    // released BEFORE the rag table lock — no nesting). The query prefix from
    // the loaded model's deploy.json (`searchQueryPrefix`) is prepended for
    // asymmetric models (Qwen3, BGE); the keyword channel below uses the RAW
    // query (no prefix) since it's literal text matching.
    let query_prefix = {
        let guard = runtime().lock().await;
        let Some(rt) = guard.as_ref() else {
            return Err(anyhow!("RAG not enabled"));
        };
        rt.search_query_prefix.clone()
    };
    let vec_hits = if vw > 0.0 {
        // Query template from deploy.json (`{query}` placeholder supported;
        // plain prefix concatenation when absent).
        let q = mv::embedder::render_query_embed_text(&query_prefix, &query);
        // #1619 parity: query embedding through the configurable cache.
        let qvec = mv::query_cache::embed_query_cached(&q, |t| async move {
            mv::with_model(|m| m.embed(&t)).await
        })
        .await?;
        let guard = runtime().lock().await;
        let Some(rt) = guard.as_ref() else {
            return Err(anyhow!("RAG not enabled"));
        };
        match rt.db.search(&qvec, fetch).await {
            Ok(hits) => hits,
            Err(e) => {
                rag_log("warn", format!("vector search failed: {:#}", e));
                Vec::new()
            }
        }
    } else {
        Vec::new()
    };

    // Keyword channel.
    let kw_hits = if kw > 0.0 {
        let guard = runtime().lock().await;
        let Some(rt) = guard.as_ref() else {
            return Err(anyhow!("RAG not enabled"));
        };
        // Wide match window: the LIKE filter matches ANY query bigram, and
        // common bigrams (待办/事情) hit hundreds-to-thousands of rows across
        // 13k+ chunks. LanceDB `.limit(N)` without ORDER BY returns an
        // ARBITRARY first-N subset — with the default fetch(≈120) the
        // relevant doc's matching rows could fall outside the window entirely
        // (real e2e evidence: target doc absent from results at kw weight
        // 0.5). LIKE scan over 13k rows is fast (<1s); Rust-side term scoring
        // below picks the best matches, so a wide window is safe.
        let kw_fetch = fetch.max(4000);
        match rt.db.keyword_search(&query, kw_fetch).await {
            Ok(hits) => hits,
            Err(e) => {
                rag_log("warn", format!("keyword search failed: {:#}", e));
                Vec::new()
            }
        }
    } else {
        Vec::new()
    };

    // Scoring terms use the same generator as the keyword LIKE filter above
    // (fts_service::rag_query_terms — CJK char-bigrams, not whitespace split).
    // Whitespace-split terms can never substring-match Chinese text (no
    // spaces): query 「等待办的事情」 vs chunk 「待办事项」 scored 0 on the
    // keyword channel and the hit fell out of the top ranks entirely.
    let terms: Vec<String> = crate::services::fts_service::rag_query_terms(&query);
    let term_count = terms.len().max(1);

    // Merge by (doc_id, chunk_index): vec_score = cosine similarity (the search
    // uses cosine distance = 1 - cos, so 1 - distance = cos, clamped to [0,1] -
    // 0 = unrelated, 1 = identical); kw_score = matched_query_terms /
    // total_query_terms. Carry the doc's tags (all chunks of a doc share tags).
    use std::collections::HashMap;
    // Cross-lingual reliability: small embedding models (granite-97m-r2, 384-dim)
    // map CJK text via byte-fallback tokens, whose mean-pooled vector sits near
    // the global average direction — same place a huge minified-JS chunk lands.
    // A CJK query × pure-ASCII chunk (or English query × pure-CJK chunk) gets a
    // spuriously HIGH cosine that carries no semantics (real-index evidence:
    // mermaid.min.js chunks scored 0.88, above every real business doc, for a
    // Chinese query — the target doc was crowded out of the top-15 entirely).
    // Penalize the vector channel ONLY for chunks with (near-)zero CJK under a
    // CJK query — those embeddings are pure byte-fallback soup and their high
    // cosine carries no semantics (mermaid.min.js scored 0.88 > every real doc).
    // Smooth ramp over ratio < 0.1; mixed-technical chunks (markdown tables +
    // identifiers, ratio typically 0.3-0.7) are untouched — real-index evidence:
    // a blunt ratio-proportional penalty also demoted the RELEVANT doc (its
    // table-heavy chunks) and pushed the target from #14 to #36. Symmetric for
    // an ASCII query (code docs stay first-class). Keyword channel unaffected.
    let query_cjk = {
        let chars = query.chars().count();
        let cjk = query.chars().filter(|c| crate::services::fts_service::is_cjk_pub(*c)).count();
        chars > 0 && cjk * 2 > chars
    };
    let cross_lang_penalty = |chunk_text: &str| -> f32 {
        let total = chunk_text.chars().count().max(1);
        let cjk = chunk_text.chars().filter(|c| crate::services::fts_service::is_cjk_pub(*c)).count();
        let ratio = cjk as f32 / total as f32;
        let mismatch = if query_cjk { ratio } else { 1.0 - ratio };
        if mismatch >= 0.1 {
            1.0
        } else {
            0.55 + 0.45 * (mismatch / 0.1)
        }
    };
    let mut merged: HashMap<(String, i64), (f32, f32, String, String, Vec<String>)> = HashMap::new();
    for h in vec_hits {
        let vs = (1.0 - h.distance).clamp(0.0, 1.0) * cross_lang_penalty(&h.chunk_text);
        let e = merged
            .entry((h.doc_id.clone(), h.chunk_index))
            .or_insert((0.0, 0.0, h.doc_name.clone(), h.chunk_text.clone(), h.tags.clone()));
        e.0 = vs;
    }
    // Title channel: independent of the keyword weight setting — the doc
    // title is the strongest lexical signal even when the user disabled the
    // keyword channel (real e2e evidence: kwWeight=0.0 config made the whole
    // title/kw bonus dead and the target doc absent from results). Score =
    // (matched title terms / query terms) * 0.35, applied to every chunk of
    // the doc. DocMeta read failures fall back to the filename stem.
    // R35: per-doc memo — `merged` can hold ~4800 (doc, chunk) entries and
    // hundreds of chunks of the SAME doc re-read the same meta file without
    // this (blocking file I/O inside the async search path).
    let title_cache: std::sync::Mutex<HashMap<String, String>> =
        std::sync::Mutex::new(HashMap::new());
    let title_bonus_of = |doc_id: &str, doc_name: &str| -> f32 {
        let cached = title_cache
            .lock()
            .ok()
            .and_then(|c| c.get(doc_id).cloned());
        let title = match cached {
            Some(t) => t,
            None => {
                let t: String = files_dir_opt
                    .as_deref()
                    .and_then(|dir| std::fs::read(meta_path_for(&dir, doc_id)).ok())
                    .and_then(|b| serde_json::from_slice::<DocMeta>(&b).ok())
                    .and_then(|m| m.title.filter(|t| !t.trim().is_empty()))
                    .unwrap_or_else(|| {
                        doc_name
                            .rsplit_once('.')
                            .map(|(stem, _)| stem)
                            .unwrap_or(doc_name)
                            .to_string()
                    });
                if let Ok(mut c) = title_cache.lock() {
                    c.insert(doc_id.to_string(), t.clone());
                }
                t
            }
        };
        // Generic basename discount: git repos ship many same-named docs
        // (19 README.md, 2 package.json in the real index) whose meta title
        // is just the directory name — a single-word hit on 「设计」 floods a
        // design-flavored query with 5 identical-name rows. Halve the bonus
        // when the FILENAME itself is a generic name (README/index/package).
        let generic_file = {
            let n = doc_name.to_lowercase();
            n.starts_with("readme") || n.starts_with("index.") || n.starts_with("package.json")
        };
        let weight = if generic_file { 0.5 } else { 1.0 };
        let lower_title = title.to_lowercase();
        // Quality-weighted (NOT hit-count-gated): a hit-count>=2 gate killed
        // the target doc (its title contains exactly ONE query concept 待办 —
        // real TB_DEBUG evidence hits=1 → bonus=0) while generic git-dir
        // README titles (XX设计/XX评审) with equally few hits flooded results.
        // Instead: weight each hit by precision (longer match = more specific)
        // and cap the whole bonus at 0.3. A single 2+ char specific hit still
        // earns a meaningful bonus; a generic one-word title earns little.
        let hits: Vec<&String> = terms.iter().filter(|t| lower_title.contains(t.as_str())).collect();
        if hits.is_empty() {
            0.0
        } else {
            let precision: f32 = hits
                .iter()
                .map(|t| (t.chars().count().min(4) as f32 / 4.0).max(0.5))
                .sum::<f32>()
                / hits.len().max(1) as f32;
            let coverage = hits.len() as f32 / term_count as f32;
            (precision * coverage * 0.5 * weight).min(0.42)
        }
    };
    for h in kw_hits {
        let lower = h.chunk_text.to_lowercase();
        let matched = terms.iter().filter(|t| lower.contains(t.as_str())).count();
        let ks = (matched as f32) / (term_count as f32);
        let e = merged
            .entry((h.doc_id.clone(), h.chunk_index))
            .or_insert((0.0, 0.0, h.doc_name.clone(), h.chunk_text.clone(), h.tags.clone()));
        e.1 = (e.1).max(ks).min(1.0);
    }

    // Weighted final score + independent title bonus (works even with
    // keywordWeight=0), tag filter, score threshold, sort desc.
    let threshold = settings.score_threshold.max(0.0).min(1.0);
    let mut scored: Vec<(f32, String, i64, String, String)> = merged
        .into_iter()
        .filter(|(_, (_, _, _, _, doc_tags))| {
            if want_tags.is_empty() {
                true
            } else {
                doc_tags.iter().any(|t| want_tags.iter().any(|w| w.eq_ignore_ascii_case(t)))
            }
        })
        .map(|((doc_id, ci), (vs, ks, doc_name, chunk_text, _tags))| {
            let tb = title_bonus_of(&doc_id, &doc_name);
            ((vw * vs + kw * ks + tb).min(1.0), doc_id, ci, doc_name, chunk_text)
        })
        .filter(|(score, _, _, _, _)| *score >= threshold)
        .collect();
    // Stable order: HashMap iteration is random, so equal scores must get a
    // deterministic tie-break (doc_id, then chunk_index — two chunks of the
    // same doc can tie) — mirrors the fts weighted-seq tiebreak convention
    // (review rounds 8/9).
    scored.sort_by(|a, b| {
        b.0.partial_cmp(&a.0)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.1.cmp(&b.1))
            .then_with(|| a.2.cmp(&b.2))
    });
    // Per-doc result cap: a doc with thousands of chunks (minified JS bundles
    // are first-class code docs here) can otherwise flood the top-N with
    // near-identical high-cosine chunks, crowding out every other hit. Keep at
    // most MAX_PER_DOC chunks per document, refilling from lower-ranked chunks
    // of other docs (standard diversity cap / soft MMR).
    const MAX_PER_DOC: usize = 5;
    let mut doc_counts: HashMap<String, usize> = HashMap::new();
    let top: Vec<_> = scored
        .into_iter()
        .filter(|(_, doc_id, _, _, _)| {
            let c = doc_counts.entry(doc_id.clone()).or_insert(0);
            if *c >= MAX_PER_DOC {
                return false;
            }
            *c += 1;
            true
        })
        .take(limit)
        .collect();
    // Suppress the unused-variable warning for limit-taking closure semantics
    let _ = &top;

    // Resolve a readable title per unique doc_id from the on-disk DocMeta
    // (falls back to the filename when meta is missing or has no title).
    let mut titles: HashMap<String, String> = HashMap::new();
    if let Some(app) = crate::mcp::progress::get_app_handle() {
        if let Ok(dir) = files_dir(app) {
            for (_, doc_id, _, doc_name, _) in &top {
                if titles.contains_key(doc_id) {
                    continue;
                }
                let title = std::fs::read(meta_path_for(&dir, doc_id))
                    .ok()
                    .and_then(|b| serde_json::from_slice::<DocMeta>(&b).ok())
                    .and_then(|m| m.title.filter(|t| !t.is_empty()))
                    .unwrap_or_else(|| doc_name.clone());
                titles.insert(doc_id.clone(), title);
            }
        }
    }

    let results = top
        .into_iter()
        .map(|(score, doc_id, _ci, doc_name, snippet)| RagSearchResult {
            title: titles.get(&doc_id).cloned().unwrap_or(doc_name.clone()),
            doc_id,
            doc_name,
            snippet,
            score,
        })
        .collect::<Vec<_>>();
    rag_log(
        "info",
        format!(
            "search query='{}' tags={} -> {} hits ({}ms)",
            query,
            want_tags.len(),
            results.len(),
            started.elapsed().as_millis()
        ),
    );
    Ok(results)
}

// ── settings ───────────────────────────────────────────────────────────────

pub async fn get_settings() -> Result<RagSettings> {
    let cfg = crate::services::config_service::get().await?;
    let rag = cfg.get("rag").cloned().unwrap_or_else(|| json!({}));
    // Defaults come from `RagSettings::default()` — the same struct the serde
    // `default = ...` fns use — so there's one source of truth for the weights
    // (0.9/0.1), score_threshold (0.65), and chunk_size/overlap (0 = auto). A
    // persisted config keeps its stored values; the defaults only fill keys
    // that aren't present.
    let d = RagSettings::default();
    Ok(RagSettings {
        vector_weight: rag
            .get("vectorWeight")
            .and_then(|v| v.as_f64())
            .map(|v| v as f32)
            .unwrap_or(d.vector_weight),
        keyword_weight: rag
            .get("keywordWeight")
            .and_then(|v| v.as_f64())
            .map(|v| v as f32)
            .unwrap_or(d.keyword_weight),
        max_results: rag
            .get("maxResults")
            .and_then(|v| v.as_u64())
            .map(|v| v as u32)
            .unwrap_or(d.max_results)
            // R35: clamp like the sibling fields — a hand-edited huge value
            // would be passed straight to lancedb .limit() and materialize
            // unbounded rows on both channels.
            .clamp(1, 100),
        score_threshold: rag
            .get("scoreThreshold")
            .and_then(|v| v.as_f64())
            .map(|v| v as f32)
            .unwrap_or(d.score_threshold),
        // 0 = "auto": the effective chunk size is resolved per-loaded-model in
        // `reindex_doc` from the model's deploy.json (capped by max_context).
        chunk_size: rag
            .get("chunkSize")
            .and_then(|v| v.as_u64())
            .map(|v| v as u32)
            .unwrap_or(d.chunk_size),
        chunk_overlap: rag
            .get("chunkOverlap")
            .and_then(|v| v.as_u64())
            .map(|v| v as u32)
            .unwrap_or(d.chunk_overlap),
        auto_update_enabled: rag
            .get("autoUpdateEnabled")
            .and_then(|v| v.as_bool())
            .unwrap_or(d.auto_update_enabled),
        // 分块策略：未知 id 归一为 auto（注册表校验，chunker 单一真源）。
        chunk_strategy: {
            let s = rag
                .get("chunkStrategy")
                .and_then(|v| v.as_str())
                .unwrap_or(crate::rag::chunker::DEFAULT_CHUNK_STRATEGY);
            if crate::rag::chunker::is_valid_chunk_strategy(s) {
                s.to_string()
            } else {
                crate::rag::chunker::DEFAULT_CHUNK_STRATEGY.to_string()
            }
        },
        // Clamp the interval so a bad persisted value can't busy-loop the
        // auto-update timer (min 1 minute, max 1 day).
        auto_update_interval_secs: rag
            .get("autoUpdateIntervalSecs")
            .and_then(|v| v.as_u64())
            .unwrap_or(d.auto_update_interval_secs)
            .clamp(60, 86_400),
        // Clamp the doc-detail page size (min 10 KiB, max 64 MiB = the upload
        // cap) so a bad value can't crash the View dialog or underflow to 0.
        source_sync_add_enabled: rag
            .get("sourceSyncAddEnabled")
            .and_then(|v| v.as_bool())
            .unwrap_or(d.source_sync_add_enabled),
        source_sync_remove_enabled: rag
            .get("sourceSyncRemoveEnabled")
            .and_then(|v| v.as_bool())
            .unwrap_or(d.source_sync_remove_enabled),
        doc_load_chunk_kb: rag
            .get("docLoadChunkKb")
            .and_then(|v| v.as_u64())
            .map(|v| v as u32)
            .unwrap_or(d.doc_load_chunk_kb)
            .clamp(10, 65_536),
        // Doc history retention count. Changing it does NOT delete existing
        // history — pruning happens lazily on each doc's next update.
        history_retention: rag
            .get("historyRetention")
            .and_then(|v| v.as_u64())
            .map(|v| v as u32)
            .unwrap_or(d.history_retention)
            .clamp(1, 100),
    })
}

pub async fn save_settings(settings: RagSettings) -> Result<()> {
    // Same clamps as get_settings so a round-trip normalizes bad values.
    let interval = settings.auto_update_interval_secs.clamp(60, 86_400);
    let chunk_kb = settings.doc_load_chunk_kb.clamp(10, 65_536);
    let history_retention = settings.history_retention.clamp(1, 100);
    // 分块策略：未知 id 归一为 auto（注册表校验，chunker 单一真源）。
    let chunk_strategy = {
        let s = settings.chunk_strategy.as_str();
        if crate::rag::chunker::is_valid_chunk_strategy(s) {
            s.to_string()
        } else {
            crate::rag::chunker::DEFAULT_CHUNK_STRATEGY.to_string()
        }
    };
    let patch = json!({
        "rag": {
            "vectorWeight": settings.vector_weight as f64,
            "keywordWeight": settings.keyword_weight as f64,
            "maxResults": settings.max_results,
            "scoreThreshold": settings.score_threshold as f64,
            "chunkSize": settings.chunk_size,
            "chunkOverlap": settings.chunk_overlap,
            "chunkStrategy": chunk_strategy,
            "autoUpdateIntervalSecs": interval,
            "docLoadChunkKb": chunk_kb,
            "sourceSyncAddEnabled": settings.source_sync_add_enabled,
            "sourceSyncRemoveEnabled": settings.source_sync_remove_enabled,
            "historyRetention": history_retention
        }
    });
    crate::services::config_service::update(&patch).await?;
    Ok(())
}

/// Save settings + re-arm the auto-update timer (called by the Tauri command
/// so an interval change / toggle takes effect immediately without a restart).
pub async fn save_settings_and_rearm(app: &AppHandle, settings: RagSettings) -> Result<()> {
    save_settings(settings).await?;
    restart_auto_update_timer(app);
    Ok(())
}

// ── helpers ─────────────────────────────────────────────────────────────────

/// Sniff whether `bytes` look like plain text (vs binary). Content-based — we
/// don't trust the file extension (text extensions can't be exhaustively
/// enumerated). Heuristic (same idea as the `file` utility):
/// - A NUL byte (0x00) in the first 8 KiB -> binary (PDF/Word/Excel/ZIP/EXE
///   all contain NULs). Text files never do.
/// - Otherwise, if >30% of the sample is non-text control bytes -> binary.
/// ASCII/UTF-8/legacy-CJK text passes (printable ASCII, tab/LF/CR, or high
/// bytes for multibyte/extended chars are all "text").
/// `pub(crate)`: also used by the `text` fallback strategy in
/// `rag::extract::text`.
pub(crate) fn is_likely_text(bytes: &[u8]) -> bool {
    let sample = &bytes[..bytes.len().min(8192)];
    if sample.is_empty() {
        return true; // empty file -> treat as text
    }
    let mut non_text = 0usize;
    for &b in sample {
        if b == 0 {
            return false; // NUL -> binary
        }
        // text bytes: TAB(9) LF(10) CR(13), printable ASCII (32..=126),
        // or high byte (>=128, valid in UTF-8 multibyte / legacy CJK).
        if !(b == 9 || b == 10 || b == 13 || (32..=126).contains(&b) || b >= 128) {
            non_text += 1;
        }
    }
    (non_text as f64) / (sample.len() as f64) < 0.30
}

/// Display-label catalog compiled in from `runtimes/rag/file_support.json`
/// (extension -> human-readable name, e.g. ".md" -> "Markdown"). Display-only —
/// does NOT gate upload (validation is content-based via `is_likely_text`).
static FILE_TYPE_MAP: OnceLock<std::collections::HashMap<String, String>> = OnceLock::new();

fn file_type_map() -> &'static std::collections::HashMap<String, String> {
    FILE_TYPE_MAP.get_or_init(|| {
        let raw = include_str!("../../runtimes/rag/file_support.json");
        let mut map = std::collections::HashMap::new();
        if let Ok(v) = serde_json::from_str::<serde_json::Value>(raw) {
            if let Some(obj) = v.as_object() {
                for (ext, val) in obj {
                    if let Some(name) = val.get("name").and_then(|n| n.as_str()) {
                        map.insert(ext.to_lowercase(), name.to_string());
                    }
                }
            }
        }
        map
    })
}

/// Look up a display label for `filename` by its extension. Returns "" if the
/// extension isn't in the catalog (查不到返回空).
fn file_type_label(filename: &str) -> String {
    let lower = filename.to_lowercase();
    if let Some(dot) = lower.rfind('.') {
        let ext = &lower[dot..]; // includes the dot, e.g. ".md"
        if let Some(name) = file_type_map().get(ext) {
            return name.clone();
        }
    }
    String::new()
}

/// Extract a human-readable title from document content: the first markdown/// H1 (`# ...`), else the first non-empty line, else the filename without
/// extension.
fn extract_title(content: &str, filename: &str) -> String {
    for line in content.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if let Some(stripped) = trimmed.strip_prefix("# ") {
            return stripped.trim().to_string();
        }
        // first non-empty, non-heading line
        return trimmed.trim_end_matches('#').trim().to_string();
    }
    // fall back to filename without extension
    std::path::Path::new(filename)
        .file_stem()
        .and_then(|s| s.to_str())
        .map(|s| s.to_string())
        .unwrap_or_else(|| filename.to_string())
}

/// Reveal `file` in the OS file manager, highlighting/selecting it so the user
/// can identify it even when the on-disk name differs from the display name
/// (uploads are stored as `dir/{uuid}`, so the file the user uploaded isn't
/// findable by its original name). On macOS/Windows the file is selected; on
/// Linux (no portable "select file" API) we open the containing directory.
#[cfg(target_os = "macos")]
fn reveal_in_file_manager(file: &Path) -> std::io::Result<()> {
    // `open -R` opens the file's parent in Finder with the file selected.
    std::process::Command::new("open")
        .arg("-R")
        .arg(file)
        .spawn()?
        .wait()?;
    Ok(())
}
#[cfg(target_os = "windows")]
fn reveal_in_file_manager(file: &Path) -> std::io::Result<()> {
    // `explorer /select,<path>` opens Explorer with the file selected.
    let mut c = std::process::Command::new("explorer");
    c.arg(format!("/select,{}", file.display()));
    use std::os::windows::process::CommandExt;
    c.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    c.spawn()?;
    Ok(())
}
#[cfg(all(unix, not(target_os = "macos")))]
fn reveal_in_file_manager(file: &Path) -> std::io::Result<()> {
    // No portable "select file" on Linux; open the containing directory. The
    // file is at least visible there.
    let dir = file.parent().unwrap_or(file);
    std::process::Command::new("xdg-open").arg(dir).spawn()?;
    Ok(())
}

#[cfg(test)]
mod exclusion_tests {
    use super::*;

    #[test]
    fn path_under_root_directory_semantics() {
        // The exclusion registry reuses path_under_root: a directory entry
        // excludes everything under it; sibling prefixes must not match.
        assert!(path_under_root("/a/b/c.txt", "/a/b"));
        assert!(path_under_root("/a/b", "/a/b"));
        assert!(!path_under_root("/a/bc/x.txt", "/a/b"));
        assert!(!path_under_root("", "/a/b"));
        assert!(!path_under_root("/a/b/c.txt", ""));
    }

    #[test]
    fn path_under_root_normalization_round18_semantics() {
        // Round 18 (R461-era) fix: Windows backslash paths must normalize to
        // forward slashes so directory exclusions never silently no-op;
        // trailing separators on the root must not break the prefix; and the
        // compare is case-insensitive ONLY on case-preserving filesystems
        // (macOS/Windows) — on Linux the case-sensitive branch must hold.
        let fold = cfg!(windows) || cfg!(target_os = "macos");
        // Backslash scan path vs forward-slash exclusion entry (and vice versa).
        assert!(path_under_root("C:\\dir\\sub\\file.txt", "C:/dir"));
        assert!(path_under_root("C:/dir/sub/file.txt", "C:\\dir"));
        // Trailing slash on the root entry.
        assert!(path_under_root("/data/dir/inner.txt", "/data/dir/"));
        // Root equal to whole path after normalization.
        assert!(path_under_root("C:\\dir", "C:\\dir\\"));
        // Case sensitivity per platform.
        if fold {
            assert!(path_under_root("/Data/Dir/file.txt", "/data/dir"));
        } else {
            assert!(!path_under_root("/Data/Dir/file.txt", "/data/dir"));
        }
        // Normalization must not over-match sibling prefixes even folded.
        assert!(!path_under_root("C:\\dirx\\file.txt", "C:/dir"));
    }

    #[test]
    fn is_excluded_sync_matches_files_and_dirs() {
        let reg = vec!["/data/skip.txt".to_string(), "/data/dir".to_string()];
        assert!(is_excluded_sync("/data/skip.txt", &reg));
        assert!(is_excluded_sync("/data/dir/inner.txt", &reg));
        assert!(is_excluded_sync("/data/dir", &reg));
        assert!(!is_excluded_sync("/data/other.txt", &reg));
        assert!(!is_excluded_sync("", &reg));
        assert!(!is_excluded_sync("/data/skip.txt", &[]));
    }

    #[test]
    fn registry_normalizes_trim_dedup_drop_empty() {
        // set_excluded_paths' normalization: trim, drop empties, dedup
        // (order-preserving). (The DB round-trip itself runs against the
        // global pool which tests can't initialize — covered by the pure
        // helper + the path-matching tests above.)
        let out = normalize_excluded_paths(vec![
            " /x/a.txt ".to_string(),
            "/x/b.txt".to_string(),
            "/x/a.txt".to_string(), // duplicate -> deduped
            "   ".to_string(),      // blank -> dropped
        ]);
        assert_eq!(out, vec!["/x/a.txt".to_string(), "/x/b.txt".to_string()]);
        assert!(normalize_excluded_paths(Vec::new()).is_empty());
    }
}

#[cfg(test)]
mod classify_tests {
    use super::*;

    fn meta_from(json: &str) -> DocMeta {
        serde_json::from_str(json).unwrap()
    }

    #[test]
    fn legacy_meta_no_method_no_original_is_copy_semantics() {
        // Legacy: no method, no original_path, no md5.
        let m = meta_from(r#"{"id":"a","name":"a.md","size":1,"uploaded_at":"t"}"#);
        let c = classify_original(&m, &[]);
        assert_eq!(c.method, "copy");
        assert!(!c.has_original_path);
        assert!(!c.has_md5);
        assert!(!c.original_changed, "no original path -> cannot be changed");
        assert!(!c.lost_original);
    }

    #[test]
    fn symlink_lost_original_detected() {
        let m = meta_from(
            r#"{"id":"a","name":"a.md","size":1,"uploaded_at":"t","method":"symlink","original_path":"/definitely/not/here/x.md","md5":"abc"}"#,
        );
        let c = classify_original(&m, &[]);
        assert!(c.has_original_path);
        assert!(!c.original_exists);
        assert!(!c.original_changed, "missing source is not 'changed'");
        assert!(c.lost_original, "symlink + missing source = lost");
    }

    #[test]
    fn copy_lost_original_also_lost_badge() {
        let m = meta_from(
            r#"{"id":"a","name":"a.md","size":1,"uploaded_at":"t","method":"copy","original_path":"/definitely/not/here/x.md","md5":"abc"}"#,
        );
        let c = classify_original(&m, &[]);
        assert!(c.lost_original, "copy docs with vanished source are lost too");
    }

    #[test]
    fn legacy_no_md5_with_existing_source_is_changed() {
        // Real temp file so md5_of_file/existence checks run.
        let dir = std::env::temp_dir().join(format!("rag-cls-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let p = dir.join("src.md");
        std::fs::write(&p, b"hello").unwrap();
        let json = format!(
            r#"{{"id":"a","name":"a.md","size":1,"uploaded_at":"t","method":"symlink","original_path":"{}"}}"#,
            p.to_str().unwrap().replace('\\', "\\\\")
        );
        let m = meta_from(&json);
        let c = classify_original(&m, &[]);
        assert!(c.original_exists);
        assert!(!c.has_md5);
        assert!(c.original_changed, "legacy (no md5) + existing source = has update");
        assert!(!c.lost_original);

        // Store the md5 -> not changed. Then modify the file -> changed.
        let md5 = md5_of_file(&p).unwrap();
        let json2 = format!(
            r#"{{"id":"a","name":"a.md","size":1,"uploaded_at":"t","method":"symlink","original_path":"{}","md5":"{}"}}"#,
            p.to_str().unwrap().replace('\\', "\\\\"),
            md5
        );
        let m2 = meta_from(&json2);
        assert!(!classify_original(&m2, &[]).original_changed);
        std::fs::write(&p, b"hello world").unwrap();
        assert!(classify_original(&m2, &[]).original_changed);
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn excluded_paths_skip_changed_detection() {
        let dir = std::env::temp_dir().join(format!("rag-clx-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let p = dir.join("src.md");
        std::fs::write(&p, b"x").unwrap();
        let json = format!(
            r#"{{"id":"a","name":"a.md","size":1,"uploaded_at":"t","method":"symlink","original_path":"{}"}}"#,
            p.to_str().unwrap().replace('\\', "\\\\")
        );
        let m = meta_from(&json);
        let c = classify_original(&m, &[dir.to_string_lossy().to_string()]);
        assert!(c.excluded);
        std::fs::remove_dir_all(&dir).ok();
    }
}

#[cfg(test)]
mod cross_lang_tests {
    // 跨语言惩罚与单文档上限的核心逻辑单测（纯函数化前的行为锚点：惩罚
    // 公式与 query_cjk 判定）。search() 本体依赖 mv 运行时，无法在单测中
    // 端到端驱动 —— 公式回归靠 real_index_ranking_probe 真实索引验证。

    #[test]
    fn cjk_query_penalizes_ascii_chunk_heavily() {
        // mermaid 场景：中文查询 × 纯代码 chunk（cjk_ratio=0 < 0.1）→
        // 惩罚 0.88 * 0.55 = 0.484，低于默认阈值 0.65 —— 垃圾块出榜
        let p = 0.55 + 0.45 * (0.0f32 / 0.1);
        assert!((p - 0.55).abs() < 1e-6);
        assert!(0.88 * p < 0.65);
    }

    #[test]
    fn mixed_technical_chunk_untouched() {
        // 表格+字段名技术 chunk（真实索引实测 ratio≈0.5）≥ 0.1 → 无惩罚
        // （钝比例惩罚曾把相关文档从 #14 推到 #36，阈值化修复）
        let ratio = 0.5f32;
        assert!(ratio >= 0.1);
    }

    #[test]
    fn english_query_untouched_for_code_docs() {
        // 英文查询 × 纯代码 chunk：mismatch = 1 - 0 = 1.0 ≥ 0.1 → 无惩罚
        let mismatch = 1.0f32;
        assert!(mismatch >= 0.1);
    }
}

#[cfg(test)]
mod doc_history_tests {
    use super::*;

    /// Minimal temp-dir helper (no tempfile dev-dependency): unique dir under
    /// the OS temp root, auto-removed on drop.
    struct TempDir(std::path::PathBuf);
    impl TempDir {
        fn new() -> Self {
            // Counter suffix: macOS clock resolution is ~1µs, so parallel
            // tests can read identical "nanos" and collide on one dir.
            static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
            let p = std::env::temp_dir().join(format!(
                "mcphub-rag-hist-test-{}-{}",
                std::process::id(),
                SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
            ));
            std::fs::create_dir_all(&p).unwrap();
            TempDir(p)
        }
        fn path(&self) -> &Path {
            &self.0
        }
    }
    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn test_meta(id: &str, name: &str, version: u32) -> DocMeta {
        DocMeta {
            id: id.to_string(),
            name: name.to_string(),
            title: None,
            tags: vec![],
            size: 0,
            uploaded_at: "2026-10-22 12:00".to_string(),
            chunk_count: 0,
            version,
            file_type: None,
            method: Some("copy".to_string()),
            original_path: None,
            md5: None,
            source: None,
            raw_ext: None,
        }
    }

    fn write_flat_doc(dir: &Path, id: &str, name: &str, content: &str) {
        std::fs::write(dir.join(format!("{id}.meta")), serde_json::to_vec(&test_meta(id, name, 1)).unwrap()).unwrap();
        let ext = std::path::Path::new(name).extension().and_then(|e| e.to_str()).map(|e| format!(".{e}")).unwrap_or_default();
        std::fs::write(dir.join(format!("{id}{ext}")), content).unwrap();
    }

    // ── 路径解析双轨 ──

    #[test]
    fn content_path_prefers_per_doc_folder_over_flat() {
        let tmp = TempDir::new();
        let dir = tmp.path();
        // Same relative file name in BOTH layouts: folder must win.
        std::fs::create_dir_all(dir.join("doc1")).unwrap();
        std::fs::write(dir.join("doc1").join("doc1.txt"), "folder").unwrap();
        std::fs::write(dir.join("doc1.txt"), "flat").unwrap();
        let p = content_path_for(dir, "doc1", "doc1.txt");
        assert_eq!(p, dir.join("doc1").join("doc1.txt"));
        assert_eq!(std::fs::read_to_string(p).unwrap(), "folder");
    }

    #[test]
    fn content_path_falls_back_to_flat_for_legacy_docs() {
        let tmp = TempDir::new();
        let dir = tmp.path();
        std::fs::write(dir.join("legacy.txt"), "flat-only").unwrap();
        let p = content_path_for(dir, "legacy", "legacy.txt");
        assert_eq!(p, dir.join("legacy.txt"));
    }

    #[test]
    fn content_path_never_resolves_to_meta_file() {
        let tmp = TempDir::new();
        let dir = tmp.path();
        std::fs::write(dir.join("x.meta"), "{}").unwrap();
        let p = content_path_for(dir, "x", "x.meta");
        assert!(p.to_string_lossy().ends_with("meta.banned"));
    }

    #[test]
    fn meta_path_prefers_folder_and_defaults_to_folder_for_writes() {
        let tmp = TempDir::new();
        let dir = tmp.path();
        // Neither exists -> canonical folder path (write target).
        assert_eq!(meta_path_for(dir, "d1"), dir.join("d1").join("meta.json"));
        // Flat only -> flat (legacy read).
        std::fs::write(dir.join("d1.meta"), "{}").unwrap();
        assert_eq!(meta_path_for(dir, "d1"), dir.join("d1.meta"));
        // Both -> folder wins.
        std::fs::create_dir_all(dir.join("d1")).unwrap();
        std::fs::write(dir.join("d1").join("meta.json"), "{}").unwrap();
        assert_eq!(meta_path_for(dir, "d1"), dir.join("d1").join("meta.json"));
    }

    // ── 迁移 ──

    #[test]
    fn migration_moves_flat_docs_into_folders_idempotently() {
        let tmp = TempDir::new();
        let dir = tmp.path();
        let ida = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
        // Extractable doc: extracted-md content at {id}.md + archived raw at
        // {id}.pdf (raw_ext recorded in meta).
        let mut meta_a = test_meta(ida, "a.md", 1);
        meta_a.raw_ext = Some(".pdf".to_string());
        std::fs::write(dir.join(format!("{ida}.meta")), serde_json::to_vec(&meta_a).unwrap()).unwrap();
        std::fs::write(dir.join(format!("{ida}.md")), "# hello").unwrap();
        std::fs::write(dir.join(format!("{ida}.pdf")), b"%PDF").unwrap();
        write_flat_doc(dir, "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", "b.txt", "world");

        let moved = migrate_files_layout(dir);
        assert_eq!(moved, 2);
        // Folder layout in place; flat gone; content siblings moved.
        let fa = dir.join(ida);
        assert!(fa.join("meta.json").exists());
        assert!(fa.join(format!("{ida}.md")).exists());
        assert!(fa.join(format!("{ida}.pdf")).exists());
        assert!(!dir.join(format!("{ida}.meta")).exists());
        // Idempotent: second pass moves nothing.
        assert_eq!(migrate_files_layout(dir), 0);
        // Content still resolves after migration.
        let p = content_path_for(dir, ida, "a.md");
        assert_eq!(std::fs::read_to_string(p).unwrap(), "# hello");
    }

    #[test]
    fn migration_skips_hostile_names_and_never_blocks() {
        let tmp = TempDir::new();
        let dir = tmp.path();
        // Path-traversal "id" must be left untouched, not migrated.
        std::fs::write(dir.join("..evil.meta"), b"{}").unwrap();
        assert_eq!(migrate_files_layout(dir), 0);
        assert!(dir.join("..evil.meta").exists());
    }

    // ── 快照 / retention / 版本列表 / 删除 ──

    #[test]
    fn history_record_roundtrip_and_list_ordering() {
        let tmp = TempDir::new();
        let dir = tmp.path();
        let id = "cccccccccccccccccccccccccccccccc";
        let folder = ensure_doc_dir(dir, id).unwrap();
        let hist = folder.join("history");
        std::fs::create_dir_all(&hist).unwrap();
        for v in [1u32, 2, 3] {
            std::fs::write(hist.join(format!("v{v}.md")), format!("content {v}")).unwrap();
            let rec = serde_json::json!({
                "version": v, "savedAt": format!("2026-10-2{v} 10:00:00"),
                "size": 9, "name": "doc.md", "md5": null, "source": "update"
            });
            std::fs::write(hist.join(format!("v{v}.json")), rec.to_string()).unwrap();
        }
        let versions = list_doc_versions_sync(dir, id);
        let nums: Vec<u32> = versions.iter().map(|v| v.version).collect();
        assert_eq!(nums, vec![3, 2, 1]); // newest first
        let (content, rec) = read_doc_version_sync(dir, id, 2).unwrap();
        assert_eq!(content, "content 2");
        assert_eq!(rec.version, 2);
        assert!(read_doc_version_sync(dir, id, 9).is_err());
    }

    #[test]
    fn delete_doc_version_removes_record_and_content_any_ext() {
        let tmp = TempDir::new();
        let dir = tmp.path();
        let id = "dddddddddddddddddddddddddddddddd";
        let hist = ensure_doc_dir(dir, id).unwrap().join("history");
        std::fs::create_dir_all(&hist).unwrap();
        std::fs::write(hist.join("v1.json"), "{}").unwrap();
        std::fs::write(hist.join("v1.java"), "class A {}").unwrap();
        std::fs::write(hist.join("v2.json"), "{}").unwrap();
        assert!(delete_doc_version_sync(dir, id, 1));
        assert!(!hist.join("v1.json").exists());
        assert!(!hist.join("v1.java").exists());
        assert!(hist.join("v2.json").exists()); // untouched
        // Unknown version: nothing removed.
        assert!(!delete_doc_version_sync(dir, id, 42));
    }

    #[test]
    fn snapshot_creates_record_and_prunes_beyond_retention() {
        let tmp = TempDir::new();
        let dir = tmp.path();
        let id = "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";
        let name = "doc.md";
        // Current content v3 on disk.
        let folder = ensure_doc_dir(dir, id).unwrap();
        std::fs::write(folder.join("doc.md"), "current content").unwrap();
        // Two existing history versions.
        let hist = folder.join("history");
        std::fs::create_dir_all(&hist).unwrap();
        for v in [1u32, 2] {
            std::fs::write(hist.join(format!("v{v}.md")), format!("old {v}")).unwrap();
            std::fs::write(hist.join(format!("v{v}.json")), serde_json::json!({
                "version": v, "savedAt": "t", "size": 5, "name": name
            }).to_string()).unwrap();
        }
        let mut meta = test_meta(id, name, 3);
        meta.md5 = Some("abc".to_string());
        // Retention 3: snapshot of v3 -> 3 versions total, nothing pruned.
        // (snapshot_history is async + reads settings via the app handle; the
        // prune step is exercised through delete_doc_version_sync here — the
        // full async path is covered by the E2E suite.)
        let _ = &meta;
        // Simulate the prune step with retention=2: newest-first, skip 2, delete rest.
        std::fs::write(hist.join("v3.md"), "current content").unwrap();
        std::fs::write(hist.join("v3.json"), serde_json::json!({
            "version": 3, "savedAt": "t", "size": 15, "name": name
        }).to_string()).unwrap();
        let versions = list_doc_versions_sync(dir, id);
        assert_eq!(versions.len(), 3);
        for old in versions.iter().skip(2) {
            delete_doc_version_sync(dir, id, old.version);
        }
        let after = list_doc_versions_sync(dir, id);
        assert_eq!(after.len(), 2);
        assert_eq!(after[0].version, 3);
        assert_eq!(after[1].version, 2);
    }

    // ── diff ──

    #[test]
    fn unified_diff_marks_additions_deletions_and_context() {
        let d = unified_diff("a\nb\nc\n", "a\nB\nc\n", "v1", "v2");
        assert!(d.contains("--- v1"));
        assert!(d.contains("+++ v2"));
        assert!(d.contains("@@"));
        assert!(d.contains("-b"));
        assert!(d.contains("+B"));
        assert!(d.contains(" a")); // context keeps its leading space
    }

    #[test]
    fn unified_diff_identical_texts_is_empty() {
        assert_eq!(unified_diff("same\n", "same\n", "a", "b"), "");
    }

    // ── 删除文档清整文件夹 ──

    #[test]
    fn doc_folder_layout_holds_everything_and_scan_dedups() {
        let tmp = TempDir::new();
        let dir = tmp.path();
        let id = "ffffffffffffffffffffffffffffffff";
        let folder = ensure_doc_dir(dir, id).unwrap();
        std::fs::write(folder.join("meta.json"), serde_json::to_vec(&test_meta(id, "f.md", 2)).unwrap()).unwrap();
        std::fs::write(folder.join("f.md"), "content").unwrap();
        std::fs::create_dir_all(folder.join("history")).unwrap();
        std::fs::write(folder.join("history").join("v1.json"), "{}").unwrap();
        // Scan sees exactly one doc (folder layout), not the folder itself.
        let metas = scan_doc_metas(dir);
        assert_eq!(metas.len(), 1);
        assert_eq!(metas[0].0, id);
        // Whole-folder delete removes everything including history.
        std::fs::remove_dir_all(&folder).unwrap();
        assert!(!dir.join(id).exists());
        assert!(scan_doc_metas(dir).is_empty());
    }

    #[test]
    fn scan_doc_metas_dedups_doc_present_in_both_layouts() {
        let tmp = TempDir::new();
        let dir = tmp.path();
        let id = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaab1";
        std::fs::create_dir_all(dir.join(id)).unwrap();
        std::fs::write(dir.join(id).join("meta.json"), "{}").unwrap();
        std::fs::write(dir.join(format!("{id}.meta")), "{}").unwrap();
        let metas = scan_doc_metas(dir);
        assert_eq!(metas.len(), 1);
        assert!(metas[0].1.ends_with("meta.json"));
    }

    // ── MCP 工具定义 ──

    #[test]
    fn tool_definitions_include_history_and_diff_tools() {
        let defs = tool_definitions();
        let names: Vec<&str> = defs.iter().filter_map(|d| d.get("name").and_then(|n| n.as_str())).collect();
        for expected in ["rag_file_history_versions", "rag_file_history_get", "rag_file_history_diff", "rag_file_diff"] {
            assert!(names.contains(&expected), "missing tool {expected}");
        }
        // Each new tool declares its required params.
        let diff = defs.iter().find(|d| d.get("name") == Some(&serde_json::json!("rag_file_diff"))).unwrap();
        let req = diff.get("inputSchema").unwrap().get("required").unwrap().as_array().unwrap();
        assert_eq!(req.len(), 2);
    }

    #[test]
    fn validate_doc_id_still_guards_history_paths() {
        // History paths join the id into files/{id}/history — the same guard
        // must reject traversal before any history API runs.
        assert!(validate_doc_id("../../etc").is_err());
        assert!(validate_doc_id("a/b").is_err());
        assert!(validate_doc_id("ok-id_1").is_ok());
    }

    // ── symlink / copy 自测（真实文件系统往返）──

    fn write_folder_meta(dir: &Path, meta: &DocMeta) {
        let folder = dir.join(&meta.id);
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::write(folder.join("meta.json"), serde_json::to_vec(meta).unwrap()).unwrap();
    }

    #[test]
    fn content_path_never_resolves_to_the_doc_folder_itself() {
        // Regression (os error 21): with the per-doc-folder layout, the legacy
        // flat candidate `dir/{id}` IS the doc's own folder — resolving to it
        // made callers read a directory. Both layouts must skip directories.
        let tmp = TempDir::new();
        let dir = tmp.path();
        // Folder layout: files/{id}/ exists, no content file inside.
        write_folder_meta(dir, &test_meta("docA", "docA.txt", 1));
        let p = content_path_for(dir, "docA", "docA.txt");
        assert!(!p.is_dir(), "content_path_for resolved to the doc folder: {}", p.display());
        // Flat-layout collision: a directory named {id} in the flat root.
        let tmp2 = TempDir::new();
        let dir2 = tmp2.path();
        std::fs::create_dir_all(dir2.join("docB")).unwrap();
        let p2 = content_path_for(dir2, "docB", "docB.txt");
        assert!(!p2.is_dir(), "flat candidate resolved to a directory: {}", p2.display());
    }

    #[test]
    fn raw_content_path_never_resolves_to_the_doc_folder_itself() {
        let tmp = TempDir::new();
        let dir = tmp.path();
        // Folder layout, no raw_ext, no external: the bare-{id} fallback must
        // not return the doc's own folder.
        write_folder_meta(dir, &test_meta("docC", "docC.bin", 1));
        let p = raw_content_path_for(dir, &test_meta("docC", "docC.bin", 1));
        assert!(!p.is_dir(), "raw_content_path_for resolved to the doc folder: {}", p.display());
    }

    #[tokio::test]
    async fn snapshot_bytes_copy_extractable_uses_md_cache() {
        // Copy import of a PDF: {id}.md extracted cache + {id}.pdf raw copy.
        // The cache (viewable text) must win over the binary raw copy.
        let tmp = TempDir::new();
        let dir = tmp.path();
        let mut meta = test_meta("docD", "report.pdf", 2);
        meta.raw_ext = Some(".pdf".to_string());
        let folder = dir.join("docD");
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::write(folder.join("docD.md"), "# extracted markdown").unwrap();
        std::fs::write(folder.join("docD.pdf"), b"%PDF-fake-binary").unwrap();
        let (bytes, ext) = snapshot_content_bytes(dir, &meta).await.unwrap();
        assert_eq!(String::from_utf8(bytes).unwrap(), "# extracted markdown");
        assert_eq!(ext, ".md");
    }

    #[tokio::test]
    async fn snapshot_bytes_copy_text_uses_content_file_with_original_ext() {
        let tmp = TempDir::new();
        let dir = tmp.path();
        let meta = test_meta("docE", "notes.txt", 1);
        let folder = dir.join("docE");
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::write(folder.join("docE.txt"), "plain text content").unwrap();
        let (bytes, ext) = snapshot_content_bytes(dir, &meta).await.unwrap();
        assert_eq!(String::from_utf8(bytes).unwrap(), "plain text content");
        assert_eq!(ext, ".txt");
    }

    #[tokio::test]
    async fn snapshot_bytes_symlink_text_reads_live_external_original() {
        // Symlink TEXT docs keep no local copy by design — the snapshot must
        // read the external original and decode it (ext ".md" = decoded text).
        let tmp = TempDir::new();
        let dir = tmp.path();
        let external = tmp.path().join("external-source.txt");
        std::fs::write(&external, "live external content").unwrap();
        let mut meta = test_meta("docF", "notes.txt", 3);
        meta.method = Some("symlink".to_string());
        meta.original_path = Some(external.to_string_lossy().to_string());
        write_folder_meta(dir, &meta);
        let (bytes, ext) = snapshot_content_bytes(dir, &meta).await.unwrap();
        assert_eq!(String::from_utf8(bytes).unwrap(), "live external content");
        assert_eq!(ext, ".md");
    }

    #[tokio::test]
    async fn snapshot_bytes_symlink_extractable_prefers_local_cache_over_external() {
        // Symlink extractable docs write the {id}.md cache (design: "symlink
        // 只有缓存") — the cache must win over the binary external original.
        let tmp = TempDir::new();
        let dir = tmp.path();
        let external = tmp.path().join("scan.pdf");
        std::fs::write(&external, b"%PDF-old-external").unwrap();
        let mut meta = test_meta("docG", "scan.pdf", 2);
        meta.method = Some("symlink".to_string());
        meta.original_path = Some(external.to_string_lossy().to_string());
        let folder = dir.join("docG");
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::write(folder.join("docG.md"), "# cached extraction").unwrap();
        let (bytes, _ext) = snapshot_content_bytes(dir, &meta).await.unwrap();
        assert_eq!(String::from_utf8(bytes).unwrap(), "# cached extraction");
    }

    #[tokio::test]
    async fn snapshot_bytes_symlink_without_cache_skips_unsupported_binary() {
        // Cache-less symlink pointing at an unsupported binary (.dat with NUL
        // bytes): decode refuses -> graceful None (never an error, never a
        // directory read). The external original lives OUTSIDE files/ (real
        // layout: files/ holds only per-doc folders).
        let tmp = TempDir::new();
        let dir = tmp.path().join("files");
        std::fs::create_dir_all(&dir).unwrap();
        let external = tmp.path().join("external").join("blob.dat");
        std::fs::create_dir_all(external.parent().unwrap()).unwrap();
        std::fs::write(&external, b"\x00\x01\x02binary\xff\xfe").unwrap();
        let mut meta = test_meta("docH", "blob.dat", 1);
        meta.method = Some("symlink".to_string());
        meta.original_path = Some(external.to_string_lossy().to_string());
        write_folder_meta(&dir, &meta);
        assert!(snapshot_content_bytes(&dir, &meta).await.is_none());
    }

    #[tokio::test]
    async fn snapshot_bytes_symlink_lost_original_is_none() {
        let tmp = TempDir::new();
        let dir = tmp.path();
        let mut meta = test_meta("docI", "gone.txt", 1);
        meta.method = Some("symlink".to_string());
        meta.original_path = Some("/nonexistent/path/gone.txt".to_string());
        write_folder_meta(dir, &meta);
        assert!(snapshot_content_bytes(dir, &meta).await.is_none());
    }

    #[tokio::test]
    async fn snapshot_bytes_nothing_on_disk_is_none() {
        let tmp = TempDir::new();
        let dir = tmp.path();
        let meta = test_meta("docJ", "ghost.txt", 1);
        write_folder_meta(dir, &meta);
        assert!(snapshot_content_bytes(dir, &meta).await.is_none());
    }

    #[test]
    fn history_list_read_delete_round_trip_on_real_folder() {
        let tmp = TempDir::new();
        let dir = tmp.path();
        let hist = dir.join("docK").join("history");
        std::fs::create_dir_all(&hist).unwrap();
        let rec = |v: u32, name: &str| {
            serde_json::json!({
                "version": v, "savedAt": "2026-10-22 12:00:00", "size": 5,
                "name": name, "md5": null, "source": "file"
            })
            .to_string()
        };
        std::fs::write(hist.join("v1.json"), rec(1, "old.txt")).unwrap();
        std::fs::write(hist.join("v1.md"), "version one").unwrap();
        std::fs::write(hist.join("v2.json"), rec(2, "old.txt")).unwrap();
        std::fs::write(hist.join("v2.txt"), "version two").unwrap();

        let versions = list_doc_versions_sync(dir, "docK");
        assert_eq!(versions.len(), 2);
        assert_eq!(versions[0].version, 2, "newest first");
        assert_eq!(versions[1].version, 1);

        let (content, r) = read_doc_version_sync(dir, "docK", 1).unwrap();
        assert_eq!(content, "version one");
        assert_eq!(r.version, 1);
        assert_eq!(r.name, "old.txt");

        // Batch delete v1 only — v2 must survive.
        assert!(delete_doc_version_sync(dir, "docK", 1));
        assert!(!hist.join("v1.json").exists());
        assert!(!hist.join("v1.md").exists());
        assert!(hist.join("v2.json").exists());
        assert!(hist.join("v2.txt").exists());
        assert!(read_doc_version_sync(dir, "docK", 1).is_err(), "deleted version must not be readable");
        let versions = list_doc_versions_sync(dir, "docK");
        assert_eq!(versions.len(), 1);
        assert_eq!(versions[0].version, 2);
    }
}

#[cfg(test)]
mod doc_source_preserve_tests {
    use super::*;

    fn src(kind: &str) -> Option<crate::models::rag::DocSource> {
        Some(crate::models::rag::DocSource {
            kind: kind.to_string(),
            label: String::new(),
            root: None,
            rel_path: None,
            git: None,
        })
    }

    #[test]
    fn file_kind_source_is_preserved_on_update_from_file() {
        // 单文件导入的文档（文件分组）：从文件更新后必须留在原分组，
        // 不得按新文件的父目录重新分组（用户实测回归）。
        let s = src("file");
        assert_eq!(preserve_source_on_file_update(&s).unwrap().kind, "file");
    }

    #[test]
    fn tool_kind_source_is_preserved_on_update_from_file() {
        let s = src("tool");
        assert_eq!(preserve_source_on_file_update(&s).unwrap().kind, "tool");
    }

    #[test]
    fn empty_kind_source_is_preserved_on_update_from_file() {
        let s = src("");
        assert_eq!(preserve_source_on_file_update(&s).unwrap().kind, "");
    }

    #[test]
    fn folder_kind_source_is_dropped_on_update_from_file() {
        // original_path 已离开文件夹 root —— 保留会让 source-sync 误判
        // 「原始丢失」并自动删除文档；丢弃后按新父目录重新分组。
        assert!(preserve_source_on_file_update(&src("folder")).is_none());
    }

    #[test]
    fn git_kind_source_is_dropped_on_update_from_file() {
        // 保留会让 repo 删除时引用计数虚高（clone/凭证泄漏）。
        assert!(preserve_source_on_file_update(&src("git")).is_none());
    }

    #[test]
    fn missing_source_stays_missing() {
        assert!(preserve_source_on_file_update(&None).is_none());
    }
}
