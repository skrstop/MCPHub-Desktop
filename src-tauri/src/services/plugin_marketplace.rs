//! T15.9（上游 #1882）：分组级 Claude Code 私有插件市场。
//!
//! 结构对齐上游 `src/services/plugins/*`：
//! - `marketplace_base`：安装 base URL 归一（纯函数）。
//!   **桌面适配**：上游仅接受 https；桌面是本机应用，Tauri 模式 base 为
//!   `http://localhost:<port>`，故对回环主机（localhost/127.*/[::1]）放行
//!   http，其余主机仍强制 https 并拒绝 userinfo/`?#$`/链路本地/元数据地址。
//! - `build_plugin_snapshots`：逐授权分组构建技能快照（不落盘），限额
//!   256 组 / 每组 MAX_SKILL_BYTES / 总 2×MAX_SKILL_BYTES / 4096 文件。
//! - `build_claude_plugin`：`.mcp.json`（type:http + 授权头占位）+
//!   `.claude-plugin/plugin.json`（版本 = `1.0.0-snapshot.h+digest24`）。
//! - `build_plugin_archive`：确定性 zip（排序条目 + 固定时间戳；压缩比超
//!   50 时回退 STORE，防解压炸弹）。
//! - `build_marketplace`：marketplace.json 索引与 zip 下载同源构建。
//!
//! 桌面差异（相对上游 controller）：无 mcpConnectionRateLimiter（桌面 /mcp
//! 同样无限流）；legacy 空 access_type 的 key 视同 all（与
//! get_allowed_servers 桌面口径一致）。

use std::collections::{BTreeMap, BTreeSet};
use std::io::Write;

use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use unicode_normalization::UnicodeNormalization;

use crate::models::group::Group;
use crate::models::skill::Skill;
use unicode_general_category::{GeneralCategory, get_general_category};

/// 上游 MarketplaceLimit：资源限额超限（HTTP 413）。
#[derive(Debug)]
pub struct MarketplaceLimit;

/// 上游与前端共享的 marketplace 路径前缀（前端 snippet 拼URL 的契约）。
pub const MARKETPLACE_PATH: &str = "/plugins/claude";

const MAX_GROUPS: usize = 256;
const MAX_TOTAL_FILES: usize = 4096;
const MAX_COMPRESSION_RATIO: u64 = 50;
/// 每组/总量字节上限（桌面 skill_archive 同源常量）。
const MAX_SKILL_BYTES: u64 = 16 * 1024 * 1024;

/// UUID 形分组 id（T15.9/T16.3 共用；http_server 与 git 目标存储同源）。
pub fn marketplace_group_id_ok(id: &str) -> bool {
    let b = id.as_bytes();
    if b.len() != 36 {
        return false;
    }
    b.iter().enumerate().all(|(i, &c)| match i {
        8 | 13 | 18 | 23 => c == b'-',
        _ => c.is_ascii_hexdigit(),
    })
}

/// 安装 base URL 归一（上游 marketplaceBase.ts parity + 桌面回环 http 适配）。
pub fn marketplace_base(raw: &str) -> Option<String> {
    if raw.is_empty() || raw.contains(['?', '#', '$']) {
        return None;
    }
    let url = url::Url::parse(raw).ok()?;
    if url.username() != "" || url.password().is_some() {
        return None;
    }
    let host = url.host_str()?;
    let is_loopback = match url.host() {
        Some(url::Host::Ipv4(i)) => i.is_loopback(),
        Some(url::Host::Ipv6(i)) => i.is_loopback(),
        Some(url::Host::Domain(d)) => d.eq_ignore_ascii_case("localhost"),
        None => return None,
    };
    match url.scheme() {
        "https" => {}
        "http" if is_loopback => {}
        _ => return None,
    }
    // 链路本地 / 元数据主机一律拒绝（https 也不例外，对齐上游正则意图）。
    if host.starts_with("169.254.")
        || host.eq_ignore_ascii_case("metadata.google.internal")
        || host
            .trim_start_matches('[')
            .split(']')
            .next()
            .map(|h| h.starts_with("fe8") || h.starts_with("fe9") || h.starts_with("fea") || h.starts_with("feb"))
            .unwrap_or(false)
    {
        return None;
    }
    let mut href = url.to_string();
    while href.ends_with('/') {
        href.pop();
    }
    Some(href)
}

/// 冲突检测键：NFC 归一 + 大写（上游 `path.normalize('NFC').toUpperCase()`）。
fn conflict_key(path: &str) -> String {
    path.nfc().collect::<String>().to_uppercase()
}

// ── T16.3（上游 #1883 marketplaceBase.ts 扩展）──────────────────────────────

/// 插件发布名合法性：≤48、`^[a-z0-9]+(?:-[a-z0-9]+)*$`、Windows 保留名拒。
pub fn valid_plugin_name(value: &str) -> bool {
    value.len() <= 48
        && !value.is_empty()
        && value
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        && !value.starts_with('-')
        && !value.ends_with('-')
        && !value.contains("--")
        && !matches!(
            value,
            "con" | "prn" | "aux" | "nul"
                | "com1" | "com2" | "com3" | "com4" | "com5" | "com6" | "com7" | "com8" | "com9"
                | "lpt1" | "lpt2" | "lpt3" | "lpt4" | "lpt5" | "lpt6" | "lpt7" | "lpt8" | "lpt9"
        )
}

/// 分组发布名：显式 plugin_name 优先；否则分组名 NFKD → 去音符（\p{M}）→
/// 小写 → 非字母数字折叠为 '-' → 截 48 → 去尾 '-'。非法返回空串。
pub fn marketplace_plugin_name(group: &Group) -> String {
    if let Some(explicit) = group.plugin_name.as_deref() {
        return if valid_plugin_name(explicit) {
            explicit.to_string()
        } else {
            String::new()
        };
    }
    let nfkd: String = group.name.nfkd().collect();
    let stripped: String = nfkd
        .chars()
        .filter(|c| get_general_category(*c) != GeneralCategory::NonspacingMark)
        .collect::<String>()
        .to_lowercase()
        .chars()
        .map(|c| if c.is_ascii_lowercase() || c.is_ascii_digit() { c } else { '-' })
        .collect();
    let collapsed = collapsed_hyphens(&stripped);
    let trimmed = collapsed.trim_matches('-');
    let cut: String = trimmed.chars().take(48).collect();
    let cut = cut.trim_end_matches('-').to_string();
    if valid_plugin_name(&cut) { cut } else { String::new() }
}

fn collapsed_hyphens(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut prev_dash = false;
    for c in s.chars() {
        if c == '-' {
            if !prev_dash {
                out.push(c);
            }
            prev_dash = true;
        } else {
            out.push(c);
            prev_dash = false;
        }
    }
    out
}

/// 派生名冲突集合（同名 → 均不发布，上游 conflictingPluginNames）。
pub fn conflicting_plugin_names(groups: &[Group]) -> std::collections::HashSet<String> {
    let mut seen = std::collections::HashSet::new();
    let mut conflicts = std::collections::HashSet::new();
    for g in groups {
        let name = marketplace_plugin_name(g);
        if !name.is_empty() {
            if !seen.insert(name.clone()) {
                conflicts.insert(name);
            }
        }
    }
    conflicts
}

/// 技能路径校验（上游 validateSkillPath 桌面等价）：拒绝空/绝对/逃逸/反斜杠。
fn validate_skill_path(path: &str) -> Result<(), MarketplaceLimit> {
    if path.is_empty()
        || path.starts_with('/')
        || path.contains('\\')
        || path.split('/').any(|seg| seg == ".." || seg.is_empty())
    {
        return Err(MarketplaceLimit);
    }
    Ok(())
}

pub struct PluginSnapshot {
    pub group_id: String,
    pub name: String,
    pub description: String,
    pub mcp_endpoint: String,
    /// 相对路径 → 文件字节（BTreeMap 保证确定性遍历序）。
    pub skills: BTreeMap<String, Vec<u8>>,
}

fn sha256_hex(data: &[u8]) -> String {
    Sha256::digest(data).iter().map(|b| format!("{b:02x}")).collect()
}

/// 逐授权分组构建快照。技能面：skillsDelivery 非 off 的分组，取
/// enabled 且 group_ids 命中的已发布技能（与 /mcp 投递面同口径）。
pub fn build_plugin_snapshots(
    groups: &[Group],
    base: &str,
    library: &SkillLibrary,
) -> Result<Vec<PluginSnapshot>, MarketplaceLimit> {
    if groups.len() > MAX_GROUPS {
        return Err(MarketplaceLimit);
    }
    let mut out = Vec::with_capacity(groups.len());
    let mut remaining_bytes: i64 = 2 * MAX_SKILL_BYTES as i64;
    let mut remaining_files: i64 = MAX_TOTAL_FILES as i64;
    // T16.3：发布名 = plugin_name（派生），派生冲突的分组跳过（不发布）。
    let conflicts = conflicting_plugin_names(groups);
    for group in groups {
        let name = marketplace_plugin_name(group);
        if name.is_empty() || conflicts.contains(&name) {
            continue;
        }
        let delivery = group.skills_delivery.as_deref().unwrap_or("native");
        let description = format!("MCPHub group {}", group.name);
        let mut skills = BTreeMap::new();
        if delivery != "off" {
            let mut paths: BTreeSet<String> = BTreeSet::new();
            let mut directories: BTreeSet<String> = BTreeSet::new();
            let mut bytes: u64 = 0;
            for skill in library.published_for_group(&group.id) {
                let skill_name = skill
                    .name
                    .clone()
                    .unwrap_or_else(|| skill.dir_name.clone());
                for (rel, content) in library.read_files(&skill)? {
                    let path = format!("skills/{skill_name}/{rel}");
                    validate_skill_path(&path)?;
                    let key = conflict_key(&path);
                    if paths.contains(&key) || directories.contains(&key) {
                        return Err(MarketplaceLimit);
                    }
                    let mut idx = 0;
                    while let Some(i) = key[idx..].find('/') {
                        let dir = key[..idx + i].to_string();
                        if paths.contains(&dir) {
                            return Err(MarketplaceLimit);
                        }
                        directories.insert(dir);
                        idx += i + 1;
                    }
                    paths.insert(key);
                    bytes += content.len() as u64;
                    remaining_bytes -= content.len() as i64;
                    remaining_files -= 1;
                    if bytes > MAX_SKILL_BYTES
                        || paths.len() > crate::services::skill_archive::MAX_SKILL_FILES
                        || remaining_bytes < 0
                        || remaining_files < 0
                    {
                        return Err(MarketplaceLimit);
                    }
                    skills.insert(path, content);
                }
            }
        }
        out.push(PluginSnapshot {
            group_id: group.id.clone(),
            name,
            description,
            mcp_endpoint: format!("{base}/mcp/{}", group.id),
            skills,
        });
    }
    Ok(out)
}

/// 技能库读取面（注入以便测试）：已发布技能 + 磁盘文件字节。
pub struct SkillLibrary {
    skills: Vec<Skill>,
    root: std::path::PathBuf,
}

impl SkillLibrary {
    pub fn new(skills: Vec<Skill>, root: std::path::PathBuf) -> Self {
        Self { skills, root }
    }

    fn published_for_group(&self, group_id: &str) -> Vec<&Skill> {
        self.skills
            .iter()
            .filter(|s| {
                s.enabled
                    && s.group_ids
                        .as_ref()
                        .map(|ids| ids.iter().any(|g| g == group_id))
                        .unwrap_or(false)
            })
            .collect()
    }

    /// 读取技能目录全部文件（相对路径 → 字节）。目录缺失/读取失败视为
    /// 快照已变化（上游 "Skill snapshot changed"）。
    fn read_files(&self, skill: &Skill) -> Result<Vec<(String, Vec<u8>)>, MarketplaceLimit> {
        let dir = self.root.join(&skill.dir_name);
        if !dir.is_dir() {
            return Err(MarketplaceLimit);
        }
        let mut out = Vec::new();
        let mut stack = vec![dir.clone()];
        while let Some(d) = stack.pop() {
            let Ok(read) = std::fs::read_dir(&d) else {
                return Err(MarketplaceLimit);
            };
            for entry in read.flatten() {
                let p = entry.path();
                if p.is_dir() {
                    stack.push(p);
                } else if p.is_file() {
                    let rel = p
                        .strip_prefix(&dir)
                        .map(|r| r.to_string_lossy().replace('\\', "/"))
                        .unwrap_or_default();
                    let bytes = std::fs::read(&p).map_err(|_| MarketplaceLimit)?;
                    out.push((rel, bytes));
                }
            }
        }
        out.sort_by(|a, b| a.0.cmp(&b.0));
        Ok(out)
    }
}

fn json_bytes(value: &Value) -> Vec<u8> {
    let mut b = serde_json::to_vec(value).expect("json serialize");
    b.push(b'\n');
    b
}

/// 共享插件元数据（上游 formats/metadata.ts parity）：digest 覆盖
/// [name, description, 排序 [path, sha256]]，版本 `1.0.0-snapshot.h+24`。
pub fn plugin_metadata(snapshot: &PluginSnapshot, files: &BTreeMap<String, Vec<u8>>) -> Value {
    let digest_input = json_bytes(&json!([
        snapshot.name,
        snapshot.description,
        files.iter().map(|(p, c)| vec![p.clone(), sha256_hex(c)]).collect::<Vec<Vec<String>>>(),
    ]));
    let digest = sha256_hex(&digest_input);
    json!({
        "name": snapshot.name,
        "version": format!("1.0.0-snapshot.h{}", &digest[..24]),
        "description": snapshot.description,
        "author": { "name": "MCPHub" },
    })
}

/// 构建 Claude 插件文件面 + 元数据（上游 formats/claude.ts parity）。
/// header = None（OAuth 优先）时省略静态凭据头，让客户端 401 后发现 OAuth。
pub fn build_claude_plugin(
    snapshot: &PluginSnapshot,
    header: Option<&str>,
) -> (Value, BTreeMap<String, Vec<u8>>) {
    let mut files = snapshot.skills.clone();
    let mut server = json!({
        "type": "http",
        "url": snapshot.mcp_endpoint,
    });
    if let Some(h) = header {
        server["headers"] = json!({ h: "******" });
    }
    files.insert(
        ".mcp.json".to_string(),
        json_bytes(&json!({
            "mcpServers": {
                snapshot.name.clone(): server
            }
        })),
    );
    let metadata = plugin_metadata(snapshot, &files);
    files.insert(".claude-plugin/plugin.json".to_string(), json_bytes(&metadata));
    (metadata, files)
}

/// Codex 插件面（上游 formats/codex.ts parity）：Codex 便携 mcp.json 读取器
/// 丢弃 bearer 凭据，故用其原生 config（bearer_token_env_var / env_http_headers）。
pub fn build_codex_plugin(
    snapshot: &PluginSnapshot,
    header: Option<&str>,
) -> (Value, BTreeMap<String, Vec<u8>>) {
    let mut files = snapshot.skills.clone();
    let auth = match header {
        None => json!({}),
        Some(h) if h.eq_ignore_ascii_case("authorization") => {
            json!({ "bearer_token_env_var": "MCPHUB_TOKEN" })
        }
        Some(h) => json!({ "env_http_headers": { h: "MCPHUB_AUTH_HEADER" } }),
    };
    let mut server = serde_json::Map::new();
    server.insert("type".into(), json!("http"));
    server.insert("url".into(), json!(snapshot.mcp_endpoint));
    if let Some(v) = auth.get("bearer_token_env_var") {
        server.insert("bearer_token_env_var".into(), v.clone());
    }
    if let Some(v) = auth.get("env_http_headers") {
        server.insert("env_http_headers".into(), v.clone());
    }
    files.insert(
        ".mcp.json".to_string(),
        json_bytes(&json!({
            "mcpServers": {
                snapshot.name.clone(): server
            }
        })),
    );
    let metadata = plugin_metadata(snapshot, &files);
    let mut plugin_json = metadata.clone();
    plugin_json["mcpServers"] = json!("./.mcp.json");
    files.insert(".codex-plugin/plugin.json".to_string(), json_bytes(&plugin_json));
    (metadata, files)
}

/// Git 保留文件名拒（上游 distributions/git.ts）：路径任一段（NFKC + 去 \p{Cf}
/// 格式字符后）命中 .git* / git~1 → InvalidGitPath。
#[derive(Debug)]
pub struct InvalidGitPath;

fn is_reserved_git_segment(seg: &str) -> bool {
    let cleaned: String = seg
        .nfkc()
        .filter(|c| get_general_category(*c) != GeneralCategory::Format)
        .collect::<String>()
        .to_lowercase();
    cleaned == "git~1"
        || cleaned == ".git"
        || cleaned == ".gitattributes"
        || cleaned == ".gitignore"
        || cleaned == ".gitmodules"
}

/// Git 市场文件面（上游 distributions/git.ts parity）：plugins/claude|codex
/// 双插件面 + 双 marketplace.json + README.md。
pub fn build_git_marketplace(
    snapshot: &PluginSnapshot,
    header: Option<&str>,
) -> Result<BTreeMap<String, Vec<u8>>, InvalidGitPath> {
    for path in snapshot.skills.keys() {
        if path.split('/').any(is_reserved_git_segment) {
            return Err(InvalidGitPath);
        }
    }
    let mut files = BTreeMap::new();
    let name = &snapshot.name;
    let catalog = format!("mcphub-{name}");
    let (claude_meta, claude_files) = build_claude_plugin(snapshot, header);
    let (_codex_meta, codex_files) = build_codex_plugin(snapshot, header);
    for (client, plugin_files) in [("claude", claude_files), ("codex", codex_files)] {
        for (path, bytes) in plugin_files {
            files.insert(format!("plugins/{client}/{name}/{path}"), bytes);
        }
    }
    let mut claude_entry = claude_meta.clone();
    claude_entry["source"] = json!(format!("./plugins/claude/{name}"));
    files.insert(
        ".claude-plugin/marketplace.json".to_string(),
        json_bytes(&json!({
            "name": catalog,
            "owner": { "name": "MCPHub" },
            "plugins": [claude_entry],
        })),
    );
    files.insert(
        ".agents/plugins/marketplace.json".to_string(),
        json_bytes(&json!({
            "name": catalog,
            "plugins": [{
                "name": name,
                "source": { "source": "local", "path": format!("./plugins/codex/{name}") },
                "category": "Productivity",
                "policy": { "installation": "AVAILABLE", "authentication": "ON_INSTALL" },
            }],
        })),
    );
    let auth_instructions = match header {
        None => "Sign in with OAuth when prompted in Codex or use /mcp in Claude Code.",
        Some(h) if h.eq_ignore_ascii_case("authorization") => {
            "Set MCPHUB_TOKEN to your own group key outside Git before starting Claude Code or Codex."
        }
        Some(_) => "Set MCPHUB_TOKEN to your group key for Claude Code. For Codex, set MCPHUB_AUTH_HEADER to the full ******",
    };
    files.insert(
        "README.md".to_string(),
        format!(
            "# {catalog}\n\nKeep this repository private. All readers can access published Skills and Git history.\n{auth_instructions}\n\nAdd this repository as a marketplace and install {name}@{catalog}.\nAfter the administrator publishes a new version, refresh the marketplace and update the plugin in your client.\n",
        )
        .into_bytes(),
    );
    Ok(files)
}

fn pack(files: &BTreeMap<String, Vec<u8>>, store_only: bool) -> Vec<u8> {
    let mut buf = std::io::Cursor::new(Vec::new());
    {
        let mut w = zip::ZipWriter::new(&mut buf);
        let method = if store_only {
            zip::CompressionMethod::Stored
        } else {
            zip::CompressionMethod::Deflated
        };
        // 固定时间戳（2000-01-01）：同内容同 zip 字节 → sha256 稳定。
        let opts = zip::write::SimpleFileOptions::default()
            .compression_method(method)
            .last_modified_time(
                zip::DateTime::from_date_and_time(2000, 1, 1, 0, 0, 0)
                    .expect("fixed zip timestamp"),
            )
            .unix_permissions(0o644);
        for (path, content) in files {
            w.start_file(path.as_str(), opts).expect("zip entry");
            w.write_all(content).expect("zip write");
        }
        w.finish().expect("zip finish");
    }
    buf.into_inner()
}

/// 确定性 zip + sha256；压缩比超限回退 STORE（防解压炸弹，上游 parity）。
pub fn build_plugin_archive(files: &BTreeMap<String, Vec<u8>>) -> (Vec<u8>, String) {
    let mut zip = pack(files, false);
    let total: u64 = files.values().map(|c| c.len() as u64).sum();
    if total > zip.len() as u64 * MAX_COMPRESSION_RATIO {
        zip = pack(files, true);
    }
    let sha = sha256_hex(&zip);
    (zip, sha)
}

pub enum MarketplaceResponse {
    /// marketplace.json 索引。
    Index(Value),
    /// 命中 digest 的 zip 字节。
    Zip(Vec<u8>),
    /// digest 不匹配（404）。
    NotFound,
}

/// 索引与下载同源构建（上游 distributions/claudeHttp.ts parity）。
pub fn build_marketplace(
    groups: &[Group],
    base: &str,
    header: Option<&str>,
    library: &SkillLibrary,
    download: Option<&str>,
) -> Result<MarketplaceResponse, MarketplaceLimit> {
    let mut plugins = Vec::new();
    for snapshot in build_plugin_snapshots(groups, base, library)? {
        let (metadata, files) = build_claude_plugin(&snapshot, header);
        let (zip, sha256) = build_plugin_archive(&files);
        if let Some(want) = download {
            return Ok(if want == sha256 {
                MarketplaceResponse::Zip(zip)
            } else {
                MarketplaceResponse::NotFound
            });
        }
        let mut entry = metadata;
        entry["source"] = json!({
            "source": "archive",
            "url": format!("{base}{MARKETPLACE_PATH}/{}/{}.zip", snapshot.group_id, sha256),
            "sha256": sha256,
        });
        plugins.push(entry);
    }
    Ok(MarketplaceResponse::Index(json!({
        "name": "mcphub",
        "owner": { "name": "MCPHub" },
        "metadata": { "description": "MCPHub groups and published Skills" },
        "plugins": plugins,
    })))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn group(id: &str, name: &str, delivery: Option<&str>) -> Group {
        Group {
            id: id.to_string(),
            name: name.to_string(),
            description: None,
            instructions: None,
            servers: Vec::new(),
            created_at: String::new(),
            owner: None,
            visibility: "public".to_string(),
            shared_with_users: None,
            shared_with_user_groups: None,
            skills_delivery: delivery.map(String::from),
            plugin_name: None,
        }
    }

    fn skill(id: &str, dir: &str, name: &str, group_ids: Vec<String>) -> Skill {
        Skill {
            id: id.to_string(),
            dir_name: dir.to_string(),
            name: Some(name.to_string()),
            description: Some("d".to_string()),
            source_agent: None,
            source_path: None,
            created_at: None,
            exports: Vec::new(),
            owner: "admin".to_string(),
            visibility: "private".to_string(),
            shared_with_users: None,
            shared_with_user_groups: None,
            group_ids: Some(group_ids),
            enabled: true,
            global_publish: false,
        }
    }

    fn library_with(dir: &std::path::Path, entries: &[(&str, &[u8])]) -> SkillLibrary {
        for (rel, content) in entries {
            let p = dir.join(rel);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(p, content).unwrap();
        }
        SkillLibrary::new(
            vec![skill("s1", "alpha", "alpha", vec!["g1".to_string()])],
            dir.to_path_buf(),
        )
    }

    #[test]
    fn marketplace_base_accepts_https_and_loopback_http() {
        assert_eq!(
            marketplace_base("https://hub.example.com/"),
            Some("https://hub.example.com".to_string())
        );
        assert_eq!(
            marketplace_base("http://localhost:23333/"),
            Some("http://localhost:23333".to_string())
        );
        assert_eq!(
            marketplace_base("http://127.0.0.1:23333"),
            Some("http://127.0.0.1:23333".to_string())
        );
    }

    #[test]
    fn marketplace_base_rejects_unsafe_inputs() {
        assert_eq!(marketplace_base(""), None);
        assert_eq!(marketplace_base("https://hub.example.com/?a=1"), None);
        assert_eq!(marketplace_base("https://u:p@hub.example.com"), None);
        assert_eq!(marketplace_base("http://hub.example.com"), None);
        assert_eq!(marketplace_base("https://169.254.1.1"), None);
        assert_eq!(marketplace_base("https://metadata.google.internal"), None);
        assert_eq!(marketplace_base("https://[fe80::1]"), None);
        assert_eq!(marketplace_base("not a url"), None);
    }

    #[test]
    fn snapshots_build_with_skills_and_endpoint() {
        let tmp = std::env::temp_dir().join(format!("mkt-snap-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        let lib = library_with(&tmp, &[("alpha/SKILL.md", b"# hi" as &[u8])]);
        let groups = vec![group("g1", "G1", Some("tools"))];
        let snaps = build_plugin_snapshots(&groups, "http://localhost:23333", &lib).unwrap();
        assert_eq!(snaps.len(), 1);
        assert_eq!(snaps[0].name, "g1"); // 派生自分组名 "G1"
        assert_eq!(snaps[0].mcp_endpoint, "http://localhost:23333/mcp/g1");
        assert!(snaps[0].skills.contains_key("skills/alpha/SKILL.md"));
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn delivery_off_group_yields_empty_skills() {
        let tmp = std::env::temp_dir().join(format!("mkt-off-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        let lib = library_with(&tmp, &[("alpha/SKILL.md", b"# hi" as &[u8])]);
        let groups = vec![group("g1", "G1", Some("off"))];
        let snaps = build_plugin_snapshots(&groups, "http://localhost:23333", &lib).unwrap();
        assert!(snaps[0].skills.is_empty());
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn digest_and_zip_are_deterministic() {
        let tmp = std::env::temp_dir().join(format!("mkt-det-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        let lib = library_with(&tmp, &[("alpha/SKILL.md", b"# hi" as &[u8])]);
        let groups = vec![group("g1", "G1", Some("native"))];
        let (meta, files) = build_claude_plugin(&build_plugin_snapshots(&groups, "https://h", &lib).unwrap()[0], Some("Authorization"));
        assert!(meta["version"].as_str().unwrap().starts_with("1.0.0-snapshot.h"));
        let (zip1, sha1) = build_plugin_archive(&files);
        let (zip2, sha2) = build_plugin_archive(&files);
        assert_eq!(zip1, zip2);
        assert_eq!(sha1, sha2);
        // 索引 source.url 引用同一 sha256。
        let resp = build_marketplace(&groups, "https://h", Some("Authorization"), &lib, None).unwrap();
        match resp {
            MarketplaceResponse::Index(v) => {
                assert_eq!(v["plugins"][0]["source"]["sha256"], sha1.as_str());
            }
            _ => panic!("expected index"),
        }
        // 下载命中 digest。
        assert!(matches!(
            build_marketplace(&groups, "https://h", Some("Authorization"), &lib, Some(&sha1)).unwrap(),
            MarketplaceResponse::Zip(_)
        ));
        assert!(matches!(
            build_marketplace(&groups, "https://h", Some("Authorization"), &lib, Some("deadbeef")).unwrap(),
            MarketplaceResponse::NotFound
        ));
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn path_conflicts_fail_closed() {
        let tmp = std::env::temp_dir().join(format!("mkt-conf-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(tmp.join("alpha")).unwrap();
        std::fs::create_dir_all(tmp.join("alpha2")).unwrap();
        std::fs::write(tmp.join("alpha/SKILL.md"), b"1").unwrap();
        std::fs::write(tmp.join("alpha2/SKILL.md"), b"2").unwrap();
        // 两个技能名仅大小写不同 → NFC+大写冲突键相同 → fail closed。
        let lib = SkillLibrary::new(
            vec![
                skill("s1", "alpha", "alpha", vec!["g1".to_string()]),
                skill("s2", "alpha2", "Alpha", vec!["g1".to_string()]),
            ],
            tmp.clone(),
        );
        let groups = vec![group("g1", "G1", Some("native"))];
        assert!(build_plugin_snapshots(&groups, "https://h", &lib).is_err());
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn validate_skill_path_rejects_escape() {
        assert!(validate_skill_path("skills/a/SKILL.md").is_ok());
        assert!(validate_skill_path("../evil").is_err());
        assert!(validate_skill_path("/abs").is_err());
        assert!(validate_skill_path("a//b").is_err());
        assert!(validate_skill_path("a\\b").is_err());
    }

    // ── T16.3：插件命名 ────────────────────────────────────────────────────

    #[test]
    fn valid_plugin_name_rules() {
        assert!(valid_plugin_name("dev-tools"));
        assert!(valid_plugin_name("a1"));
        assert!(!valid_plugin_name("Dev"));
        assert!(!valid_plugin_name("-lead"));
        assert!(!valid_plugin_name("trail-"));
        assert!(!valid_plugin_name("a--b"));
        assert!(!valid_plugin_name("con"));
        assert!(!valid_plugin_name("com1"));
        assert!(!valid_plugin_name(&"x".repeat(49)));
    }

    #[test]
    fn marketplace_plugin_name_derives_and_prefers_explicit() {
        let mut g = group("g1", "Dev Tools!", Some("native"));
        assert_eq!(marketplace_plugin_name(&g), "dev-tools");
        g.plugin_name = Some("custom-name".to_string());
        assert_eq!(marketplace_plugin_name(&g), "custom-name");
        g.plugin_name = Some("Bad Name".to_string());
        assert_eq!(marketplace_plugin_name(&g), "");
        // 音符剥离：Café → cafe
        let mut g2 = group("g2", "Café", None);
        g2.plugin_name = None;
        assert_eq!(marketplace_plugin_name(&g2), "cafe");
    }

    #[test]
    fn conflicting_names_detected() {
        let mut a = group("g1", "Team A", None);
        let mut b = group("g2", "team a", None);
        a.plugin_name = None;
        b.plugin_name = None;
        let conflicts = conflicting_plugin_names(&[a.clone(), b.clone()]);
        assert!(conflicts.contains("team-a"));
        b.name = "Team B".to_string();
        assert!(conflicting_plugin_names(&[a, b]).is_empty());
    }

    #[test]
    fn git_marketplace_builds_dual_plugin_surface() {
        let tmp = std::env::temp_dir().join(format!("mkt-git-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        let lib = library_with(&tmp, &[("alpha/SKILL.md", b"# hi" as &[u8])]);
        let groups = vec![group("g1", "G1", Some("native"))];
        let snaps = build_plugin_snapshots(&groups, "https://h", &lib).unwrap();
        let files = build_git_marketplace(&snaps[0], Some("Authorization")).unwrap();
        assert!(files.contains_key("plugins/claude/g1/.mcp.json"));
        assert!(files.contains_key("plugins/codex/g1/.mcp.json"));
        assert!(files.contains_key(".claude-plugin/marketplace.json"));
        assert!(files.contains_key(".agents/plugins/marketplace.json"));
        assert!(files.contains_key("README.md"));
        let claude_mcp = String::from_utf8(files["plugins/claude/g1/.mcp.json"].clone()).unwrap();
        assert!(claude_mcp.contains("\"Authorization\":\"******\""));
        let codex_mcp = String::from_utf8(files["plugins/codex/g1/.mcp.json"].clone()).unwrap();
        assert!(codex_mcp.contains("bearer_token_env_var"));
        // OAuth 优先（header=None）：省略静态凭据头。
        let files_oauth = build_git_marketplace(&snaps[0], None).unwrap();
        let claude_oauth =
            String::from_utf8(files_oauth["plugins/claude/g1/.mcp.json"].clone()).unwrap();
        assert!(!claude_oauth.contains("******"));
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn git_marketplace_rejects_reserved_git_paths() {
        let tmp = std::env::temp_dir().join(format!("mkt-gitp-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        let lib = library_with(&tmp, &[("alpha/.gitignore", b"x" as &[u8])]);
        let groups = vec![group("g1", "G1", Some("native"))];
        let snaps = build_plugin_snapshots(&groups, "https://h", &lib).unwrap();
        assert!(build_git_marketplace(&snaps[0], Some("Authorization")).is_err());
        let _ = std::fs::remove_dir_all(&tmp);
    }
}
