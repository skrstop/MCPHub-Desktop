//! 技能历史修订库（B13 / T14.1，桌面自有功能，参照上游 #1832 设计）。
//!
//! 存储结构：`$APPDATA/skills/.revisions/<dir_name>/<N>/`（完整技能目录快照 +
//! `revision.json`）。前导点目录已被 `scan_for_import` 排除（skill_service
//! 隐藏目录不收），不污染导入扫描。
//!
//! 语义定案（与用户确认）：
//! - **覆盖必留修订**：同名导入选择「覆盖现有」时，旧内容无条件归档（版本
//!   逻辑与用户交互正交；归档失败不阻断导入，仅 warn）。
//! - **设为主版本**（restore）：当前内容先归档为新历史版本（历史只增不改），
//!   再把所选历史内容写为主版本；`restoredFrom` 溯源。
//! - **留存数**：`skillRevisionRetention`（clamp 1–100，缺省 5，对齐
//!   `rag.historyRetention` 同域）；超出 prune 最旧。

use anyhow::{anyhow, Context, Result};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use tauri::AppHandle;

/// 每技能默认保留的历史修订数（对齐 rag.historyRetention 同域语义）。
pub const DEFAULT_RETENTION: u32 = 5;
pub const RETENTION_MIN: u32 = 1;
pub const RETENTION_MAX: u32 = 100;
const REVISIONS_DIR: &str = ".revisions";
const REVISION_META: &str = "revision.json";
/// 单修订体积上限：与导入预扫同源（MAX_SKILL_FILES=512 / MAX_SKILL_BYTES=16MiB
/// 语义，但历史归档允许超出——存量技能可能已超限，归档不得因此丢历史）。
const MAX_REVISION_BYTES: u64 = 64 * 1024 * 1024;

/// 一条修订的元信息（`revision.json` 内容 + 列表聚合字段）。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct RevisionInfo {
    pub revision: u32,
    /// 内容指纹（文件按路径排序后流式 sha256，64 hex）。
    pub version: String,
    pub created_at: String,
    pub file_count: usize,
    pub size: u64,
    /// 该修订由「设为主版本」产生时，溯源到的来源修订号。
    pub restored_from: Option<u32>,
}

impl Default for RevisionInfo {
    fn default() -> Self {
        Self {
            revision: 0,
            version: String::new(),
            created_at: String::new(),
            file_count: 0,
            size: 0,
            restored_from: None,
        }
    }
}

/// 列表项：修订元信息 + 是否当前主版本标记。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillRevisionEntry {
    #[serde(flatten)]
    pub info: RevisionInfo,
    pub current: bool,
}

// ── 路径基建 ─────────────────────────────────────────────────────────────────

/// 修订库根：`<library>/.revisions`。
pub fn revisions_root(app: &AppHandle) -> Result<PathBuf> {
    Ok(crate::services::skill_service::library_dir(app)?.join(REVISIONS_DIR))
}

/// 单技能修订目录：`<library>/.revisions/<dir_name>`。
fn skill_revisions_dir(app: &AppHandle, dir_name: &str) -> Result<PathBuf> {
    validate_dir_name(dir_name)?;
    Ok(revisions_root(app)?.join(dir_name))
}

/// dir_name 校验：禁路径分隔符/前导点/`..`（防逃逸出修订库根）。
fn validate_dir_name(dir_name: &str) -> Result<()> {
    if dir_name.is_empty()
        || dir_name.starts_with('.')
        || dir_name.contains('/')
        || dir_name.contains('\\')
        || dir_name.contains("..")
    {
        return Err(anyhow!("invalid skill dir name: '{dir_name}'"));
    }
    Ok(())
}

/// 修订库内相对路径校验：拒绝绝对路径/`..` 段/反斜杠（防逃逸修订快照目录）。
fn validate_rel_path(rel: &str) -> Result<()> {
    if rel.is_empty()
        || rel.starts_with('/')
        || rel.contains('\\')
        || rel.split('/').any(|seg| seg == ".." || seg == "." || seg.is_empty())
    {
        return Err(anyhow!("invalid revision file path: '{rel}'"));
    }
    Ok(())
}

/// 单条修订快照目录：`<library>/.revisions/<dir_name>/<revision>`。
/// 供「打开文件夹」定位；revision==0 一律拒绝（live 目录走既有 open 命令）。
pub fn revision_dir(app: &AppHandle, dir_name: &str, revision: u32) -> Result<PathBuf> {
    validate_dir_name(dir_name)?;
    if revision == 0 {
        return Err(anyhow!("invalid revision number"));
    }
    let p = skill_revisions_dir(app, dir_name)?.join(revision.to_string());
    if !p.is_dir() {
        return Err(anyhow!("revision {revision} of '{dir_name}' not found"));
    }
    Ok(p)
}

/// 逐文件指纹：相对路径 → 内容 sha256（64 hex）。比对（T14.3）数据源：
/// 修订快照与 live 目录各自枚举后按相对路径对齐。忽略 revision.json。
fn file_digests(dir: &Path) -> Result<Vec<(String, String)>> {
    let mut out: Vec<(String, String)> = Vec::new();
    let mut stack = vec![dir.to_path_buf()];
    while let Some(d) = stack.pop() {
        for entry in std::fs::read_dir(&d)? {
            let entry = entry?;
            let p = entry.path();
            if p.is_dir() {
                stack.push(p);
            } else if p.is_file() {
                if p.file_name().and_then(|n| n.to_str()) == Some(REVISION_META) {
                    continue;
                }
                let rel = p
                    .strip_prefix(dir)
                    .unwrap_or(&p)
                    .to_string_lossy()
                    .replace('\\', "/");
                let mut hasher = Sha256::new();
                let mut file = std::fs::File::open(&p)?;
                let mut buf = [0u8; 65_536];
                loop {
                    let n = std::io::Read::read(&mut file, &mut buf)?;
                    if n == 0 {
                        break;
                    }
                    Digest::update(&mut hasher, &buf[..n]);
                }
                let digest = hasher.finalize();
                out.push((
                    rel,
                    digest.iter().map(|b| format!("{b:02x}")).collect::<String>(),
                ));
            }
        }
    }
    out.sort_by(|a, b| a.0.cmp(&b.0));
    Ok(out)
}

// ── version 纯函数 ───────────────────────────────────────────────────────────

/// 内容指纹：目录内文件按路径排序，逐文件流式 sha256，摘要按序拼入外层
/// hasher，再 hash 一次得 64 hex。内容相同 ⇒ version 相同（上游 #1832 语义）。
pub fn compute_skill_version(dir: &Path) -> Result<String> {
    let mut files: Vec<PathBuf> = Vec::new();
    let mut stack = vec![dir.to_path_buf()];
    while let Some(d) = stack.pop() {
        let read = std::fs::read_dir(&d).with_context(|| format!("read_dir {}", d.display()))?;
        for entry in read {
            let entry = entry?;
            let p = entry.path();
            if p.is_dir() {
                stack.push(p);
            } else if p.is_file() {
                files.push(p);
            }
        }
    }
    files.sort();
    let mut outer = Sha256::new();
    for f in &files {
        let mut inner = Sha256::new();
        let mut file = std::fs::File::open(f)
            .with_context(|| format!("open {}", f.display()))?;
        let mut buf = [0u8; 65_536];
        loop {
            let n = std::io::Read::read(&mut file, &mut buf)?;
            if n == 0 {
                break;
            }
            Digest::update(&mut inner, &buf[..n]);
        }
        Digest::update(&mut outer, f.strip_prefix(dir).unwrap_or(f).to_string_lossy().as_bytes());
        Digest::update(&mut outer, [0u8]); // 路径/内容分隔符
        Digest::update(&mut outer, &inner.finalize());
    }
    let digest = outer.finalize();
    Ok(digest.iter().map(|b| format!("{b:02x}")).collect::<String>())
}

/// 目录聚合统计（文件数 + 总字节）。
fn measure_dir(dir: &Path) -> Result<(usize, u64)> {
    let mut count = 0usize;
    let mut size = 0u64;
    let mut stack = vec![dir.to_path_buf()];
    while let Some(d) = stack.pop() {
        for entry in std::fs::read_dir(&d)? {
            let entry = entry?;
            let p = entry.path();
            if p.is_dir() {
                stack.push(p);
            } else if p.is_file() {
                count += 1;
                size += entry.metadata().map(|m| m.len()).unwrap_or(0);
            }
        }
    }
    Ok((count, size))
}

fn now_local() -> String {
    chrono::Local::now().format("%Y-%m-%d %H:%M:%S").to_string()
}

// ── 归档 / prune ─────────────────────────────────────────────────────────────

/// 留存数：systemConfig `skillRevisionRetention`，clamp 1–100，缺省 5。
pub async fn retention_limit() -> u32 {
    retention_limit_sync().await
}

/// 同步版（归档/prune 在同步 fn 里调用；用独立连接避免阻塞池）。
async fn retention_limit_sync() -> u32 {
    let raw = sqlx::query_scalar::<_, Option<i64>>(
        "SELECT json_extract(config_json, '$.skillRevisionRetention') FROM system_config WHERE id='system'",
    )
    .fetch_optional(crate::db::pool())
    .await
    .ok()
    .flatten()
    .flatten();
    raw.map(|v| (v.max(1) as u32).clamp(RETENTION_MIN, RETENTION_MAX))
        .unwrap_or(DEFAULT_RETENTION)
}

/// 把技能当前目录归档为一条历史修订。
/// 返回归档出的 RevisionInfo；目录不存在/为空时返回 None（无可归档）。
/// 失败不 panic——调用方（导入覆盖路径）按 warn 处理不阻断。
pub fn archive_revision(
    app: &AppHandle,
    dir_name: &str,
    restored_from: Option<u32>,
) -> Result<Option<RevisionInfo>> {
    validate_dir_name(dir_name)?;
    let lib = crate::services::skill_service::library_dir(app)?;
    let live = lib.join(dir_name);
    if !live.is_dir() {
        return Ok(None);
    }
    // 空/无文件目录不归档（无内容语义）。
    let (file_count, size) = measure_dir(&live)?;
    if file_count == 0 {
        return Ok(None);
    }
    if size > MAX_REVISION_BYTES {
        log::warn!("[skill-revision] '{dir_name}' exceeds {MAX_REVISION_BYTES} bytes, skip archiving");
        return Ok(None);
    }

    let skill_dir = skill_revisions_dir(app, dir_name)?;
    std::fs::create_dir_all(&skill_dir)?;
    let n = next_revision_number_impl(&skill_dir)?;
    let target = skill_dir.join(n.to_string());
    // delete-then-copy（复用既有复制语义；目标目录名 fresh 不应存在，防御性清理）。
    let _ = std::fs::remove_dir_all(&target);
    crate::services::skill_service::copy_dir_recursive(&live, target.clone())
        .with_context(|| format!("copy live → revision {n} for '{dir_name}'"))?;

    let version = compute_skill_version(&target)?;
    let info = RevisionInfo {
        revision: n,
        version,
        created_at: now_local(),
        file_count,
        size,
        restored_from,
    };
    std::fs::write(
        target.join(REVISION_META),
        serde_json::to_vec_pretty(&info)?,
    )?;
    prune_revisions(app, dir_name)?;
    Ok(Some(info))
}

fn next_revision_number_impl(skill_dir: &Path) -> Result<u32> {
    let mut max = 0u32;
    if skill_dir.is_dir() {
        for entry in std::fs::read_dir(skill_dir)? {
            let entry = entry?;
            if let Ok(n) = entry.file_name().to_string_lossy().parse::<u32>() {
                max = max.max(n);
            }
        }
    }
    Ok(max + 1)
}

/// 超出留存数时删除最旧修订（号升序保留末尾 N 个）。
fn prune_revisions(app: &AppHandle, dir_name: &str) -> Result<()> {
    let skill_dir = skill_revisions_dir(app, dir_name)?;
    if !skill_dir.is_dir() {
        return Ok(());
    }
    let mut nums: Vec<u32> = std::fs::read_dir(&skill_dir)?
        .flatten()
        .filter(|e| e.path().is_dir())
        .filter_map(|e| e.file_name().to_string_lossy().parse::<u32>().ok())
        .collect();
    nums.sort_unstable();
    // prune 由 async 调用方进入（命令层），此处用 tokio Handle 保险取值；
    // 无 runtime 时（纯测试）回退默认值。
    let retention = tokio::task::block_in_place(|| {
        tokio::runtime::Handle::try_current()
            .map(|h| h.block_on(retention_limit()))
            .unwrap_or(DEFAULT_RETENTION)
    }) as usize;
    let excess = nums.len().saturating_sub(retention);
    for n in &nums[..excess] {
        let p = skill_dir.join(n.to_string());
        if let Err(e) = std::fs::remove_dir_all(&p) {
            log::warn!("[skill-revision] prune '{dir_name}' v{n} failed: {e}");
        }
    }
    Ok(())
}

// ── 查询 / 读取 / 恢复 / 删除 ────────────────────────────────────────────────

/// 逐文件指纹（T14.3「与当前版本比对」数据源）：
/// `side = "revision"` → 指定修订快照；`side = "live"` → 当前主版本目录。
/// 返回 [(相对路径, 内容 sha256)]，按路径升序。
pub fn list_file_digests(app: &AppHandle, dir_name: &str, side: &str, revision: u32) -> Result<Vec<(String, String)>> {
    validate_dir_name(dir_name)?;
    let dir = match side {
        "revision" => skill_revisions_dir(app, dir_name)?.join(revision.to_string()),
        "live" => {
            let p = crate::services::skill_service::library_dir(app)?.join(dir_name);
            if !p.is_dir() {
                return Err(anyhow!("skill '{dir_name}' not found on disk"));
            }
            p
        }
        _ => return Err(anyhow!("invalid digest side: '{side}'")),
    };
    if !dir.is_dir() {
        return Err(anyhow!("directory not found: {}", dir.display()));
    }
    file_digests(&dir)
}

/// 修订列表（新→旧；current=true 标记与 live 内容指纹一致的条目）。
pub async fn list_revisions(app: &AppHandle, dir_name: &str) -> Result<Vec<SkillRevisionEntry>> {
    validate_dir_name(dir_name)?;
    let skill_dir = skill_revisions_dir(app, dir_name)?;
    let mut out: Vec<SkillRevisionEntry> = Vec::new();
    if skill_dir.is_dir() {
        for entry in std::fs::read_dir(&skill_dir)?.flatten() {
            let p = entry.path();
            if !p.is_dir() {
                continue;
            }
            let n: u32 = match entry.file_name().to_string_lossy().parse() {
                Ok(n) => n,
                Err(_) => continue,
            };
            let meta_path = p.join(REVISION_META);
            let mut info: RevisionInfo = std::fs::read(&meta_path)
                .ok()
                .and_then(|b| serde_json::from_slice(&b).ok())
                .unwrap_or_default();
            // 旧数据缺字段兜底：号取目录名；version 缺失时现算（一次性回填）。
            if info.revision == 0 {
                info.revision = n;
            }
            if info.version.is_empty() {
                info.version = compute_skill_version(&p).unwrap_or_default();
                let _ = std::fs::write(&meta_path, serde_json::to_vec_pretty(&info).unwrap_or_default());
            }
            out.push(SkillRevisionEntry { info, current: false });
        }
        out.sort_by_key(|e| std::cmp::Reverse(e.info.revision));
    }
    // live 指纹比对 → current 标记。
    let lib = crate::services::skill_service::library_dir(app)?;
    let live = lib.join(dir_name);
    if live.is_dir() {
        if let Ok(live_version) = compute_skill_version(&live) {
            for e in &mut out {
                e.current = e.info.version == live_version;
            }
        }
    }
    Ok(out)
}

/// 读取修订库中某文件的文本内容（列表里展示用；二进制拒绝）。
pub fn read_revision_file(
    app: &AppHandle,
    dir_name: &str,
    revision: u32,
    rel_path: &str,
) -> Result<String> {
    validate_dir_name(dir_name)?;
    validate_rel_path(rel_path)?;
    if revision == 0 {
        return Err(anyhow!("invalid revision number"));
    }
    let base = skill_revisions_dir(app, dir_name)?.join(revision.to_string());
    let full = base.join(rel_path);
    // 防逃逸：canonicalize 后必须仍在 base 下。
    let canon_base = base.canonicalize().context("revision dir missing")?;
    let canon = full.canonicalize().context("revision file missing")?;
    if !canon.starts_with(&canon_base) {
        return Err(anyhow!("path escapes revision directory"));
    }
    let bytes = std::fs::read(&canon)?;
    // 二进制启发：含 NUL 即拒绝（文本预览语义）。
    if bytes.contains(&0u8) {
        return Err(anyhow!("binary file, preview unsupported"));
    }
    String::from_utf8(bytes).map_err(|_| anyhow!("invalid utf-8"))
}

/// 「设为主版本」：当前内容归档为新历史（历史只增不改），所选历史内容写为主版本。
/// 返回（新归档出的修订号，restore 来源号）。
pub fn restore_revision(app: &AppHandle, dir_name: &str, revision: u32) -> Result<(u32, u32)> {
    validate_dir_name(dir_name)?;
    if revision == 0 {
        return Err(anyhow!("invalid revision number"));
    }
    let lib = crate::services::skill_service::library_dir(app)?;
    let live = lib.join(dir_name);
    if !live.is_dir() {
        return Err(anyhow!("skill '{dir_name}' not found on disk"));
    }
    let src = skill_revisions_dir(app, dir_name)?.join(revision.to_string());
    if !src.is_dir() {
        return Err(anyhow!("revision {revision} of '{dir_name}' not found"));
    }
    // 1) 旧 live 无条件入史（失败即中止——内容不能丢）。
    let archived = archive_revision(app, dir_name, None)?
        .ok_or_else(|| anyhow!("archive current content failed"))?;
    // 2) 所选历史写为主版本：先落临时目录再原子换名（失败可回滚）。
    //    旧 live 整体挪进 tmp 下的隔离名，换名前必须删净——否则旧内容残骸
    //    （`.replaced-live/`）会留在新 live 目录内，成为技能文件。
    let tmp = lib.join(format!(".{dir_name}.restore-tmp"));
    let _ = std::fs::remove_dir_all(&tmp);
    crate::services::skill_service::copy_dir_recursive(&src, tmp.clone())
        .with_context(|| format!("copy revision {revision} → tmp"))?;
    std::fs::rename(&live, &tmp.join(".replaced-live"))?;
    std::fs::remove_dir_all(&tmp.join(".replaced-live"))?;
    std::fs::rename(&tmp, &live)?;
    // 3) restore 产生的新修订补 restoredFrom 溯源（步骤 1 已写入 revision.json）。
    if let Some(newest) = latest_revision_number(app, dir_name)? {
        let meta_path = skill_revisions_dir(app, dir_name)?
            .join(newest.to_string())
            .join(REVISION_META);
        if let Ok(mut info) = std::fs::read(&meta_path)
            .map(|b| serde_json::from_slice::<RevisionInfo>(&b).unwrap_or_default())
        {
            info.restored_from = Some(revision);
            let _ = std::fs::write(&meta_path, serde_json::to_vec_pretty(&info)?);
        }
    }
    Ok((archived.revision, revision))
}

fn latest_revision_number(app: &AppHandle, dir_name: &str) -> Result<Option<u32>> {
    let skill_dir = skill_revisions_dir(app, dir_name)?;
    if !skill_dir.is_dir() {
        return Ok(None);
    }
    Ok(std::fs::read_dir(&skill_dir)?
        .flatten()
        .filter(|e| e.path().is_dir())
        .filter_map(|e| e.file_name().to_string_lossy().parse::<u32>().ok())
        .max())
}

/// 删除单条历史修订。
pub fn delete_revision(app: &AppHandle, dir_name: &str, revision: u32) -> Result<()> {
    validate_dir_name(dir_name)?;
    if revision == 0 {
        return Err(anyhow!("invalid revision number"));
    }
    let p = skill_revisions_dir(app, dir_name)?.join(revision.to_string());
    if !p.is_dir() {
        return Err(anyhow!("revision {revision} of '{dir_name}' not found"));
    }
    std::fs::remove_dir_all(&p)?;
    Ok(())
}

/// 技能删除时连带清空其全部历史（失败不阻塞——照抄上游 #1832 语义）。
pub fn remove_all_revisions(app: &AppHandle, dir_name: &str) {
    validate_dir_name(dir_name).ok();
    if let Ok(p) = skill_revisions_dir(app, dir_name) {
        if let Err(e) = std::fs::remove_dir_all(&p) {
            if p.exists() {
                log::warn!("[skill-revision] remove history of '{dir_name}' failed: {e}");
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mk_skill(root: &Path, name: &str, content: &str) -> PathBuf {
        let d = root.join(name);
        std::fs::create_dir_all(&d).unwrap();
        std::fs::write(d.join("SKILL.md"), content).unwrap();
        d
    }

    #[test]
    fn version_is_stable_and_content_sensitive() {
        let tmp = std::env::temp_dir().join(format!("skillrev-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).unwrap();
        let a = mk_skill(&tmp, "a", "# hello\n");
        let v1 = compute_skill_version(&a).unwrap();
        // 稳定：同内容同指纹
        assert_eq!(compute_skill_version(&a).unwrap(), v1);
        assert_eq!(v1.len(), 64);
        // 内容变化 → 指纹变化
        std::fs::write(a.join("SKILL.md"), "# hello world\n").unwrap();
        assert_ne!(compute_skill_version(&a).unwrap(), v1);
        // 文件名参与指纹：同内容不同路径名 → 指纹不同
        let b = mk_skill(&tmp, "b", "# hello world\n");
        std::fs::rename(b.join("SKILL.md"), b.join("skill.md")).unwrap();
        assert_ne!(compute_skill_version(&a).unwrap(), compute_skill_version(&b).unwrap());
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn rel_path_validation_rejects_escape() {
        assert!(validate_rel_path("SKILL.md").is_ok());
        assert!(validate_rel_path("sub/dir/file.txt").is_ok());
        assert!(validate_rel_path("").is_err());
        assert!(validate_rel_path("/abs").is_err());
        assert!(validate_rel_path("a/../b").is_err());
        assert!(validate_rel_path("a/./b").is_err());
        assert!(validate_rel_path("a\\b").is_err());
        assert!(validate_dir_name("ok-name").is_ok());
        assert!(validate_dir_name(".hidden").is_err());
        assert!(validate_dir_name("a/b").is_err());
        assert!(validate_dir_name("..").is_err());
    }

    #[test]
    fn retention_constants_domain() {
        // clamp 域与缺省值定案（1–100，缺省 5，对齐 rag.historyRetention 同域）。
        assert_eq!(DEFAULT_RETENTION, 5);
        assert!(RETENTION_MIN <= DEFAULT_RETENTION && DEFAULT_RETENTION <= RETENTION_MAX);
        // clamp 语义：越界值收进域内。
        let clamp = |v: u32| v.clamp(RETENTION_MIN, RETENTION_MAX);
        assert_eq!(clamp(0), 1);
        assert_eq!(clamp(101), 100);
        assert_eq!(clamp(7), 7);
    }

    #[test]
    fn file_digests_lists_paths_and_is_content_sensitive() {
        let tmp = std::env::temp_dir().join(format!("skilldig-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        let d = mk_skill(&tmp, "d", "# hello\n");
        std::fs::write(d.join("sub.txt"), "body\n").unwrap();
        std::fs::create_dir(d.join("nested")).unwrap();
        std::fs::write(d.join("nested").join("x.md"), "n\n").unwrap();
        let digests = file_digests(&d).unwrap();
        let names: Vec<&str> = digests.iter().map(|(p, _)| p.as_str()).collect();
        // 相对路径、升序；revision.json 不在列。
        assert_eq!(names, vec!["SKILL.md", "nested/x.md", "sub.txt"]);
        let md = digests.iter().find(|(p, _)| p == "SKILL.md").unwrap().1.clone();
        // 内容变化 → 指纹变化。
        std::fs::write(d.join("SKILL.md"), "# changed\n").unwrap();
        let after = file_digests(&d).unwrap();
        let after_md = after.iter().find(|(p, _)| p == "SKILL.md").unwrap().1.clone();
        assert_ne!(*md, after_md);
        let _ = std::fs::remove_dir_all(&tmp);
    }
}
