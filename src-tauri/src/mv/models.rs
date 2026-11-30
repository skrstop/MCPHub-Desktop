//! mv::models — model inventory, selection persistence, download, and path
//! resolution. Moved verbatim from `rag/service.rs` in the Phase 2 shared
//! runtime extraction (paths and behavior unchanged; `mv.model` is the new
//! selection key with `rag.model` as the read fallback for existing installs).

use super::{embedder::{detect_format, read_max_context}, data_dir};
use crate::rag::service::rag_log;
use anyhow::{anyhow, Result};
use serde::Serialize;
use serde_json::json;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Emitter, Manager};

/// Bundled model root. In **dev** (`tauri dev`) the source dir
/// (`CARGO_MANIFEST_DIR/runtimes/rag/model/embedding`) is preferred so edits to the
/// model files take effect live WITHOUT tauri recopying them to the target
/// dir - and so deleted size dirs don't linger as stale copies under
/// `target/debug/runtimes/` (tauri copies resources to target but does NOT
/// remove dirs deleted from source, which made phantom `f16`/`q4` entries
/// appear in the dropdown). In a packaged build the source path doesn't exist
/// on the user's machine, so we fall back to the bundled resource dir.
/// Layout: `model/embedding/<family>/<size>/` — the `embedding` level groups
/// model kinds (embedding today; room for e.g. reranker later).
/// Which model family tree a path/listing/download operation targets. Both
/// kinds share the exact `<kind>/<family>/<size>/` layout and deploy.json
/// contract; only the roots differ.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ModelKind {
    Embedding,
    Decision,
}

impl ModelKind {
    pub fn dir_name(self) -> &'static str {
        match self {
            ModelKind::Embedding => "embedding",
            ModelKind::Decision => "decision",
        }
    }
}

pub(crate) fn model_root_kind(app: &AppHandle, kind: ModelKind) -> Result<PathBuf> {
    // Decision models live in their own runtime dir (`runtimes/decision/model`)
    //, a sibling of `runtimes/rag`; embedding models stay under `runtimes/rag/model`.
    let rel: &[&str] = match kind {
        ModelKind::Embedding => &["runtimes", "rag", "model", "embedding"],
        ModelKind::Decision => &["runtimes", "decision", "model"],
    };
    let src = rel
        .iter()
        .fold(PathBuf::from(env!("CARGO_MANIFEST_DIR")), |p, s| p.join(s));
    if src.exists() {
        return Ok(src);
    }
    if let Ok(resource) = app.path().resource_dir() {
        let p = rel
            .iter()
            .fold(resource, |p, s| p.join(s));
        if p.exists() {
            return Ok(p);
        }
    }
    Ok(src)
}

/// Writable store for DOWNLOADED models: `<app_data>/rag/models/embedding/<family>/<size>/`.
/// The bundled resource dir is read-only in a signed app, so models fetched
/// via deploy.json `downloadUrls` land here. Mirrors the bundled layout
/// (including the `embedding` kind level). Performs a one-time best-effort
/// migration of pre-`embedding` downloads (`models/<family>` →
/// `models/embedding/<family>`).
pub(crate) fn download_root_kind(app: &AppHandle, kind: ModelKind) -> Result<PathBuf> {
    let base = data_dir(app)?.join("models");
    let root = base.join(kind.dir_name());
    // Legacy flat-dir migration (pre-`embedding` downloads lived directly
    // under models/<family>) is an EMBEDDING-era concern: legacy dirs can
    // only be embedding models, so run the rename sweep only for the
    // embedding kind — under the decision root it would strand embedding
    // families inside models/decision/.
    if kind == ModelKind::Embedding && base.exists() {
        if let Err(e) = std::fs::create_dir_all(&root) {
            log::warn!("create download model dir {}: {}", root.display(), e);
        }
        // Migrate legacy flat family dirs (best-effort; rename is atomic).
        if let Ok(entries) = std::fs::read_dir(&base) {
            for entry in entries.flatten() {
                let name = entry.file_name();
                let name = name.to_string_lossy();
                // Skip every known kind dir — with ModelKind::Decision the
                // base dir legitimately holds `decision/` too; renaming it
                // into the embedding tree would orphan all decision models.
                if matches!(name.as_ref(), "embedding" | "decision")
                    || !entry.path().is_dir()
                {
                    continue;
                }
                let dst = root.join(&*name);
                if dst.exists() {
                    continue;
                }
                if let Err(e) = std::fs::rename(entry.path(), &dst) {
                    log::warn!("migrate downloaded model dir {}: {}", name, e);
                } else {
                    log::info!("migrated downloaded models to {}", dst.display());
                }
            }
        }
    }
    Ok(root)
}

/// The out-of-box default ready size: the size whose `deploy.json` has
/// `"default": true` (and is ready), else the first ready size. Also the
/// fallback when the persisted selection is gone (a model deleted in a later
/// version). Sync (scans the model dirs).
pub(crate) fn default_size(app: &AppHandle) -> Option<String> {
    let models = list_models(app).ok()?;
    models
        .iter()
        .find(|m| m.is_default && m.ready)
        .or_else(|| models.iter().find(|m| m.ready))
        .map(|m| m.size.clone())
}

/// The model's context window in tokens, from the SELECTED (or default) size
/// dir's `config.json` `max_position_embeddings`. Used by the UI to cap the
/// `chunk_size` input. Async because it reads the persisted selection; reads
/// the file directly (no runtime) so the bound is available with RAG off.
/// GGUF size dirs ship a config.json, so this works without loading the model.
/// Falls back to 2048 if no size resolves.
pub async fn model_max_context(app: &AppHandle) -> u32 {
    let size = current_model().await.or_else(|| default_size(app));
    let dir = size.and_then(|s| resolve_model_paths(app, &s).ok().flatten());
    dir.map(|d| read_max_context(&d)).unwrap_or(2048)
}

/// The loaded model's chunk-size recommendation: `(max_context, chunk_size?,
/// chunk_overlap?)`. The chunk values come from the selected size's
/// `deploy.json` (`chunkSize` / `chunkOverlap`) — the model author's
/// recommended retrieval granularity. `None` when the size dir isn't ready or
/// the deploy.json omits the fields (the service falls back to 1024/100).
/// Surfaced via `rag_model_limits` so the frontend's Auto mode can SHOW the
/// resolved values (sliders disabled) and seed them when the user switches to
/// manual. `max_context` is read the same way as `model_max_context`.
pub async fn model_chunk_recommendation(app: &AppHandle) -> (u32, Option<u32>, Option<u32>) {
    let size = current_model().await.or_else(|| default_size(app));
    let dir = size.and_then(|s| resolve_model_paths(app, &s).ok().flatten());
    let Some(d) = dir else {
        return (2048, None, None);
    };
    let max_ctx = read_max_context(&d);
    let cfg = crate::mv::embedder::read_deploy_config(&d);
    (max_ctx, cfg.chunk_size, cfg.chunk_overlap)
}

/// Sum the on-disk size of the model file in a ready size dir: exactly
/// `model.gguf` (the canonical published name — other `*.gguf` names are not
/// recognized as a downloaded model). 0 when absent.
fn model_file_size(dir: &Path) -> u64 {
    dir.join("model.gguf")
        .metadata()
        .map(|m| m.len())
        .unwrap_or(0)
}

// ── model selection ─────────────────────────────────────────────────────────

/// One selectable model size, surfaced to the frontend dropdown.
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct RagModelInfo {
    /// Size key, e.g. "default", "q4", "f16". Used as the selection key
    /// (persisted in `config_json.rag.model`).
    pub size: String,
    /// Unique selection key "<family>/<size>" (e.g. "statim/multilingual").
    /// Sizes alone can collide across families (laya/multilingual vs
    /// statim/multilingual), so new selections persist the key; bare-size
    /// selections (legacy) still resolve via the family scan.
    #[serde(default)]
    pub key: String,
    /// Dropdown label, e.g. "model_q4".
    pub label: String,
    /// "ready" (model file present, bundled or downloaded) | "downloadable"
    /// (only download.url, not yet downloaded) | "unavailable".
    pub status: String,
    /// True if the model file (*.gguf) is available now
    /// (selectable).
    pub ready: bool,
    /// True if a download.url exists (can be fetched).
    pub downloadable: bool,
    /// Backend format: "gguf" | "" (not ready). Drives the strategy
    /// (`embedder::load_embedder`) and shows as a dropdown badge. For
    /// downloadable sizes the future format is read from download.url's `type`
    /// so the badge shows even before download.
    #[serde(default)]
    pub format: String,
    /// Total size in bytes of the model file(s) on disk (ready sizes only);
    /// 0 for downloadable sizes (unknown until downloaded). Shown in the
    /// dropdown.
    #[serde(default)]
    pub file_size: u64,
    /// Human description from the size dir's `deploy.json` `"description"` field
    /// (shown in the dropdown next to the file size). Empty when absent.
    #[serde(default)]
    pub description: String,
    /// True if this size's `deploy.json` has `"default": true` - the out-of-box
    /// model and the fallback when the persisted selection is gone (a model
    /// deleted in a later version). Surfaced so the dropdown can badge it.
    #[serde(default, rename = "default")]
    pub is_default: bool,
    /// Sort order from deploy.json `"sort"` (lower = higher in dropdown; 0 default).
    #[serde(default)]
    pub sort: i32,
    /// Download source names (deploy.json `downloadUrls` keys, default first).
    /// Empty for ready/unavailable sizes. The frontend shows a source picker
    /// when there is more than one.
    #[serde(default)]
    pub download_sources: Vec<String>,
}

/// Scan `model/<family>/<size>/` and return one entry per size. A size is
/// "ready" iff its size dir (downloaded copy preferred, else the bundled dir)
/// contains exactly `model.gguf` — any other `*.gguf` name (e.g. a
/// user-renamed `model.gguf`) does NOT count as downloaded. "downloadable"
/// when the size's `deploy.json` has a non-empty `downloadUrls` object but no
/// `model.gguf` yet.
pub fn list_models(app: &AppHandle) -> Result<Vec<RagModelInfo>> {
    list_models_kind(app, ModelKind::Embedding)
}

pub fn list_models_kind(app: &AppHandle, kind: ModelKind) -> Result<Vec<RagModelInfo>> {
    let root = model_root_kind(app, kind)?;
    let dl_root = download_root_kind(app, kind)?;
    let mut out: Vec<RagModelInfo> = Vec::new();
    if !root.exists() {
        return Ok(out);
    }
    for fam in std::fs::read_dir(&root)? {
        // Skip unreadable entries instead of failing the whole list (same
        // as the other family scans).
        let Ok(fam_entry) = fam else { continue };
        let fam_path = fam_entry.path();
        if !fam_path.is_dir() {
            continue;
        }
        let fam_name = fam_path.file_name().and_then(|n| n.to_str()).unwrap_or("");
        for sz in std::fs::read_dir(&fam_path)? {
            let Ok(sz_entry) = sz else { continue };
            let sz_path = sz_entry.path();
            if !sz_path.is_dir() {
                continue;
            }
            let size = sz_path.file_name().and_then(|n| n.to_str()).unwrap_or("").to_string();
            if size.is_empty() {
                continue;
            }
            let downloaded_dir = dl_root.join(fam_name).join(&size);
            // Ready dir = downloaded copy if it has a model file, else bundled.
            // `detect_format` returns "gguf"/"" by file presence.
            let ready_dir = if !detect_format(&downloaded_dir).is_empty() {
                Some(downloaded_dir)
            } else if !detect_format(&sz_path.clone()).is_empty() {
                Some(sz_path.clone())
            } else {
                None
            };
            let (ready, _format, file_size) = match &ready_dir {
                Some(d) => (true, detect_format(d).to_string(), model_file_size(d)),
                None => (false, String::new(), 0u64),
            };
            let deploy_cfg = crate::mv::embedder::read_deploy_config(&sz_path);
            let downloadable = !deploy_cfg.download_urls.is_empty() && !ready;
            // GGUF is the only backend; downloadable sizes will be gguf once
            // fetched, so badge them immediately.
            let format = if ready || downloadable { "gguf".to_string() } else { String::new() };
            out.push(RagModelInfo {
                // Label = "<family-dir>-<size-dir>" (e.g. "embeddinggemma-default"),
                // so multiple families/sizes are distinguishable in the dropdown.
                label: format!("{}-{}", fam_name, size),
                key: format!("{}/{}", fam_name, size),
                status: if ready {
                    "ready".into()
                } else if downloadable {
                    "downloadable".into()
                } else {
                    "unavailable".into()
                },
                ready,
                downloadable,
                format,
                file_size,
                // Description, default flag, sort order from the bundled size
                // dir's deploy.json (one read).
                description: deploy_cfg.description.clone(),
                is_default: deploy_cfg.is_default,
                sort: deploy_cfg.sort,
                download_sources: deploy_cfg
                    .download_urls
                    .iter()
                    .map(|(n, _)| n.clone())
                    .collect(),
                size,
            });
        }
    }
    // `read_dir` returns entries in filesystem (arbitrary) order; sort by label
    // for a stable ASCII-ordered dropdown (default < f16 < q4 < quantized ...).
    // Sort by deploy.json `sort` (lower = higher), then label as tiebreaker.
    out.sort_by(|a, b| a.sort.cmp(&b.sort).then(a.label.cmp(&b.label)));
    Ok(out)
}

/// Resolve the size dir for the given size: the downloaded copy (under
/// `<app_data>/rag/models/embedding/<family>/<size>/`) if it has a model file, else the
/// bundled size dir if it has a model file. Returns `None` if the size isn't
/// found or not ready (download.url only). Each size dir is self-contained
/// (holds a *.gguf file + tokenizer.json + config.json).
/// Validate a user-supplied model size name before it is joined into any
/// filesystem path: rejects empty, ".", "..", and any path separators. The
/// same predicate `DecisionModel::resolve_model_path` enforces, applied at
/// the shared resolvers so EVERY kind's path (select/status/download) is
/// guarded — an unvalidated `../../embedding/...` size would let a decision
/// selection resolve into (or a download overwrite) another kind's model.
/// Split a unique model key "<family>/<size>" into its two path segments.
/// Returns None for bare sizes (legacy selection keys, resolved by the
/// family scan) and for anything traversal-shaped.
pub(crate) fn split_model_key(name: &str) -> Option<(&str, &str)> {
    let (fam, size) = name.split_once('/')?;
    if fam.is_empty() || !valid_model_size_name(fam) || !valid_model_size_name(size) {
        return None;
    }
    Some((fam, size))
}

pub(crate) fn valid_model_size_name(size: &str) -> bool {
    if size.is_empty()
        || size == "."
        || size.contains("..")
        || size.contains('/')
        || size.contains('\\')
        // Windows: a mid-path drive specifier ("C:evil") re-anchors the
        // path, and "name:ads" is NTFS alternate-data-stream syntax.
        || size.contains(':')
    {
        return false;
    }
    // Windows: trailing dots/spaces are stripped by Win32 path
    // normalization; reserved device names map to devices regardless of
    // the intended directory.
    if size.ends_with('.') || size.ends_with(' ') {
        return false;
    }
    const RESERVED: [&str; 22] = [
        "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7",
        "COM8", "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
    ];
    !RESERVED.iter().any(|r| size.eq_ignore_ascii_case(r))
}

/// The bundled size dir for `size` (regardless of any downloaded copy) —
/// used to source aux files (e.g. tokenizer.json) that the download
/// machinery does not write into downloaded dirs.
pub(crate) fn bundled_size_dir_kind(
    app: &AppHandle,
    kind: ModelKind,
    size: &str,
) -> Option<PathBuf> {
    let root = model_root_kind(app, kind).ok()?;
    // Unique "<family>/<size>" key: resolve directly, no family scan.
    if let Some((fam_name, size_name)) = split_model_key(size) {
        let dir = root.join(fam_name).join(size_name);
        return dir.is_dir().then_some(dir);
    }
    if !valid_model_size_name(size) {
        return None;
    }
    for fam in std::fs::read_dir(&root).ok()? {
        // A single unreadable entry (concurrent removal, transient EPERM)
        // must not truncate the whole family scan — skip it.
        let Ok(fam_path) = fam else { continue };
        let fam_path = fam_path.path();
        if !fam_path.is_dir() {
            continue;
        }
        let bundled = fam_path.join(size);
        if bundled.is_dir() {
            return Some(bundled);
        }
    }
    None
}

pub(crate) fn resolve_model_paths(app: &AppHandle, size: &str) -> Result<Option<PathBuf>> {
    resolve_model_paths_kind(app, ModelKind::Embedding, size)
}

pub(crate) fn resolve_model_paths_kind(
    app: &AppHandle,
    kind: ModelKind,
    size: &str,
) -> Result<Option<PathBuf>> {
    // An invalid (traversal-shaped) name resolves to None — "not ready" —
    // rather than Err: the persisted selection flows through decide_model,
    // whose Err branch is reserved for transient fs errors and would
    // otherwise hard-fail the whole mv runtime at startup instead of
    // falling back to the bundled default. Callers that need a loud
    // rejection (select/download) get it from ensure_model_ready_kind's
    // not-ready error or find_download_source's own gate.
    let root = model_root_kind(app, kind)?;
    let dl_root = download_root_kind(app, kind)?;
    // Unique "<family>/<size>" key: resolve directly, no family scan.
    if let Some((fam_name, size_name)) = split_model_key(size) {
        let bundled = root.join(fam_name).join(size_name);
        let downloaded_dir = dl_root.join(fam_name).join(size_name);
        let size_dir = if !detect_format(&downloaded_dir).is_empty() {
            downloaded_dir
        } else if !detect_format(&bundled).is_empty() {
            bundled
        } else {
            return Ok(None);
        };
        return Ok(Some(size_dir));
    }
    if !valid_model_size_name(size) {
        return Ok(None);
    }
    for fam in std::fs::read_dir(&root)? {
        // A single unreadable entry (concurrent removal, transient EPERM)
        // must not fail the whole scan — skip it (same as
        // bundled_size_dir_kind).
        let Ok(entry) = fam else { continue };
        let fam_path = entry.path();
        if !fam_path.is_dir() {
            continue;
        }
        let fam_name = fam_path.file_name().and_then(|n| n.to_str()).unwrap_or("");
        let bundled = fam_path.join(size);
        if !bundled.is_dir() {
            continue;
        }
        let downloaded_dir = dl_root.join(fam_name).join(size);
        let size_dir = if !detect_format(&downloaded_dir).is_empty() {
            downloaded_dir
        } else if !detect_format(&bundled).is_empty() {
            bundled
        } else {
            return Ok(None);
        };
        return Ok(Some(size_dir));
    }
    Ok(None)
}

/// The persisted selected model size. Read order: session override (startup
/// fallback, not yet committed) → `mv.model` → `rag.model` (legacy fallback)
/// → None.
pub async fn current_model() -> Option<String> {
    if let Some(o) = session_override() {
        return Some(o);
    }
    let c = crate::services::config_service::get().await.ok()?;
    c.get("mv")
        .and_then(|m| m.get("model"))
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .or_else(|| {
            c.get("rag")
                .and_then(|r| r.get("model"))
                .and_then(|v| v.as_str())
                .map(|s| s.to_string())
        })
}

/// Session-scoped model override: set when startup falls back to the default
/// because the persisted selection is gone. The fallback is NOT persisted
/// immediately — if the process dies mid-reload, the next startup re-runs the
/// same fallback (idempotent) instead of booting with a committed selection
/// whose index was never rebuilt. Committed (persisted + cleared) only after
/// a successful full re-embed.
///
/// The stored tuple carries the selection generation at override-install
/// time; `set_current_model` bumps `SELECTION_GEN`, so the commit path can
/// detect a concurrent user selection that landed between take() and persist
/// (lost-update guard — the active_model check alone cannot see a selection
/// whose runtime restart has not flipped yet).
static SESSION_OVERRIDE: std::sync::Mutex<Option<(String, u64)>> = std::sync::Mutex::new(None);

static SELECTION_GEN: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

fn session_override() -> Option<String> {
    SESSION_OVERRIDE
        .lock()
        .ok()
        .and_then(|g| g.as_ref().map(|(s, _)| s.clone()))
}

/// Install the session override (does not touch persisted config).
pub(crate) fn set_session_override(size: &str) {
    let gen = SELECTION_GEN.load(std::sync::atomic::Ordering::SeqCst);
    if let Ok(mut g) = SESSION_OVERRIDE.lock() {
        *g = Some((size.to_string(), gen));
    }
}

/// Take the override if present (commit path: caller persists it). Returns
/// `(size, generation_at_install)` — the caller must verify the generation is
/// still current before persisting (see `selection_generation`).
pub(crate) fn take_session_override() -> Option<(String, u64)> {
    SESSION_OVERRIDE.lock().ok().and_then(|mut g| g.take())
}

/// Current model-selection generation: bumped on every explicit persist.
pub(crate) fn selection_generation() -> u64 {
    SELECTION_GEN.load(std::sync::atomic::Ordering::SeqCst)
}

/// Commit-path guard: the override may be persisted only when the selection
/// generation is unchanged since the override was installed (no concurrent
/// user selection landed between take() and persist).
pub(crate) fn commit_allowed(gen_at_install: u64) -> bool {
    gen_at_install == selection_generation()
}

/// Persist `mv.model = <size>` (deep-merge). The legacy `rag.model` key is
/// left untouched as a read fallback for downgrades / existing installs.
/// Clears any session override — an explicit persist always wins.
pub(crate) async fn set_current_model(size: &str) {
    SELECTION_GEN.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    if let Ok(mut g) = SESSION_OVERRIDE.lock() {
        *g = None;
    }
    let patch = json!({ "mv": { "model": size } });
    if let Err(e) = crate::services::config_service::update(&patch).await {
        rag_log("warn", format!("failed to persist mv.model: {}", e));
    }
}

/// The persisted selected DECISION model size (`decision.model`). Separate
/// namespace from the embedding selection (`mv.model`) — the two kinds run
/// on independent lifecycles.
pub async fn current_decision_model() -> Option<String> {
    let c = crate::services::config_service::get().await.ok()?;
    c.get("decision")
        .and_then(|d| d.get("model"))
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
}

/// The out-of-box default decision size (deploy.json `"default": true` and
/// ready, else first ready). Falls back to the persisted selection's
/// absence gracefully.
pub fn default_decision_size(app: &AppHandle) -> Option<String> {
    let models = list_models_kind(app, ModelKind::Decision).ok()?;
    pick_default_size(&models)
}

/// Pure default-size selection: the `default: true` AND ready entry wins
/// (regardless of list order), else the first ready entry, else None.
pub(crate) fn pick_default_size(models: &[RagModelInfo]) -> Option<String> {
    models
        .iter()
        .find(|m| m.is_default && m.ready)
        .or_else(|| models.iter().find(|m| m.ready))
        // Persist the unique "<family>/<size>" key when available; bare
        // sizes can collide across families (laya/multilingual vs
        // statim/multilingual).
        .map(|m| if m.key.is_empty() { m.size.clone() } else { m.key.clone() })
}

/// Persist `decision.model = <size>` (deep-merge). Propagates persist
/// failures (fail-closed, mirroring `set_enabled`) — a silently-swallowed
/// error would show the new selection in the UI while the next restart
/// reverts it.
pub async fn set_decision_model(size: &str) -> Result<()> {
    let patch = json!({ "decision": { "model": size } });
    crate::services::config_service::update(&patch)
        .await
        .map(|_| ())
        .map_err(|e| {
            rag_log("warn", format!("failed to persist decision.model: {}", e));
            anyhow::anyhow!("failed to persist decision model selection: {}", e)
        })
}

/// Validate that `size` resolves to a ready model dir.
pub fn ensure_model_ready(app: &AppHandle, size: &str) -> Result<()> {
    ensure_model_ready_kind(app, ModelKind::Embedding, size)
}

pub fn ensure_model_ready_kind(app: &AppHandle, kind: ModelKind, size: &str) -> Result<()> {
    if resolve_model_paths_kind(app, kind, size)?.is_none() {
        return Err(anyhow!(
            "model '{}' is not ready - download it first",
            size
        ));
    }
    Ok(())
}

/// Persist the selection (mv.model) and log it. Reload orchestration (restart
/// running consumers) belongs to the calling consumer lifecycle, not here.
pub async fn persist_selection(size: &str) {
    set_current_model(size).await;
    rag_log("info", format!("selected model size '{}'", size));
}

/// The model's default retrieval params from its bundled size dir's
/// `deploy.json`: `(score_threshold, vector_weight, keyword_weight)`.
/// Falls back to `(0.0, 0.5, 0.5)` when the size dir / fields are missing.
pub fn model_defaults(app: &AppHandle, size: &str) -> (f32, f32, f32) {
    let dir = resolve_model_paths(app, size).ok().flatten();
    match dir {
        Some(d) => {
            let cfg = crate::mv::embedder::read_deploy_config(&d);
            (cfg.default_score, cfg.default_weight_vector, cfg.default_weight_keyword)
        }
        None => (0.0, 0.5, 0.5),
    }
}


// ── model download ──────────────────────────────────────────────────────────

/// Progress for a model download, emitted on `rag://model-download` so the
/// dropdown's download item can show a rich progress bar. `phase` is
/// "downloading" | "done" | "error" | "cancelled". The bar shows total %,
/// speed (B/s), ETA (seconds), and the current file name.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RagModelDownloadProgress {
    pub size: String,
    /// Which model kind tree this download targets (embedding | decision).
    /// The single-slot download state is shared across kinds; the field lets
    /// status/cancel queries disambiguate same-name sizes. Serialized for the
    /// frontend event payload (informational there).
    pub kind: ModelKind,
    phase: String,
    /// Bytes downloaded so far.
    downloaded: u64,
    /// Total bytes (0 if unknown — server sent no content-length).
    total: u64,
    /// 0..100 (best-effort; 0 when total unknown).
    percent: u8,
    /// Download speed in bytes/sec (sliding-window estimate; 0 at the start).
    speed: u64,
    /// Estimated seconds remaining (0 if unknown / just started).
    eta: u64,
    /// Human message (current source name / "done").
    message: Option<String>,
}

const MODEL_DOWNLOAD_EVENT: &str = "rag://model-download";
/// Canonical published model file name. A size is "ready" ONLY when this
/// exact file exists; anything else (e.g. a user-renamed `model.gguf`) is
/// treated as not downloaded.
const MODEL_FILE: &str = "model.gguf";
/// Browser UA for ModelScope downloads — their CDN blacklists the default
/// reqwest UA ("denied by UA ACL = blacklist"); the official Python SDK
/// sends a Chrome UA for the same reason.
const MODELSCOPE_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
/// In-flight temp name: the download streams into `<MODEL_FILE>.downloadtemp`
/// and renames to `model.gguf` ONLY on success, so an interrupted download
/// can never leave a truncated file that would be mistaken for a ready model.
const MODEL_TEMP_SUFFIX: &str = ".downloadtemp";

fn emit_model_download(app: &AppHandle, p: &RagModelDownloadProgress) {
    if let Err(e) = app.emit(MODEL_DOWNLOAD_EVENT, p) {
        log::warn!("[RAG] emit model-download failed: {e}");
    }
}

/// In-memory download state: last progress snapshot per size (survives the
/// settings page being unmounted/remounted — the frontend re-queries it via
/// `rag_model_download_status`) + a cancel flag the streaming loop polls.
static DOWNLOAD_STATE: std::sync::Mutex<Option<DownloadState>> = std::sync::Mutex::new(None);

struct DownloadState {
    progress: Option<RagModelDownloadProgress>,
    cancel: Option<std::sync::Arc<std::sync::atomic::AtomicBool>>,
    /// When the download reached phase "done" (for the 10s queryable window).
    done_at: Option<std::time::Instant>,
    /// The background task's join handle — aborted on cancel so a download
    /// stalled on a dead connection (no chunks flowing) still stops at once.
    task: Option<tauri::async_runtime::JoinHandle<()>>,
    /// The in-flight temp file path — removed on cancel (an aborted task
    /// cannot run its own cleanup).
    temp_path: Option<PathBuf>,
    /// AppHandle clone used to emit the final "cancelled" event when the task
    /// was aborted (the task itself can no longer emit).
    emitter: Option<AppHandle>,
}

fn state_lock() -> std::sync::MutexGuard<'static, Option<DownloadState>> {
    match DOWNLOAD_STATE.lock() {
        Ok(g) => g,
        Err(p) => p.into_inner(),
    }
}

/// A `downloadUrls` entry that opts into git delivery via `?useGit=true`.
/// The query is NOT part of the repo URL — gix would reject or misparse it —
/// so it is stripped before cloning; `branch` selects the ref to check out.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct GitModelSource {
    /// Repo URL with the entire query string removed.
    pub repo_url: String,
    /// `branch` query param (percent-decoded), None = remote default.
    pub branch: Option<String>,
}

/// Parse a `downloadUrls` URL: `...repo.git?useGit=true&branch=xxxx` marks a
/// git source. Anything without `useGit=true` stays an HTTP direct link (a
/// plain `.git` URL without the flag is NOT treated as git — the query is
/// the only unambiguous discriminator, since http mirrors may end in .git).
pub(crate) fn parse_git_source(url: &str) -> Option<GitModelSource> {
    let (base, query) = url.split_once('?')?;
    let mut use_git = false;
    let mut branch = None;
    for pair in query.split('&') {
        let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
        if k == "useGit" {
            use_git = v.eq_ignore_ascii_case("true") || v == "1";
        } else if k == "branch" && !v.is_empty() {
            branch = Some(percent_decode(v));
        }
    }
    if !use_git {
        return None;
    }
    let repo_url = base.trim_end_matches('/').to_string();
    if repo_url.is_empty() {
        return None;
    }
    Some(GitModelSource { repo_url, branch })
}

/// Minimal percent-decoding for query values (branch names may contain
/// `/`, spaces, CJK). Unknown escapes pass through verbatim.
fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hi = (bytes[i + 1] as char).to_digit(16);
            let lo = (bytes[i + 2] as char).to_digit(16);
            if let (Some(h), Some(l)) = (hi, lo) {
                out.push(((h << 4) | l) as u8);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// ModelScope source (`?useModelScope=true&file=<path>&revision=<rev>` on a
/// `https://modelscope.cn/models/{org}/{model}` URL): resolve to the direct
/// download URL `https://modelscope.cn/models/{id}/resolve/{revision}/{file}`
/// and let the plain HTTP path stream it. Public repos download anonymously;
/// private repos need `token=<access token>` in the query (sent as
/// `Authorization: Bearer` on the resolve request only — the 302 CDN target
/// carries its own time-limited signature). Returns
/// `(resolved_url, optional_token)`, or None for non-modelscope URLs.
pub(crate) fn resolve_modelscope_source(url: &str) -> Option<(String, Option<String>)> {
    let (base, query) = url.split_once('?')?;
    let mut use_ms = false;
    let mut file = None;
    let mut revision = None;
    let mut token = None;
    for pair in query.split('&') {
        let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
        if k == "useModelScope" {
            use_ms = v.eq_ignore_ascii_case("true") || v == "1";
        } else if k == "file" && !v.is_empty() {
            file = Some(percent_decode(v));
        } else if k == "revision" && !v.is_empty() {
            revision = Some(percent_decode(v));
        } else if k == "token" && !v.is_empty() {
            token = Some(percent_decode(v));
        }
    }
    if !use_ms {
        return None;
    }
    let file = file?;
    let base = base.trim_end_matches('/');
    let rest = base
        .strip_prefix("https://modelscope.cn/models/")
        .or_else(|| base.strip_prefix("http://modelscope.cn/models/"))?;
    let id = rest.trim_matches('/');
    if id.is_empty() || id.contains('?') || file.is_empty() {
        return None;
    }
    let revision = revision.unwrap_or_else(|| "master".to_string());
    Some((
        format!("https://modelscope.cn/models/{id}/resolve/{revision}/{file}"),
        token,
    ))
}

/// Download `model.gguf` from a git source: shallow-clone the repo (branch
/// from the query) into a per-attempt temp dir, copy the worktree's
/// `model.gguf` into the standard `.downloadtemp` slot, then publish via the
/// shared rename path. Progress: clone bytes stream into `downloaded`
/// (total unknown → percent stays 0 while cloning); the copy phase reports
/// the exact file size so the bar advances normally.
/// Parsed Git LFS pointer file (spec: version/oid/size lines).
#[derive(Debug, Clone)]
struct LfsPointer {
    /// sha256 hex of the real object (after `oid sha256:`).
    oid: String,
    /// Declared object size in bytes.
    size: u64,
}

/// Parse an LFS pointer file body. Returns None for anything that isn't the
/// `version https://git-lfs.github.com/spec/v1` format.
fn parse_lfs_pointer(bytes: &[u8]) -> Option<LfsPointer> {
    let text = std::str::from_utf8(bytes).ok()?;
    if !text.trim_start().starts_with("version https://git-lfs") {
        return None;
    }
    let mut oid = None;
    let mut size = None;
    for line in text.lines() {
        if let Some(v) = line.strip_prefix("oid sha256:") {
            oid = Some(v.trim().to_string());
        } else if let Some(v) = line.strip_prefix("size ") {
            size = v.trim().parse::<u64>().ok();
        }
    }
    let oid = oid.filter(|o| !o.is_empty() && o.len() == 64)?;
    Some(LfsPointer {
        oid,
        size: size.unwrap_or(0),
    })
}

/// Derive the LFS batch API endpoint from the repo URL:
/// `https://host/owner/repo(.git)` → `https://host/owner/repo.git/info/lfs/objects/batch`.
fn lfs_batch_url(repo_url: &str) -> Option<String> {
    let base = repo_url.trim_end_matches('/');
    let base = base.strip_suffix(".git").unwrap_or(base);
    if !base.starts_with("http://") && !base.starts_with("https://") {
        return None;
    }
    Some(format!("{base}.git/info/lfs/objects/batch"))
}

/// Resolve an LFS pointer via the batch API and stream the real object into
/// `temp_path`. Public repos need no auth; private repos fail with the batch
/// API's status (401/404) and the caller falls through to the next source.
/// `on_progress(downloaded, total, speed, eta, percent)` is invoked at most
/// every 200ms (production wires it into the shared download state; tests
/// pass a no-op).
async fn download_lfs_object(
    repo_url: &str,
    branch: Option<&str>,
    ptr: &LfsPointer,
    temp_path: &Path,
    cancel: &std::sync::Arc<std::sync::atomic::AtomicBool>,
    on_progress: impl Fn(u64, u64, u64, u64, u8),
) -> Result<u64> {
    use futures_util::StreamExt;
    use std::sync::atomic::Ordering;
    use tokio::io::AsyncWriteExt;

    let batch_url = lfs_batch_url(repo_url)
        .ok_or_else(|| anyhow!("LFS pointer in a non-http repo"))?;
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(3600))
        .build()
        .map_err(|e| anyhow!("http client: {}", e))?;

    // 1. Batch API: resolve the real download href.
    let mut body = json!({
        "operation": "download",
        "transfer": ["basic"],
        "objects": [{"oid": ptr.oid, "size": ptr.size}],
    });
    // LFS servers may authorize/validate per-ref — declaring a hardcoded
    // refs/heads/main breaks non-main branches on strict hosts. Omit the ref
    // entirely when the branch is unknown (spec: optional for downloads).
    if let Some(b) = branch {
        body["ref"] = json!({"name": format!("refs/heads/{b}")});
    }
    // LFS spec content type: some hosts (atomgit) reject plain
    // application/json with 406.
    let resp = client
        .post(&batch_url)
        .header("Content-Type", "application/vnd.git-lfs+json")
        .header("Accept", "application/vnd.git-lfs+json")
        .json(&body)
        .send()
        .await
        .map_err(|e| anyhow!("lfs batch: {}", e))?;
    if !resp.status().is_success() {
        return Err(anyhow!(
            "lfs batch: HTTP {} (private repo or LFS not served by this host)",
            resp.status()
        ));
    }
    let payload: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| anyhow!("lfs batch parse: {}", e))?;
    // Per-object error first (atomgit returns an entry with an empty href
    // AND an error field; GitHub returns error alone on mismatch).
    if let Some(err) = payload["objects"][0]["error"].as_object() {
        let code = err.get("code").and_then(|v| v.as_i64()).unwrap_or(0);
        let msg = err
            .get("message")
            .and_then(|v| v.as_str())
            .unwrap_or("unknown LFS error");
        return Err(anyhow!("lfs object error {code}: {msg}"));
    }
    let href = payload["objects"][0]["actions"]["download"]["href"]
        .as_str()
        .filter(|h| !h.is_empty())
        .ok_or_else(|| anyhow!("lfs batch: no download href in response"))?
        .to_string();
    let header = payload["objects"][0]["actions"]["download"]["header"]
        .as_object()
        .cloned()
        .unwrap_or_default();

    // 2. Stream the object (href may be a pre-signed CDN URL).
    let total = ptr.size;
    let mut req = client.get(href);
    for (k, v) in header.iter() {
        if let Some(v) = v.as_str() {
            req = req.header(k, v);
        }
    }
    let resp = req
        .send()
        .await
        .map_err(|e| anyhow!("lfs download: {}", e))?;
    let resp = resp
        .error_for_status()
        .map_err(|e| anyhow!("lfs download: {}", e))?;

    let mut file = tokio::fs::File::create(temp_path)
        .await
        .map_err(|e| anyhow!("create {}: {}", temp_path.display(), e))?;
    let mut stream = resp.bytes_stream();
    let mut downloaded: u64 = 0;
    let mut last_emit = std::time::Instant::now();
    let mut since_emit: u64 = 0;
    while let Some(chunk) = stream.next().await {
        if cancel.load(Ordering::Relaxed) {
            return Err(anyhow!("cancelled"));
        }
        let chunk = chunk.map_err(|e| anyhow!("lfs stream: {}", e))?;
        file.write_all(&chunk)
            .await
            .map_err(|e| anyhow!("write {}: {}", MODEL_FILE, e))?;
        let n = chunk.len() as u64;
        downloaded = downloaded.saturating_add(n);
        since_emit = since_emit.saturating_add(n);
        if last_emit.elapsed() >= std::time::Duration::from_millis(200) {
            let elapsed_secs = last_emit.elapsed().as_secs_f64().max(0.001);
            let speed = (since_emit as f64 / elapsed_secs) as u64;
            let eta = if speed > 0 && total > downloaded {
                (total - downloaded) / speed
            } else {
                0
            };
            on_progress(downloaded, total, speed, eta, pct(downloaded, total));
            last_emit = std::time::Instant::now();
            since_emit = 0;
        }
    }
    file.flush().await?;
    drop(file);
    Ok(downloaded)
}

pub(crate) async fn download_from_git(
    app: &AppHandle,
    kind: ModelKind,
    size: &str,
    source_name: &str,
    git: &GitModelSource,
    temp_path: &Path,
    cancel: std::sync::Arc<std::sync::atomic::AtomicBool>,
) -> Result<u64> {
    use std::sync::atomic::Ordering;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    let counters = std::sync::Arc::new(crate::rag::git::CloneByteCounters::new());
    // Per-attempt unique clone dir (concurrent downloads of different sizes
    // must not collide; wiped unconditionally at the end of this call).
    let clone_dir = std::env::temp_dir().join(format!(
        "mcphub-model-clone-{}-{}",
        size.replace(['/', '\\', ':'], "_"),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0)
    ));
    struct CloneDirCleanup(PathBuf);
    impl Drop for CloneDirCleanup {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
    let _cleanup = CloneDirCleanup(clone_dir.clone());

    let emit_current = |app: &AppHandle| {
        let snapshot = {
            let st = state_lock();
            match st.as_ref() {
                Some(DownloadState {
                    progress: Some(p), ..
                }) if p.size == size && p.kind == kind => Some(p.clone()),
                _ => None,
            }
        };
        if let Some(p) = snapshot {
            emit_model_download(app, &p);
        }
    };

    let url = git.repo_url.clone();
    let branch = git.branch.clone();
    let counters2 = counters.clone();
    let interrupt = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let interrupt2 = interrupt.clone();
    let clone_dest = clone_dir.clone();
    let clone_fut = tauri::async_runtime::spawn_blocking(move || {
        crate::rag::git::clone_blocking(
            &url,
            &clone_dest,
            branch.as_deref(),
            1,
            None,
            counters2,
            &interrupt2,
        )
    });
    // Progress pump task: poll the byte counters every 200ms and mirror
    // them into the shared download state while the blocking clone runs.
    let pump_app = app.clone();
    let pump_size = size.to_string();
    let pump_kind = kind;
    let pump_counters = counters.clone();
    let pump_cancel = cancel.clone();
    let pump_interrupt = interrupt.clone();
    let pump = tauri::async_runtime::spawn(async move {
        let mut last = 0u64;
        let mut last_t = std::time::Instant::now();
        loop {
            tokio::time::sleep(std::time::Duration::from_millis(200)).await;
            if pump_cancel.load(std::sync::atomic::Ordering::Relaxed) {
                pump_interrupt.store(true, std::sync::atomic::Ordering::Relaxed);
                // Self-terminate on cancel: if the whole download future is
                // dropped at an await point (cancel_download aborts the task),
                // the outer pump.abort() below never runs — without this break
                // the pump would leak forever and fight a later re-download's
                // progress writes for the same size.
                break;
            }
            let (received, _total) = pump_counters.snapshot();
            let elapsed = last_t.elapsed().as_secs_f64().max(0.001);
            let speed = (received.saturating_sub(last) as f64 / elapsed) as u64;
            last = received;
            last_t = std::time::Instant::now();
            {
                let snapshot = {
                    let mut st = state_lock();
                    if let Some(DownloadState { progress: Some(p), .. }) = st.as_mut() {
                        // Phase guard: never write into a slot that is no
                        // longer actively downloading (cancelled/errored).
                        // Known cosmetic residual (review round 11): a same-
                        // size re-download inside the 200ms wake window is
                        // indistinguishable from the old slot — one stale
                        // progress write can land before the new pump takes
                        // over; self-heals on the next tick.
                        // Kind-aware (like every other slot match): a
                        // cross-kind download of the same size name may
                        // legally occupy the slot inside this pump's 200ms
                        // wake window — never write into (or emit) that
                        // snapshot from this pump.
                        if p.size == pump_size && p.kind == pump_kind && p.phase == "downloading" {
                            p.downloaded = received;
                            p.speed = speed;
                            p.percent = 0;
                            p.eta = 0;
                        }
                    }
                    match st.as_ref() {
                        Some(DownloadState {
                            progress: Some(p), ..
                        }) if p.size == pump_size && p.kind == pump_kind => Some(p.clone()),
                        _ => None,
                    }
                };
                if let Some(p) = snapshot {
                    emit_model_download(&pump_app, &p);
                }
            }
        }
    });
    let clone_result =
        tokio::time::timeout(std::time::Duration::from_secs(3600), clone_fut).await;
    pump.abort();
    let _head = match clone_result {
        Ok(Ok(Ok(h))) => h,
        Ok(Ok(Err(e))) => {
            if cancel.load(Ordering::Relaxed) {
                return Err(anyhow!("cancelled"));
            }
            return Err(anyhow!("{} clone: {}", source_name, e));
        }
        Ok(Err(e)) => return Err(anyhow!("{} clone task: {}", source_name, e)),
        Err(_elapsed) => {
            interrupt.store(true, Ordering::Relaxed);
            return Err(anyhow!("{} clone timed out (3600s)", source_name));
        }
    };
    if cancel.load(Ordering::Relaxed) {
        return Err(anyhow!("cancelled"));
    }

    // The model file must sit at the worktree root.
    let src = clone_dir.join(MODEL_FILE);
    if !src.is_file() {
        return Err(anyhow!(
            "{} worktree has no {} at its root",
            source_name,
            MODEL_FILE
        ));
    }
    // LFS handling: gix has NO built-in LFS support — without git-lfs
    // installed the smudge filter silently leaves a ~130-byte pointer text
    // instead of the real weights. Rather than requiring git-lfs on user
    // machines, we resolve the pointer ourselves via the LFS batch API
    // (public repos need no auth) and stream the real object with progress.
    let meta = std::fs::metadata(&src)?;
    if meta.len() < 1024 {
        let head = std::fs::read(&src).unwrap_or_default();
        if let Some(lfs) = parse_lfs_pointer(&head) {
            let app2 = app.clone();
            let size2 = size.to_string();
            let on_progress = move |downloaded: u64, total: u64, speed: u64, eta: u64, percent: u8| {
                {
                    let mut st = state_lock();
                    if let Some(DownloadState { progress: Some(p), .. }) = st.as_mut() {
                        if p.size == size2 && p.kind == kind {
                            p.downloaded = downloaded;
                            p.total = total;
                            p.speed = speed;
                            p.eta = eta;
                            p.percent = percent;
                        }
                    }
                }
                let snapshot = {
                    let st = state_lock();
                    match st.as_ref() {
                        Some(DownloadState {
                            progress: Some(p), ..
                        }) if p.size == size2 && p.kind == kind => Some(p.clone()),
                        _ => None,
                    }
                };
                if let Some(p) = snapshot {
                    emit_model_download(&app2, &p);
                }
            };
            let copied = download_lfs_object(
                &git.repo_url,
                git.branch.as_deref(),
                &lfs,
                temp_path,
                &cancel,
                on_progress,
            )
            .await?;
            if copied != lfs.size {
                return Err(anyhow!(
                    "lfs object truncated: {copied}/{} bytes",
                    lfs.size
                ));
            }
            return Ok(copied);
        }
    }
    let total = meta.len();
    {
        let mut st = state_lock();
        if let Some(DownloadState { progress: Some(p), .. }) = st.as_mut() {
            if p.size == size && p.kind == kind {
                p.total = total;
                p.downloaded = 0;
                p.percent = 0;
            }
        }
    }
    emit_current(app);

    // Copy into the shared .downloadtemp slot (chunked so progress advances
    // and cancel is honored mid-copy).
    let mut in_file = tokio::fs::File::open(&src).await?;
    let mut out_file = tokio::fs::File::create(temp_path).await?;
    let mut copied: u64 = 0;
    let mut last_emit = std::time::Instant::now();
    let mut buf = vec![0u8; 256 * 1024];
    loop {
        if cancel.load(Ordering::Relaxed) {
            return Err(anyhow!("cancelled"));
        }
        let n = in_file.read(&mut buf).await?;
        if n == 0 {
            break;
        }
        out_file.write_all(&buf[..n]).await?;
        copied = copied.saturating_add(n as u64);
        if last_emit.elapsed() >= std::time::Duration::from_millis(200) {
            let elapsed_secs = last_emit.elapsed().as_secs_f64().max(0.001);
            let speed = (n as f64 / elapsed_secs) as u64;
            {
                let mut st = state_lock();
                if let Some(DownloadState { progress: Some(p), .. }) = st.as_mut() {
                    if p.size == size && p.kind == kind {
                        p.downloaded = copied;
                        p.speed = speed;
                        p.percent = pct(copied, total);
                        p.eta = if speed > 0 && total > copied {
                            (total - copied) / speed
                        } else {
                            0
                        };
                    }
                }
            }
            emit_current(app);
            last_emit = std::time::Instant::now();
        }
    }
    out_file.flush().await?;
    drop(out_file);
    Ok(copied)
}

/// Locate the bundled size dir for `size` and read its `downloadUrls`.
/// Returns `(family, size_dir, ordered sources)`.
fn find_download_source(
    app: &AppHandle,
    kind: ModelKind,
    size: &str,
) -> Result<(String, PathBuf, Vec<(String, String)>)> {
    let root = model_root_kind(app, kind)?;
    // Unique "<family>/<size>" key: resolve directly, no family scan.
    if let Some((fam_name, size_name)) = split_model_key(size) {
        let size_dir = root.join(fam_name).join(size_name);
        if !size_dir.is_dir() {
            return Err(anyhow!("model '{}' not found", size));
        }
        let cfg = crate::mv::embedder::read_deploy_config(&size_dir);
        if cfg.download_urls.is_empty() {
            return Err(anyhow!(
                "model '{}' has no downloadUrls in deploy.json",
                size
            ));
        }
        return Ok((fam_name.to_string(), size_dir, cfg.download_urls));
    }
    if !valid_model_size_name(size) {
        return Err(anyhow!("invalid model size name '{size}'"));
    }
    for fam in std::fs::read_dir(&root)? {
        // Skip unreadable entries instead of failing the whole scan (same
        // as resolve_model_paths_kind / bundled_size_dir_kind).
        let Ok(entry) = fam else { continue };
        let fam_path = entry.path();
        if !fam_path.is_dir() {
            continue;
        }
        let size_dir = fam_path.join(size);
        if !size_dir.is_dir() {
            continue;
        }
        let family = fam_path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("")
            .to_string();
        let cfg = crate::mv::embedder::read_deploy_config(&size_dir);
        if cfg.download_urls.is_empty() {
            return Err(anyhow!(
                "model '{}' has no downloadUrls in deploy.json",
                size
            ));
        }
        return Ok((family, size_dir, cfg.download_urls));
    }
    Err(anyhow!("model size '{}' not found", size))
}

/// Start a BACKGROUND download of `size`'s model file from the FIRST source
/// in its deploy.json `downloadUrls` (remaining entries are fallbacks tried
/// in order on network failure). Streams into
/// `<app_data>/rag/models/embedding/<family>/<size>/model.gguf.downloadtemp` and
/// renames to `model.gguf` only on success. Returns immediately; progress is
/// emitted on `rag://model-download` and queryable via `download_status`.
/// Re-downloading an already-ready size is allowed (修复损坏文件的重试路径).
pub fn download_model(app: &AppHandle, size: &str, source: Option<&str>) -> Result<()> {
    download_model_kind(app, ModelKind::Embedding, size, source)
}

pub fn download_model_kind(
    app: &AppHandle,
    kind: ModelKind,
    size: &str,
    source: Option<&str>,
) -> Result<()> {
    let (family, _size_dir, mut sources) = find_download_source(app, kind, size)?;
    // Optional explicit source selection (frontend source picker); unknown
    // names fall back to the default (first) source.
    if let Some(want) = source {
        if let Some(idx) = sources.iter().position(|(n, _)| n == want) {
            if idx > 0 {
                let picked = sources.remove(idx);
                sources.insert(0, picked);
            }
        }
    }
    {
        let mut st = state_lock();
        if let Some(DownloadState {
            progress: Some(p), ..
        }) = st.as_ref()
        {
            if p.phase == "downloading" {
                // Single-slot download state: a second (different-size)
                // download would orphan the running task's cancel flag,
                // handle and progress — reject instead. Name the kind too:
                // both kinds can hold the same size name, so a bare size
                // would read as the caller's own model.
                return Err(anyhow!(
                    "another {} model download ('{}') is in progress",
                    match p.kind {
                        ModelKind::Embedding => "embedding",
                        ModelKind::Decision => "decision",
                    },
                    p.size
                ));
            }
        }
        let cancel = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let temp_path = download_root_kind(app, kind)?
            .join(&family)
            .join(size)
            .join(format!("{MODEL_FILE}{MODEL_TEMP_SUFFIX}"));
        let mut state = DownloadState {
            done_at: None,
            temp_path: Some(temp_path),
            emitter: Some(app.clone()),
            task: None,
            cancel: Some(cancel.clone()),
            progress: Some(RagModelDownloadProgress {
                size: size.to_string(),
                kind,
                phase: "downloading".into(),
                downloaded: 0,
                total: 0,
                percent: 0,
                speed: 0,
                eta: 0,
                message: sources.first().map(|(n, _)| n.clone()),
            }),
        };
        let app2 = app.clone();
        let size2 = size.to_string();
        state.task = Some(tauri::async_runtime::spawn(async move {
            // Panic guard: a panic inside run_download would leave the
            // shared state's phase stuck at "downloading", which (since the
            // round-8 concurrency guard) blocks ALL new downloads until
            // restart. Catch it and mark the slot errored.
            let result = futures_util::FutureExt::catch_unwind(
                std::panic::AssertUnwindSafe(run_download(
                    app2.clone(),
                    kind,
                    size2.clone(),
                    family,
                    sources,
                    cancel,
                )),
            )
            .await;
            match result {
                Ok(Ok(())) => {}
                Ok(Err(e)) => log::warn!("[RAG] model download ended: {e}"),
                Err(_panic) => {
                    // NOTE: release builds run with panic="abort", so this
                    // branch only fires in dev/test profiles — there the
                    // process survives and the slot must be released
                    // properly (terminal event + temp cleanup), otherwise
                    // the phase latches at "downloading" and (since the
                    // round-8 guard) blocks every new download.
                    log::warn!("[RAG] model download panicked; marking errored");
                    let temp_snapshot = {
                        let mut st = state_lock();
                        let temp = st
                            .as_ref()
                            .and_then(|ds| ds.temp_path.clone());
                        if let Some(ds) = st.as_mut() {
                            if let Some(p) = ds.progress.as_mut() {
                                if p.size == size2 && p.kind == kind && p.phase == "downloading" {
                                    p.phase = "error".into();
                                    p.message = Some("internal error".into());
                                }
                            }
                            ds.done_at = Some(std::time::Instant::now());
                        }
                        temp
                    };
                    if let Some(t) = temp_snapshot {
                        let _ = std::fs::remove_file(&t);
                    }
                    // Terminal event: the frontend is event-driven and only
                    // queries the status once on mount — without this emit
                    // its progress bar would stay on "downloading" forever.
                    {
                        let snapshot = {
                            let st = state_lock();
                            match st.as_ref() {
                                Some(DownloadState {
                                    progress: Some(p), ..
                                }) if p.size == size2 && p.kind == kind => Some(p.clone()),
                                _ => None,
                            }
                        };
                        if let Some(p) = snapshot {
                            emit_model_download(&app2, &p);
                        }
                    }
                }
            }
        }));
        *st = Some(state);
    }
    rag_log("info", format!("model '{}' download started (background)", size));
    Ok(())
}

/// Publish a finished temp file as `model.gguf`. Tries an atomic
/// overwrite-rename first (Unix semantics); only removes the existing file
/// when the platform refuses to overwrite (Windows). Known narrow window
/// (review round 9): on the Windows fallback path, a task abort between the
/// remove and the retry rename loses both old file and temp — accepted
/// because the fallback only runs when the first rename already failed and
/// the old file was being replaced deliberately (re-download repair).
async fn publish_temp(temp_path: &Path, final_path: &Path) -> Result<()> {
    if tokio::fs::rename(temp_path, final_path).await.is_ok() {
        return Ok(());
    }
    let _ = std::fs::remove_file(final_path);
    tokio::fs::rename(temp_path, final_path)
        .await
        .map_err(|e| anyhow!("publish {}: {}", final_path.display(), e))
}

/// Copy the bundled size dir's `deploy.json` (and gzip tokenizer, when the
/// bundled dir ships one) into the downloaded dir after a successful
/// download. Downloaded dirs otherwise contain only `model.gguf`, which
/// would strip the model's metadata: the dropdown description, the default
/// flag and the per-model MCP tool description (`toolDescriptions`) all
/// live in deploy.json. Best-effort — a missing bundled dir (model removed
/// from the repo) just skips the copy.
fn copy_bundled_metadata(app: &AppHandle, kind: ModelKind, size: &str, final_dir: &Path) {
    let Some(bundled) = bundled_size_dir_kind(app, kind, size) else {
        return;
    };
    for name in ["deploy.json", "tokenizer.json.gz"] {
        let src = bundled.join(name);
        let dst = final_dir.join(name);
        if src.is_file() && !dst.exists() {
            if let Err(e) = std::fs::copy(&src, &dst) {
                log::warn!("copy bundled {name} to {}: {}", dst.display(), e);
            }
        }
    }
}

/// Truncation guard for streamed downloads: a body shorter than the
/// advertised Content-Length must never be published (a truncated GGUF with
/// a valid magic would be called "ready"). `total == 0` means the server
/// sent no Content-Length (chunked) — length unknowable, keep the old
/// accept semantics (review round 8; extracted for unit testing round 13).
fn check_truncation(total: u64, downloaded: u64) -> Result<(), String> {
    if total > 0 && downloaded != total {
        return Err(format!("truncated: {downloaded}/{total} bytes"));
    }
    Ok(())
}

/// The background download body. Emits progress on
/// `rag://model-download` throughout and leaves the final phase
/// ("done" | "error" | "cancelled") in the in-memory state.
async fn run_download(
    app: AppHandle,
    kind: ModelKind,
    size: String,
    family: String,
    sources: Vec<(String, String)>,
    cancel: std::sync::Arc<std::sync::atomic::AtomicBool>,
) -> Result<()> {
    use futures_util::StreamExt;
    use std::sync::atomic::Ordering;
    use tokio::io::AsyncWriteExt;

    let target_dir = download_root_kind(&app, kind)?.join(&family).join(&size);
    tokio::fs::create_dir_all(&target_dir)
        .await
        .map_err(|e| anyhow!("create {}: {}", target_dir.display(), e))?;
    let temp_path = target_dir.join(format!("{MODEL_FILE}{MODEL_TEMP_SUFFIX}"));
    let final_path = target_dir.join(MODEL_FILE);

    let set_phase = |phase: &str, msg: Option<String>| {
        let mut st = state_lock();
        if let Some(DownloadState { progress: Some(p), .. }) = st.as_mut() {
            // Kind-aware: the slot may already hold a DIFFERENT kind's
            // download that reused it after this task wrote a terminal phase
            // (the round-8 guard only blocks starts while "downloading") —
            // never touch that snapshot from this task's tail.
            if p.size == size && p.kind == kind {
                p.phase = phase.to_string();
                p.message = msg;
            }
        }
    };
    let emit_current = |app: &AppHandle| {
        let snapshot = {
            let st = state_lock();
            match st.as_ref() {
                Some(DownloadState {
                    progress: Some(p), ..
                }) if p.size == size && p.kind == kind => Some(p.clone()),
                _ => None,
            }
        };
        if let Some(p) = snapshot {
            emit_model_download(app, &p);
        }
    };

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(3600))
        .build()
        .map_err(|e| anyhow!("http client: {}", e))?;

    let mut last_err: Option<anyhow::Error> = None;
    'sources: for (source_name, url) in &sources {
        if cancel.load(Ordering::Relaxed) {
            break;
        }
        {
            let mut st = state_lock();
            if let Some(DownloadState { progress: Some(p), .. }) = st.as_mut() {
                if p.size == size && p.kind == kind {
                    p.message = Some(source_name.clone());
                    p.downloaded = 0;
                    p.total = 0;
                    p.percent = 0;
                    p.speed = 0;
                    p.eta = 0;
                }
            }
        }
        emit_current(&app);

        // Git delivery (deploy.json URL opts in via `?useGit=true`): shallow
        // clone + copy the worktree's model.gguf into the shared temp slot.
        if let Some(git) = parse_git_source(url) {
            let result =
                download_from_git(&app, kind, &size, source_name, &git, &temp_path, cancel.clone())
                    .await;
            match result {
                Ok(copied) => {
                    // Publish atomically (same contract as the HTTP path).
                    match publish_temp(&temp_path, &final_path).await {
                        Ok(()) => {
                            copy_bundled_metadata(&app, kind, &size, final_path.parent().unwrap_or(Path::new(".")));
                            set_phase("done", Some("done".into()));
                            {
                                let mut st = state_lock();
                                if let Some(ds) = st.as_mut() {
                                    ds.done_at = Some(std::time::Instant::now());
                                }
                            }
                            {
                                let mut st = state_lock();
                                if let Some(DownloadState {
                                    progress: Some(p), ..
                                }) = st.as_mut()
                                {
                                    if p.size == size && p.kind == kind {
                                        p.downloaded = copied;
                                        p.total = copied;
                                        p.percent = 100;
                                        p.speed = 0;
                                        p.eta = 0;
                                    }
                                }
                            }
                            emit_current(&app);
                            rag_log(
                                "info",
                                format!(
                                    "model '{}' downloaded from git source '{}' ({} bytes)",
                                    size, source_name, copied
                                ),
                            );
                            return Ok(());
                        }
                        Err(e) => {
                            last_err = Some(anyhow!("publish {}: {}", MODEL_FILE, e));
                            break 'sources;
                        }
                    }
                }
                Err(e) => {
                    if cancel.load(Ordering::Relaxed) {
                        break 'sources;
                    }
                    last_err = Some(e);
                    continue 'sources;
                }
            }
        }

        // ModelScope source (`?useModelScope=true&file=...`): resolve to the
        // direct download URL and fall through to the plain HTTP path.
        let ms_source = resolve_modelscope_source(url);
        let is_ms = ms_source.is_some();
        let http_url = ms_source
            .as_ref()
            .map(|(u, _)| u.clone())
            .unwrap_or_else(|| url.clone());
        let ms_token = ms_source.and_then(|(_, t)| t);
        // The modelscope CDN blacklists the default reqwest UA ("denied by
        // UA ACL = blacklist") — mirror the official SDK's browser UA.

        // HEAD first to learn the total size (for % + ETA); tolerated to fail.
        let mut head_req = client.head(http_url.as_str());
        if let Some(t) = &ms_token {
            head_req = head_req.bearer_auth(t);
        }
        if is_ms {
            head_req = head_req.header("User-Agent", MODELSCOPE_UA);
        }
        let mut total = head_req
            .send()
            .await
            .ok()
            .and_then(|r| r.error_for_status().ok())
            .and_then(|r| r.content_length())
            .unwrap_or(0);
        {
            let mut st = state_lock();
            if let Some(DownloadState { progress: Some(p), .. }) = st.as_mut() {
                if p.size == size && p.kind == kind {
                    p.total = total;
                }
            }
        }

        let mut get_req = client.get(http_url.as_str());
        if let Some(t) = &ms_token {
            get_req = get_req.bearer_auth(t);
        }
        if is_ms {
            get_req = get_req.header("User-Agent", MODELSCOPE_UA);
        }
        let resp = match get_req.send().await {
            Ok(r) => match r.error_for_status() {
                Ok(r) => r,
                Err(e) => {
                    last_err = Some(anyhow!("{} status: {}", source_name, e));
                    continue 'sources;
                }
            },
            Err(e) => {
                last_err = Some(anyhow!("{} request: {}", source_name, e));
                continue 'sources;
            }
        };
        // ModelScope's HEAD carries no Content-Length — recover the size from
        // the (post-redirect) GET response so % / ETA work.
        if total == 0 {
            total = resp.content_length().unwrap_or(0);
            if total > 0 {
                let mut st = state_lock();
                if let Some(DownloadState { progress: Some(p), .. }) = st.as_mut() {
                    if p.size == size && p.kind == kind {
                        p.total = total;
                    }
                }
            }
        }

        let mut file = match tokio::fs::File::create(&temp_path).await {
            Ok(f) => f,
            Err(e) => {
                last_err = Some(anyhow!("create {}: {}", temp_path.display(), e));
                break 'sources;
            }
        };
        let mut stream = resp.bytes_stream();
        let mut downloaded: u64 = 0;
        let mut last_emit = std::time::Instant::now();
        let mut since_emit: u64 = 0;
        let result: Result<()> = async {
            while let Some(chunk) = stream.next().await {
                if cancel.load(Ordering::Relaxed) {
                    return Err(anyhow!("cancelled"));
                }
                let chunk = chunk.map_err(|e| anyhow!("{} stream: {}", source_name, e))?;
                file.write_all(&chunk)
                    .await
                    .map_err(|e| anyhow!("write {}: {}", MODEL_FILE, e))?;
                let n = chunk.len() as u64;
                downloaded = downloaded.saturating_add(n);
                since_emit = since_emit.saturating_add(n);
                if last_emit.elapsed() >= std::time::Duration::from_millis(200) {
                    let elapsed_secs = last_emit.elapsed().as_secs_f64().max(0.001);
                    let speed = (since_emit as f64 / elapsed_secs) as u64;
                    let eta = if speed > 0 && total > downloaded {
                        (total - downloaded) / speed
                    } else {
                        0
                    };
                    {
                        let mut st = state_lock();
                        if let Some(DownloadState { progress: Some(p), .. }) = st.as_mut() {
                            if p.size == size && p.kind == kind {
                                p.downloaded = downloaded;
                                p.speed = speed;
                                p.eta = eta;
                                p.percent = pct(downloaded, total);
                            }
                        }
                    }
                    emit_current(&app);
                    last_emit = std::time::Instant::now();
                    since_emit = 0;
                }
            }
            file.flush()
                .await
                .map_err(|e| anyhow!("flush {}: {}", MODEL_FILE, e))?;
            Ok(())
        }
        .await;
        match result {
            Ok(()) => {
                // Truncation guard: with no Content-Length a prematurely
                // closed chunked stream ends the loop without an error —
                // never publish a short body (review round 8).
                if let Err(msg) = check_truncation(total, downloaded) {
                    last_err = Some(anyhow!("{} {}", source_name, msg));
                    continue 'sources;
                }
                // Publish atomically: rename temp -> model.gguf ONLY after the
                // full body landed, so an interrupted download never leaves a
                // truncated file that detect_format would call ready.
                match publish_temp(&temp_path, &final_path).await {
                    Ok(()) => {
                        copy_bundled_metadata(&app, kind, &size, final_path.parent().unwrap_or(Path::new(".")));
                        set_phase("done", Some("done".into()));
                        {
                            let mut st = state_lock();
                            if let Some(ds) = st.as_mut() {
                                ds.done_at = Some(std::time::Instant::now());
                            }
                        }
                        {
                            let mut st = state_lock();
                            if let Some(DownloadState { progress: Some(p), .. }) = st.as_mut() {
                                if p.size == size && p.kind == kind {
                                    p.downloaded = downloaded;
                                    p.total = total.max(downloaded);
                                    p.percent = 100;
                                    p.speed = 0;
                                    p.eta = 0;
                                }
                            }
                        }
                        emit_current(&app);
                        rag_log(
                            "info",
                            format!(
                                "model '{}' downloaded from '{}' ({} bytes)",
                                size, source_name, downloaded
                            ),
                        );
                        return Ok(());
                    }
                    Err(e) => {
                        last_err = Some(anyhow!("publish {}: {}", MODEL_FILE, e));
                        break 'sources;
                    }
                }
            }
            Err(e) => {
                if cancel.load(Ordering::Relaxed) {
                    break 'sources;
                }
                last_err = Some(e);
                // fall through to the next source
            }
        }
    }

    // Failure / cancellation tail. Ownership gate: after
    // cancel_download_kind releases the slot, a same-size re-download can
    // start immediately and reuse the byte-identical temp path — size/kind
    // comparisons would match the NEW task's slot too. The slot's cancel
    // flag Arc is the only reliable identity token (each download mints a
    // fresh one): a stale tail must not delete the new task's temp file or
    // write terminal phases into its snapshot. Every check-and-write below
    // happens under ONE state_lock() critical section (no awaits inside),
    // so no interleaving can slip between the ownership decision and the
    // write it guards.
    if cancel.load(std::sync::atomic::Ordering::Relaxed) {
        // Cancel path: NO temp unlink here at all — cancel_download_kind
        // already removed the temp synchronously, and unlinking from this
        // (possibly stale) tail could delete a successor download's
        // byte-identical temp file (the slot admits a re-download while
        // this tail is in flight).
        let snapshot = {
            let mut st = state_lock();
            let owns_slot = st
                .as_ref()
                .and_then(|ds| ds.cancel.as_ref())
                .map(|c| std::sync::Arc::ptr_eq(c, &cancel))
                .unwrap_or(false);
            if !owns_slot {
                None
            } else {
                if let Some(DownloadState { progress: Some(p), .. }) = st.as_mut() {
                    if p.size == size && p.kind == kind {
                        p.phase = "cancelled".into();
                        p.message = None;
                        p.speed = 0;
                        p.eta = 0;
                    }
                }
                match st.as_ref() {
                    Some(DownloadState { progress: Some(p), .. })
                        if p.size == size && p.kind == kind =>
                    {
                        Some(p.clone())
                    }
                    _ => None,
                }
            }
        };
        if let Some(p) = snapshot {
            emit_model_download(&app, &p);
        }
        rag_log("info", format!("model '{}' download cancelled", size));
        return Ok(());
    }
    // Error path: the phase is still "downloading", so the round-8 start
    // guard blocks any successor from taking the slot — the ownership check
    // is stable. The unlink is SYNCHRONOUS (std::fs): a tokio::fs unlink
    // would queue the syscall on the blocking pool where it could execute
    // AFTER a cancel+successor re-created the temp file at the same path.
    // A single unlink is a microsecond metadata op — no spawn_blocking
    // ceremony needed.
    let err = last_err.unwrap_or_else(|| anyhow!("download failed"));
    let snapshot = {
        let mut st = state_lock();
        let owns_slot = st
            .as_ref()
            .and_then(|ds| ds.cancel.as_ref())
            .map(|c| std::sync::Arc::ptr_eq(c, &cancel))
            .unwrap_or(false);
        if !owns_slot {
            None
        } else {
            // A concurrent cancel_download may have landed between the
            // sources loop and here and written "cancelled" — never
            // overwrite that terminal state with "error".
            let cancelled_already = matches!(
                st.as_ref().and_then(|ds| ds.progress.as_ref()),
                Some(p) if p.size == size && p.kind == kind && p.phase == "cancelled"
            );
            if !cancelled_already {
                // Unlink INSIDE the critical section: the phase write below
                // is what admits a successor (round-8 guard), so performing
                // the removal before it makes a successor's temp file
                // un-reachable for this unlink — airtight, no post-lock
                // race window.
                let _ = std::fs::remove_file(&temp_path);
                if let Some(DownloadState { progress: Some(p), .. }) = st.as_mut() {
                    if p.size == size && p.kind == kind {
                        p.phase = "error".into();
                        p.message = Some(err.to_string());
                    }
                }
            }
            match st.as_ref() {
                Some(DownloadState { progress: Some(p), .. })
                    if p.size == size && p.kind == kind =>
                {
                    Some(p.clone())
                }
                _ => None,
            }
        }
    };
    if let Some(p) = snapshot {
        emit_model_download(&app, &p);
    }
    rag_log("error", format!("model '{}' download failed: {}", size, err));
    Err(err)
}

/// The in-memory progress snapshot for `size`'s download (None when no
/// download has run this session). Lets the settings page restore the progress
/// bar after being unmounted/remounted. A terminal "done" snapshot stays
/// queryable for 10s (covering slow remounts), then reports None so a page
/// revisited much later doesn't show a phantom finished bar.
pub fn download_status(size: &str) -> Option<RagModelDownloadProgress> {
    download_status_kind(ModelKind::Embedding, size)
}

/// Kind-aware status lookup: the single-slot download state is shared across
/// model kinds, so a decision-model query must not match an embedding
/// download of the same size name (and vice versa). Snapshots written before
/// the kind field existed default to the embedding kind.
pub fn download_status_kind(kind: ModelKind, size: &str) -> Option<RagModelDownloadProgress> {
    let st = state_lock();
    match st.as_ref() {
        Some(DownloadState {
            progress: Some(p),
            done_at,
            ..
        }) => {
            if p.size != size || p.kind != kind {
                return None;
            }
            if p.phase == "done"
                && done_at
                    .map(|t| t.elapsed() > std::time::Duration::from_secs(10))
                    .unwrap_or(true)
            {
                return None;
            }
            Some(p.clone())
        }
        _ => None,
    }
}

/// Request cancellation of a running background download for `size`. Sets the
/// cooperative flag (the streaming loop checks it between chunks) AND aborts
/// the task outright — a download stalled on a dead connection (no chunks
/// flowing) must still stop immediately. The temp file is removed here too,
/// since an aborted task cannot run its own cleanup, and the final
/// "cancelled" event is emitted from this thread.
pub fn cancel_download(size: &str) -> bool {
    cancel_download_kind(ModelKind::Embedding, size)
}

/// Kind-aware cancel: the single-slot state is shared across model kinds, so
/// a decision-model cancel must not abort an embedding download of the same
/// size name (and vice versa).
pub fn cancel_download_kind(kind: ModelKind, size: &str) -> bool {
    let mut st = state_lock();
    if let Some(DownloadState {
        progress: Some(p),
        cancel,
        task,
        temp_path,
        emitter,
        ..
    }) = st.as_mut()
    {
        if p.size == size && p.kind == kind && p.phase == "downloading" {
            if let Some(flag) = cancel {
                use std::sync::atomic::Ordering;
                flag.store(true, Ordering::Relaxed);
            }
            if let Some(h) = task.take() {
                h.abort();
            }
            if let Some(tp) = temp_path.take() {
                let _ = std::fs::remove_file(tp);
            }
            p.phase = "cancelled".into();
            p.message = None;
            p.speed = 0;
            p.eta = 0;
            if let Some(app) = emitter {
                emit_model_download(app, p);
            }
            return true;
        }
    }
    false
}

/// 0..100 percent of `done / total`; 0 when total is unknown.
fn pct(done: u64, total: u64) -> u8 {
    if total == 0 {
        0
    } else {
        ((done as f64 / total as f64) * 100.0).min(100.0) as u8
    }
}

#[cfg(test)]
mod git_source_tests {
    use super::*;

    #[test]
    fn use_git_true_with_branch() {
        let g = parse_git_source(
            "https://gitee.com/skrstop/MCPHub-Desktop.git?useGit=true&branch=xxxx",
        )
        .expect("git source");
        assert_eq!(g.repo_url, "https://gitee.com/skrstop/MCPHub-Desktop.git");
        assert_eq!(g.branch.as_deref(), Some("xxxx"));
    }

    #[test]
    fn use_git_true_branch_percent_decoded() {
        let g = parse_git_source("https://x.git?useGit=true&branch=feature%2Fv1%20a")
            .expect("git source");
        assert_eq!(g.branch.as_deref(), Some("feature/v1 a"));
    }

    #[test]
    fn use_git_one_also_counts() {
        let g = parse_git_source("https://x.git?useGit=1&branch=main").expect("git source");
        assert_eq!(g.branch.as_deref(), Some("main"));
    }

    #[test]
    fn no_use_git_is_http_link() {
        // Plain http link (even ending in .git, even with other queries) is
        // NOT a git source — useGit=true is the only discriminator.
        assert!(parse_git_source("https://mirror.example.com/m.gguf").is_none());
        assert!(parse_git_source("https://mirror.example.com/repo.git").is_none());
        assert!(parse_git_source("https://mirror.example.com/m.gguf?token=abc").is_none());
        assert!(parse_git_source("https://x.git?useGit=false&branch=main").is_none());
    }

    #[test]
    fn use_git_without_branch_uses_default() {
        let g = parse_git_source("https://x.git?useGit=true").expect("git source");
        assert_eq!(g.branch, None);
    }

    #[test]
    fn use_git_strips_query_from_repo_url() {
        let g = parse_git_source("https://x.git/?useGit=true&branch=b").expect("git source");
        assert_eq!(g.repo_url, "https://x.git");
    }

    #[test]
    fn lfs_pointer_parses() {
        let ptr = parse_lfs_pointer(
            b"version https://git-lfs.github.com/spec/v1\noid sha256:0b0214214287e90ffb98ffb47e1071e5b193fb420d1d99b2ec8aab0ebb507fc0\nsize 125042034\n",
        )
        .expect("pointer");
        assert_eq!(ptr.oid.len(), 64);
        assert_eq!(ptr.size, 125042034);
    }

    #[test]
    fn lfs_pointer_rejects_non_pointer() {
        assert!(parse_lfs_pointer(b"GGUF\x00binary").is_none());
        assert!(parse_lfs_pointer(b"version https://example.com\noid sha256:xx").is_none());
        assert!(parse_lfs_pointer(b"version https://git-lfs.github.com/spec/v1\nsize 5").is_none());
    }

    #[test]
    fn lfs_pointer_rejects_bad_oid() {
        // oid must be 64 hex chars; short/missing oid → not a usable pointer.
        assert!(parse_lfs_pointer(b"version https://git-lfs.github.com/spec/v1\noid sha256:abc\nsize 5").is_none());
    }

    #[test]
    fn modelscope_source_resolves() {
        let (u, token) = resolve_modelscope_source(
            "https://modelscope.cn/models/ggml-org/gemma-3-1b-it-GGUF?useModelScope=true&file=gemma-3-1b-it-Q4_K_M.gguf",
        )
        .expect("resolved");
        assert_eq!(
            u,
            "https://modelscope.cn/models/ggml-org/gemma-3-1b-it-GGUF/resolve/master/gemma-3-1b-it-Q4_K_M.gguf"
        );
        assert_eq!(token, None);
    }

    #[test]
    fn modelscope_source_with_token() {
        let (u, token) = resolve_modelscope_source(
            "https://modelscope.cn/models/o/m?useModelScope=true&file=m.gguf&token=ms-abc-123",
        )
        .expect("resolved");
        assert_eq!(u, "https://modelscope.cn/models/o/m/resolve/master/m.gguf");
        assert_eq!(token.as_deref(), Some("ms-abc-123"));
    }

    #[test]
    fn modelscope_source_revision_and_encoded_file() {
        let (u, _) = resolve_modelscope_source(
            "https://modelscope.cn/models/o/m?useModelScope=true&file=sub%2Fdir%2Fm.gguf&revision=v1.0",
        )
        .expect("resolved");
        assert_eq!(
            u,
            "https://modelscope.cn/models/o/m/resolve/v1.0/sub/dir/m.gguf"
        );
    }

    #[test]
    fn modelscope_source_negative_forms() {
        // missing flag / missing file / non-modelscope host / plain direct link
        assert!(resolve_modelscope_source("https://modelscope.cn/models/o/m").is_none());
        assert!(resolve_modelscope_source(
            "https://modelscope.cn/models/o/m?useModelScope=true"
        )
        .is_none());
        assert!(resolve_modelscope_source(
            "https://modelscope.cn/models/o/m?useModelScope=false&file=m.gguf"
        )
        .is_none());
        assert!(resolve_modelscope_source(
            "https://example.com/models/o/m?useModelScope=true&file=m.gguf"
        )
        .is_none());
        // plain resolve link (no query) passes through untouched by the caller
        assert!(resolve_modelscope_source(
            "https://modelscope.cn/models/o/m/resolve/master/m.gguf"
        )
        .is_none());
    }

    #[test]
    fn lfs_batch_url_forms() {
        assert_eq!(
            lfs_batch_url("https://github.com/o/r.git").as_deref(),
            Some("https://github.com/o/r.git/info/lfs/objects/batch")
        );
        assert_eq!(
            lfs_batch_url("https://github.com/o/r").as_deref(),
            Some("https://github.com/o/r.git/info/lfs/objects/batch")
        );
        assert!(lfs_batch_url("ssh://git@host/o/r").is_none());
    }
}

#[cfg(test)]
mod git_download_live {
    use super::*;

    /// Live end-to-end for the ModelScope path with a PRIVATE repo + token:
    /// resolve (Bearer auth) → 302 CDN → stream the real GGUF. Network-bound
    /// — run explicitly with `cargo test -- --ignored`.
    #[tokio::test]
    #[ignore]
    async fn downloads_modelscope_private_repo_with_token() {
        let dir = std::env::temp_dir().join(format!(
            "mcphub-ms-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let token = std::env::var("MODELSCOPE_TEST_TOKEN")
            .ok()
            .filter(|t| !t.trim().is_empty())
            .expect("set MODELSCOPE_TEST_TOKEN to run this live test");
        let (url, _) = resolve_modelscope_source(
            "https://modelscope.cn/models/skrstop4086824/MCPHub-Desktop-Embedding?useModelScope=true&file=F2LLM-v2-80M.gguf",
        )
        .expect("resolve");
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(1800))
            .build()
            .unwrap();
        let mut req = client.get(&url);
        req = req.bearer_auth(&token);
        req = req.header("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36");
        let resp = req.send().await.expect("GET");
        let st = resp.status();
        if !st.is_success() {
            let body = resp.text().await.unwrap_or_default();
            panic!("GET failed: {st} body: {}", &body[..body.len().min(300)]);
        }
        let resp = resp.error_for_status().unwrap();
        let total = resp.content_length().expect("content-length after redirect");
        assert!(total > 80 * 1024 * 1024, "implausible size: {total}");
        std::fs::create_dir_all(&dir).unwrap();
        let temp = dir.join("model.gguf.downloadtemp");
        let mut file = tokio::fs::File::create(&temp).await.unwrap();
        use futures_util::StreamExt;
        use tokio::io::AsyncWriteExt;
        let mut stream = resp.bytes_stream();
        let mut downloaded: u64 = 0;
        while let Some(chunk) = stream.next().await {
            let chunk = chunk.unwrap();
            file.write_all(&chunk).await.unwrap();
            downloaded += chunk.len() as u64;
        }
        file.flush().await.unwrap();
        assert_eq!(downloaded, total, "downloaded bytes must match content-length");
        let magic = std::fs::read(&temp).unwrap();
        assert!(magic.starts_with(b"GGUF"), "must be a GGUF file");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Live end-to-end for the BUILT-IN LFS path (no git-lfs required):
    /// shallow-clone the GitHub model branch (pointer file lands because gix
    /// has no LFS smudge), parse the pointer, resolve via the batch API and
    /// stream the real object. Network-bound — run explicitly with
    /// `cargo test -- --ignored`.
    #[tokio::test]
    #[ignore]
    async fn downloads_lfs_object_via_batch_api() {
        let dir = std::env::temp_dir().join(format!(
            "mcphub-model-lfs-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let counters = std::sync::Arc::new(crate::rag::git::CloneByteCounters::new());
        let head = crate::rag::git::clone_blocking(
            "https://github.com/skrstop/MCPHub-Desktop.git",
            &dir,
            Some("embedding-bekko_v1_a8m"),
            1,
            None,
            counters.clone(),
            &std::sync::atomic::AtomicBool::new(false),
        )
        .expect("clone succeeds");
        assert!(!head.is_empty());
        let model = dir.join(MODEL_FILE);
        assert!(model.is_file(), "model.gguf (pointer) must exist at root");
        let bytes = std::fs::read(&model).expect("read pointer");
        let ptr = parse_lfs_pointer(&bytes).expect("pointer file (gix has no LFS smudge)");
        assert!(ptr.size > 1024 * 1024, "declared size implausibly small");

        let temp = dir.join("model.gguf.downloadtemp");
        let copied = download_lfs_object(
            "https://github.com/skrstop/MCPHub-Desktop.git",
            None,
            &ptr,
            &temp,
            &std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false)),
            |_, _, _, _, _| {},
        )
        .await
        .expect("lfs download");
        assert!(copied > 1024 * 1024, "downloaded size implausibly small");
        assert_eq!(copied, ptr.size, "downloaded bytes must match pointer size");
        let magic = std::fs::read(&temp).unwrap();
        assert!(magic.starts_with(b"GGUF"), "downloaded object must be a GGUF file");
        let _ = std::fs::remove_dir_all(&dir);
    }
}

#[cfg(test)]
mod session_override_tests {
    use super::*;

    /// Serializes tests that touch the process-global SESSION_OVERRIDE.
    static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

    #[tokio::test]
    async fn override_roundtrip_and_take_clears() {
        let _g = LOCK.lock().unwrap();
        // Force a clean slate (never assert one: a panicking earlier test in
        // this module could leave an override behind and cascade failures).
        take_session_override();

        set_session_override("test-size-a");
        assert_eq!(session_override().as_deref(), Some("test-size-a"));
        // Set is idempotent (last write wins).
        set_session_override("test-size-b");
        assert_eq!(session_override().as_deref(), Some("test-size-b"));

        // take clears: second take sees None. The tuple carries the
        // generation at install time for the commit-path lost-update guard.
        let (taken, gen) = take_session_override().expect("override present");
        assert_eq!(taken, "test-size-b");
        assert_eq!(gen, selection_generation());
        assert_eq!(take_session_override(), None);
        assert_eq!(session_override(), None);
    }

    /// The commit-path lost-update guard: a user selection (set_current_model)
    /// between override install and commit bumps the generation, so the stale
    /// fallback must be detectable and skipped.
    #[tokio::test]
    async fn generation_bumps_on_persist_detect_stale_override() {
        let _g = LOCK.lock().unwrap();
        crate::db::ensure_test_pool().await;
        let original = current_model().await;

        set_session_override("fallback-a");
        let (o, gen) = take_session_override().expect("override present");
        assert_eq!(o, "fallback-a");

        // No user selection: generation unchanged → commit is legitimate.
        assert_eq!(gen, selection_generation());

        // Re-install, then simulate a concurrent user selection (persist B).
        set_session_override("fallback-a");
        let (o2, gen2) = take_session_override().expect("override present");
        set_current_model("user-b").await;
        assert_ne!(
            gen2,
            selection_generation(),
            "user persist must bump the generation"
        );
        // Commit path: stale generation → skip persist (caller would not
        // write fallback-a over user-b). This asserts the REAL guard the
        // commit path uses (extracted so the test cannot silently rot).
        assert!(
            !commit_allowed(gen2),
            "stale generation must be rejected by the commit guard"
        );
        assert!(
            commit_allowed(selection_generation()),
            "current generation must be accepted by the commit guard"
        );

        restore_persisted(original).await;
    }

    #[tokio::test]
    async fn current_model_prefers_override_over_persisted() {
        let _g = LOCK.lock().unwrap();
        crate::db::ensure_test_pool().await;
        // Snapshot the real persisted value so the test restores it exactly
        // (no cross-test / cross-suite state pollution from a hardcoded name).
        let original = current_model().await;
        // Persist a known selection, then verify the override shadows it.
        set_current_model("persisted-size").await;
        assert_eq!(
            current_model().await.as_deref(),
            Some("persisted-size"),
            "precondition: persisted value readable with no override set"
        );
        set_session_override("override-size");
        assert_eq!(
            current_model().await.as_deref(),
            Some("override-size"),
            "session override must shadow the persisted mv.model"
        );
        // Cleanup: persist clears the override (explicit persist wins).
        set_current_model("persisted-size").await;
        assert_eq!(session_override(), None, "persist must clear the override");
        assert_eq!(current_model().await.as_deref(), Some("persisted-size"));
        restore_persisted(original).await;
    }

    /// Restore the persisted selection exactly: `None` must actually clear
    /// `mv.model` (writing a value would pollute the shared test pool for
    /// every later reader of `current_model`).
    async fn restore_persisted(original: Option<String>) {
        match original {
            Some(orig) => set_current_model(&orig).await,
            None => {
                let _ = crate::services::config_service::update(
                    &serde_json::json!({"mv": {"model": serde_json::Value::Null}}),
                )
                .await;
            }
        }
    }
}

#[cfg(test)]
mod publish_and_truncation_tests {
    use super::*;

    // Shared across all tests in this module: per-test statics would each
    // start at 0 and collide on one temp dir.
    static TMP_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

    fn unique_tmp_dir(tag: &str) -> std::path::PathBuf {
        // macOS SystemTime::now() has ~1µs resolution: two parallel tests can
        // read the identical "nanos" value and share one temp dir, so add a
        // process-unique counter to guarantee uniqueness.
        std::env::temp_dir().join(format!(
            "mcphub-{}-test-{}-{}",
            tag,
            std::process::id(),
            TMP_SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
        ))
    }

    #[tokio::test]
    async fn publish_temp_renames_when_target_missing() {
        let dir = unique_tmp_dir("pub");
        std::fs::create_dir_all(&dir).unwrap();
        let temp = dir.join("model.gguf.downloadtemp");
        let final_path = dir.join("model.gguf");
        std::fs::write(&temp, b"new-bytes").unwrap();
        publish_temp(&temp, &final_path).await.expect("publish");
        assert!(final_path.is_file());
        assert!(!temp.exists(), "temp must be gone after publish");
        assert_eq!(std::fs::read(&final_path).unwrap(), b"new-bytes");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn publish_temp_atomically_overwrites_existing_target() {
        let dir = unique_tmp_dir("pub");
        std::fs::create_dir_all(&dir).unwrap();
        let temp = dir.join("model.gguf.downloadtemp");
        let final_path = dir.join("model.gguf");
        std::fs::write(&final_path, b"old-bytes").unwrap();
        std::fs::write(&temp, b"new-bytes").unwrap();
        publish_temp(&temp, &final_path).await.expect("publish");
        // Unix: the first (atomic overwrite) rename succeeds — old content
        // replaced, no temp left, no window where the target is missing.
        assert_eq!(std::fs::read(&final_path).unwrap(), b"new-bytes");
        assert!(!temp.exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn check_truncation_rejects_short_body() {
        assert!(check_truncation(100, 99).is_err());
        assert!(check_truncation(100, 0).is_err());
    }

    #[test]
    fn check_truncation_accepts_exact_and_unknown_length() {
        assert!(check_truncation(100, 100).is_ok());
        // No Content-Length (chunked): length unknowable — old semantics.
        assert!(check_truncation(0, 0).is_ok());
        assert!(check_truncation(0, 12345).is_ok());
    }
    fn mk_model(size: &str, ready: bool, is_default: bool) -> RagModelInfo {
        RagModelInfo {
            key: String::new(),
            size: size.into(),
            label: size.into(),
            status: if ready { "ready".into() } else { "unavailable".into() },
            ready,
            downloadable: false,
            format: if ready { "gguf".into() } else { String::new() },
            file_size: 0,
            description: String::new(),
            is_default,
            sort: 0,
            download_sources: vec![],
        }
    }

    #[test]
    fn pick_default_size_prefers_default_ready_then_any_ready() {
        // default+ready wins even when listed last
        let models = vec![
            mk_model("a", true, false),
            mk_model("b", false, true),
            mk_model("c", true, true),
        ];
        assert_eq!(pick_default_size(&models).as_deref(), Some("c"));
        // no default → first ready
        let models = vec![mk_model("a", false, true), mk_model("b", true, false)];
        assert_eq!(pick_default_size(&models).as_deref(), Some("b"));
        // default exists but NOT ready → falls through to first ready
        let models = vec![mk_model("a", false, true), mk_model("b", true, false)];
        assert_eq!(pick_default_size(&models).as_deref(), Some("b"));
        // nothing ready → None
        assert_eq!(pick_default_size(&[mk_model("a", false, true)]), None);
        assert_eq!(pick_default_size(&[]), None);
    }

    #[test]
    fn valid_model_size_name_rejects_traversal() {
        // Legitimate names pass.
        assert!(valid_model_size_name("v2-80M"));
        assert!(valid_model_size_name("1"));
        assert!(valid_model_size_name("97m-r2"));
        // Traversal / separator / empty forms are rejected — an unvalidated
        // size would let a selection resolve into (or a download overwrite)
        // another kind's model dir.
        assert!(!valid_model_size_name(""));
        assert!(!valid_model_size_name("."));
        assert!(!valid_model_size_name(".."));
        assert!(!valid_model_size_name("../embedding/F2LLM/v2-80M"));
        assert!(!valid_model_size_name("a/../b"));
        assert!(!valid_model_size_name("a/b"));
        assert!(!valid_model_size_name("a\\b"));
        assert!(!valid_model_size_name("..\\embedding"));
        assert!(!valid_model_size_name("v2-80M/"));
        // Windows-specific hazards: drive specifiers / ADS syntax, trailing
        // dots/spaces (stripped by Win32 normalization), reserved devices.
        assert!(!valid_model_size_name("C:evil"));
        assert!(!valid_model_size_name("name:ads"));
        assert!(!valid_model_size_name("v2-80M."));
        assert!(!valid_model_size_name("v2-80M "));
        assert!(!valid_model_size_name("CON"));
        assert!(!valid_model_size_name("nul"));
        assert!(!valid_model_size_name("COM1"));
    }

}