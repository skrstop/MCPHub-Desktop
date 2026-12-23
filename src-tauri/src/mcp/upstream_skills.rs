//! 上游 #1787：streamable-http 服务器直连路由的上游 Skills 代理协议客户端。
//!
//! 上游 `upstreamSkills.ts`（179 行）的 Rust 复刻：zod schema 一对一映射为
//! serde + 类型化校验纯函数；运行时部分基于池内 McpClient 的自定义请求通道。
//! 为单个 stateless 请求构建，不跨请求保留 manifest 或 URI→服务器映射。
//!
//! 桌面偏离（已记录）：上游经 getContentPolicy + resources[target].enabled
//! 做内容策略/资源白名单门禁——桌面无对应机制，直连路由本身已按 scope 鉴权
//! （bearer/scope filters），故省略该层。

use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};

pub const SKILLS_EXTENSION_ID: &str = "io.modelcontextprotocol/skills";

/// 上游 hostedSkillCatalog 常量（桌面 skill_archive 同值）。
pub const MAX_SKILL_BYTES: u64 = crate::services::skill_archive::MAX_SKILL_BYTES;
pub const MAX_SKILL_FILES: usize = crate::services::skill_archive::MAX_SKILL_FILES;

const MAX_URI_LEN: usize = 16384;
const MAX_LIST_PAGES: usize = 32;

fn validate_uri(uri: &str) -> Result<(), String> {
    if uri.is_empty() {
        return Err("uri must not be empty".into());
    }
    if uri.len() > MAX_URI_LEN {
        return Err("uri exceeds 16384 bytes".into());
    }
    Ok(())
}

// ── zod schema 一对一映射（serde + 手写校验） ─────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct SkillFile {
    pub uri: String,
    pub size: u64,
    /// `sha256:<64 hex>`
    pub digest: String,
}

fn validate_file(file: &SkillFile) -> Result<(), String> {
    validate_uri(&file.uri)?;
    if file.size > MAX_SKILL_BYTES {
        return Err(format!("file {} exceeds MAX_SKILL_BYTES", file.uri));
    }
    let digest_ok = file.digest.strip_prefix("sha256:").is_some_and(|hex| {
        hex.len() == 64 && hex.bytes().all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
    });
    if !digest_ok {
        return Err(format!("file {} has invalid digest", file.uri));
    }
    Ok(())
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct SkillFrontmatter {
    pub name: String,
    pub description: String,
}

/// `resources: 'dynamic' | SkillFile[]`（zod union）。
#[derive(Debug, Clone, PartialEq)]
pub enum SkillResources {
    Dynamic,
    Files(Vec<SkillFile>),
}

impl<'de> Deserialize<'de> for SkillResources {
    fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        let v = Value::deserialize(d)?;
        if v == serde_json::json!("dynamic") {
            return Ok(SkillResources::Dynamic);
        }
        let files = serde_json::from_value::<Vec<SkillFile>>(v)
            .map_err(serde::de::Error::custom)?;
        if files.len() > MAX_SKILL_FILES {
            return Err(serde::de::Error::custom(format!(
                "resources exceed MAX_SKILL_FILES ({MAX_SKILL_FILES})"
            )));
        }
        Ok(SkillResources::Files(files))
    }
}

impl Serialize for SkillResources {
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        match self {
            SkillResources::Dynamic => s.serialize_str("dynamic"),
            SkillResources::Files(files) => files.serialize(s),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct SkillEntry {
    pub uri: String,
    pub frontmatter: SkillFrontmatter,
    pub resources: SkillResources,
}

impl SkillEntry {
    /// zod `.refine`：非 dynamic 时——文件含自身 uri、无重复、全部位于
    /// 技能前缀下、总字节 ≤ MAX_SKILL_BYTES。
    pub fn validate(&self) -> Result<(), String> {
        validate_uri(&self.uri)?;
        if !self.uri.ends_with("/SKILL.md") {
            return Err(format!("skill uri {} must end with /SKILL.md", self.uri));
        }
        let files = match &self.resources {
            SkillResources::Dynamic => return Ok(()),
            SkillResources::Files(f) => f,
        };
        let prefix = &self.uri[..self.uri.len() - "SKILL.md".len()];
        let mut names = std::collections::HashSet::new();
        let mut total: u64 = 0;
        for item in files {
            validate_file(item)?;
            if !names.insert(item.uri.as_str()) {
                return Err(format!("duplicate resource uri {}", item.uri));
            }
            if !item.uri.starts_with(prefix) {
                return Err(format!("resource {} escapes skill prefix", item.uri));
            }
            total += item.size;
        }
        if !names.contains(self.uri.as_str()) {
            return Err("resources must include the SKILL.md entry itself".into());
        }
        if total > MAX_SKILL_BYTES {
            return Err("resources total exceeds MAX_SKILL_BYTES".into());
        }
        Ok(())
    }

    /// 该条目涉及的全部文件 uri（dynamic = 仅 SKILL.md 自身）。
    pub fn file_uris(&self) -> Vec<&str> {
        match &self.resources {
            SkillResources::Dynamic => vec![self.uri.as_str()],
            SkillResources::Files(f) => {
                let mut v: Vec<&str> = f.iter().map(|x| x.uri.as_str()).collect();
                v.push(self.uri.as_str());
                v
            }
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct SkillListing {
    pub skills: Vec<SkillEntry>,
    #[serde(rename = "nextCursor")]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next_cursor: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct DirectoryPage {
    pub resources: Vec<DirectoryEntry>,
    #[serde(rename = "nextCursor")]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next_cursor: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct DirectoryEntry {
    pub uri: String,
    pub name: String,
}

/// 上游 `unavailable()`：-32602 语义的类型化错误。
pub fn unavailable_error() -> rmcp::ErrorData {
    rmcp::ErrorData::new(
        rmcp::model::ErrorCode::INVALID_PARAMS,
        "Unknown Skill or resource",
        None,
    )
}

/// 上游 `hasFreshAuthorizationUrl` 无关；此处为 listing/get/directory 的
/// 解析 + 校验入口（纯函数，可单测）。
pub fn parse_listing(v: Value) -> Result<SkillListing, String> {
    let listing: SkillListing =
        serde_json::from_value(v).map_err(|e| format!("invalid skills/list result: {e}"))?;
    for entry in &listing.skills {
        entry
            .validate()
            .map_err(|e| format!("invalid skill entry {}: {e}", entry.uri))?;
    }
    Ok(listing)
}

pub fn parse_skill_get(v: Value, expected_uri: &str) -> Result<SkillEntry, String> {
    #[derive(Deserialize)]
    struct Wrapper {
        skill: SkillEntry,
    }
    let w: Wrapper =
        serde_json::from_value(v).map_err(|e| format!("invalid skills/get result: {e}"))?;
    if w.skill.uri != expected_uri {
        return Err("skills/get returned a different uri".into());
    }
    w.skill.validate()?;
    Ok(w.skill)
}

pub fn parse_directory(v: Value) -> Result<DirectoryPage, String> {
    serde_json::from_value(v).map_err(|e| format!("invalid resources/directory/read result: {e}"))
}

/// 上游 `read` 的完整性校验（纯函数）：manifest 非 dynamic 时，内容字节数
/// 与 sha256 摘要必须与声明一致；不一致 → -32603。
pub fn verify_file_integrity(
    entry: &SkillEntry,
    target: &str,
    bytes: &[u8],
) -> Result<(), rmcp::ErrorData> {
    let SkillResources::Files(files) = &entry.resources else {
        return Ok(());
    };
    let expected = files.iter().find(|f| f.uri == target);
    let digest = {
        let mut h = Sha256::new();
        h.update(bytes);
        format!("sha256:{}", {
            let out = h.finalize();
            out.iter().map(|b| format!("{b:02x}")).collect::<String>()
        })
    };
    match expected {
        Some(f) if f.size == bytes.len() as u64 && f.digest == digest => Ok(()),
        _ => Err(rmcp::ErrorData::new(
            rmcp::model::ErrorCode::INTERNAL_ERROR,
            "Upstream Skill file integrity check failed",
            None,
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const MD: &str = "sha256:0000000000000000000000000000000000000000000000000000000000000000";

    fn file(uri: &str, size: u64) -> Value {
        json!({ "uri": uri, "size": size, "digest": MD })
    }

    fn entry(uri: &str, resources: Value) -> Value {
        json!({
            "uri": uri,
            "frontmatter": { "name": "demo", "description": "d" },
            "resources": resources
        })
    }

    #[test]
    fn listing_accepts_valid_entries() {
        let v = json!({ "skills": [entry("skill://a/SKILL.md", json!([file("skill://a/SKILL.md", 3)]))], "nextCursor": "c1" });
        let l = parse_listing(v).unwrap();
        assert_eq!(l.skills.len(), 1);
        assert_eq!(l.next_cursor.as_deref(), Some("c1"));
    }

    #[test]
    fn listing_rejects_bad_uri_prefix_or_missing_self() {
        // 资源逃逸技能前缀
        let bad = json!({ "skills": [entry("skill://a/SKILL.md", json!([file("skill://b/x.txt", 3), file("skill://a/SKILL.md", 1)]))] });
        assert!(parse_listing(bad).is_err());
        // 缺自身 SKILL.md
        let missing_self = json!({ "skills": [entry("skill://a/SKILL.md", json!([file("skill://a/x.txt", 3)]))] });
        assert!(parse_listing(missing_self).is_err());
        // 重复 uri
        let dup = json!({ "skills": [entry("skill://a/SKILL.md", json!([file("skill://a/SKILL.md", 1), file("skill://a/SKILL.md", 1)]))] });
        assert!(parse_listing(dup).is_err());
    }

    #[test]
    fn listing_rejects_non_skill_uri_and_bad_digest() {
        let not_skill = json!({ "skills": [entry("skill://a/other.md", json!("dynamic"))] });
        assert!(parse_listing(not_skill).is_err());
        let bad_digest = json!({ "skills": [entry("skill://a/SKILL.md", json!([{
            "uri": "skill://a/SKILL.md", "size": 1, "digest": "sha256:XYZ"
        }]))] });
        assert!(parse_listing(bad_digest).is_err());
    }

    #[test]
    fn dynamic_resources_pass_without_files() {
        let v = json!({ "skills": [entry("skill://a/SKILL.md", json!("dynamic"))] });
        assert!(parse_listing(v).is_ok());
    }

    #[test]
    fn resources_over_max_files_rejected() {
        let files: Vec<Value> = (0..=MAX_SKILL_FILES)
            .map(|i| file(format!("skill://a/f{i}.txt").as_str(), 1))
            .chain(std::iter::once(file("skill://a/SKILL.md", 1)))
            .collect();
        let v = json!({ "skills": [entry("skill://a/SKILL.md", Value::Array(files))] });
        assert!(parse_listing(v).is_err());
    }

    #[test]
    fn skill_get_uri_mismatch_rejected() {
        let v = json!({ "skill": entry("skill://b/SKILL.md", json!("dynamic")) });
        assert!(parse_skill_get(v, "skill://a/SKILL.md").is_err());
    }

    #[test]
    fn integrity_check_detects_size_and_digest_drift() {
        let e = SkillEntry {
            uri: "skill://a/SKILL.md".into(),
            frontmatter: SkillFrontmatter { name: "n".into(), description: "d".into() },
            resources: SkillResources::Files(vec![SkillFile {
                uri: "skill://a/SKILL.md".into(),
                size: 3,
                digest: {
                    use sha2::{Digest, Sha256};
                    let mut h = Sha256::new();
                    h.update(b"abc");
                    format!("sha256:{}", h.finalize().iter().map(|b| format!("{b:02x}")).collect::<String>())
                },
            }]),
        };
        assert!(verify_file_integrity(&e, "skill://a/SKILL.md", b"abc").is_ok());
        assert!(verify_file_integrity(&e, "skill://a/SKILL.md", b"abcd").is_err());
        assert!(verify_file_integrity(&e, "skill://a/SKILL.md", b"abd").is_err());
        // dynamic 条目不做完整性校验
        let mut dyn_e = e.clone();
        dyn_e.resources = SkillResources::Dynamic;
        assert!(verify_file_integrity(&dyn_e, "skill://a/SKILL.md", b"whatever").is_ok());
    }

    #[test]
    fn directory_page_parses() {
        let v = json!({ "resources": [ { "uri": "skill://a/sub", "name": "sub" } ], "nextCursor": null });
        let p = parse_directory(v).unwrap();
        assert_eq!(p.resources.len(), 1);
        assert!(p.next_cursor.is_none());
    }
}

// ── 运行时代理（直连路由 per-request 构建） ───────────────────────────────

use std::sync::Arc;
use tokio::sync::Mutex;

use crate::mcp::client::McpClient;

/// 池内共享客户端句柄出口（upstream_skills 专用；避免把 Arc 类型渗入
/// pool 公共 API）。
pub(crate) async fn pooled_client(server_name: &str) -> Option<Arc<Mutex<McpClient>>> {
    crate::mcp::pool::pooled_client_arc(server_name).await
}

/// 直连路由上游 Skills 代理（上游 `upstreamSkills()` 运行时半部）。
/// 为单个 stateless 请求构建；门禁不过 → None（调用方回退本地目录）。
pub struct UpstreamSkillsProxy {
    client: Arc<Mutex<McpClient>>,
    directory_read: bool,
}

impl UpstreamSkillsProxy {
    /// 门禁（上游 upstreamSkills() 前置条件逐条对齐，桌面映射见各注释）。
    pub async fn for_direct_route(server_name: &str) -> Option<Self> {
        let cfg = crate::services::server_service::get_by_name(server_name)
            .await
            .ok()
            .flatten()?;
        // DB 当前配置仍启用且未关闭代理（上游 current.proxySkills/enabled 检查）。
        if cfg.enabled == false || cfg.proxy_skills == Some(false) {
            return None;
        }
        // 上游 requiresRequestCredentials / perSessionClient / passthroughHeaders
        // 排除项：桌面 per_session_client 与 passthrough_headers 有对应面。
        if cfg.per_session_client == Some(true) {
            return None;
        }
        if cfg.passthrough_headers.as_ref().is_some_and(|h| !h.is_empty()) {
            return None;
        }
        let client = pooled_client(server_name).await?;
        let guard = client.lock().await;
        // 共享连接 + modern 协议 + upstream 广告 skills 扩展 + resources 能力。
        if !guard.is_connected() || !guard.upstream_modern() || !guard.upstream_supports_resources()
        {
            return None;
        }
        let extensions = guard.server_capability_extensions()?;
        let advertised = extensions.get(SKILLS_EXTENSION_ID)?;
        if !advertised.is_object() {
            return None;
        }
        let directory_read = advertised
            .get("directoryRead")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        drop(guard);
        Some(Self {
            client,
            directory_read,
        })
    }

    pub fn directory_read(&self) -> bool {
        self.directory_read
    }

    async fn request(&self, method: &str, params: Value) -> Result<Value, rmcp::ErrorData> {
        let guard = self.client.lock().await;
        guard
            .custom_request(method, params)
            .await
            .map_err(|e| rmcp::ErrorData::new(
                rmcp::model::ErrorCode::INTERNAL_ERROR,
                format!("{} failed: {e}", method),
                None,
            ))
    }

    /// skills/list（分页 nextCursor 透传；结果经 parse_listing 校验）。
    pub async fn list(&self, cursor: Option<&str>) -> Result<Value, rmcp::ErrorData> {
        let mut params = serde_json::Map::new();
        if let Some(c) = cursor {
            params.insert("cursor".into(), Value::String(c.to_string()));
        }
        let raw = self
            .request("skills/list", Value::Object(params))
            .await?;
        let listing = parse_listing(raw).map_err(|e| {
            rmcp::ErrorData::new(rmcp::model::ErrorCode::INTERNAL_ERROR, e, None)
        })?;
        // 上游 cache 语义：ttlMs 0 + cacheScope private。
        Ok(serde_json::json!({
            "skills": listing.skills,
            "nextCursor": listing.next_cursor,
            "ttlMs": 0,
            "cacheScope": "private",
        }))
    }

    /// skills/get（uri 一致性 + manifest 校验后返回）。
    pub async fn get(&self, uri: &str) -> Result<Value, rmcp::ErrorData> {
        let raw = self
            .request("skills/get", serde_json::json!({ "uri": uri }))
            .await?;
        let skill = parse_skill_get(raw, uri).map_err(|_| unavailable_error())?;
        Ok(serde_json::json!({
            "skill": skill,
            "ttlMs": 0,
            "cacheScope": "private",
        }))
    }

    /// resources/directory/read（仅 upstream 声明 directoryRead 时可用）。
    pub async fn read_directory(
        &self,
        uri: &str,
        cursor: Option<&str>,
    ) -> Result<Value, rmcp::ErrorData> {
        if !self.directory_read {
            return Err(unavailable_error());
        }
        let mut params = serde_json::json!({ "uri": uri });
        if let Some(c) = cursor {
            params["cursor"] = Value::String(c.to_string());
        }
        let raw = self.request("resources/directory/read", params).await?;
        let page = parse_directory(raw).map_err(|_| unavailable_error())?;
        Ok(serde_json::json!({
            "resources": page.resources,
            "nextCursor": page.next_cursor,
            "ttlMs": 0,
            "cacheScope": "private",
        }))
    }

    /// 在 skills 分页中定位 target（SKILL.md uri 或其清单内文件 uri）。
    /// 上游 `find()`：最多 32 页，cursor 环检测。找不到 → None（调用方
    /// 决定回退或 unavailable）。
    async fn find(&self, target: &str) -> Option<SkillEntry> {
        let mut cursor: Option<String> = None;
        let mut visited = std::collections::HashSet::new();
        for _ in 0..MAX_LIST_PAGES {
            let page = self.list(cursor.as_deref()).await.ok()?;
            let listing: SkillListing = serde_json::from_value(
                serde_json::json!({ "skills": page["skills"], "nextCursor": page["nextCursor"] }),
            )
            .ok()?;
            for entry in listing.skills {
                let root = entry.uri.strip_suffix("/SKILL.md")?.to_string();
                let hit = entry.uri == target
                    || matches!(&entry.resources, SkillResources::Files(files)
                        if files.iter().any(|f| f.uri == target))
                    // 目录读取：target 为技能根目录或其清单内文件的前缀目录。
                    || target == root
                    || matches!(&entry.resources, SkillResources::Files(files)
                        if files.iter().any(|f| f.uri.starts_with(&format!("{target}/"))));
                if hit {
                    return Some(entry);
                }
            }
            cursor = listing.next_cursor;
            match cursor {
                None => return None,
                Some(c) if !visited.insert(c.clone()) => return None,
                Some(_) => {}
            }
        }
        None
    }

    /// resources/read 代理分支：target 命中某技能 manifest → 从 upstream
    /// 读取并做完整性校验；未命中 → None（调用方回退普通资源处理）。
    /// 上游语义：catalog 失败不授权访问——find 出错按未命中处理。
    pub async fn read(&self, target: &str) -> Option<Result<Value, rmcp::ErrorData>> {
        let entry = match self.find(target).await {
            Some(e) => e,
            None => return None,
        };
        let guard = self.client.lock().await;
        let contents = match guard.read_resource(target).await {
            Ok(c) => c,
            Err(e) => {
                return Some(Err(rmcp::ErrorData::new(
                    rmcp::model::ErrorCode::INTERNAL_ERROR,
                    format!("resources/read failed: {e}"),
                    None,
                )))
            }
        };
        drop(guard);
        if contents.len() != 1 {
            return Some(Err(unavailable_error()));
        }
        // 完整性校验：text/blob 字节与 manifest 声明比对。
        let bytes_result: Result<Vec<u8>, String> = match &contents[0] {
            rmcp::model::ResourceContents::TextResourceContents { text, .. } => {
                Ok(text.clone().into_bytes())
            }
            rmcp::model::ResourceContents::BlobResourceContents { blob, .. } => {
                use base64::Engine;
                base64::engine::general_purpose::STANDARD
                    .decode(blob)
                    .map_err(|e| format!("invalid blob base64: {e}"))
            }
            _ => Err("unsupported resource contents".into()),
        };
        let bytes = match bytes_result {
            Ok(b) => b,
            Err(e) => {
                return Some(Err(rmcp::ErrorData::new(
                    rmcp::model::ErrorCode::INTERNAL_ERROR,
                    e,
                    None,
                )))
            }
        };
        if let Err(err) = verify_file_integrity(&entry, target, &bytes) {
            return Some(Err(err));
        }
        Some(Ok(serde_json::json!({
            "contents": contents,
            "ttlMs": 0,
            "cacheScope": "private",
        })))
    }
}
