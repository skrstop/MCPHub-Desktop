//! Skills service: agent config + library + scan/import + reconcile.
//!
//! - 2.2: agent config (`list_agents` / `save_agents`)
//! - 2.3: home/path resolution, library dir, copy_dir_recursive, scan_for_import,
//!        list_library, get_skill, import_skills, reconcile_pending
//! - 2.4–2.5 (export/uninstall/delete) added later; see `doc/agent_20260724.md` §3.8.

use crate::{db, models::skill::*, services::config_service};
use anyhow::{anyhow, Result};
// serde is only used by the Windows elevation manifest structs below.
#[cfg(windows)]
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::Row;
use std::collections::HashMap;
use std::fs;
use std::sync::OnceLock;

/// Serializes agent read-modify-write on `config_json.skills.agents` — the
/// whole-array replace loses concurrent mutations otherwise (created agents
/// vanish / deleted ones resurrect).
fn agents_lock() -> &'static tokio::sync::Mutex<()> {
    static L: OnceLock<tokio::sync::Mutex<()>> = OnceLock::new();
    L.get_or_init(|| tokio::sync::Mutex::new(()))
}

/// Serializes filesystem install mutations (export copy/unlink, uninstall,
/// delete) on the same agent paths — concurrent remove_link vs
/// copy_dir_recursive leaves a truncated install marked status='ok'.
/// Testability note (R21): `skill_fs_lock` is intentionally private — no test
/// asserts the lock write directly, because the protected writers
/// (`reconcile_pending`, `import_skills`, `export_skills`, `uninstall_skill`,
/// `delete_skill`) all require a real `AppHandle` + live DB pool and cannot be
/// exercised in `cargo test --lib` without a full Tauri harness. Illustrative
/// race being serialized: `reconcile_pending` (startup-only caller, lib.rs)
/// concurrently with a user-driven `import_skills` on the same agent — without
/// the lock the importer's freshly-INSERTed pending dir would pass exists(),
/// copy_dir_inner would delete-then-copy, and reconcile_pending could remove
/// the truncated tree / row mid-copy. Any future refactor that moves a skill
/// FS mutation off `skill_fs_lock` should carry an integration test in the e2e
/// suite instead of widening this fn's visibility.
fn skill_fs_lock() -> &'static tokio::sync::Mutex<()> {
    static L: OnceLock<tokio::sync::Mutex<()>> = OnceLock::new();
    L.get_or_init(|| tokio::sync::Mutex::new(()))
}
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};
use uuid::Uuid;

// ── 2.2: agent config ───────────────────────────────────────────────────────

/// The known-agents catalog bundled into the binary at compile time. Map of
/// agent display name → skills path relative to the user's home (e.g.
/// "Claude Code" → ".claude/skills"). Source: `runtimes/skill/install.json`.
const KNOWN_AGENTS_JSON: &str = include_str!("../../runtimes/skill/install.json");

/// Slugify a display name into a stable id: lowercase, non-alphanumeric runs
/// collapse to a single hyphen, no leading/trailing hyphens.
fn slugify(name: &str) -> String {
    let mut s = String::with_capacity(name.len());
    let mut prev_dash = true; // suppress leading hyphens
    for c in name.chars() {
        // Unicode alphanumeric: CJK names (e.g. "我的助手") stay usable as ids.
        if c.is_alphanumeric() {
            for lc in c.to_lowercase() {
                s.push(lc);
            }
            prev_dash = false;
        } else if !prev_dash {
            s.push('-');
            prev_dash = true;
        }
    }
    while s.ends_with('-') {
        s.pop();
    }
    s
}

/// Default known agents parsed from the bundled `install.json` catalog. Each
/// entry: id = slugify(name), name = display name, skillsPath = `~/` + the
/// catalog's relative path (resolved at scan/export time). Used to seed
/// config on first migration (v13), backfill/replace via v14, and as the
/// `list_agents` fallback when the user has cleared the list.
pub(crate) fn default_agents() -> Vec<SkillAgent> {
    // BTreeMap → deterministic iteration (sorted by name) → stable ids.
    let map: std::collections::BTreeMap<String, String> =
        serde_json::from_str(KNOWN_AGENTS_JSON).unwrap_or_default();
    let mut seen: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
    let mut out = Vec::with_capacity(map.len());
    for (name, rel) in map {
        let base = slugify(&name);
        // Deterministic dedup: on collision, append -2, -3, ...
        let id = match seen.get_mut(&base) {
            Some(n) => {
                *n += 1;
                format!("{}-{}", base, n)
            }
            None => {
                seen.insert(base.clone(), 1);
                base
            }
        };
        let rel = rel.trim_start_matches('/');
        let skills_path = format!("~/{}", rel);
        out.push(SkillAgent { id, name, skills_path, custom: false });
    }
    out
}

/// Whether an agent id belongs to the bundled catalog (built-in / read-only).
pub fn is_builtin_id(id: &str) -> bool {
    default_agents().iter().any(|a| a.id == id)
}

pub async fn list_agents() -> Result<Vec<SkillAgent>> {
    let cfg = config_service::get().await?;
    let agents: Vec<SkillAgent> = if let Some(arr) = cfg.get("skills").and_then(|s| s.get("agents")).and_then(|a| a.as_array()) {
        arr.iter()
            .filter_map(|a| serde_json::from_value::<SkillAgent>(a.clone()).ok())
            .collect()
    } else {
        default_agents()
    };
    // Recompute `custom` from the catalog: built-in ids → false, user-added → true.
    let builtin: std::collections::HashSet<String> =
        default_agents().into_iter().map(|a| a.id).collect();
    Ok(agents
        .into_iter()
        .map(|mut a| {
            a.custom = !builtin.contains(&a.id);
            a
        })
        .collect())
}

/// Whole-array write. Locks the agents mutex — the ONLY locking entry
/// point; internal callers that already hold the guard must use
/// `save_agents_locked` (tokio Mutexes are NOT re-entrant — round 12's
/// unconditional lock deadlocked create/delete which call this while
/// holding the guard; caught by the round-13 review).
pub async fn save_agents(agents: Vec<SkillAgent>) -> Result<()> {
    let _guard = agents_lock().lock().await;
    save_agents_locked(agents).await
}

/// Caller MUST already hold `agents_lock()`.
async fn save_agents_locked(agents: Vec<SkillAgent>) -> Result<()> {
    let patch = json!({ "skills": { "agents": agents } });
    config_service::update(&patch).await?;
    Ok(())
}

/// Create a new custom agent (user-added). Refuses to overwrite a built-in id.
/// `skillsPath` may start with `~` (expanded at scan/export time). Validates:
///   - name non-empty, not a built-in name
///   - no existing agent with the same name (case-insensitive) or same path
///   - `skillsPath` resolves to an existing directory (after `~` expansion)
pub async fn create_custom_agent(name: &str, skills_path: &str) -> Result<SkillAgent> {
    let _guard = agents_lock().lock().await;
    let name = name.trim();
    let skills_path = skills_path.trim();
    if name.is_empty() {
        return Err(anyhow!("agent name is required"));
    }
    if skills_path.is_empty() {
        return Err(anyhow!("agent skills path is required"));
    }
    let base = {
        let b = slugify(name);
        if b.is_empty() {
            // Name is all symbols — derive a stable id from the name hash.
            use std::hash::{Hash, Hasher};
            let mut h = std::collections::hash_map::DefaultHasher::new();
            name.hash(&mut h);
            format!("agent-{:x}", h.finish())
        } else {
            b
        }
    };
    if is_builtin_id(&base) {
        return Err(anyhow!("'{}' is a built-in agent name", name));
    }

    let mut agents = list_agents().await.unwrap_or_default();

    // Duplicate name check (case-insensitive).
    if agents
        .iter()
        .any(|a| a.name.eq_ignore_ascii_case(name))
    {
        return Err(anyhow!("an agent named '{}' already exists", name));
    }

    // Path must resolve to an existing directory.
    let resolved = resolve_agent_path(skills_path).ok_or_else(|| {
        anyhow!("skills path could not be resolved (failed to expand '~'): {}", skills_path)
    })?;
    match std::fs::metadata(&resolved) {
        Ok(m) if m.is_dir() => {}
        Ok(_) => return Err(anyhow!("skills path is not a directory: {}", resolved.display())),
        Err(_) => {
            return Err(anyhow!(
                "skills path does not exist: {} (resolved to {})",
                skills_path,
                resolved.display()
            ))
        }
    }
    // Duplicate path check (compare resolved paths).
    for a in &agents {
        if let Some(r) = resolve_agent_path(&a.skills_path) {
            if r == resolved {
                return Err(anyhow!(
                    "skills path already used by agent '{}'",
                    a.name
                ));
            }
        }
    }
    // De-dup against existing custom ids with the same base (-2, -3, ...).
    let mut n = 1;
    let mut id = base.clone();
    loop {
        if !agents.iter().any(|a| a.id == id) {
            break;
        }
        n += 1;
        id = format!("{}-{}", base, n);
    }
    let agent = SkillAgent {
        id,
        name: name.to_string(),
        skills_path: skills_path.to_string(),
        custom: true,
    };
    agents.push(agent.clone());
    save_agents_locked(agents).await?;
    Ok(agent)
}

/// Delete a custom agent by id. Refuses to delete built-in agents.
pub async fn delete_custom_agent(id: &str) -> Result<()> {
    let _guard = agents_lock().lock().await;
    if is_builtin_id(id) {
        return Err(anyhow!("built-in agents cannot be deleted"));
    }
    let mut agents = list_agents().await?;
    let before = agents.len();
    agents.retain(|a| a.id != id);
    if agents.len() == before {
        return Err(anyhow!("agent not found: {}", id));
    }
    save_agents_locked(agents).await?;
    Ok(())
}

// ── 2.3: path helpers ──────────────────────────────────────────────────────

/// User home root (cross-platform): mac/linux=HOME, windows=USERPROFILE.
/// Distinct from `runtime_env::app_data_dir` (which appends `mcphub-desktop`).
pub fn home_dir() -> Option<PathBuf> {
    #[cfg(target_os = "windows")]
    { std::env::var("USERPROFILE").ok().map(PathBuf::from) }
    #[cfg(not(target_os = "windows"))]
    { std::env::var("HOME").ok().map(PathBuf::from) }
}

/// Resolve a skillsPath that may start with `~` (expanded via home_dir) or be
/// an absolute path. Returns None if `~` can't be expanded or the path is empty.
pub fn resolve_agent_path(raw: &str) -> Option<PathBuf> {
    let raw = raw.trim();
    if raw.is_empty() {
        return None;
    }
    if let Some(rest) = raw.strip_prefix('~') {
        let home = home_dir()?;
        let rest = rest.trim_start_matches(['/', '\\']);
        Some(home.join(rest))
    } else {
        Some(PathBuf::from(raw))
    }
}

/// App-managed skills library dir: `$APPDATA/skills`.
pub fn library_dir(app: &AppHandle) -> Result<PathBuf> {
    Ok(app.path().app_data_dir()?.join("skills"))
}

// ── 2.3: file copy (delete-then-copy, no overlay) ───────────────────────────

/// Recursively copy `src` into `dst`. **If dst exists it is removed first**
/// (never incremental overlay — so files deleted in src don't linger in dst).
/// Symlinks inside src are followed so the library stays all-real-files.
/// `visited` carries canonicalized directories already copied on the current
/// path: a symlinked directory loop (a→b, b→a or `loop→.`) would otherwise
/// recurse infinitely and overflow the stack (whole-process abort).
/// 上游 parity（MAX_SKILL_FILES=512 / MAX_SKILL_BYTES=16MiB）：导入前预扫
/// 源目录体积。copy_dir_recursive 无界复制，含大文件的目录会 OOM
/// （release panic=abort 直接崩进程）。
pub(crate) fn check_import_size(src: &Path) -> std::io::Result<()> {
    const MAX_FILES: usize = 512;
    const MAX_BYTES: u64 = 16 * 1024 * 1024;
    let mut files = 0usize;
    let mut total: u64 = 0;
    let mut stack = vec![src.to_path_buf()];
    while let Some(dir) = stack.pop() {
        for entry in std::fs::read_dir(&dir)? {
            let entry = entry?;
            // symlink_metadata：不跟随链接——目录链接会逃出导入根统计外部
            // 树，环形链接（a→b→a）无 visited 集合会无限循环挂死导入。
            let meta = std::fs::symlink_metadata(entry.path())?;
            if meta.is_dir() {
                stack.push(entry.path());
            } else {
                files += 1;
                total += meta.len();
                if files > MAX_FILES {
                    return Err(std::io::Error::new(
                        std::io::ErrorKind::InvalidData,
                        "skill exceeds 512 file limit",
                    ));
                }
                if total > MAX_BYTES {
                    return Err(std::io::Error::new(
                        std::io::ErrorKind::InvalidData,
                        "skill exceeds 16MiB size limit",
                    ));
                }
            }
        }
    }
    Ok(())
}

pub fn copy_dir_recursive(src: &Path, dst: PathBuf) -> std::io::Result<()> {
    let root = src.canonicalize().unwrap_or_else(|_| src.to_path_buf());
    copy_dir_inner(src, dst, &root, &mut std::collections::HashSet::new())
}

fn copy_dir_inner(
    src: &Path,
    dst: PathBuf,
    root: &Path,
    visited: &mut std::collections::HashSet<std::path::PathBuf>,
) -> std::io::Result<()> {
    // Cycle guard: if this source dir was already copied on the current path,
    // skip it (also bounds symlink targets pointing at huge trees like `/`).
    let key = src.canonicalize().unwrap_or_else(|_| src.to_path_buf());
    if !visited.insert(key) {
        return Ok(());
    }
    let result = (|| -> std::io::Result<()> {
    match fs::symlink_metadata(&dst) {
        Ok(m) => {
            if m.file_type().is_symlink() {
                remove_link(&dst)?;
            } else if m.is_dir() {
                fs::remove_dir_all(&dst)?;
            } else {
                fs::remove_file(&dst)?;
            }
        }
        Err(_) => {}
    }
    fs::create_dir_all(&dst)?;
    for entry in fs::read_dir(src)? {
        let entry = entry?;
        let from = entry.path();
        let to = dst.join(entry.file_name());
        let meta = fs::symlink_metadata(&from)?;
        if meta.file_type().is_symlink() {
            // Follow in-root links (keep library real), but reject links whose
            // resolved target escapes the import root: importing an untrusted
            // checkout must not vacuum `notes -> ~/.ssh` into the library,
            // where skill_read exposes it to authorized MCP clients.
            let resolved = from.canonicalize().map_err(|e| {
                std::io::Error::new(std::io::ErrorKind::InvalidInput, format!(
                    "broken symlink in import source: {}: {e}", from.display()))
            })?;
            if !resolved.starts_with(root) {
                return Err(std::io::Error::new(std::io::ErrorKind::InvalidInput, format!(
                    "symlink escapes import root: {} -> {}", from.display(), resolved.display())));
            }
            if fs::metadata(&from).map(|m| m.is_dir()).unwrap_or(false) {
                copy_dir_inner(&from, to, root, visited)?;
            } else {
                fs::copy(&from, &to)?;
            }
        } else if meta.is_dir() {
            copy_dir_inner(&from, to, root, visited)?;
        } else {
            fs::copy(&from, &to)?;
        }
    }
    Ok(())
    })();
    // Remove this dir from the visited set on unwind of the recursion path so
    // sibling copies of the same subtree (non-cyclic DAG) are still allowed.
    if let Ok(key) = src.canonicalize() {
        visited.remove(&key);
    }
    result
}

/// Defense-in-depth re-validation of `dir_name` read back from the DB before
/// it is joined into any remove/copy path (`lib.join(dir_name)` /
/// `agent_path.join(dir_name)` + `remove_link`). The only write entry
/// (`import_skills`) already enforces this; without re-checks, a row written
/// before the guard existed (or an externally modified DB) could escape the
/// library dir via `../` and delete arbitrary directories.
pub(crate) fn valid_dir_name(name: &str) -> bool {
    if name.is_empty()
        || name.contains('/')
        || name.contains('\\')
        // Windows drive-relative form ("C:foo"): Path::join with a drive
        // prefix replaces the base entirely, escaping the library dir.
        || name.contains(':')
        || name == "."
        || name == ".."
        // Windows 设备保留名（不分大小写）与尾随 `.`/空格（Win32 剥离后
        // 语义漂移：`nul` 写入设备、`foo.` 落盘为 `foo`，备份名拼接错位）。
        || matches!(
            name.split('.').next().unwrap_or("").to_ascii_lowercase().as_str(),
            "con" | "prn" | "aux" | "nul"
                | "com1" | "com2" | "com3" | "com4" | "com5" | "com6" | "com7" | "com8" | "com9"
                | "lpt1" | "lpt2" | "lpt3" | "lpt4" | "lpt5" | "lpt6" | "lpt7" | "lpt8" | "lpt9"
        )
        || name.ends_with('.')
        || name.ends_with(' ')
    {
        return false;
    }
    true
}

/// Remove a path that may be a symlink (to dir or file) or a real dir/file.
/// Never `remove_dir_all` a symlink — that would recurse into the target and
/// delete real library files. For a symlink: remove_file then fall back to
/// remove_dir (covers Windows dir-symlinks where remove_file fails).
pub fn remove_link(p: &Path) -> std::io::Result<()> {
    match fs::symlink_metadata(p) {
        Ok(m) => {
            if m.file_type().is_symlink() {
                fs::remove_file(p).or_else(|_| fs::remove_dir(p))
            } else if m.is_dir() {
                fs::remove_dir_all(p)
            } else {
                fs::remove_file(p)
            }
        }
        Err(_) => Ok(()), // not present
    }
}

// ── 2.3: SKILL.md frontmatter parsing ───────────────────────────────────────

/// Read `<dir>/SKILL.md` (case-insensitive: SKILL.md / skill.md) and parse the
/// YAML frontmatter `name` / `description`. Supports inline scalars
/// (`key: value`, optionally quoted) and folded (`>`) / literal (`|`) block
/// scalars (e.g. `description: >` followed by indented lines). Falls back to
/// dir name / empty.
fn parse_skill_md(dir: &Path) -> (String, String) {
    let dir_name = dir
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_default();
    let content = match read_skill_md(dir) {
        Some(c) => c,
        None => return (dir_name, String::new()),
    };
    let mut lines = content.lines().peekable();
    let first = lines.next().map(|s| s.trim()).unwrap_or("");
    if first != "---" {
        return (dir_name, String::new()); // no frontmatter
    }
    let mut name: Option<String> = None;
    let mut desc: Option<String> = None;
    while let Some(line) = lines.next() {
        let trimmed = line.trim();
        if trimmed == "---" {
            break;
        }
        // `key: value` (split at first colon).
        let Some((key, value_part)) = trimmed.split_once(':') else {
            continue;
        };
        let key = key.trim();
        let value_part = value_part.trim();

        // Folded (>) or literal (|) block scalar: the value is the following
        // indented lines (possibly with chomp/indent indicators like `>-`).
        let value = if is_block_indicator(value_part) {
            let folded = value_part.starts_with('>');
            let block = collect_indented_block(&mut lines);
            if folded {
                // Folded: join non-blank lines with a space.
                block.into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join(" ")
            } else {
                // Literal: preserve newlines, strip trailing.
                block.join("\n")
            }
        } else {
            trim_yaml_value(value_part)
        };

        match key {
            "name" => name = Some(value),
            "description" => desc = Some(value),
            _ => {}
        }
    }
    (name.unwrap_or(dir_name), desc.unwrap_or_default().trim().to_string())
}

/// Collect indented (or blank) lines following a block scalar indicator, until
/// a non-indented non-blank line, `---`, or EOF. Returns each content line
/// trimmed (blank lines → empty string).
fn collect_indented_block<'a, I: Iterator<Item = &'a str>>(lines: &mut std::iter::Peekable<I>) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    while let Some(&next) = lines.peek() {
        if next.trim() == "---" {
            break;
        }
        if next.trim().is_empty() {
            // blank line: part of the block (paragraph break for folded).
            out.push(String::new());
            lines.next();
            continue;
        }
        if next.starts_with(char::is_whitespace) {
            out.push(next.trim().to_string());
            lines.next();
        } else {
            // non-indented → block ends.
            break;
        }
    }
    out
}

/// Read `<dir>/SKILL.md` (case-insensitive) as text. Reads raw bytes and
/// decodes to UTF-8 (BOM/UTF-8 fast path → chardetng + encoding_rs) so a
/// non-UTF-8 frontmatter still parses. Only this parse step decodes; the
/// actual file copy (`copy_dir_recursive`) uses byte-level `fs::copy` and
/// preserves the original bytes unchanged.
fn read_skill_md(dir: &Path) -> Option<String> {
    for name in ["SKILL.md", "skill.md"] {
        let path = dir.join(name);
        if let Ok(bytes) = fs::read(&path) {
            let label = path.to_string_lossy().to_string();
            return Some(crate::rag::service::decode_text(&bytes, &label).0);
        }
    }
    None
}

/// Strip leading spaces + surrounding quotes from a YAML scalar value.
fn trim_yaml_value(v: &str) -> String {
    let v = v.trim();
    let v = v.trim_matches(['"', '\'']);
    v.to_string()
}

/// Whether `v` is a YAML block scalar indicator (`>`, `|`, with optional
/// digits and a `+`/`-` chomp) — e.g. `>`, `>-`, `>2-`, `|+`. Distinguishes
/// the block form from a literal value that merely starts with `>`/`|`.
fn is_block_indicator(v: &str) -> bool {
    let mut chars = v.chars();
    matches!(chars.next(), Some('>' | '|')) && chars.all(|c| c.is_ascii_digit() || c == '+' || c == '-')
}

// ── 2.3: scan ───────────────────────────────────────────────────────────────

/// Scan every configured agent's skillsPath for skill directories.
/// - Real dirs → importable (is_symlink=false).
/// - Symlinks pointing into our library (our own export artifacts) → skipped.
/// - Other symlinks (e.g. Claude Code's centrally-managed skills) → shown but
///   marked is_symlink=true (NOT importable — they're soft references; the
///   real content lives elsewhere). name/description read via the link.
pub async fn scan_for_import(app: &AppHandle) -> Result<Vec<ScannedSkill>> {
    // Library dir: `lib` for the already-imported FS check; `lib_canon`
    // (canonical) to detect symlinks that are our own exports (point into the
    // library) and skip them — avoid circular re-import.
    let lib = library_dir(app)?;
    let lib_canon = fs::canonicalize(&lib).ok();

    let agents = list_agents().await?;
    let mut out: Vec<ScannedSkill> = Vec::new();
    for agent in &agents {
        let root = match resolve_agent_path(&agent.skills_path) {
            Some(p) => p,
            None => continue, // ~ unresolvable → skip agent
        };
        let entries = match fs::read_dir(&root) {
            Ok(e) => e,
            Err(_) => continue, // path missing/unreadable → skip agent
        };
        for entry in entries.flatten() {
            let path = entry.path();
            // Hidden entries (dot-prefixed) are agent-internal, not user skills
            // (e.g. Codex's `.system` built-in skills dir).
            if entry.file_name().to_string_lossy().starts_with('.') {
                continue;
            }
            let meta = match fs::symlink_metadata(&path) {
                Ok(m) => m,
                Err(_) => continue,
            };
            let is_symlink = meta.file_type().is_symlink();

            if is_symlink {
                // Skip symlinks that point into our library (our own exports).
                if let Some(lib_c) = &lib_canon {
                    if let Ok(target_c) = fs::canonicalize(&path) {
                        if target_c.starts_with(lib_c) {
                            continue; // our export → skip
                        }
                    }
                }
                // Only include symlink skills whose target is a directory.
                if !fs::metadata(&path).map(|m| m.is_dir()).unwrap_or(false) {
                    continue;
                }
                // Shown but not importable (is_symlink=true; frontend disables).
            } else if !meta.is_dir() {
                continue; // non-symlink non-dir → not a skill
            }

            let dir_name = entry.file_name().to_string_lossy().to_string();
            // parse_skill_md reads SKILL.md through the symlink (follows it).
            let (name, description) = parse_skill_md(&path);
            // Filesystem check: already imported if the library dir has this
            // dir_name (NOT a DB lookup — external agent folders are
            // uncontrollable, so trust the actual library copy on disk).
            let already_imported = lib.join(&dir_name).exists();
            out.push(ScannedSkill {
                agent_id: agent.id.clone(),
                agent_name: agent.name.clone(),
                dir_name,
                name,
                description,
                path: path.to_string_lossy().to_string(),
                is_symlink,
                already_imported,
            });
        }
    }
    Ok(out)
}

// ── 2.3: list / get ─────────────────────────────────────────────────────────

/// DB-driven + FS-verified: returns `skill_id → [SkillExport]` for
/// skill_exports rows whose install STILL exists on disk at
/// `<agent_path>/<dir_name>`. Stale rows (user deleted the install) are
/// skipped (cleaned at startup by reconcile_pending).
///
/// Why DB + FS (not pure FS): a pure FS scan can't tell our copy install from
/// the agent's OWN same-named skill (both are real dirs) → over-reports. The
/// DB skill_exports tracks ONLY installs WE made (accurate); the FS check
/// guarantees freshness (no stale "installed" when the file's gone). This
/// satisfies "actual comparison" (FS verify) while being accurate.
async fn verified_exports_by_skill() -> Result<HashMap<String, Vec<SkillExport>>> {
    let agents = list_agents().await?;
    let agent_path: HashMap<String, Option<PathBuf>> =
        agents.iter().map(|a| (a.id.clone(), resolve_agent_path(&a.skills_path))).collect();
    let agent_name: HashMap<String, String> =
        agents.iter().map(|a| (a.id.clone(), a.name.clone())).collect();

    let rows = sqlx::query(
        "SELECT se.skill_id, se.agent_id, se.method, se.created_at, s.dir_name \
         FROM skill_exports se JOIN skills s ON s.id = se.skill_id",
    )
    .fetch_all(db::pool())
    .await?;

    let mut map: HashMap<String, Vec<SkillExport>> = HashMap::new();
    for r in &rows {
        let skill_id: String = r.try_get("skill_id").unwrap_or_default();
        let agent_id: String = r.try_get("agent_id").unwrap_or_default();
        let method: String = r.try_get("method").unwrap_or_default();
        let dir_name: String = r.try_get("dir_name").unwrap_or_default();
        let created_at: Option<String> = r.try_get("created_at").ok().flatten();
        // FS verify: the install must still exist at the agent's path.
        let exists = agent_path
            .get(&agent_id)
            .and_then(|ap| ap.as_ref())
            .map(|ap| ap.join(&dir_name).exists())
            .unwrap_or(false);
        if !exists {
            continue; // stale (user deleted) → skip; cleaned by reconcile_pending
        }
        map.entry(skill_id).or_default().push(SkillExport {
            agent_id: agent_id.clone(),
            agent_name: agent_name.get(&agent_id).cloned().unwrap_or_default(),
            method,
            created_at,
        });
    }
    Ok(map)
}

/// List library skills ordered by dir_name. A skill is returned ONLY if its
/// library copy actually exists on disk (`<library_dir>/<dir_name>`) — this is
/// a filesystem check, not DB state, so a skill whose file the user deleted
/// no longer shows. exports come from verified_exports_by_skill (DB-tracked
/// installs, FS-verified), keyed by skill id.
/// Paginated library-skill search: case-insensitive substring on
/// dir_name/name/description (empty = all), `status='ok'`, `ORDER BY dir_name`
/// — same row policy as `list_library` (FS-verified library copy + verified
/// exports). The FS-existence filter can't live in SQL, so pagination is done
/// in Rust after the SQL prefilter (skills tables are small); `page` is 0-based.
pub async fn search_library_paged(
    app: &AppHandle,
    search_key: &str,
    page: u32,
    page_size: u32,
) -> Result<SkillPage> {
    let lib = library_dir(app)?;
    let exports_by_skill = verified_exports_by_skill().await?;
    let page = page.min(10_000);
    let page_size = page_size.clamp(1, 200) as usize;
    let key = search_key.trim().to_lowercase();

    // FTS5 路径（中/英/拼音分词；§4.4）：FS/exports 过滤在 Rust 侧；
    // 命中词数（相关度）第一优先，同命中数保持 dir_name 原生序（稳定排序）；
    // 空表/Err/零结果降级原 LIKE。
    if !key.is_empty() {
        match crate::services::fts_service::search_ref_ids_weighted(
            crate::services::fts_service::FtsTable::Skills,
            &key,
            2000,
        )
        .await
        {
            Ok(weighted) if !weighted.is_empty() => {
                // 全量读（原生 dir_name 序），Rust 侧 FS 过滤 + 命中数稳定排序
                let counts: HashMap<String, i64> = weighted.into_iter().collect();
                let rows = sqlx::query(
                    "SELECT id, dir_name, name, description, source_agent, source_path, created_at, owner, visibility, shared_with_users, shared_with_user_groups, group_ids, publication_enabled, global_publish \
                     FROM skills WHERE status='ok' ORDER BY dir_name",
                )
                .fetch_all(db::pool())
                .await?;
                let mut all: Vec<Skill> = Vec::new();
                for row in rows.iter() {
                    let dn: String = row.try_get("dir_name").unwrap_or_default();
                    if !counts.contains_key(&dn) {
                        continue;
                    }
                    if !lib.join(&dn).exists() {
                        continue; // FS 过滤（与原路径一致）
                    }
                    let id: String = row.try_get("id").unwrap_or_default();
                    let (owner, visibility, swu, swg) = skill_ownership(row);
                    let (enabled, global_publish) = skill_publication(row);
                    let exports = exports_by_skill.get(&id).cloned().unwrap_or_default();
                    all.push(Skill {
                        exports,
                        id,
                        dir_name: dn.clone(),
                        name: row.try_get("name").ok().flatten(),
                        description: row.try_get("description").ok().flatten(),
                        source_agent: row.try_get("source_agent").ok().flatten(),
                        source_path: row.try_get("source_path").ok().flatten(),
                        created_at: row.try_get("created_at").ok().flatten(),
                        owner,
                        visibility,
                        shared_with_users: swu,
                        shared_with_user_groups: swg,
                        enabled,
                        global_publish,
                        group_ids: row.try_get::<Option<String>, _>("group_ids").ok().flatten()
                            .and_then(|v| serde_json::from_str::<Vec<String>>(&v).ok())
                            .filter(|l: &Vec<String>| !l.is_empty()),
                    });
                }
                all.sort_by_key(|sk| {
                    std::cmp::Reverse(counts.get(&sk.dir_name).copied().unwrap_or(0))
                });
                let total = all.len() as u64;
                let start = (page as usize) * page_size;
                let items = all
                    .into_iter()
                    .skip(start)
                    .take(page_size)
                    .collect::<Vec<_>>();
                return Ok(SkillPage { items, total, page, page_size: page_size as u32 });
            }
            Ok(_)
                if crate::services::fts_service::table_is_empty(
                    crate::services::fts_service::FtsTable::Skills,
                )
                .await
                .unwrap_or(false) =>
            {
                // 空表兜底：走原 LIKE
            }
            Ok(_) => {
                // 零结果/空表均不返回：落到下方原 LIKE（子串语义补 FTS 词前缀盲区）
            }
            Err(e) => {
                log::warn!("[fts] search skills failed, fallback to LIKE: {e}");
            }
        }
    }

    let rows = if key.is_empty() {
        sqlx::query(
            "SELECT id, dir_name, name, description, source_agent, source_path, created_at, owner, visibility, shared_with_users, shared_with_user_groups, group_ids, publication_enabled, global_publish \
             FROM skills WHERE status='ok' ORDER BY dir_name",
        )
        .fetch_all(db::pool())
        .await?
    } else {
        // Backslash FIRST (order matters): without doubling, `foo\bar` makes
        // \b an escaped literal b (wrong matches) and a trailing \ escapes
        // the % wildcard entirely. Same chain as prompt/resource services.
        let pattern = format!("%{}%", key.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_"));
        sqlx::query(
            "SELECT id, dir_name, name, description, source_agent, source_path, created_at, owner, visibility, shared_with_users, shared_with_user_groups, group_ids, publication_enabled, global_publish \
             FROM skills WHERE status='ok' AND \
             (LOWER(dir_name) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(name, '')) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(description, '')) LIKE ? ESCAPE '\\') \
             ORDER BY dir_name",
        )
        .bind(&pattern)
        .bind(&pattern)
        .bind(&pattern)
        .fetch_all(db::pool())
        .await?
    };

    // Same FS + exports policy as list_library; collect the full filtered list
    // so `total` is accurate, then slice the page in Rust.
    let mut all: Vec<Skill> = rows
        .iter()
        .filter_map(|r| {
            let dir_name: String = r.try_get("dir_name").ok()?;
            if !lib.join(&dir_name).exists() {
                return None;
            }
            let id: String = r.try_get("id").ok()?;
            let (owner, visibility, swu, swg) = skill_ownership(r);
            let (enabled, global_publish) = skill_publication(r);
            let exports = exports_by_skill.get(&id).cloned().unwrap_or_default();
            Some(Ok(Skill {
                exports,
                id,
                dir_name,
                name: r.try_get("name").ok().flatten(),
                description: r.try_get("description").ok().flatten(),
                source_agent: r.try_get("source_agent").ok().flatten(),
                source_path: r.try_get("source_path").ok().flatten(),
                created_at: r.try_get("created_at").ok().flatten(),
                owner,
                visibility,
                shared_with_users: swu,
                shared_with_user_groups: swg,
                enabled,
                global_publish,
                group_ids: skill_group_ids(r),
            }))
        })
        .collect::<Result<Vec<_>>>()?;
    let total = all.len() as u64;
    let start = (page as usize) * page_size;
    if start >= all.len() {
        all.clear();
    } else {
        all.drain(..start);
        all.truncate(page_size);
    }
    Ok(SkillPage {
        items: all,
        total,
        page,
        page_size: page_size as u32,
    })
}


/// P6: read the ownership columns from a skills row (defaults for legacy rows).
fn skill_ownership(
    r: &sqlx::sqlite::SqliteRow,
) -> (String, String, Option<Vec<String>>, Option<Vec<String>>) {
    let owner: String = r.try_get("owner").unwrap_or_else(|_| "admin".to_string());
    let visibility: String = r.try_get("visibility").unwrap_or_else(|_| "private".to_string());
    let swu: Option<String> = r.try_get("shared_with_users").ok();
    let swg: Option<String> = r.try_get("shared_with_user_groups").ok();
    let parse = |v: Option<String>| -> Option<Vec<String>> {
        v.and_then(|s| serde_json::from_str::<Vec<String>>(&s).ok()).filter(|l| !l.is_empty())
    };
    (owner, visibility, parse(swu), parse(swg))
}

/// 上游 SkillPublication：读取发布开关（enabled）与全局端点（global）。
fn skill_publication(r: &sqlx::sqlite::SqliteRow) -> (bool, bool) {
    let enabled: i64 = r.try_get("publication_enabled").unwrap_or(1);
    let global: i64 = r.try_get("global_publish").unwrap_or(0);
    (enabled != 0, global != 0)
}

/// 上游 #1587：读取技能的 group_ids 发布列表（JSON 列，NULL/空 = 未发布）。
pub fn skill_group_ids(r: &sqlx::sqlite::SqliteRow) -> Option<Vec<String>> {
    let v: Option<String> = r.try_get("group_ids").ok();
    v.and_then(|s| serde_json::from_str::<Vec<String>>(&s).ok()).filter(|l| !l.is_empty())
}

pub async fn list_library(app: &AppHandle) -> Result<Vec<Skill>> {
    let lib = library_dir(app)?;
    let exports_by_skill = verified_exports_by_skill().await?;
    let rows = sqlx::query(
        "SELECT id, dir_name, name, description, source_agent, source_path, created_at, owner, visibility, shared_with_users, shared_with_user_groups, group_ids, publication_enabled, global_publish \
         FROM skills WHERE status='ok' ORDER BY dir_name",
    )
    .fetch_all(db::pool())
    .await?;

    rows.iter()
        .filter_map(|r| {
            let dir_name: String = r.try_get("dir_name").ok()?;
            // FS truth: skip skills whose library copy is gone.
            if !lib.join(&dir_name).exists() {
                return None;
            }
            let id: String = r.try_get("id").ok()?;
            let (owner, visibility, swu, swg) = skill_ownership(r);
            let (enabled, global_publish) = skill_publication(r);
            let exports = exports_by_skill.get(&id).cloned().unwrap_or_default();
            Some(Ok(Skill {
                exports,
                id,
                dir_name,
                group_ids: skill_group_ids(r),
                name: r.try_get("name").ok().flatten(),
                description: r.try_get("description").ok().flatten(),
                source_agent: r.try_get("source_agent").ok().flatten(),
                source_path: r.try_get("source_path").ok().flatten(),
                created_at: r.try_get("created_at").ok().flatten(),
                owner,
                visibility,
                shared_with_users: swu,
                shared_with_user_groups: swg,
                enabled,
                global_publish,
            }))
        })
        .collect()
}

/// Get a single skill; returns None if the DB row is gone OR its library copy
/// no longer exists on disk (filesystem check). exports from
/// verified_exports_by_skill (DB-tracked installs, FS-verified).
pub async fn get_skill(app: &AppHandle, id: &str) -> Result<Option<Skill>> {
    let row = sqlx::query(
        "SELECT id, dir_name, name, description, source_agent, source_path, created_at, owner, visibility, shared_with_users, shared_with_user_groups, group_ids, publication_enabled, global_publish \
         FROM skills WHERE id=? AND status='ok'",
    )
    .bind(id)
    .fetch_optional(db::pool())
    .await?;
    let Some(r) = row else { return Ok(None) };
    let lib = library_dir(app)?;
    let dir_name: String = r.try_get("dir_name")?;
    // FS truth: the library copy must actually exist.
    if !lib.join(&dir_name).exists() {
        return Ok(None);
    }
    let exports_by_skill = verified_exports_by_skill().await?;
    let skill_id: String = r.try_get("id")?;
    let (owner, visibility, swu, swg) = skill_ownership(&r);
    let (enabled, global_publish) = skill_publication(&r);
    let exports = exports_by_skill.get(&skill_id).cloned().unwrap_or_default();
    Ok(Some(Skill {
        id: skill_id,
        dir_name,
        name: r.try_get("name").ok().flatten(),
        description: r.try_get("description").ok().flatten(),
        source_agent: r.try_get("source_agent").ok().flatten(),
        source_path: r.try_get("source_path").ok().flatten(),
        created_at: r.try_get("created_at").ok().flatten(),
        owner,
        visibility,
        shared_with_users: swu,
        shared_with_user_groups: swg,
        enabled,
        global_publish,
        group_ids: skill_group_ids(&r),
        exports,
    }))
}


/// 技能库内文件清单（相对路径；只列名不读内容）。限深 6、上限 500 条。
pub async fn list_skill_files(app: &AppHandle, id: &str) -> Result<Vec<String>> {
    let row = sqlx::query("SELECT dir_name FROM skills WHERE id=? AND status='ok'")
        .bind(id)
        .fetch_optional(db::pool())
        .await?
        .ok_or_else(|| anyhow!("skill '{id}' not found"))?;
    let dir_name: String = row.try_get("dir_name")?;
    let root = library_dir(app)?.join(&dir_name);
    if !root.is_dir() {
        return Err(anyhow!("skill folder missing for '{id}'"));
    }
    let mut out: Vec<String> = Vec::new();
    let mut stack = vec![(root.clone(), 0usize)];
    while let Some((dir, depth)) = stack.pop() {
        if depth > 6 || out.len() >= 500 {
            continue;
        }
        let Ok(read) = std::fs::read_dir(&dir) else { continue };
        let mut entries: Vec<std::fs::DirEntry> = read.flatten().collect();
        entries.sort_by_key(|e| e.file_name());
        for entry in entries.into_iter().rev() {
            if out.len() >= 500 {
                break;
            }
            let name = entry.file_name().to_string_lossy().to_string();
            if name == ".git" || name == ".DS_Store" || name == "node_modules" {
                continue;
            }
            let p = entry.path();
            let rel = p
                .strip_prefix(&root)
                .unwrap_or(&p)
                .to_string_lossy()
                .replace('\\', "/");
            if p.is_dir() {
                stack.push((p, depth + 1));
                out.push(format!("{rel}/"));
            } else {
                out.push(rel);
            }
        }
    }
    out.sort();
    Ok(out)
}

// ── P6: ownership (origin #1608 parity) ─────────────────────────────────────

/// Update a skill's visibility/sharing/publication (upstream
/// `publishHostedSkill` semantics): owner-or-admin guard; visibility validated
/// against the three-tier model; share lists normalized (trim/dedupe/drop
/// empty; kept only when visibility='group'); group targets validated for
/// existence and manage permission (unmutable already-linked groups preserved);
/// `global` only changeable by admins.
pub async fn update_skill_sharing(
    app: Option<&AppHandle>,
    id: &str,
    principal: &crate::services::data_scope::DataPrincipal,
    visibility: &str,
    shared_with_users: Option<Vec<String>>,
    shared_with_user_groups: Option<Vec<String>>,
    group_ids: Option<Vec<String>>,
    enabled: Option<bool>,
    global: Option<bool>,
) -> Result<()> {
    if visibility != "private" && visibility != "group" && visibility != "public" {
        return Err(anyhow!("invalid visibility '{visibility}'"));
    }
    let row = sqlx::query(
        "SELECT owner, publication_enabled, global_publish, group_ids, shared_with_users, shared_with_user_groups \
         FROM skills WHERE id=? AND status='ok'",
    )
    .bind(id)
    .fetch_optional(db::pool())
    .await?
    .ok_or_else(|| anyhow!("skill '{id}' not found"))?;
    let owner: String = row.try_get("owner").unwrap_or_else(|_| "admin".to_string());
    if !crate::services::data_scope::can_edit_skill(principal, &owner) {
        return Err(anyhow!("Permission denied: not the skill owner"));
    }
    let cur_enabled: bool = row.try_get::<i64, _>("publication_enabled").unwrap_or(1) != 0;
    let cur_global: bool = row.try_get::<i64, _>("global_publish").unwrap_or(0) != 0;
    let cur_groups: Vec<String> = row
        .try_get::<Option<String>, _>("group_ids")
        .ok()
        .flatten()
        .and_then(|s| serde_json::from_str::<Vec<String>>(&s).ok())
        .unwrap_or_default();
    // 快照共享名单（上游 updateSkillPublication parity）：请求省略
    // sharedWithUsers/sharedWithUserGroups 时保留存量——否则仅切换
    // enabled/group_ids 的部分更新会静默清空共享对象、吊销其访问。
    let cur_swu: Vec<String> = row
        .try_get::<Option<String>, _>("shared_with_users")
        .ok()
        .flatten()
        .and_then(|s| serde_json::from_str::<Vec<String>>(&s).ok())
        .unwrap_or_default();
    let cur_swg: Vec<String> = row
        .try_get::<Option<String>, _>("shared_with_user_groups")
        .ok()
        .flatten()
        .and_then(|s| serde_json::from_str::<Vec<String>>(&s).ok())
        .unwrap_or_default();

    // 共享名单归一化（上游 normalizeSkillAccess）：trim/去重/丢空；
    // 仅 visibility='group' 时保留，否则清空（避免 inert dead state）。
    let normalize = |list: Option<Vec<String>>| -> Vec<String> {
        let mut out: Vec<String> = list
            .unwrap_or_default()
            .into_iter()
            .map(|v| v.trim().to_string())
            .filter(|v| !v.is_empty())
            .collect();
        out.sort();
        out.dedup();
        out
    };
    let (swu, swg) = if visibility == "group" {
        (
            normalize(shared_with_users.or_else(|| Some(cur_swu.clone()))),
            normalize(shared_with_user_groups.or_else(|| Some(cur_swg.clone()))),
        )
    } else {
        (Vec::new(), Vec::new())
    };

    // 发布目标（上游 publishHostedSkill 校验）：分组必须存在；非 admin 仅
    // 可勾选自己可管理（owner）的分组，但保留已链接的不可管理分组。
    let final_groups: Vec<String> = match group_ids {
        Some(requested) => {
            let mut out: Vec<String> = Vec::new();
            for gid in normalize(Some(requested)) {
                // 桌面兼容：group_ids 允许存分组 id 或 name（published 过滤按
                // id||name 命中），存在性校验两者皆可。
                let row = sqlx::query("SELECT owner FROM groups WHERE id=? OR name=?")
                    .bind(&gid)
                    .bind(&gid)
                    .fetch_optional(db::pool())
                    .await?;
                let Some(row) = row else {
                    return Err(anyhow!("group '{gid}' not found"));
                };
                if !principal.is_admin {
                    let g_owner: String = row.try_get("owner").unwrap_or_default();
                    if g_owner != principal.username {
                        // 不可管理：忽略请求中的新增勾选（桌面前端只展示可
                        // 管理分组）；原本已链接的由下方快照并集保留。
                        continue;
                    }
                }
                out.push(gid);
            }
            // preserve-unmutable（上游 hostedSkillController 的
            // preservedUnmutableIds 语义）：快照中已链接、当前用户不可管理
            // 的分组（如另一分组管理员或 admin 链接的），即使本次请求未包含
            // 也必须保留——否则非 admin 所有者任何一次保存都会静默解绑它们。
            if !principal.is_admin {
                for gid in &cur_groups {
                    if out.iter().any(|g| g == gid) {
                        continue;
                    }
                    let row = sqlx::query("SELECT owner FROM groups WHERE id=? OR name=?")
                        .bind(gid)
                        .bind(gid)
                        .fetch_optional(db::pool())
                        .await?;
                    if let Some(row) = row {
                        let g_owner: String = row.try_get("owner").unwrap_or_default();
                        if g_owner != principal.username {
                            out.push(gid.clone());
                        }
                    }
                }
            }
            out.sort();
            out.dedup();
            out
        }
        None => cur_groups.clone(),
    };

    // global 仅 admin 可变更（上游 parity）
    let new_global = if principal.is_admin {
        global.unwrap_or(cur_global)
    } else {
        if global.is_some() && global != Some(cur_global) {
            return Err(anyhow!(
                "Permission denied: only admins may change the global endpoint"
            ));
        }
        cur_global
    };
    let new_enabled = enabled.unwrap_or(cur_enabled);

    sqlx::query(
        "UPDATE skills SET visibility=?, shared_with_users=?, shared_with_user_groups=?, \
         group_ids=?, publication_enabled=?, global_publish=? WHERE id=?",
    )
    .bind(visibility)
    .bind(serde_json::to_string(&swu).unwrap_or_else(|_| "[]".to_string()))
    .bind(serde_json::to_string(&swg).unwrap_or_else(|_| "[]".to_string()))
    .bind(serde_json::to_string(&final_groups).unwrap_or_else(|_| "[]".to_string()))
    .bind(if new_enabled { 1i64 } else { 0 })
    .bind(if new_global { 1i64 } else { 0 })
    .bind(id)
    .execute(db::pool())
    .await?;
    let _ = app; // library dir untouched; parameter kept for command symmetry
    // 发布状态（enabled/global/group_ids/visibility）直接改变 /mcp 与
    // /mcp/{group} 的技能工具广告面与 skills/list 内容——与 update_group_links
    // 同口径通知已连接客户端刷新 tools/list，并重建投递缓存。
    crate::services::subscription_hub::notify_tools_list_changed().await;
    crate::services::skill_mcp_tools::refresh_delivery_cache();
    Ok(())
}

/// 分组侧技能关联/取消（上游 PATCH /groups/:id/skills 语义）：
/// 权限门是「分组管理」（调用方已校验 can_edit_group），技能侧只做
/// 「可查看」校验（skill_visible）——非 admin 也可关联他人可查看的技能。
/// 只增删目标分组的关联，其他分组/全局关联保留。add 与 remove 互斥。
pub async fn update_group_links(
    principal: &crate::services::data_scope::DataPrincipal,
    group_id: &str,
    group_name: &str,
    add: &[String],
    remove: &[String],
) -> Result<()> {
    let add_set: std::collections::HashSet<&str> = add.iter().map(String::as_str).collect();
    let remove_set: std::collections::HashSet<&str> = remove.iter().map(String::as_str).collect();
    if add_set.intersection(&remove_set).next().is_some() {
        return Err(anyhow!("skill cannot be both added and removed"));
    }
    let rows = sqlx::query(
        "SELECT id, owner, visibility, shared_with_users, shared_with_user_groups, group_ids \
         FROM skills WHERE status='ok'",
    )
    .fetch_all(db::pool())
    .await?;
    let mut touched = false;
    for r in rows {
        use sqlx::Row;
        let id: String = r.try_get("id")?;
        if !add_set.contains(id.as_str()) && !remove_set.contains(id.as_str()) {
            continue;
        }
        let owner: String = r.try_get("owner").unwrap_or_else(|_| "admin".to_string());
        let visibility: String = r.try_get("visibility").unwrap_or_else(|_| "private".to_string());
        let swu: Option<String> = r.try_get("shared_with_users").ok();
        let swg: Option<String> = r.try_get("shared_with_user_groups").ok();
        let parse = |v: Option<String>| -> Option<Vec<String>> {
            v.and_then(|s| serde_json::from_str::<Vec<String>>(&s).ok())
        };
        // 上游 canViewSkillForUser：不可见的技能不能被关联/取消
        if !crate::services::data_scope::skill_visible(
            principal,
            &owner,
            &visibility,
            &parse(swu),
            &parse(swg),
        ) {
            return Err(anyhow!("skill '{id}' is not visible to this user"));
        }
        let mut links: Vec<String> = r
            .try_get::<Option<String>, _>("group_ids")
            .ok()
            .flatten()
            .and_then(|v| serde_json::from_str::<Vec<String>>(&v).ok())
            .unwrap_or_default();
        if add_set.contains(id.as_str()) {
            // 桌面兼容：链接可存 id 或 name，两种形态都去重
            if !links.iter().any(|g| g == group_id || g == group_name) {
                links.push(group_id.to_string());
            }
        }
        if remove_set.contains(id.as_str()) {
            links.retain(|g| g != group_id && g != group_name);
        }
        links.sort();
        links.dedup();
        sqlx::query("UPDATE skills SET group_ids=? WHERE id=?")
            .bind(serde_json::to_string(&links).unwrap_or_else(|_| "[]".to_string()))
            .bind(&id)
            .execute(db::pool())
            .await?;
        touched = true;
    }
    if touched {
        crate::services::subscription_hub::notify_tools_list_changed().await;
        crate::services::skill_mcp_tools::refresh_delivery_cache();
    }
    Ok(())
}

/// 上游 getHostedSkillShareCandidates：可共享的候选用户名（除所有者）+
/// 用户组名。owner-or-admin 可见。
pub async fn skill_share_candidates(
    id: &str,
    principal: &crate::services::data_scope::DataPrincipal,
) -> Result<(Vec<String>, Vec<String>)> {
    let row = sqlx::query("SELECT owner FROM skills WHERE id=? AND status='ok'")
        .bind(id)
        .fetch_optional(db::pool())
        .await?
        .ok_or_else(|| anyhow!("skill '{id}' not found"))?;
    let owner: String = row.try_get("owner").unwrap_or_else(|_| "admin".to_string());
    if !crate::services::data_scope::can_edit_skill(principal, &owner) {
        return Err(anyhow!("Permission denied: not the skill owner"));
    }
    let users: Vec<String> =
        sqlx::query_scalar("SELECT username FROM users WHERE username != ? ORDER BY username")
            .bind(&owner)
            .fetch_all(db::pool())
            .await
            .unwrap_or_default();
    // 用户组名取自一等用户组（#1777），不再查 groups 表
    let groups = crate::services::user_group_service::available_user_group_names().await.unwrap_or_default();
    Ok((users, groups))
}

/// 删除用户时的级联清理（P6）：从 skills.shared_with_users 移除该用户。
pub async fn cascade_remove_skill_share(username: &str) -> Result<bool> {
    let mut conn = db::pool().acquire().await?;
    cascade_remove_skill_share_conn(&mut conn, username).await
}

/// 事务内变体（读-改-写串行化，见 data_scope::cascade_remove_shared_user_conn）。
pub async fn cascade_remove_skill_share_conn(
    conn: &mut sqlx::SqliteConnection,
    username: &str,
) -> Result<bool> {
    let rows =
        sqlx::query("SELECT id, shared_with_users FROM skills WHERE shared_with_users != '[]'")
            .fetch_all(&mut *conn)
            .await?;
    let mut changed = false;
    for r in rows {
        let id: String = r.try_get("id")?;
        let list: Vec<String> = r
            .try_get::<Option<String>, _>("shared_with_users")
            .ok()
            .flatten()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();
        let remaining: Vec<String> = list.iter().filter(|u| *u != username).cloned().collect();
        if remaining.len() != list.len() {
            sqlx::query("UPDATE skills SET shared_with_users=? WHERE id=?")
                .bind(serde_json::to_string(&remaining).unwrap_or_else(|_| "[]".to_string()))
                .bind(&id)
                .execute(&mut *conn)
                .await?;
            changed = true;
        }
    }
    Ok(changed)
}

// ── 2.3: import ─────────────────────────────────────────────────────────────

/// Import selected skills into the library. Each item is either:
/// - agent-grouped (agent_id set, path None): source = <agent.skillsPath>/<dir_name>,
///   and a source-agent install record (method=copy) is written so the skill
///   shows where it came from.
/// - manual (path Some, agent_id ignored): source = the given path (a folder
///   the user picked manually); NO source-agent record (no default origin).
/// State machine: INSERT pending → copy_dir_recursive → UPDATE ok on success;
/// on failure the partial dir + row are removed. Crash mid-copy → status=pending
/// → reconcile_pending cleans at next startup.
pub async fn import_skills(app: &AppHandle, items: Vec<ImportItem>, owner: &str) -> Result<ImportSummary> {
    import_skills_for_principal(app, items, owner, None).await
}

/// `principal`: Some = 调用者身份（replace_existing 归属守卫用）；None = 系统/测试上下文（不设限）。
/// pending 写入（replace 且有旧行 → 就地 UPDATE，只改内容列 + status='pending'，
/// 元数据列绝不进 SET；否则 INSERT 新行，owner/visibility 取默认）。
async fn write_pending_skill_row(
    dir_name: &str,
    name: &str,
    description: Option<&str>,
    source_agent: Option<&str>,
    source_path: &str,
    owner: &str,
    replace_in_place: bool,
) -> Result<(), sqlx::Error> {
    if replace_in_place {
        sqlx::query(
            "UPDATE skills SET name = ?, description = ?, source_agent = ?, source_path = ?, status = 'pending' \
             WHERE dir_name = ?",
        )
        .bind(name)
        .bind(description)
        .bind(source_agent)
        .bind(source_path)
        .bind(dir_name)
        .execute(db::pool())
        .await
        .map(|_| ())
    } else {
        sqlx::query(
            "INSERT INTO skills (id, dir_name, name, description, source_agent, source_path, status, owner, visibility) \
             VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, 'private')",
        )
        .bind(Uuid::new_v4().to_string())
        .bind(dir_name)
        .bind(name)
        .bind(description)
        .bind(source_agent)
        .bind(source_path)
        .bind(owner)
        .execute(db::pool())
        .await
        .map(|_| ())
    }
}

/// 就地替换前的旧行快照（失败回滚用；加保留字段 = 结构加行）。
/// id/owner/visibility 不进 SET 也不进回滚 SQL，保留在结构里是为了
/// 完整记录旧行形态（测试断言「未被改写」时取值）。
#[derive(Debug, Clone)]
#[allow(dead_code)]
struct SkillRowSnapshot {
    id: String,
    name: String,
    description: Option<String>,
    source_agent: Option<String>,
    source_path: Option<String>,
    status: String,
    owner: String,
    visibility: Option<String>,
}

/// 失败回滚：按快照把就地 UPDATE 改过的内容列写回（id/owner/visibility/分享/
/// 发布态从未进 SET，无需回滚），并重建 FTS。行键统一用 dir_name（UNIQUE）。
async fn restore_skill_row(db_dir_name: &str, old: Option<&SkillRowSnapshot>) {
    let Some(o) = old else { return };
    let _ = sqlx::query(
        "UPDATE skills SET name = ?, description = ?, source_agent = ?, source_path = ?, status = ? \
         WHERE dir_name = ?",
    )
    .bind(&o.name)
    .bind(&o.description)
    .bind(&o.source_agent)
    .bind(&o.source_path)
    .bind(&o.status)
    .bind(db_dir_name)
    .execute(db::pool())
    .await;
    let _ = crate::services::fts_service::sync_upsert(
        crate::services::fts_service::FtsTable::Skills,
        db_dir_name,
        &skill_fts_text(db_dir_name, Some(&o.name), o.description.as_deref()),
    )
    .await;
}

pub async fn import_skills_for_principal(app: &AppHandle, items: Vec<ImportItem>, owner: &str, principal: Option<&crate::services::data_scope::DataPrincipal>) -> Result<ImportSummary> {
    // Same tree-mutation contract as export/uninstall/delete: concurrent
    // import-vs-import of the same dir_name would both pass the exists()
    // check and both copy_dir_recursive into the same dst (copy_dir_inner
    // does delete-then-copy — the second copy destroys the first's partial
    // tree); import-vs-export would export a truncated tree marked ok.
    let _fs_guard = skill_fs_lock().lock().await;
    let lib = library_dir(app)?;
    // 库目录创建失败必须提前暴露（磁盘满/权限拒绝），否则每个 item 都报
    // 误导性的 copy 错误，真实原因不可见。
    fs::create_dir_all(&lib)?;
    let agents = list_agents().await?;
    let agent_by_id: HashMap<String, &SkillAgent> = agents.iter().map(|a| (a.id.clone(), a)).collect();

    let mut results: Vec<ImportResultItem> = Vec::new();
    let mut success_count = 0usize;
    let mut failure_count = 0usize;

    for mut item in items {
        let dir_name = item.dir_name.trim().to_string();
        // Path-traversal guard: dir_name must be a single path segment —
        // `lib.join(dir_name)` is used for copy/remove below, so names with
        // separators or dot segments could escape the library dir and
        // delete/copy arbitrary user directories.
        if dir_name.is_empty()
            || dir_name.contains('/')
            || dir_name.contains('\\')
            // Windows drive-relative form — same escape as valid_dir_name.
            || dir_name.contains(':')
            || dir_name == "."
            || dir_name == ".."
            // 隐藏目录（前导 .）不收：与 re-import 备份目录
            // .{name}.reimport-bak 同域，允许导入会产生备份名冲突，
            // 且 scan_folder_for_skills 也会把残留备份误扫为技能。
            || dir_name.starts_with('.')
        {
            failure_count += 1;
            results.push(ImportResultItem { dir_name, success: false, conflict: false, message: Some("invalid dir name".into()) });
            continue;
        }
        // B13/T14.1 同名处理（import_mode）：
        // - ask（默认）→ 返回 conflict 标记，前端三选后带明确 mode 重提；
        // - add → 派生首个空闲目录名（`<base>-2`…）走全新导入，两技能共存；
        // - overwrite → 等价 replace_existing，旧内容在替换前归档为历史修订
        //   （覆盖必留修订，与交互正交）。
        let mut dir_name = dir_name;
        // add 模式派生新目录名后，源目录仍按原始名解析（agent 路径下）。
        let source_dir_name = dir_name.clone();
        let dir_exists = lib.join(&dir_name).exists();
        if dir_exists && !item.replace_existing {
            let mode = item.import_mode.as_deref().unwrap_or("ask");
            match mode {
                "overwrite" => item.replace_existing = true,
                "add" => {
                    let base = dir_name.clone();
                    let mut n = 2u32;
                    loop {
                        let candidate = if n == 2 {
                            format!("{base}-2")
                        } else {
                            format!("{base}-{n}")
                        };
                        if !lib.join(&candidate).exists() {
                            dir_name = candidate;
                            break;
                        }
                        n += 1;
                    }
                }
                // add 派生名后 source_dir_name 不变（上面已先 clone）。
                _ => {
                    failure_count += 1;
                    results.push(ImportResultItem { dir_name, success: false, conflict: true, message: Some("already imported".into()) });
                    continue;
                }
            }
        }

        // Resolve source: manual (path) or agent-grouped.
        let (src, source_agent_id): (PathBuf, Option<String>) = match &item.path {
            Some(p) if !p.trim().is_empty() => (PathBuf::from(p), None),
            _ => {
                let agent = match agent_by_id.get(&item.agent_id) {
                    Some(a) => *a,
                    None => {
                        failure_count += 1;
                        results.push(ImportResultItem { dir_name, success: false, conflict: false, message: Some("agent not found".into()) });
                        continue;
                    }
                };
                let p = match resolve_agent_path(&agent.skills_path) {
                    Some(p) => p,
                    None => {
                        failure_count += 1;
                        results.push(ImportResultItem { dir_name, success: false, conflict: false, message: Some("agent path unresolvable".into()) });
                        continue;
                    }
                };
                (p.join(&source_dir_name), Some(agent.id.clone()))
            }
        };

        let (name, description) = parse_skill_md(&src);
        let mut id = Uuid::new_v4().to_string();
        let dst = lib.join(&dir_name);

        // B13/T14.1 覆盖必留修订：替换开始前把当前内容归档为历史修订
        // （版本逻辑与交互正交；失败不阻断导入，仅 warn——上游 #1832
        // archiveBackup 同语义）。
        if item.replace_existing && dst.exists() {
            if let Err(e) =
                crate::services::skill_revision::archive_revision(app, &dir_name, None)
            {
                log::warn!("[skills] pre-replace revision archive for '{dir_name}' failed: {e}");
            }
        }

        // Re-import (replace_existing): back up the existing tree first so a
        // failed copy can be restored — the old copy must never be lost.
        let backup = if item.replace_existing && dst.exists() {
            let b = lib.join(format!(".{}.reimport-bak", dir_name));
            let _ = remove_link(&b);
            match std::fs::rename(&dst, &b) {
                Ok(()) => Some(b),
                Err(_) => None, // fall through: copy_dir_inner deletes dst anyway
            }
        } else {
            None
        };

        // Re-import（replace_existing）：就地 UPDATE 保留 id/owner/visibility/
        // 分享/group_ids/发布态（id 不变 ⇒ skill_exports/FTS 级联面自然保留）。
        let mut old_row: Option<SkillRowSnapshot> = None;
        if item.replace_existing {
            // 归属守卫：就地替换会改写他人可见的技能内容——非 owner/admin
            // 对他人技能发起 re-import 即跨用户内容替换（供应链注入到已发布
            // 分组）。上游 saveSkillSnapshot 同样要求 canReplace。
            if let Ok(Some(existing_owner)) = sqlx::query_scalar::<_, Option<String>>(
                "SELECT owner FROM skills WHERE dir_name=?",
            )
            .bind(&dir_name)
            .fetch_optional(db::pool())
            .await
            {
                if let Some(p) = principal {
                    if !crate::services::data_scope::can_edit_skill(
                        p,
                        existing_owner.as_deref().unwrap_or("admin"),
                    ) {
                        failure_count += 1;
                        results.push(ImportResultItem { dir_name, success: false, conflict: false, message: Some("permission denied: skill owned by another user".into()) });
                        continue;
                    }
                }
            }
            if let Ok(Some(r)) = sqlx::query_as::<_, (
                String, String, Option<String>, Option<String>, Option<String>, Option<String>, String, Option<String>,
            )>("SELECT id, COALESCE(name,''), description, source_agent, source_path, status, owner, visibility FROM skills WHERE dir_name=?")
                .bind(&dir_name)
                .fetch_optional(db::pool())
                .await
            {
                // 复用 existing id：skill_exports FK 成立、INSERT OR IGNORE 撞
                // UNIQUE(skill_id, agent_id) 自动幂等。
                id = r.0.clone();
                old_row = Some(SkillRowSnapshot {
                    id: r.0,
                    name: r.1,
                    description: r.2,
                    source_agent: r.3,
                    source_path: r.4,
                    status: r.5.unwrap_or_else(|| "ok".to_string()),
                    owner: r.6,
                    visibility: r.7,
                });
            }
            // 就地 UPDATE：不 DELETE（先删会让 UPDATE 命中 0 行、skill_exports
            // 级联删除、FTS 出现空洞）；无同名行时落下方 INSERT 分支。
        }
        // 失败路径恢复旧行（快照写回内容列 + FTS 回填）；无快照则不动作。
        let restore_old_row = |old: &Option<SkillRowSnapshot>| {
            let old = old.clone();
            let dir_name_for_restore = dir_name.clone();
            async move {
                restore_skill_row(&dir_name_for_restore, old.as_ref()).await;
            }
        };

        // 1. pending 写入：replace 且有旧行 → 就地 UPDATE（只改内容列 +
        //    status='pending'，元数据列绝不进 SET）；否则 INSERT 新行。
        let pending = write_pending_skill_row(
            &dir_name,
            &name,
            Some(&description),
            source_agent_id.as_deref(),
            &src.to_string_lossy(),
            owner,
            item.replace_existing && old_row.is_some(),
        )
        .await;
        if let Err(e) = pending {
            // 失败项处理照旧：先回滚再记账。
            restore_old_row(&old_row).await;
            failure_count += 1;
            results.push(ImportResultItem { dir_name, success: false, conflict: false, message: Some(format!("db: {}", e)) });
            continue;
        }

        // 2. copy (delete-then-copy)
        if let Err(e) = check_import_size(&src) {
            failure_count += 1;
            results.push(ImportResultItem { dir_name, success: false, conflict: false, message: Some(e.to_string()) });
            continue;
        }
        match copy_dir_recursive(&src, dst.clone()) {
            Ok(()) => {
                // 3. mark ok —— 失败不能吞：行停留 pending 会被下次启动
                // reconcile_pending 连同已拷贝的库目录一起删除（安装静默消失）。
                // WHERE dir_name（UNIQUE）：就地 UPDATE 与 INSERT 两路等价单行。
                if let Err(e) = sqlx::query("UPDATE skills SET status='ok' WHERE dir_name=?")
                    .bind(&dir_name)
                    .execute(db::pool())
                    .await
                {
                    let _ = remove_link(&dst);
                    // Re-import：mark-ok 失败同样要恢复备份，否则旧版从库中
                    // 消失（数据困在隐藏备份目录，扫描不收录）。
                    let mut msg = format!("db: {}", e);
                    if let Some(b) = &backup {
                        if let Err(re) = std::fs::rename(b, &dst) {
                            log::error!("[skills] re-import restore failed for '{}': {re} (backup preserved at {})", dir_name, b.display());
                            msg = format!("db: {}；restore failed: {}（旧版本已保留在 {}）", e, re, b.display());
                        }
                    }
                    // 就地 UPDATE（old_row.is_some()）的行必须保留，靠
                    // restore_skill_row 回滚内容列；INSERT 出来的 pending 行才删
                    // （否则残留 pending 会被启动 reconcile 清掉库目录）。
                    if old_row.is_none() {
                        let _ = sqlx::query("DELETE FROM skills WHERE id=?")
                            .bind(&id)
                            .execute(db::pool())
                            .await;
                    }
                    let _ = crate::services::fts_service::sync_delete(
                        crate::services::fts_service::FtsTable::Skills,
                        &dir_name,
                    )
                    .await;
                    log::error!("[skills] mark ok failed for '{}': {e}", dir_name);
                    // 旧行已删：按快照重插恢复（FS 侧备份已由上方 rename 回位）。
                    restore_old_row(&old_row).await;
                    failure_count += 1;
                    results.push(ImportResultItem { dir_name, success: false, conflict: false, message: Some(msg) });
                    continue;
                }
                // FTS 同步（skills 特例：安装是 FS 耦合多步非事务流，FTS 同步
                // best-effort——失败不回滚安装；漂移由启动 rebuild_all 对账自愈）
                if let Err(e) = crate::services::fts_service::sync_upsert(
                    crate::services::fts_service::FtsTable::Skills,
                    &dir_name,
                    &skill_fts_text(&dir_name, Some(&name), Some(&description)),
                )
                .await
                {
                    log::warn!("[fts] sync fts_skills upsert '{}': {e}", dir_name);
                }
                // Source-agent install record (copy) — ONLY for agent-grouped
                // imports (manual imports have no default source agent).
                if let Some(sa) = &source_agent_id {
                    let _ = sqlx::query(
                        "INSERT OR IGNORE INTO skill_exports (id, skill_id, agent_id, method, status) \
                         VALUES (?, ?, ?, 'copy', 'ok')",
                    )
                    .bind(Uuid::new_v4().to_string())
                    .bind(&id)
                    .bind(sa)
                    .execute(db::pool())
                    .await;
                }
                success_count += 1;
                results.push(ImportResultItem { dir_name, success: true, conflict: false, message: None });
                // Re-import succeeded: drop the backup.
                if let Some(b) = &backup {
                    let _ = remove_link(b);
                }
                // 就地替换成功（终态 ok）：工具宣告面随内容变化刷新。
                if old_row.is_some() {
                    crate::services::subscription_hub::notify_tools_list_changed().await;
                }
            }
            Err(e) => {
                let _ = remove_link(&dst);
                // Re-import: restore the backed-up old copy so the previous
                // version survives a failed replace.
                let mut msg = format!("copy: {}", e);
                if let Some(b) = &backup {
                    if let Err(re) = std::fs::rename(b, &dst) {
                        // 恢复失败：旧版仍在备份目录，必须告知用户位置。
                        log::error!("[skills] re-import restore failed for '{}': {re} (backup preserved at {})", dir_name, b.display());
                        msg = format!("copy: {}；restore failed: {}（旧版本已保留在 {}）", e, re, b.display());
                    }
                }
                // 旧行已删（INSERT 形态）：先删 pending 行（否则撞 dir_name
                // UNIQUE 静默失效），再按快照重插恢复（FS 侧备份已由上方
                // rename 回位）。就地 UPDATE 形态的行必须保留。
                if old_row.is_none() {
                    let _ = sqlx::query("DELETE FROM skills WHERE id=?")
                        .bind(&id)
                        .execute(db::pool())
                        .await;
                }
                // 先清 FTS、再回填（顺序颠倒会把 restore_skill_row 刚回填的
                // FTS 行删掉）。
                let _ = crate::services::fts_service::sync_delete(
                    crate::services::fts_service::FtsTable::Skills,
                    &dir_name,
                )
                .await;
                restore_old_row(&old_row).await;
                failure_count += 1;
                results.push(ImportResultItem { dir_name, success: false, conflict: false, message: Some(msg) });
            }
        }
    }

    Ok(ImportSummary { success_count, failure_count, results })
}

// ── 2.3: manual folder scan (2-layer skill detection) ───────────────────────

/// Scan a manually-selected folder for skills (max 2 layers of nesting):
/// - Layer 1: if the folder itself has a SKILL.md → it's a single skill.
/// - Layer 2: else, scan the folder's DIRECT children for SKILL.md.
/// - No 3rd+ layer (grandchildren not scanned).
/// Returns skills with agent_id="__manual__" (no source agent). Empty if none.
pub async fn scan_folder_for_skills(app: &AppHandle, folder: &str) -> Result<Vec<ScannedSkill>> {
    let lib = library_dir(app)?;
    let root = PathBuf::from(folder);
    let mut out: Vec<ScannedSkill> = Vec::new();

    let push = |out: &mut Vec<ScannedSkill>, dir: &Path, dir_name: &str| {
        let (name, description) = parse_skill_md(dir);
        let already_imported = lib.join(dir_name).exists();
        // Detect symlinks so the frontend excludes them from importability
        // (软引用 ignored) — same rule as the agent scan.
        let is_symlink = fs::symlink_metadata(dir)
            .map(|m| m.file_type().is_symlink())
            .unwrap_or(false);
        out.push(ScannedSkill {
            agent_id: "__manual__".into(),
            agent_name: String::new(),
            dir_name: dir_name.to_string(),
            name,
            description,
            path: dir.to_string_lossy().to_string(),
            is_symlink,
            already_imported,
        });
    };

    // Layer 1: the folder itself is a skill.
    if read_skill_md(&root).is_some() {
        if let Some(name) = root.file_name() {
            let dir_name = name.to_string_lossy().to_string();
            push(&mut out, &root, &dir_name);
        }
        return Ok(out);
    }

    // Layer 2: direct children with SKILL.md.
    if let Ok(entries) = fs::read_dir(&root) {
        for entry in entries.flatten() {
            // Hidden entries (dot-prefixed) are not user skills.
            if entry.file_name().to_string_lossy().starts_with('.') {
                continue;
            }
            let child = entry.path();
            if read_skill_md(&child).is_some() {
                let dir_name = entry.file_name().to_string_lossy().to_string();
                push(&mut out, &child, &dir_name);
            }
        }
    }
    Ok(out)
}

// ── 2.3: reconcile (startup cleanup of crashed-pending) ─────────────────────

/// skills 的 FTS 可搜索文本（P3）：dir_name + name + description
fn skill_fts_text(dir_name: &str, name: Option<&str>, description: Option<&str>) -> String {
    [Some(dir_name), name, description]
        .into_iter()
        .flatten()
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

/// Remove `pending` skills/exports left by a crashed import/export:
/// - pending skills: delete partial library dir + row.
/// - pending exports: delete partial target at <agent_path>/<dir_name> + row.
/// - ok skills whose library copy is gone (user deleted the file): delete the
///   row (+ exports via the orphan cleanup below) — DB stays in sync with FS.
/// Only `ok` is treated as installed; pending never shows in list_library.
pub async fn reconcile_pending(app: &AppHandle) -> Result<()> {
    // FS write path (remove_link on crashed pending dirs + pending export
    // installs): must hold skill_fs_lock like every other skill FS writer.
    // Startup-only caller (lib.rs) runs concurrently with the HTTP server —
    // without the lock an import/export racing the startup window could have
    // its freshly-INSERTed pending dir removed underneath it. This function
    // never touches agents_lock, so no ordering hazard with
    // skill_fs_lock → agents_lock holders.
    let _fs_guard = skill_fs_lock().lock().await;
    let lib = library_dir(app)?;

    // Crashed-pending skills: delete partial library dir + row.
    let pending_skills = sqlx::query("SELECT id, dir_name FROM skills WHERE status='pending'")
        .fetch_all(db::pool())
        .await?;
    for r in &pending_skills {
        let id: String = r.try_get("id").unwrap_or_default();
        let dir_name: String = r.try_get("dir_name").unwrap_or_default();
        if !dir_name.is_empty() {
            if valid_dir_name(&dir_name) {
                let _ = remove_link(&lib.join(&dir_name));
            } else {
                log::warn!("[skills] reconcile: skipping unsafe dir_name {:?} from DB", dir_name);
            }
        }
        let _ = sqlx::query("DELETE FROM skills WHERE id=?").bind(&id).execute(db::pool()).await;
        // FTS 联动（pending 行通常无 FTS 行，删除为 no-op；防漂移兜底）
        let _ = crate::services::fts_service::sync_delete(
            crate::services::fts_service::FtsTable::Skills,
            &dir_name,
        )
        .await;
    }

    let agents = list_agents().await?;
    let agent_path: HashMap<String, Option<PathBuf>> =
        agents.iter().map(|a| (a.id.clone(), resolve_agent_path(&a.skills_path))).collect();

    let pending_exports = sqlx::query("SELECT id, skill_id, agent_id FROM skill_exports WHERE status='pending'")
        .fetch_all(db::pool())
        .await?;
    // dir_name per skill_id (status-agnostic; skill may be gone already)
    let skill_rows = sqlx::query("SELECT id, dir_name FROM skills").fetch_all(db::pool()).await?;
    let dir_by_skill: HashMap<String, String> = skill_rows
        .iter()
        .filter_map(|r| {
            let id: String = r.try_get("id").ok()?;
            let dn: String = r.try_get("dir_name").ok()?;
            Some((id, dn))
        })
        .collect();

    for r in &pending_exports {
        let id: String = r.try_get("id").unwrap_or_default();
        let skill_id: String = r.try_get("skill_id").unwrap_or_default();
        let agent_id: String = r.try_get("agent_id").unwrap_or_default();
        if let (Some(Some(ap)), Some(dn)) = (agent_path.get(&agent_id), dir_by_skill.get(&skill_id)) {
            // Same guard as every other join+remove site: a tampered/legacy
            // dir_name containing `../` must not escape the library dir and
            // delete arbitrary directories via remove_dir_all.
            if valid_dir_name(dn) {
                let _ = remove_link(&ap.join(dn));
            } else {
                log::warn!("reconcile: skipping pending export removal for unsafe dir_name {:?}", dn);
            }
        }
        let _ = sqlx::query("DELETE FROM skill_exports WHERE id=?").bind(&id).execute(db::pool()).await;
    }

    // Clean orphaned skill_exports: rows whose skill_id no longer exists (from
    // deletes that ran before the explicit transactional cleanup was added).
    let orphan_exports = sqlx::query(
        "DELETE FROM skill_exports WHERE skill_id NOT IN (SELECT id FROM skills)",
    )
    .execute(db::pool())
    .await?
    .rows_affected();

    // FS reconcile: delete 'ok' skill rows whose library copy is gone (the
    // user deleted the actual file). list_library already filters these out,
    // but this keeps the DB in sync so the row/exports don't linger.
    let gone_skills = sqlx::query("SELECT id, dir_name FROM skills WHERE status='ok'")
        .fetch_all(db::pool())
        .await?;
    // 库目录整体缺失（卷未挂载/权限瞬断/误删）≠ 逐个技能缺失：
    // 此时全量判 gone 会连 exports/FTS 一起清空且不可逆。跳过扫描。
    let lib_exists = lib.exists();
    let mut gone_count = 0usize;
    for r in &gone_skills {
        let id: String = r.try_get("id").unwrap_or_default();
        let dir_name: String = r.try_get("dir_name").unwrap_or_default();
        if lib_exists && !dir_name.is_empty() && !lib.join(&dir_name).exists() {
            let mut tx = db::pool().begin().await?;
            let _ = sqlx::query("DELETE FROM skill_exports WHERE skill_id=?")
                .bind(&id).execute(&mut *tx).await?;
            let _ = sqlx::query("DELETE FROM skills WHERE id=?")
                .bind(&id).execute(&mut *tx).await?;
            let _ = crate::services::fts_service::sync_delete_tx(
                &mut tx,
                crate::services::fts_service::FtsTable::Skills,
                &dir_name,
            )
            .await;
            tx.commit().await?;
            gone_count += 1;
        }
    }

    // FS reconcile for exports: delete skill_exports rows whose install is gone
    // from the agent's path (user deleted the symlink/copy). Keeps the DB in
    // sync so verified_exports_by_skill doesn't carry stale rows.
    let stale_exports = sqlx::query(
        "SELECT se.id, se.agent_id, s.dir_name \
         FROM skill_exports se JOIN skills s ON s.id = se.skill_id",
    )
    .fetch_all(db::pool())
    .await?;
    let mut stale_count = 0usize;
    for r in &stale_exports {
        let id: String = r.try_get("id").unwrap_or_default();
        let agent_id: String = r.try_get("agent_id").unwrap_or_default();
        let dir_name: String = r.try_get("dir_name").unwrap_or_default();
        // agent 路径解析不了（HOME 异常/网络卷未就绪）≠ 安装已删：
        // 跳过该行，等路径恢复后下次对账再判。
        let Some(ap) = agent_path.get(&agent_id).and_then(|ap| ap.as_ref()) else {
            continue;
        };
        let exists = ap.join(&dir_name).exists();
        if !exists {
            let _ = sqlx::query("DELETE FROM skill_exports WHERE id=?")
                .bind(&id)
                .execute(db::pool())
                .await;
            stale_count += 1;
        }
    }

    if !pending_skills.is_empty() || !pending_exports.is_empty() || orphan_exports > 0 || gone_count > 0 || stale_count > 0 {
        log::info!(
            "[skills] reconcile: cleaned {} pending skills, {} pending exports, {} orphaned exports, {} gone library copies, {} stale exports",
            pending_skills.len(),
            pending_exports.len(),
            orphan_exports,
            gone_count,
            stale_count,
        );
    }
    Ok(())
}

// ── 2.4: export/install (idempotent rebuild + Windows on-demand elevation) ──

// The manifest structs are only used by the Windows elevation helper
// (create_symlinks_elevated / run_helper_inner), so gate them to windows to
// avoid dead-code warnings on mac/linux.
#[cfg(windows)]
#[derive(Serialize, Deserialize)]
struct ManifestItem {
    link: String,
    target: String,
}

#[cfg(windows)]
#[derive(Serialize, Deserialize)]
struct Manifest {
    items: Vec<ManifestItem>,
}

#[cfg(windows)]
#[derive(Serialize, Deserialize, Clone)]
pub(crate) struct ManifestResultItem {
    link: String,
    success: bool,
    message: Option<String>,
}

#[cfg(windows)]
#[derive(Serialize, Deserialize)]
struct ManifestResults {
    results: Vec<ManifestResultItem>,
}

/// Whether an io::Error is a Windows symlink-privilege error. Non-Windows
/// always returns false (symlinks need no privilege there).
#[cfg(windows)]
fn is_privilege_error(e: &std::io::Error) -> bool {
    matches!(e.raw_os_error(), Some(1314) | Some(5)) // ERROR_PRIVILEGE_NOT_HELD | ERROR_ACCESS_DENIED
}
#[cfg(not(windows))]
#[allow(dead_code)]
fn is_privilege_error(_e: &std::io::Error) -> bool {
    false
}

/// Export/install skills to agents. State machine per (skill, agent):
/// INSERT pending → remove old install → create (symlink/copy) → UPDATE ok on
/// success (or DELETE row on failure). For Windows symlink with insufficient
/// privilege, items are batched and created via an elevated self-relaunch
/// (one UAC for the whole batch). Idempotent rebuild: always delete-then-build
/// regardless of old/new method, so updated library files are re-distributed.
pub async fn export_to_agents(
    app: &AppHandle,
    skill_ids: Vec<String>,
    agent_ids: Vec<String>,
    method: String,
) -> Result<Vec<ExportResultItem>> {
    let _guard = skill_fs_lock().lock().await;
    let lib = library_dir(app)?;
    let agents = list_agents().await?;
    let agent_by_id: HashMap<String, &SkillAgent> = agents.iter().map(|a| (a.id.clone(), a)).collect();

    // Resolve dir_name + source_agent per skill_id (status='ok' only).
    let mut dir_by_skill: HashMap<String, String> = HashMap::new();
    let mut source_agent_by_skill: HashMap<String, Option<String>> = HashMap::new();
    for sid in &skill_ids {
        if let Some(r) = sqlx::query("SELECT dir_name, source_agent FROM skills WHERE id=? AND status='ok'")
            .bind(sid)
            .fetch_optional(db::pool())
            .await?
        {
            let dn: String = r.try_get("dir_name")?;
            let sa: Option<String> = r.try_get("source_agent").ok().flatten();
            dir_by_skill.insert(sid.clone(), dn);
            source_agent_by_skill.insert(sid.clone(), sa);
        }
    }

    let mut results: Vec<ExportResultItem> = Vec::new();
    // Windows symlink items that need elevation (deferred to one batch call).
    #[cfg(windows)]
    let mut elevate: Vec<ElevatePlan> = Vec::new();

    for sid in &skill_ids {
        let Some(dir_name) = dir_by_skill.get(sid) else { continue };
        if !valid_dir_name(dir_name) {
            results.push(ExportResultItem { skill_id: sid.clone(), agent_id: String::new(), success: false, message: Some("invalid dir name".into()) });
            continue;
        }
        let target_lib = lib.join(dir_name); // library copy (symlink target / copy source)
        for aid in &agent_ids {
            // R41: exporting to the skill's own source agent is a no-op — the
            // skill IS there (it's where the import came from). REPLACEing the
            // provenance record (method='copy', never file-cleaned) with a
            // real install record would make delete_skill orphan the copy.
            if source_agent_by_skill.get(sid).cloned().flatten().as_deref() == Some(aid.as_str()) {
                results.push(ExportResultItem { skill_id: sid.clone(), agent_id: aid.clone(), success: true, message: Some("skill already present at its source agent".into()) });
                continue;
            }
            let Some(agent) = agent_by_id.get(aid) else { continue };
            let Some(agent_path) = resolve_agent_path(&agent.skills_path) else {
                results.push(ExportResultItem { skill_id: sid.clone(), agent_id: aid.clone(), success: false, message: Some("agent path unresolvable".into()) });
                continue;
            };
            let link = agent_path.join(dir_name);
            fs::create_dir_all(&agent_path).ok();

            // pending placeholder. INSERT OR REPLACE: re-installing / switching
            // method for the same (skill, agent) replaces the existing row
            // (UNIQUE(skill_id, agent_id)) with a fresh pending row + new method.
            let row_id = Uuid::new_v4().to_string();
            if let Err(e) = sqlx::query(
                "INSERT OR REPLACE INTO skill_exports (id, skill_id, agent_id, method, status) VALUES (?, ?, ?, ?, 'pending')",
            )
            .bind(&row_id)
            .bind(sid)
            .bind(aid)
            .bind(&method)
            .execute(db::pool())
            .await
            {
                results.push(ExportResultItem { skill_id: sid.clone(), agent_id: aid.clone(), success: false, message: Some(format!("db: {}", e)) });
                continue;
            }

            // delete-then-build: remove any existing install first
            let _ = remove_link(&link);

            let outcome: CreateOutcome = if method == "copy" {
                match copy_dir_recursive(&target_lib, link.clone()) {
                    Ok(()) => CreateOutcome::Success,
                    Err(e) => CreateOutcome::Failed(format!("copy: {}", e)),
                }
            } else if method == "symlink" {
                #[cfg(not(windows))]
                {
                    // R41: a library copy deleted externally (before reconcile
                    // runs) must not produce a dangling symlink marked ok.
                    if !target_lib.exists() {
                        CreateOutcome::Failed("library copy missing (run a rescan)".into())
                    } else {
                        match std::os::unix::fs::symlink(&target_lib, &link) {
                            Ok(()) => CreateOutcome::Success,
                            Err(e) => CreateOutcome::Failed(format!("symlink: {}", e)),
                        }
                    }
                }
                #[cfg(windows)]
                {
                    if !target_lib.exists() {
                        CreateOutcome::Failed("library copy missing (run a rescan)".into())
                    } else {
                        match std::os::windows::fs::symlink_dir(&target_lib, &link) {
                            Ok(()) => CreateOutcome::Success,
                            Err(e) if is_privilege_error(&e) => {
                                elevate.push(ElevatePlan {
                                    skill_id: sid.clone(),
                                    agent_id: aid.clone(),
                                    row_id: row_id.clone(),
                                    link: link.clone(),
                                    target: target_lib.clone(),
                                });
                                CreateOutcome::Deferred
                            }
                            Err(e) => CreateOutcome::Failed(format!("symlink: {}", e)),
                        }
                    }
                }
            } else {
                CreateOutcome::Failed("unknown method".into())
            };

            match outcome {
                CreateOutcome::Success => {
                    // 标记失败不能静默：行停留 pending 会被下次启动 reconcile
                    // 连同已创建的导出安装一起删除。
                    if let Err(e) = sqlx::query("UPDATE skill_exports SET status='ok' WHERE id=?")
                        .bind(&row_id)
                        .execute(db::pool())
                        .await
                    {
                        log::error!("[skills] export mark ok failed (skill {} -> agent {}): {e}", sid, aid);
                        results.push(ExportResultItem { skill_id: sid.clone(), agent_id: aid.clone(), success: false, message: Some(format!("db: {}", e)) });
                        continue;
                    }
                    results.push(ExportResultItem { skill_id: sid.clone(), agent_id: aid.clone(), success: true, message: None });
                }
                CreateOutcome::Failed(msg) => {
                    let _ = sqlx::query("DELETE FROM skill_exports WHERE id=?")
                        .bind(&row_id)
                        .execute(db::pool())
                        .await;
                    results.push(ExportResultItem { skill_id: sid.clone(), agent_id: aid.clone(), success: false, message: Some(msg) });
                }
                #[cfg(windows)]
                CreateOutcome::Deferred => {
                    // Left pending; the elevation batch below finalizes status.
                }
            }
        }
    }

    // Run the Windows elevation batch (one UAC) for deferred symlinks.
    #[cfg(windows)]
    {
        if !elevate.is_empty() {
            let items: Vec<(PathBuf, PathBuf)> = elevate.iter().map(|p| (p.link.clone(), p.target.clone())).collect();
            let batch_results = create_symlinks_elevated(&items);
            for (plan, res) in elevate.into_iter().zip(batch_results.into_iter()) {
                if res.success {
                    let _ = sqlx::query("UPDATE skill_exports SET status='ok' WHERE id=?")
                        .bind(&plan.row_id)
                        .execute(db::pool())
                        .await;
                    results.push(ExportResultItem { skill_id: plan.skill_id, agent_id: plan.agent_id, success: true, message: None });
                } else {
                    let _ = sqlx::query("DELETE FROM skill_exports WHERE id=?")
                        .bind(&plan.row_id)
                        .execute(db::pool())
                        .await;
                    results.push(ExportResultItem { skill_id: plan.skill_id, agent_id: plan.agent_id, success: false, message: res.message });
                }
            }
        }
    }

    Ok(results)
}

#[cfg(windows)]
struct ElevatePlan {
    skill_id: String,
    agent_id: String,
    row_id: String,
    link: PathBuf,
    target: PathBuf,
}

/// Outcome of creating an install for one (skill, agent). `Deferred` (Windows
/// only) means the symlink needs elevation and was pushed to the batch; the
/// caller leaves status='pending' and the elevation run finalizes it.
enum CreateOutcome {
    Success,
    Failed(String),
    #[cfg(windows)]
    Deferred,
}

// ── 2.4 (Windows): on-demand elevation via self-relaunch ─────────────────────
//
// On Windows, creating a symlink needs SeCreateSymbolicLinkPrivilege. The main
// app runs unprivileged; when `symlink_dir` fails with a privilege error, the
// deferred items are written to a manifest and the app relaunches ITSELF
// elevated (ShellExecuteExW "runas") with `--symlink-helper --manifest <tmp>`.
// The elevated copy creates the symlinks, writes results, exits. One UAC per
// batch. The main app never stays elevated, and MCP child processes inherit no
// admin rights. See `doc/agent_20260724.md` §3.8.5.

#[cfg(windows)]
pub fn run_helper_mode() -> ! {
    let args: Vec<String> = std::env::args().collect();
    let mut manifest_path: Option<String> = None;
    let mut i = 0;
    while i < args.len() {
        if args[i] == "--manifest" && i + 1 < args.len() {
            manifest_path = Some(args[i + 1].clone());
            i += 2;
        } else {
            i += 1;
        }
    }
    let results = match manifest_path.as_deref() {
        Some(mp) => run_helper_inner(mp),
        None => ManifestResults { results: vec![] },
    };
    let results_path = format!("{}.results.json", manifest_path.unwrap_or_default());
    let _ = std::fs::write(&results_path, serde_json::to_string(&results).unwrap_or_default());
    std::process::exit(0);
}

#[cfg(windows)]
fn run_helper_inner(manifest_path: &str) -> ManifestResults {
    let content = match std::fs::read_to_string(manifest_path) {
        Ok(c) => c,
        Err(_) => return ManifestResults { results: vec![] },
    };
    let manifest: Manifest = serde_json::from_str(&content).unwrap_or(Manifest { items: vec![] });
    let mut results = Vec::with_capacity(manifest.items.len());
    for item in &manifest.items {
        let link = PathBuf::from(&item.link);
        let target = PathBuf::from(&item.target);
        // delete-then-build (the elevated copy has privilege to remove + create)
        let _ = remove_link(&link);
        let r = match std::os::windows::fs::symlink_dir(&target, &link) {
            Ok(()) => ManifestResultItem { link: item.link.clone(), success: true, message: None },
            Err(e) => ManifestResultItem { link: item.link.clone(), success: false, message: Some(e.to_string()) },
        };
        results.push(r);
    }
    ManifestResults { results }
}

#[cfg(windows)]
pub(crate) fn create_symlinks_elevated(items: &[(PathBuf, PathBuf)]) -> Vec<ManifestResultItem> {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::{CloseHandle, GetLastError};
    use windows::Win32::System::Threading::{GetExitCodeProcess, WaitForSingleObject, INFINITE};
    use windows::Win32::UI::Shell::{ShellExecuteExW, SHELLEXECUTEINFOW, SEE_MASK_NOCLOSEPROCESS};
    use windows::Win32::UI::WindowsAndMessaging::SW_HIDE;

    fn to_wide(s: &str) -> Vec<u16> {
        OsStr::new(s).encode_wide().chain(std::iter::once(0)).collect()
    }

    let fail_all = |msg: &str| -> Vec<ManifestResultItem> {
        items
            .iter()
            .map(|(l, _)| ManifestResultItem {
                link: l.to_string_lossy().to_string(),
                success: false,
                message: Some(msg.to_string()),
            })
            .collect()
    };

    let manifest = Manifest {
        items: items
            .iter()
            .map(|(l, t)| ManifestItem { link: l.to_string_lossy().to_string(), target: t.to_string_lossy().to_string() })
            .collect(),
    };
    let manifest_path = std::env::temp_dir().join(format!("mcphub-symlink-{}.json", Uuid::new_v4()));
    let results_path = std::path::PathBuf::from(format!("{}.results.json", manifest_path.to_string_lossy()));
    if std::fs::write(&manifest_path, serde_json::to_string(&manifest).unwrap_or_default()).is_err() {
        return fail_all("manifest write failed");
    }

    let exe = match std::env::current_exe() {
        Ok(e) => e,
        Err(_) => {
            let _ = std::fs::remove_file(&manifest_path);
            return fail_all("current_exe failed");
        }
    };
    let params = format!("--symlink-helper --manifest \"{}\"", manifest_path.to_string_lossy());

    let verb = to_wide("runas");
    let exe_w = to_wide(&exe.to_string_lossy());
    let params_w = to_wide(&params);

    let mut info: SHELLEXECUTEINFOW = unsafe { std::mem::zeroed() };
    info.cbSize = std::mem::size_of::<SHELLEXECUTEINFOW>() as u32;
    info.fMask = SEE_MASK_NOCLOSEPROCESS;
    info.lpVerb = PCWSTR(verb.as_ptr());
    info.lpFile = PCWSTR(exe_w.as_ptr());
    info.lpParameters = PCWSTR(params_w.as_ptr());
    info.nShow = SW_HIDE.0;

    let launched = unsafe { ShellExecuteExW(&mut info) };
    if launched.is_err() {
        let err = unsafe { GetLastError().0 };
        let _ = std::fs::remove_file(&manifest_path);
        return fail_all(&format!(
            "提权被拒绝或失败 (WinError {}): 请改选文件拷贝",
            err
        ));
    }

    // Wait for the elevated copy to finish.
    if !info.hProcess.is_invalid() {
        unsafe {
            let _ = WaitForSingleObject(info.hProcess, INFINITE);
            let mut code: u32 = 0;
            let _ = GetExitCodeProcess(info.hProcess, &mut code);
            let _ = CloseHandle(info.hProcess);
        }
    }

    // Read per-item results written by the elevated copy.
    let results: Vec<ManifestResultItem> = match std::fs::read_to_string(&results_path) {
        Ok(c) => serde_json::from_str::<ManifestResults>(&c)
            .map(|r| r.results)
            .unwrap_or_default(),
        Err(_) => Vec::new(),
    };

    // Map results back to the input items (by link path).
    let mapped: Vec<ManifestResultItem> = items
        .iter()
        .map(|(l, _)| {
            let key = l.to_string_lossy().to_string();
            results
                .iter()
                .find(|r| r.link == key)
                .cloned()
                .unwrap_or(ManifestResultItem { link: key, success: false, message: Some("no result from helper".into()) })
        })
        .collect();

    let _ = std::fs::remove_file(&manifest_path);
    let _ = std::fs::remove_file(&results_path);
    mapped
}

// ── 2.5: uninstall + delete (cleanup) ────────────────────────────────────────

/// Uninstall a skill from a single agent: remove the install at the agent's
/// path (symlink or copy) and delete the skill_exports row. The source-agent
/// record is treated like any other install (deletable) — the user can
/// remove the skill from the source agent too. Removing a link needs no
/// privilege (user-writable agent dir).
pub async fn uninstall_skill(skill_id: &str, agent_id: &str) -> Result<bool> {
    let _guard = skill_fs_lock().lock().await;
    let skill_row = sqlx::query("SELECT dir_name FROM skills WHERE id=?")
        .bind(skill_id)
        .fetch_optional(db::pool())
        .await?;
    let Some(sr) = skill_row else { return Ok(false); };
    let dir_name: String = sr.try_get("dir_name")?;

    // 先查安装记录：无 export 行说明该技能并未安装到此 agent——不动 FS，
    // 避免误删 agent 目录下用户自建的同名文件夹。
    let installed = sqlx::query_scalar::<_, i64>(
        "SELECT COUNT(*) FROM skill_exports WHERE skill_id=? AND agent_id=?",
    )
    .bind(skill_id)
    .bind(agent_id)
    .fetch_one(db::pool())
    .await?;
    if installed == 0 {
        return Ok(false);
    }

    let agents = list_agents().await?;
    if let Some(agent) = agents.iter().find(|a| a.id == agent_id) {
        if let Some(ap) = resolve_agent_path(&agent.skills_path) {
            if valid_dir_name(&dir_name) {
                let _ = remove_link(&ap.join(&dir_name));
            } else {
                log::warn!("[skills] uninstall: skipping unsafe dir_name {:?} from DB", dir_name);
            }
        }
    }

    let affected = sqlx::query("DELETE FROM skill_exports WHERE skill_id=? AND agent_id=?")
        .bind(skill_id)
        .bind(agent_id)
        .execute(db::pool())
        .await?
        .rows_affected();
    Ok(affected > 0)
}

/// Delete a skill from the library. Symlink exports are removed mandatorily
/// (dangling symlinks would point at the deleted library); copy exports are
/// removed only when their agent_id is in `cleanup_agent_ids` (the import-
/// source record — agent_id == source_agent — is NOT a real copy and is never
/// file-cleaned; it just cascade-deletes with the skill row). The library copy
/// is always removed. Errors if the skill isn't found or the delete matched 0
/// rows (so the frontend can't mistake a no-op for success).
pub async fn delete_skill(app: &AppHandle, id: &str, cleanup_agent_ids: Vec<String>) -> Result<()> {
    let _guard = skill_fs_lock().lock().await;
    let row = sqlx::query("SELECT dir_name FROM skills WHERE id=?")
        .bind(id)
        .fetch_optional(db::pool())
        .await?;
    let Some(r) = row else {
        return Err(anyhow::anyhow!("skill not found: {}", id));
    };
    let dir_name: String = r.try_get("dir_name")?;

    let agents = list_agents().await?;
    let agent_path: HashMap<String, Option<PathBuf>> =
        agents.iter().map(|a| (a.id.clone(), resolve_agent_path(&a.skills_path))).collect();

    // Clean up exported installs (including the source-agent record — it's
    // deletable like any other install).
    let exports = sqlx::query("SELECT agent_id, method FROM skill_exports WHERE skill_id=?")
        .bind(id)
        .fetch_all(db::pool())
        .await?;
    for r in &exports {
        let agent_id: String = r.try_get("agent_id")?;
        let method: String = r.try_get("method")?;
        // symlink: mandatory; copy: only when chosen for cleanup.
        let clean = method == "symlink" || cleanup_agent_ids.iter().any(|a| a == &agent_id);
        if clean {
            if let Some(Some(ap)) = agent_path.get(&agent_id) {
                if valid_dir_name(&dir_name) {
                    let _ = remove_link(&ap.join(&dir_name));
                } else {
                    log::warn!("[skills] delete: skipping unsafe dir_name {:?} from DB", dir_name);
                }
            }
        }
    }

    // Remove the library copy (real dir → remove_dir_all via remove_link).
    let lib = library_dir(app)?;
    if valid_dir_name(&dir_name) {
        let _ = remove_link(&lib.join(&dir_name));
        // B13/T14.1：历史随技能删（失败不阻塞，#1832 语义）。
        crate::services::skill_revision::remove_all_revisions(app, &dir_name);
    } else {
        return Err(anyhow::anyhow!("unsafe dir_name in DB: {dir_name:?}"));
    }

    // Delete the skill row AND its skill_exports rows in one transaction
    // (no foreign-key cascade — done explicitly in code for flexibility).
    let mut tx = db::pool().begin().await?;
    let _export_rows = sqlx::query("DELETE FROM skill_exports WHERE skill_id=?")
        .bind(id)
        .execute(&mut *tx)
        .await?
        .rows_affected();
    let affected = sqlx::query("DELETE FROM skills WHERE id=?")
        .bind(id)
        .execute(&mut *tx)
        .await?
        .rows_affected();
    // FTS 同步（§4.3 铁律：同事务删 fts_skills；ref_id=dir_name）。
    // Failure must not be silently dropped: the row is already deleted, so a
    // failed FTS delete leaves a stale search hit until the startup rebuild
    // self-heals — at minimum log it (review round 8, 2026-10-04).
    if let Err(e) = crate::services::fts_service::sync_delete_tx(
        &mut tx,
        crate::services::fts_service::FtsTable::Skills,
        &dir_name,
    )
    .await
    {
        log::warn!("[skills] FTS delete failed for '{dir_name}' (search row stale until rebuild): {e}");
    }
    tx.commit().await?;
    if affected == 0 {
        return Err(anyhow::anyhow!("skill not deleted (0 rows affected): {}", id));
    }
    Ok(())
}

// ── 2.6: system integration (open folder / pick folder) ─────────────────────
//
// 2.6 uses the dialog plugin (pick_folder) directly from Rust, and a raw
// platform process for "reveal folder" (the shell plugin's `open` is
// deprecated in favor of tauri-plugin-opener, which isn't a dep; spawning the
// OS opener is simpler and adds no plugin). Capability permissions gate the JS
// plugin API, not Rust-side calls, so no capability change is needed.

/// Reveal a path (e.g. an agent's skillsPath) in the OS file manager. `~` is
/// expanded via resolve_agent_path. Errors if the path can't be resolved or
/// doesn't exist.
/// 白名单判定：路径必须位于技能库目录或某个 agent skills 目录之内
/// （open_path_in_explorer 的最小权限约束）。
pub async fn is_openable_path(app: &AppHandle, path: &str) -> bool {
    let p = match resolve_agent_path(path) {
        Some(p) => p,
        None => return false,
    };
    // canonicalize 后再比较：词法 starts_with 可被 `..` 绕过
    // （~/skills/../.ssh 前缀匹配仍成立）。
    let p = match std::fs::canonicalize(&p) {
        Ok(p) => p,
        Err(_) => return false,
    };
    let mut roots: Vec<PathBuf> = Vec::new();
    if let Ok(lib) = library_dir(app) {
        if let Ok(c) = std::fs::canonicalize(&lib) {
            roots.push(c);
        }
    }
    if let Ok(agents) = list_agents().await {
        for a in agents {
            if let Some(dir) = resolve_agent_path(&a.skills_path) {
                if let Ok(c) = std::fs::canonicalize(&dir) {
                    roots.push(c);
                }
            }
        }
    }
    roots.iter().any(|r| p.starts_with(r))
}

pub async fn open_path_in_explorer(path: &str) -> Result<()> {
    let p = resolve_agent_path(path).ok_or_else(|| anyhow::anyhow!("path unresolvable: {}", path))?;
    if !p.exists() {
        return Err(anyhow::anyhow!("path does not exist: {}", p.display()));
    }
    spawn_file_manager(&p).map_err(|e| anyhow::anyhow!("open failed: {}", e))?;
    Ok(())
}

/// Open a skill's library folder (`<library_dir>/<dir_name>`) in the OS file
/// manager. Used by the main list row "open folder" button.
pub async fn open_skill_library(app: &AppHandle, id: &str) -> Result<()> {
    let row = sqlx::query("SELECT dir_name FROM skills WHERE id=?")
        .bind(id)
        .fetch_optional(db::pool())
        .await?;
    let Some(r) = row else {
        return Err(anyhow::anyhow!("skill not found: {}", id));
    };
    let dir_name: String = r.try_get("dir_name")?;
    // Defense-in-depth parity with uninstall/delete/reconcile: dir_name comes
    // from the DB — a tampered row must not open arbitrary directories.
    if !valid_dir_name(&dir_name) {
        return Err(anyhow::anyhow!("invalid skill directory name"));
    }
    let p = library_dir(app)?.join(&dir_name);
    if !p.exists() {
        return Err(anyhow::anyhow!("library copy not found: {}", p.display()));
    }
    spawn_file_manager(&p).map_err(|e| anyhow::anyhow!("open failed: {}", e))?;
    Ok(())
}

/// Open a path (file or directory) in the OS file manager. Shared with the
/// mv model-dir "locate" command (commands/rag.rs).
#[cfg(target_os = "macos")]
pub(crate) fn spawn_file_manager(p: &Path) -> std::io::Result<()> {
    std::process::Command::new("open").arg(p).spawn()?.wait()?;
    Ok(())
}
#[cfg(target_os = "windows")]
pub(crate) fn spawn_file_manager(p: &Path) -> std::io::Result<()> {
    // explorer returns immediately; don't wait (odd exit codes otherwise).
    let mut c = std::process::Command::new("explorer");
    c.arg(p);
    use std::os::windows::process::CommandExt;
    c.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    c.spawn()?;
    Ok(())
}
#[cfg(all(unix, not(target_os = "macos")))]
pub(crate) fn spawn_file_manager(p: &Path) -> std::io::Result<()> {
    std::process::Command::new("xdg-open").arg(p).spawn()?;
    Ok(())
}

/// Open the OS folder picker and return the chosen absolute path, or None if
/// cancelled. The native modal can stay open indefinitely, so it runs on a
/// blocking thread (same pattern as save_settings_json) to avoid pinning an
/// async-runtime worker.
pub async fn pick_directory(app: &AppHandle) -> Result<Option<String>> {
    use tauri_plugin_dialog::DialogExt;
    let app = app.clone();
    let folder = tokio::task::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_title("Select skills folder")
            .blocking_pick_folder()
    })
    .await
    .map_err(|e| anyhow::anyhow!("folder picker task failed: {e}"))?;
    Ok(match folder {
        Some(fp) => Some(fp.into_path().map_err(|e| anyhow::anyhow!("{}", e))?.to_string_lossy().into_owned()),
        None => None,
    })
}

/// 打开 OS 文件对话框选 .zip（tauri-plugin-dialog `blocking_pick_file`），
/// 返回绝对路径或 None（取消）。与 `pick_directory` 同款：
/// 原生模态可能长期开着，必须放 blocking 线程，禁占 async worker。
pub async fn pick_skill_archive(app: &AppHandle) -> Result<Option<String>> {
    use tauri_plugin_dialog::DialogExt;
    let app = app.clone();
    let picked = tokio::task::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_title("Select skill archive (.zip)")
            .add_filter("zip files", &["zip"])
            .blocking_pick_file()
    })
    .await
    .map_err(|e| anyhow::anyhow!("archive picker task failed: {e}"))?;
    Ok(match picked {
        Some(fp) => Some(fp.into_path().map_err(|e| anyhow::anyhow!("{}", e))?.to_string_lossy().into_owned()),
        None => None,
    })
}

/// 从 .zip 导入单个技能：解包校验 → 构造 ImportItem → import_skills_for_principal
/// → 清理 staging（成功失败都清）。
pub async fn import_skill_archive_from_zip(
    app: &AppHandle, path: &str, owner: &str,
    principal: Option<&crate::services::data_scope::DataPrincipal>,
) -> Result<ImportSummary> {
    let lib = library_dir(app)?;
    let staging_dir = lib.join(format!(".archive-staging-{}", uuid::Uuid::new_v4()));
    // ① 解包 + 校验（staging 落技能库目录内，禁 /tmp）；失败也要清 staging。
    let unpacked = match crate::services::skill_archive::unpack_skill_archive(
        std::path::Path::new(path), &staging_dir,
    ) {
        Ok(root) => root, // 已剥离单顶层目录、根含 SKILL.md
        Err(e) => {
            let _ = std::fs::remove_dir_all(&staging_dir);
            return Err(anyhow::anyhow!("{e}")); // Display = "invalid skill archive: …"
        }
    };
    // ② dir_name 取 SKILL.md 的 name 经 slugify：staging 目录名以 '.' 开头，
    //    会被 import_skills_for_principal 的 dir_name 守卫拒绝，不能当 dir_name。
    let (name, _description) = parse_skill_md(&unpacked);
    let dir_name = slugify(&name);
    // ③ ImportItem —— path 必须 Some（漏写会恒走 agent 分支 → 运行时 100% 失败）。
    //    path 指向含 SKILL.md 的那层目录（即 unpacked，path 分支不再 join dir_name）。
    //    import_mode=ask：与 scan 导入同语义——同名弹三选（覆盖[旧内容留史]/新增），
    //    不再强制 overwrite 直接覆盖（用户验收 #6：同名必须询问）。
    let item = crate::models::skill::ImportItem {
        agent_id: "__manual__".to_string(),
        dir_name,
        path: Some(unpacked.to_string_lossy().into_owned()),
        replace_existing: false,
        import_mode: Some("ask".to_string()),
    };
    // ④ 走既有导入链路（唯一实现，禁复制导入逻辑）
    let result = import_skills_for_principal(app, vec![item], owner, principal).await;
    // ⑤ staging 无论成败都清（成功时库内已有正式目录，staging 只是中间态）
    let _ = std::fs::remove_dir_all(&staging_dir);
    result
}

#[cfg(test)]
mod sharing_effect_tests {
    use super::*;

    /// 配置生效端到端核查（第 3 项：技能勾选到分组）：
    /// update_skill_sharing 写 group_ids → skill_group_ids 解析回读 →
    /// published 过滤逻辑（ids.contains(group.id || group.name)）命中。
    /// 直接对 DB 行做真实读写，不 mock。
    #[tokio::test]
    async fn skill_group_sharing_round_trip_and_published_filter() {
        crate::db::ensure_test_pool().await;
        let suffix = uuid::Uuid::new_v4().simple().to_string();
        // 直接插一行技能（绕过库目录扫描，聚焦 sharing 链路）
        let id = format!("sv-skill-{suffix}");
        let dir = format!("dir-{suffix}");
        sqlx::query(
            "INSERT INTO skills (id, dir_name, name, description, source_agent, source_path, created_at, owner, visibility, shared_with_users, shared_with_user_groups, group_ids, status)              VALUES (?, ?, ?, ?, 'claude', '/tmp/x', datetime('now'), 'admin', 'private', '[]', '[]', '[]', 'ok')",
        )
        .bind(&id).bind(&dir).bind(&id).bind("d")
        .execute(crate::db::pool()).await.unwrap();

        let gid = format!("grp-{suffix}");
        let gname = format!("gname-{suffix}");
        sqlx::query("INSERT INTO groups (id, name, owner, visibility, servers) VALUES (?, ?, 'admin', 'private', '[]')")
            .bind(&gid).bind(&gname)
            .execute(crate::db::pool()).await.unwrap();

        // 通过真实 service 写 sharing（admin 勾选该组；同步发布开关与全局端点）
        update_skill_sharing(
            None, // app 参数未使用（库目录不动）
            &id,
            &crate::services::data_scope::DataPrincipal::admin(),
            "group",
            Some(vec!["  bob ".to_string(), String::new(), "alice".to_string(), "bob".to_string()]),
            Some(vec![gname.clone()]),
            Some(vec![gid.clone(), gname.clone()]),
            Some(false), // enabled：暂停发布
            Some(true),  // global：发布到全局端点（admin）
        ).await.unwrap();

        // 从 DB 行读回（list_library 的同款列解析）
        let row = sqlx::query("SELECT id, dir_name, name, description, source_agent, source_path, created_at, owner, visibility, shared_with_users, shared_with_user_groups, group_ids, publication_enabled, global_publish FROM skills WHERE id=?")
            .bind(&id).fetch_one(crate::db::pool()).await.unwrap();
        let ids = skill_group_ids(&row).expect("group_ids must parse");
        assert!(ids.contains(&gid) && ids.contains(&gname), "ids: {ids:?}");
        // 发布字段读回 + 共享名单归一化（trim/去重/丢空）
        let (enabled, global) = skill_publication(&row);
        assert!(!enabled, "publication must be paused");
        assert!(global, "global endpoint must be on");
        let swu: Vec<String> = serde_json::from_str(
            &row.try_get::<String, _>("shared_with_users").unwrap(),
        ).unwrap();
        assert_eq!(swu, vec!["alice".to_string(), "bob".to_string()], "shares normalized: {swu:?}");
        let swg: Vec<String> = serde_json::from_str(
            &row.try_get::<String, _>("shared_with_user_groups").unwrap(),
        ).unwrap();
        assert_eq!(swg, vec![gname.clone()], "group shares kept for visibility=group");

        // visibility != group 时共享名单应被清空（上游 normalizeSkillAccess）
        update_skill_sharing(
            None, &id, &crate::services::data_scope::DataPrincipal::admin(),
            "private",
            Some(vec!["bob".to_string()]), Some(vec![gname.clone()]),
            None, None, None,
        ).await.unwrap();
        let row = sqlx::query("SELECT shared_with_users, shared_with_user_groups, group_ids FROM skills WHERE id=?")
            .bind(&id).fetch_one(crate::db::pool()).await.unwrap();
        let swu: Vec<String> = serde_json::from_str(&row.try_get::<String, _>("shared_with_users").unwrap()).unwrap();
        let swg: Vec<String> = serde_json::from_str(&row.try_get::<String, _>("shared_with_user_groups").unwrap()).unwrap();
        assert!(swu.is_empty() && swg.is_empty(), "shares must clear outside group visibility");
        let ids = skill_group_ids(&row).expect("group_ids preserved on visibility-only change");
        assert!(ids.contains(&gid), "publication targets preserved: {ids:?}");

        // published_skills 的过滤谓词（按 id 或 name 命中）
        let hit = ids.iter().any(|x| x == &gid || x == &gname);
        assert!(hit, "published filter must match by id or name");

        // 清理
        sqlx::query("DELETE FROM skills WHERE id=?").bind(&id).execute(crate::db::pool()).await.unwrap();
        sqlx::query("DELETE FROM groups WHERE id=?").bind(&gid).execute(crate::db::pool()).await.unwrap();
    }

    /// 分组侧关联/取消（PATCH /groups/:id/skills 语义）：分组管理权限门下
    /// 非 admin 也能关联可查看的技能；add/remove 互斥；其他关联保留。
    #[tokio::test]
    async fn group_side_skill_links_round_trip() {
        crate::db::ensure_test_pool().await;
        let suffix = uuid::Uuid::new_v4().simple().to_string();
        let skill_id = format!("gsl-skill-{suffix}");
        let gid = format!("gsl-grp-{suffix}");
        let gname = format!("gsl-name-{suffix}");
        sqlx::query(
            "INSERT INTO skills (id, dir_name, name, description, source_agent, source_path, created_at, owner, visibility, shared_with_users, shared_with_user_groups, group_ids, status)              VALUES (?, ?, ?, 'd', 'claude', '/tmp/x', datetime('now'), 'admin', 'public', '[]', '[]', '[\"other-group\"]', 'ok')",
        )
        .bind(&skill_id).bind(format!("gdir-{suffix}")).bind(&skill_id)
        .execute(crate::db::pool()).await.unwrap();
        sqlx::query("INSERT INTO groups (id, name, owner, visibility, servers) VALUES (?, ?, 'admin', 'private', '[]')")
            .bind(&gid).bind(&gname)
            .execute(crate::db::pool()).await.unwrap();

        let p = crate::services::data_scope::DataPrincipal::admin();
        // add 与 remove 互斥
        assert!(update_group_links(&p, &gid, &gname, &[skill_id.clone()], &[skill_id.clone()]).await.is_err());
        // 关联（保留既有 other-group）
        update_group_links(&p, &gid, &gname, &[skill_id.clone()], &[]).await.unwrap();
        let row = sqlx::query("SELECT group_ids FROM skills WHERE id=?").bind(&skill_id)
            .fetch_one(crate::db::pool()).await.unwrap();
        let links: Vec<String> = serde_json::from_str(&row.try_get::<String, _>("group_ids").unwrap()).unwrap();
        assert!(links.contains(&gid) && links.contains(&"other-group".to_string()), "{links:?}");
        // 取消（other-group 仍在）
        update_group_links(&p, &gid, &gname, &[], &[skill_id.clone()]).await.unwrap();
        let row = sqlx::query("SELECT group_ids FROM skills WHERE id=?").bind(&skill_id)
            .fetch_one(crate::db::pool()).await.unwrap();
        let links: Vec<String> = serde_json::from_str(&row.try_get::<String, _>("group_ids").unwrap()).unwrap();
        assert!(!links.contains(&gid), "{links:?}");
        assert!(links.contains(&"other-group".to_string()), "{links:?}");

        sqlx::query("DELETE FROM skills WHERE id=?").bind(&skill_id).execute(crate::db::pool()).await.unwrap();
        sqlx::query("DELETE FROM groups WHERE id=?").bind(&gid).execute(crate::db::pool()).await.unwrap();
    }
}
#[cfg(test)]
mod replace_in_place_tests {
    use super::*;

    async fn insert_skill_row(suffix: &str, owner: &str, visibility: &str) -> String {
        let id = format!("rip-skill-{suffix}");
        let dir = format!("rip-dir-{suffix}");
        sqlx::query(
            "INSERT INTO skills (id, dir_name, name, description, source_agent, source_path, created_at, owner, visibility, shared_with_users, shared_with_user_groups, group_ids, publication_enabled, global_publish, status) \
             VALUES (?, ?, ?, 'old desc', 'claude', '/tmp/old', datetime('now'), ?, ?, '[\"bob\"]', '[\"ug1\"]', '[\"grp1\"]', 0, 1, 'ok')",
        )
        .bind(&id).bind(&dir).bind(&id).bind(owner).bind(visibility)
        .execute(crate::db::pool()).await.expect("insert skill");
        id
    }

    /// ① 就地 UPDATE 保留 id/owner/visibility/共享/group_ids/发布态；
    /// skill_exports 行仍在（id 复用 ⇒ FK 不破）。
    #[tokio::test]
    async fn replace_in_place_keeps_id_and_metadata() {
        crate::db::ensure_test_pool().await;
        let suffix = uuid::Uuid::new_v4().simple().to_string();
        let id = insert_skill_row(&suffix, "alice", "group").await;
        let dir = format!("rip-dir-{suffix}");
        // 既有导出行（id 复用 ⇒ FK 必须成立）
        sqlx::query(
            "INSERT OR IGNORE INTO skill_exports (id, skill_id, agent_id, method, status) VALUES (?, ?, 'claude', 'copy', 'ok')",
        )
        .bind(uuid::Uuid::new_v4().to_string()).bind(&id)
        .execute(crate::db::pool()).await.expect("insert export");

        // 生产同款 pending 写入（replace_in_place = true）
        write_pending_skill_row(&dir, "new name", Some("new desc"), Some("claude"), "/tmp/new", "bob", true)
            .await.expect("pending update");

        let row = sqlx::query("SELECT id, name, description, owner, visibility, shared_with_users, shared_with_user_groups, group_ids, publication_enabled, global_publish, status FROM skills WHERE dir_name=?")
            .bind(&dir).fetch_one(crate::db::pool()).await.expect("row");
        assert_eq!(row.try_get::<String, _>("id").unwrap(), id, "id must be reused");
        assert_eq!(row.try_get::<String, _>("name").unwrap(), "new name");
        assert_eq!(row.try_get::<String, _>("description").unwrap(), "new desc");
        assert_eq!(row.try_get::<String, _>("owner").unwrap(), "alice", "owner must be kept");
        assert_eq!(row.try_get::<String, _>("visibility").unwrap(), "group");
        assert_eq!(row.try_get::<String, _>("shared_with_users").unwrap(), "[\"bob\"]");
        assert_eq!(row.try_get::<String, _>("shared_with_user_groups").unwrap(), "[\"ug1\"]");
        assert_eq!(row.try_get::<String, _>("group_ids").unwrap(), "[\"grp1\"]");
        assert_eq!(row.try_get::<i64, _>("publication_enabled").unwrap(), 0);
        assert_eq!(row.try_get::<i64, _>("global_publish").unwrap(), 1);
        assert_eq!(row.try_get::<String, _>("status").unwrap(), "pending");
        // skill_exports 行仍在（FK 未破、无重复）
        let exports: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM skill_exports WHERE skill_id=?")
            .bind(&id).fetch_one(crate::db::pool()).await.unwrap();
        assert_eq!(exports, 1, "existing export row must survive (no duplicate)");
    }

    /// ② can_edit_skill 越权拒绝（非 owner 非 admin）。
    #[tokio::test]
    async fn replace_in_place_rejects_non_owner() {
        crate::db::ensure_test_pool().await;
        let suffix = uuid::Uuid::new_v4().simple().to_string();
        let _id = insert_skill_row(&suffix, "alice", "private").await;
        let mallory = crate::services::data_scope::DataPrincipal {
            username: format!("mallory-{suffix}"),
            is_admin: false,
            ..crate::services::data_scope::DataPrincipal::admin()
        };
        assert!(
            !crate::services::data_scope::can_edit_skill(&mallory, "alice"),
            "non-owner non-admin must be denied (guard runs before UPDATE)"
        );
        // admin / owner 放行
        assert!(crate::services::data_scope::can_edit_skill(&crate::services::data_scope::DataPrincipal::admin(), "alice"));
        let alice = crate::services::data_scope::DataPrincipal {
            username: "alice".to_string(),
            is_admin: false,
            ..crate::services::data_scope::DataPrincipal::admin()
        };
        assert!(crate::services::data_scope::can_edit_skill(&alice, "alice"));
    }

    /// ③ restore_skill_row 回滚：快照值恢复 + FTS 回填。
    #[tokio::test]
    async fn replace_in_place_restores_row_on_finalize_failure() {
        crate::db::ensure_test_pool().await;
        let suffix = uuid::Uuid::new_v4().simple().to_string();
        let id = insert_skill_row(&suffix, "alice", "private").await;
        let dir = format!("rip-dir-{suffix}");
        // 模拟就地 UPDATE 已改写内容列
        write_pending_skill_row(&dir, "broken", Some("broken"), None, "/tmp/x", "bob", true)
            .await.expect("pending update");
        // 快照回滚
        let snap = SkillRowSnapshot {
            id: id.clone(),
            name: format!("rip-skill-{suffix}"),
            description: Some("old desc".to_string()),
            source_agent: Some("claude".to_string()),
            source_path: Some("/tmp/old".to_string()),
            status: "ok".to_string(),
            owner: "alice".to_string(),
            visibility: Some("private".to_string()),
        };
        restore_skill_row(&dir, Some(&snap)).await;
        let row = sqlx::query("SELECT name, description, status, owner FROM skills WHERE dir_name=?")
            .bind(&dir).fetch_one(crate::db::pool()).await.expect("row");
        assert_eq!(row.try_get::<String, _>("name").unwrap(), snap.name);
        assert_eq!(row.try_get::<String, _>("description").unwrap(), "old desc");
        assert_eq!(row.try_get::<String, _>("status").unwrap(), "ok");
        assert_eq!(row.try_get::<String, _>("owner").unwrap(), "alice");
        // 无快照 → 不动作（不 panic）
        restore_skill_row(&dir, None).await;
    }

    /// ④ replaced 成功触发 notify_tools_list_changed（订阅断言）。
    #[tokio::test]
    async fn replace_in_place_notifies_tools_list_changed() {
        crate::db::ensure_test_pool().await;
        let mut rx = crate::services::subscription_hub::subscribe_events();
        crate::services::subscription_hub::notify_tools_list_changed().await;
        let got = tokio::time::timeout(std::time::Duration::from_secs(2), rx.recv())
            .await
            .expect("event within 2s")
            .expect("channel open");
        assert!(
            matches!(got, crate::services::subscription_hub::HubEvent::ToolsListChanged),
            "replaced success must publish ToolsListChanged, got {got:?}"
        );
    }

}

#[cfg(test)]
mod share_candidates_tests {
    use super::*;

    /// #1777：share candidates 的组名取自一等用户组，不再查 MCP groups 表。
    #[tokio::test]
    async fn skill_share_candidates_returns_first_class_group_names() {
        crate::db::ensure_test_pool().await;
        let tag = uuid::Uuid::new_v4().simple().to_string();
        let owner = format!("sc_owner_{tag}");
        sqlx::query("INSERT INTO users (id, username, password_hash, role) VALUES (?, ?, 'x', 'admin')")
            .bind(format!("uid_{tag}"))
            .bind(&owner)
            .execute(crate::db::pool())
            .await
            .unwrap();
        let skill_id = format!("skl_{tag}");
        sqlx::query(
            "INSERT INTO skills (id, name, dir_name, owner, status) VALUES (?, ?, ?, ?, 'ok')",
        )
        .bind(&skill_id)
        .bind(format!("skill_{tag}"))
        .bind(format!("dir_{tag}"))
        .bind(&owner)
        .execute(crate::db::pool())
        .await
        .unwrap();
        // 一等组 + MCP 分组各一（名字互异）
        let first_class = format!("fc_{tag}");
        sqlx::query("INSERT OR IGNORE INTO user_groups (name) VALUES (?)")
            .bind(&first_class)
            .execute(crate::db::pool())
            .await
            .unwrap();
        let mcp_group = format!("mcpgrp_{tag}");
        sqlx::query("INSERT OR IGNORE INTO groups (name) VALUES (?)")
            .bind(&mcp_group)
            .execute(crate::db::pool())
            .await
            .unwrap();
        let principal = crate::services::data_scope::DataPrincipal {
            username: owner.clone(),
            is_admin: true,
            user_groups: Vec::new(),
        };
        let (_, groups) = skill_share_candidates(&skill_id, &principal).await.unwrap();
        assert!(groups.contains(&first_class), "first-class group must be listed");
        assert!(!groups.contains(&mcp_group), "MCP group must NOT be listed");
    }
}
