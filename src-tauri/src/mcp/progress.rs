//! Server install/update progress events.
//!
//! Mirrors the `runtime://progress` pattern used by the runtime version
//! manager, but for stdio MCP server package downloads (npx/uvx) and
//! package-update checks.
//!
//! The `AppHandle` is stored in a process-global `OnceLock` so that
//! `connect_server` and the transports can emit events without threading the
//! handle through every call site.
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::sync::{Mutex, OnceLock};
use tauri::{AppHandle, Emitter};

use crate::services::{app_logger, config_service};

/// Download/install progress for a single server.
///
/// `phase`:
/// - `downloading` - npx/uvx is fetching packages (progress may be `None`
///   for an indeterminate bar).
/// - `done` - connected successfully.
/// - `error` - connect failed / timed out.
#[derive(Debug, Clone, Serialize)]
pub struct ServerInstallProgress {
    pub server: String,
    pub phase: String,
    /// 0..100, or `None` for an indeterminate progress bar.
    pub progress: Option<u8>,
    pub message: Option<String>,
}

/// Result of a best-effort "update available" check run after a stdio server
/// connects. Emitted on every check (for npx/uvx servers) so the frontend can
/// both show and clear the update badge.
///
/// `current` is the last recorded *package* version (from the registry, not
/// the server's self-reported `serverInfo.version`, which often uses a
/// different scheme and is not comparable).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerUpdateInfo {
    pub server: String,
    /// Whether a newer package version is available.
    pub has_update: bool,
    /// Last recorded installed package version.
    pub current: Option<String>,
    /// Latest version published on the registry.
    pub latest: Option<String>,
    /// Set when the check itself failed (e.g. the registry fetch timed out).
    /// `has_update` is meaningless in that case — consumers must NOT treat it
    /// as "up to date" or clear an existing badge.
    #[serde(default)]
    pub error: Option<String>,
}

const INSTALL_PROGRESS_EVENT: &str = "server://install-progress";
const UPDATE_AVAILABLE_EVENT: &str = "server://update-available";

static APP_HANDLE: OnceLock<AppHandle> = OnceLock::new();

/// Stash the app handle once at startup so transports/pool can emit events.
pub fn set_app_handle(app: AppHandle) {
    let _ = APP_HANDLE.set(app);
}

fn app_handle() -> Option<&'static AppHandle> {
    APP_HANDLE.get()
}

/// Public access to the stashed app handle (e.g. for RAG MCP tools that need
/// to resolve app data paths outside a Tauri command context).
pub fn get_app_handle() -> Option<&'static AppHandle> {
    app_handle()
}

pub fn emit_install_progress(payload: &ServerInstallProgress) {
    if let Some(app) = app_handle() {
        if let Err(e) = app.emit(INSTALL_PROGRESS_EVENT, payload) {
            log::warn!("[progress] emit install-progress failed: {e}");
        }
    }
}

pub fn emit_update_available(payload: &ServerUpdateInfo) {
    if let Some(app) = app_handle() {
        if let Err(e) = app.emit(UPDATE_AVAILABLE_EVENT, payload) {
            log::warn!("[progress] emit update-available failed: {e}");
        }
    }
}

// ── Persisted "installed package version" tracking ─────────────────────────
//
// The update check compares the registry's latest version against the version
// we last recorded as installed for this server - NOT against the server's
// self-reported `serverInfo.version`, which frequently uses a different
// versioning scheme (e.g. an internal/API version) and is not comparable to
// the package version. The recorded version is stored in the system config
// under `packageVersions` and advances when the user reinstalls/updates.

async fn get_recorded_version(server: &str) -> Option<String> {
    let cfg = config_service::get().await.ok()?;
    cfg.get("packageVersions")
        .and_then(|v| v.get(server))
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
}

/// Record `version` as the currently-installed package version for `server`.
/// Deep-merged into config so other servers' records are preserved.
async fn set_recorded_version(server: &str, version: &str) {
    let patch = serde_json::json!({
        "packageVersions": { server: version }
    });
    if let Err(e) = config_service::update(&patch).await {
        log::warn!("[progress] failed to persist package version for {}: {}", server, e);
    }
}

// ── Persisted update-check state (startup replay) ──────────────────────────
//
// `server://update-available` events are fire-and-forget: if no frontend
// listener is attached yet (startup auto-connect racing the webview mount)
// the badge state is lost. So every successful check result is also persisted
// under `packageUpdateStates` and replayed via `list_update_states` at startup.

async fn set_update_state(info: &ServerUpdateInfo) {
    let Ok(value) = serde_json::to_value(info) else {
        return;
    };
    let patch = serde_json::json!({
        "packageUpdateStates": { info.server.clone(): value }
    });
    if let Err(e) = config_service::update(&patch).await {
        log::warn!(
            "[progress] failed to persist update state for {}: {}",
            info.server,
            e
        );
    }
}

/// Last-known update-check results for every checked server (see
/// `set_update_state`). Failed checks are deliberately not persisted —
/// their `error` payload is transient.
pub async fn list_update_states() -> std::collections::HashMap<String, ServerUpdateInfo> {
    let mut out = std::collections::HashMap::new();
    let Ok(cfg) = config_service::get().await else {
        return out;
    };
    if let Some(map) = cfg.get("packageUpdateStates").and_then(|v| v.as_object()) {
        for (server, value) in map {
            if let Ok(info) = serde_json::from_value::<ServerUpdateInfo>(value.clone()) {
                out.insert(server.clone(), info);
            }
        }
    }
    out
}

/// User dismissed the update hints for `names` (page-level "×" on the update
/// button): clear the persisted `hasUpdate` flag so the startup replay does
/// not resurrect the badges. Keeps `current`/`latest` for reference — the
/// next check re-flags the server if a newer version is still published.
pub async fn dismiss_update_states(names: &[String]) {
    if names.is_empty() {
        return;
    }
    let mut states = serde_json::Map::new();
    for name in names {
        states.insert(name.clone(), serde_json::json!({ "hasUpdate": false }));
    }
    let patch = serde_json::json!({ "packageUpdateStates": states });
    if let Err(e) = config_service::update(&patch).await {
        log::warn!("[progress] failed to persist update-state dismissal: {}", e);
    }
}

// ── "Just reinstalled" flag ────────────────────────────────────────────────
//
// When the user clicks update, `reinstall_server` marks the server here. The
// next update check then records the freshly-downloaded latest version as
// installed (instead of notifying), so the badge clears and won't reappear
// for that version - even after an app restart.

static RECENTLY_REINSTALLED: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();

fn recently_reinstalled() -> &'static Mutex<HashSet<String>> {
    RECENTLY_REINSTALLED.get_or_init(|| Mutex::new(HashSet::new()))
}

/// Mark that `server` was just reinstalled/updated by the user.
pub fn mark_reinstalled(server: &str) {
    if let Ok(mut set) = recently_reinstalled().lock() {
        set.insert(server.to_string());
    }
}

/// Consume the "just reinstalled" flag for `server` (returns true once).
fn take_reinstalled(server: &str) -> bool {
    if let Ok(mut set) = recently_reinstalled().lock() {
        return set.remove(server);
    }
    false
}

/// Normalize a command string to its package-manager kind: `"npx"` for
/// npx/bunx (npm registry), `"uvx"` for uvx (PyPI). Tolerates path prefixes
/// (`/usr/local/bin/npx`, `C:\...\npx.cmd`) and Windows shim extensions
/// (`.cmd`/`.exe`/`.ps1`), matching case-insensitively. `None` for anything
/// else (local binaries, `pnpm dlx`, `yarn dlx`, ... — no registry lookup).
pub fn package_manager_kind(command: &str) -> Option<&'static str> {
    let base = command.rsplit(['/', '\\']).next().unwrap_or(command);
    // Lowercase FIRST so Windows-style `UVX.PS1` also loses its shim suffix.
    let lower = base.to_ascii_lowercase();
    let base = lower
        .strip_suffix(".cmd")
        .or_else(|| lower.strip_suffix(".exe"))
        .or_else(|| lower.strip_suffix(".ps1"))
        .unwrap_or(lower.as_str());
    match base {
        // bunx installs from the npm registry like npx — same argv extraction
        // and the same registry lookup.
        "npx" | "bunx" => Some("npx"),
        "uvx" => Some("uvx"),
        _ => None,
    }
}

/// Whether a server command triggers a package download on spawn (npx/uvx).
pub fn is_package_manager(command: &Option<String>) -> bool {
    command.as_deref().and_then(package_manager_kind).is_some()
}

/// Extract the npm/PyPI package name from an npx/uvx argv.
///
/// npx: first non-flag arg (skipping `-y`/`--yes`/`--`), stripping a trailing
/// `@version` (keeps scoped `@scope/pkg`).
/// uvx: the `--from` value if present, else the first positional; strips
/// `[extras]`, `==`/`>=` version specifiers and `@version`.
pub fn extract_package_name(command: &str, args: &[String]) -> Option<String> {
    let pkg = match package_manager_kind(command) {
        Some("npx") => {
            let mut iter = args.iter();
            let mut pkg: Option<&str> = None;
            let mut pkg_locked = false;
            while let Some(a) = iter.next() {
                if a == "--" {
                    // package is the next arg after the separator — unless
                    // -p/--package already adopted it (the separator target
                    // is then the run binary, not the package).
                    if !pkg_locked {
                        pkg = iter.next().map(|s| s.as_str());
                    }
                    break;
                }
                if a.starts_with('-') {
                    // `-p/--package` CONSUME a value and that value IS the
                    // installed package — `npx -p foo@2 bar` runs `bar`, a
                    // binary provided by foo; adopting the positional "bar"
                    // points update checks at the wrong package (review
                    // rounds 8/9/10). The `=`-joined forms (`-p=foo`,
                    // `--package=foo`) are accepted by npm's nopt parser and
                    // must be adopted directly — the token itself is not
                    // literally "-p"/"--package" so an equality test can
                    // never see them (review round 10: the round-9
                    // split_once branch was dead code).
                    if let Some(v) = a
                        .strip_prefix("--package=")
                        .or_else(|| a.strip_prefix("-p="))
                    {
                        pkg = Some(v);
                        // Lock the adoption: the first positional after
                        // -p/--package is the command npx RUNS (e.g. "bar"
                        // in `npx -p foo@2 bar`), and without the lock the
                        // unconditional positional branch below overwrites
                        // the adopted package — the rounds-8/9/10 fix never
                        // took effect until this lock existed (review r7).
                        pkg_locked = true;
                    } else if a == "-p" || a == "--package" {
                        if let Some(v) = iter.next() {
                            pkg = Some(v.as_str());
                            pkg_locked = true;
                        }
                    } else if matches!(
                        a.as_str(),
                        "--registry" | "--cache" | "--userconfig" | "--call" | "-c" | "--shell"
                    ) {
                        // Known value-taking flags: skip their value so it is
                        // not mistaken for the package name (uvx branch keeps
                        // the same list-driven asymmetry note).
                        let _ = iter.next();
                    }
                    continue;
                }
                if pkg_locked {
                    // The run target never names the installed package.
                    break;
                }
                pkg = Some(a.as_str());
                break;
            }
            pkg.map(|s| s.to_string())?
        }
        Some("uvx") => {
            // --from <pkg> takes precedence
            let mut iter = args.iter().peekable();
            let mut from_pkg: Option<String> = None;
            let mut positional: Option<String> = None;
            while let Some(a) = iter.next() {
                if a == "--from" {
                    if let Some(v) = iter.next() {
                        from_pkg = Some(v.clone());
                    }
                } else if a.starts_with("--from=") {
                    from_pkg = Some(a["--from=".len()..].to_string());
                } else if a.starts_with('-') {
                    // Known value-taking flags: skip the flag AND its value so
                    // `uvx --python 3.12 pkg` doesn't extract "3.12" as the
                    // package (update check would 404 forever). Unknown flags
                    // may themselves consume the next token or not — heuristics
                    // stay as-is for them.
                    if matches!(
                        a.as_str(),
                        "--python" | "--python-version" | "--registry" | "--cache"
                            | "--config" | "--index" | "--index-url" | "--with"
                    ) {
                        iter.next();
                    }
                    // `-p` is uv's short form of `--python` — without
                    // consuming it, `uvx -p 3.12 pkg` adopts "3.12" as the
                    // package name and the update check 404s forever
                    // (review round 10, same family as the round-8
                    // `--python` fix).
                    if a == "-p" {
                        iter.next();
                    }
                    continue;
                } else if positional.is_none() {
                    positional = Some(a.clone());
                }
            }
            from_pkg.or(positional)?
        }
        _ => return None,
    };

    Some(normalize_package_name(&pkg))
}

/// Strip `@version`, `[extras]` and version specifiers from a raw package arg.
fn normalize_package_name(raw: &str) -> String {
    // Strip [extras]
    let raw = raw.split('[').next().unwrap_or(raw);
    // Strip @version: keep a leading @ (scoped), remove a trailing @ver
    let raw = if raw.starts_with('@') {
        // @scope/pkg@1.2.3 -> @scope/pkg ; @scope/pkg -> @scope/pkg
        if let Some(idx) = raw[1..].find('@') {
            &raw[..1 + idx]
        } else {
            raw
        }
    } else if let Some(idx) = raw.find('@') {
        &raw[..idx]
    } else {
        raw
    };
    // Strip == / >= / <= / ~= / > / < / ; specifiers
    let raw = raw.split(['=', '>', '<', '~', ';']).next().unwrap_or(raw);
    raw.trim().to_string()
}

/// Fetch the latest published version of a package from npm (npx) or PyPI (uvx).
/// Returns `None` on any error / timeout so callers can simply skip the check.
pub async fn fetch_latest_version(command: &str, package: &str) -> Option<String> {
    if package.is_empty() {
        return None;
    }
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(8))
        .build()
        .ok()?;
    let result = match package_manager_kind(command) {
        Some("npx") => {
            // npm registry: encode '/' for scoped packages
            let encoded = package.replace('/', "%2F");
            let url = format!("https://registry.npmjs.org/{}/latest", encoded);
            let resp = client.get(&url).send().await.ok()?;
            if !resp.status().is_success() {
                return None;
            }
            let v: serde_json::Value = resp.json().await.ok()?;
            v.get("version").and_then(|v| v.as_str()).map(|s| s.to_string())
        }
        Some("uvx") => {
            let url = format!("https://pypi.org/pypi/{}/json", package);
            let resp = client.get(&url).send().await.ok()?;
            if !resp.status().is_success() {
                return None;
            }
            let v: serde_json::Value = resp.json().await.ok()?;
            v.get("info")
                .and_then(|i| i.get("version"))
                .and_then(|v| v.as_str())
                .map(|s| s.to_string())
        }
        _ => None,
    };
    result
}

/// Best-effort semver "is latest newer than current" comparison.
/// Parses the first `major.minor.patch` numeric triple out of each string
/// (ignoring `v` prefix and pre-release suffixes). Returns `false` if either
/// version cannot be parsed, so we never false-report an update.
pub fn is_newer(latest: &str, current: &str) -> bool {
    let (l_major, l_minor, l_patch) = match parse_semver_triple(latest) {
        Some(t) => t,
        None => return false,
    };
    let (c_major, c_minor, c_patch) = match parse_semver_triple(current) {
        Some(t) => t,
        None => return false,
    };
    (l_major, l_minor, l_patch) > (c_major, c_minor, c_patch)
}

/// Pull the first `N.N.N` triple out of a version-ish string.
fn parse_semver_triple(s: &str) -> Option<(u64, u64, u64)> {
    // Find the first run of digits, then expect .N.N after it.
    let bytes = s.as_bytes();
    let mut i = 0;
    // skip non-digits
    while i < bytes.len() && !bytes[i].is_ascii_digit() {
        i += 1;
    }
    let major = read_num(bytes, &mut i)?;
    if i >= bytes.len() || bytes[i] != b'.' {
        return Some((major, 0, 0));
    }
    i += 1;
    let minor = read_num(bytes, &mut i).unwrap_or(0);
    if i >= bytes.len() || bytes[i] != b'.' {
        return Some((major, minor, 0));
    }
    i += 1;
    let patch = read_num(bytes, &mut i).unwrap_or(0);
    Some((major, minor, patch))
}

fn read_num(bytes: &[u8], i: &mut usize) -> Option<u64> {
    let start = *i;
    while *i < bytes.len() && bytes[*i].is_ascii_digit() {
        *i += 1;
    }
    if *i == start {
        return None;
    }
    std::str::from_utf8(&bytes[start..*i]).ok()?.parse::<u64>().ok()
}

/// Persist the result, then emit it — persist-first so the replayable state
/// (`list_update_states`) is never staler than the event stream.
async fn publish_update_state(info: &ServerUpdateInfo) {
    set_update_state(info).await;
    emit_update_available(info);
}

/// Spawn a non-blocking "update available" check for a stdio server.
///
/// Run after a successful connect: extract the package name, fetch the latest
/// published version, and compare it against the **last recorded installed
/// package version** (persisted in config) - NOT against the server's
/// self-reported `serverInfo.version`, which often uses a different versioning
/// scheme and is not comparable to the package version.
///
/// Notification rules:
/// - First time seeing this server (no recorded version): record `latest` as
///   installed, no notification.
/// - `latest` newer than recorded: emit `has_update = true`.
/// - Otherwise: emit `has_update = false` (clears any stale badge).
/// - If the user just clicked update (`mark_reinstalled`), record `latest` as
///   installed and emit `has_update = false` (the badge clears and won't
///   reappear for this version, even after restart).
pub fn spawn_update_check(server_name: String, command: String, args: Vec<String>, running_version: Option<String>) {
    let pkg = match extract_package_name(&command, &args) {
        Some(p) => p,
        None => {
            log::debug!("[{}] skip update check: could not extract package name from args {:?}", server_name, args);
            return;
        }
    };
    let self_reported = running_version.filter(|v| !v.is_empty());
    // NOTE: `mark_reinstalled` state is consumed (take_reinstalled) only
    // AFTER the registry fetch succeeds below — consuming it up front meant
    // a failed/timeout fetch dropped the flag and the update badge came back
    // on the next connect despite a successful reinstall.
    let start_msg = format!(
        "[{}] 开始检查包更新（{} {}{}）...",
        server_name,
        command,
        pkg,
        self_reported.as_ref().map(|v| format!("，服务自报版本 {}", v)).unwrap_or_default()
    );
    log::info!("{}", start_msg);
    app_logger::log_to_db("info", &start_msg);

    tauri::async_runtime::spawn(async move {
        let latest = match fetch_latest_version(&command, &pkg).await {
            Some(v) => v,
            None => {
                let msg = format!(
                    "[{}] 更新检查失败：无法获取最新版本（{} {}）",
                    server_name, command, pkg
                );
                log::warn!("{}", msg);
                app_logger::log_to_db("warn", &msg);
                // Surface the failure instead of going silent: the frontend
                // shows a toast and keeps any existing badge (`error` marks
                // `has_update` as meaningless). Not persisted — transient.
                emit_update_available(&ServerUpdateInfo {
                    server: server_name.clone(),
                    has_update: false,
                    current: get_recorded_version(&server_name).await,
                    latest: None,
                    error: Some("registry fetch failed".to_string()),
                });
                return;
            }
        };

        let recorded = get_recorded_version(&server_name).await;
        // Registry fetch succeeded — now safe to consume the reinstall flag.
        let just_reinstalled = take_reinstalled(&server_name);

        if just_reinstalled {
            // User just clicked update: the package was re-downloaded, so the
            // running version is now `latest`. Record it and clear the badge.
            set_recorded_version(&server_name, &latest).await;
            let msg = format!(
                "[{}] 更新完成，已记录已安装版本 {}（{}）",
                server_name, latest, pkg
            );
            log::info!("{}", msg);
            app_logger::log_to_db("info", &msg);
            publish_update_state(&ServerUpdateInfo {
                server: server_name.clone(),
                has_update: false,
                current: Some(latest.clone()),
                latest: Some(latest),
                error: None,
            })
            .await;
            return;
        }

        match &recorded {
            None => {
                // First check: record current latest as installed, no notify.
                set_recorded_version(&server_name, &latest).await;
                let msg = format!(
                    "[{}] 首次记录包版本：{}（{}）",
                    server_name, latest, pkg
                );
                log::info!("{}", msg);
                app_logger::log_to_db("info", &msg);
                publish_update_state(&ServerUpdateInfo {
                    server: server_name.clone(),
                    has_update: false,
                    current: Some(latest.clone()),
                    latest: Some(latest),
                    error: None,
                })
                .await;
            }
            Some(prev) if is_newer(&latest, prev) => {
                let msg = format!(
                    "[{}] 检测到新版本：已安装 {}，最新 {}（{}）",
                    server_name, prev, latest, pkg
                );
                log::info!("{}", msg);
                app_logger::log_to_db("info", &msg);
                publish_update_state(&ServerUpdateInfo {
                    server: server_name.clone(),
                    has_update: true,
                    current: Some(prev.clone()),
                    latest: Some(latest),
                    error: None,
                })
                .await;
            }
            Some(prev) => {
                let msg = format!(
                    "[{}] 已是最新版本：{}（{}）",
                    server_name, prev, pkg
                );
                log::info!("{}", msg);
                app_logger::log_to_db("info", &msg);
                publish_update_state(&ServerUpdateInfo {
                    server: server_name.clone(),
                    has_update: false,
                    current: Some(prev.clone()),
                    latest: Some(latest),
                    error: None,
                })
                .await;
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pkgs(args: &[&str]) -> Option<String> {
        extract_package_name(
            "npx",
            &args.iter().map(|s| s.to_string()).collect::<Vec<_>>(),
        )
    }

    /// pkg_locked semantics: `-p/--package` adopts its value as the installed
    /// package and the first positional afterwards is the RUN TARGET, never
    /// the package. A regression here reintroduces the round-7 High bug
    /// (update checks pointing at the run binary instead of the package).
    #[test]
    fn extract_package_name_npx_branches() {
        assert_eq!(pkgs(&["-p", "foo@2", "bar"]).as_deref(), Some("foo"));
        assert_eq!(pkgs(&["--package=foo", "bar"]).as_deref(), Some("foo"));
        assert_eq!(pkgs(&["-p=foo", "bar"]).as_deref(), Some("foo"));
        assert_eq!(pkgs(&["foo"]).as_deref(), Some("foo"));
        assert_eq!(pkgs(&["--", "foo"]).as_deref(), Some("foo"));
        assert_eq!(pkgs(&["-p", "foo", "--", "bar"]).as_deref(), Some("foo"));
        assert_eq!(pkgs(&["--registry", "http://r", "foo"]).as_deref(), Some("foo"));
        assert_eq!(pkgs(&["-c", "echo hi", "foo"]).as_deref(), Some("foo"));
        assert_eq!(pkgs(&["foo", "bar"]).as_deref(), Some("foo"));
        assert_eq!(pkgs(&["-p", "foo@2"]).as_deref(), Some("foo"));
        assert_eq!(extract_package_name("npx", &[]), None);
    }

    /// Round-11 coverage: `-p pkg@1.2 scoped-name` (space form), `--`
    /// separator interaction and the positional-after-lock semantics.
    #[test]
    fn extract_package_name_pkg_lock_separator_forms() {
        // Space form of -p: adopted value wins over the run binary.
        assert_eq!(pkgs(&["-p", "pkg@1.2", "scoped-name"]).as_deref(), Some("pkg"));
        assert_eq!(pkgs(&["--package", "pkg@1.2", "scoped-name"]).as_deref(), Some("pkg"));
        // Scoped package names are preserved whole (no @ stripping for @scope/pkg).
        assert_eq!(pkgs(&["-p", "@scope/pkg@1.2", "scoped-name"]).as_deref(), Some("@scope/pkg"));
        // `--` after a locked -p adoption: the separator target is the run
        // binary — must not overwrite the adopted package.
        assert_eq!(pkgs(&["-p", "pkg@1.2", "--", "scoped-name"]).as_deref(), Some("pkg"));
        assert_eq!(pkgs(&["--package=pkg@1.2", "--", "scoped-name"]).as_deref(), Some("pkg"));
        // Bare `--` without any -p: the separator target IS the package.
        assert_eq!(pkgs(&["--", "pkg@1.2"]).as_deref(), Some("pkg"));
        // Positional after lock with additional flags: still locked.
        assert_eq!(pkgs(&["-p", "foo", "--yes", "bar", "--", "baz"]).as_deref(), Some("foo"));
    }

    /// Command matching tolerates path prefixes, Windows shim extensions and
    /// the bunx alias — a literal `Some("npx") | Some("uvx")` equality test
    /// silently skipped `/usr/local/bin/npx`-style configs (no update check,
    /// no manual check entry, no reinstall).
    #[test]
    fn package_manager_kind_normalizes_commands() {
        assert_eq!(package_manager_kind("npx"), Some("npx"));
        assert_eq!(package_manager_kind("bunx"), Some("npx"));
        assert_eq!(package_manager_kind("uvx"), Some("uvx"));
        assert_eq!(package_manager_kind("/usr/local/bin/npx"), Some("npx"));
        assert_eq!(package_manager_kind("C:\\tools\\uvx.exe"), Some("uvx"));
        assert_eq!(package_manager_kind("npx.cmd"), Some("npx"));
        assert_eq!(package_manager_kind("UVX.PS1"), Some("uvx"));
        assert_eq!(package_manager_kind("./node_modules/.bin/npx"), Some("npx"));
        assert_eq!(package_manager_kind("pnpm"), None);
        assert_eq!(package_manager_kind("node"), None);
        assert_eq!(package_manager_kind("npx-helper"), None);
        assert_eq!(package_manager_kind(""), None);

        assert!(is_package_manager(&Some("/usr/bin/npx".to_string())));
        assert!(is_package_manager(&Some("bunx".to_string())));
        assert!(!is_package_manager(&Some("pnpm".to_string())));
        assert!(!is_package_manager(&None));
    }

    #[test]
    fn extract_package_name_accepts_path_commands() {
        let args = vec!["foo@1".to_string()];
        assert_eq!(
            extract_package_name("/usr/local/bin/npx", &args).as_deref(),
            Some("foo")
        );
        assert_eq!(extract_package_name("bunx", &args).as_deref(), Some("foo"));
        assert_eq!(
            extract_package_name(
                "/opt/uvx",
                &["--from".to_string(), "pkg==1.0".to_string()]
            )
            .as_deref(),
            Some("pkg")
        );
        assert_eq!(extract_package_name("node", &args), None);
    }
}
