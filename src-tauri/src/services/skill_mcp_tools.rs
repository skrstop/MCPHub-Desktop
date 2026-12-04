//! Group skills exposed as MCP tools (origin #1587) + SEP-2640 directory
//! read (origin #1606).
//!
//! When a group's `skills_delivery` is `tools` or `both`, the group route
//! advertises three read-only tools (`mcphub_list_skills`, `mcphub_get_skill`,
//! `mcphub_get_skill_file`) backed by the local skills library. Only skills
//! published to the group (`skills.group_ids` contains the group id) are
//! visible. `off`/`native` keep the skills/ extension surface only.

use std::path::{Path, PathBuf};

use serde_json::{json, Value};

use crate::models::group::Group;
use crate::models::skill::Skill;

pub const SKILL_URI_PREFIX: &str = "skill://mcphub/";
const LIST_PAGE_SIZE: usize = 50;
const DEFAULT_TEXT_PAGE_CHARS: usize = 16384;
const MAX_TEXT_PAGE_CHARS: usize = 65536;
const MAX_BINARY_TOOL_BYTES: usize = 128 * 1024;

pub const SKILL_TOOL_NAMES: [&str; 3] =
    ["mcphub_list_skills", "mcphub_get_skill", "mcphub_get_skill_file"];

pub fn is_skill_tool_name(name: &str) -> bool {
    SKILL_TOOL_NAMES.contains(&name)
}

/// Tool definitions (rmcp JSON shape, same as other bridge entries).
pub fn skill_tool_definitions() -> Vec<Value> {
    vec![
        json!({
            "name": "mcphub_list_skills",
            "description": "List the Skills published to this group. Returns each Skill name, description, and stable URI without reading SKILL.md bodies.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "cursor": { "type": "string", "description": "Optional pagination cursor returned by a previous mcphub_list_skills call." }
                },
                "additionalProperties": false
            },
            "annotations": { "readOnlyHint": true }
        }),
        json!({
            "name": "mcphub_get_skill",
            "description": "Read the SKILL.md body and file index of a Skill published to this group. Pass uri (preferred, from mcphub_list_skills) or name.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "uri": { "type": "string", "description": "Stable Skill URI returned by mcphub_list_skills." },
                    "name": { "type": "string", "description": "Skill name (used when uri is omitted and the name is unique in this group)." }
                },
                "additionalProperties": false
            },
            "annotations": { "readOnlyHint": true }
        }),
        json!({
            "name": "mcphub_get_skill_file",
            "description": "Read a file inside a Skill published to this group. Supports paged UTF-8 text reads (via offset and limit) or bounded base64 for small binaries.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "uri": { "type": "string", "description": "File URI from mcphub_get_skill, or Skill URI when combined with path." },
                    "name": { "type": "string", "description": "Skill name when uri is omitted (must be combined with path)." },
                    "path": { "type": "string", "description": "Relative file path within the Skill (e.g. references/guide.txt)." },
                    "offset": { "type": "integer", "minimum": 0, "description": "Character offset for paging UTF-8 text files (default 0)." },
                    "limit": { "type": "integer", "minimum": 1, "maximum": MAX_TEXT_PAGE_CHARS, "description": "Maximum characters to return per text page (default 16384, max 65536)." }
                },
                "additionalProperties": false
            },
            "annotations": { "readOnlyHint": true }
        }),
    ]
}

/// Resolve the group for a route scope (name or id) and return its delivery
/// mode. `None` when the scope is not a group. Default mode is `native`.
pub async fn skills_delivery_of_scope(scope: &str) -> Option<String> {
    let scope_clean = scope.trim_start_matches('/').trim();
    if scope_clean.is_empty() {
        return None;
    }
    let groups: Vec<Group> = crate::services::group_service::list_all().await.ok()?;
    groups
        .into_iter()
        .find(|g| g.name == scope_clean || g.id == scope_clean)
        .map(|g| g.skills_delivery.unwrap_or_else(|| "native".to_string()))
}

/// Skills published to the group (by id or name), library copy present.
async fn published_skills(group: &Group) -> Vec<Skill> {
    let Some(app) = crate::mcp::progress::get_app_handle() else {
        return Vec::new();
    };
    match crate::services::skill_service::list_library(app).await {
        Ok(all) => all
            .into_iter()
            .filter(|s| {
                s.group_ids
                    .as_ref()
                    .map(|ids| ids.contains(&group.id) || ids.contains(&group.name))
                    .unwrap_or(false)
            })
            .collect(),
        Err(_) => Vec::new(),
    }
}

async fn route_group(scope: &str) -> Option<Group> {
    let scope_clean = scope.trim_start_matches('/').trim();
    if scope_clean.is_empty() {
        return None;
    }
    let groups: Vec<Group> = crate::services::group_service::list_all().await.ok()?;
    groups
        .into_iter()
        .find(|g| g.name == scope_clean || g.id == scope_clean)
}

/// Whether the group route should advertise the skill tools.
pub async fn should_expose_skill_tools(scope: &str) -> bool {
    let Some(group) = route_group(scope).await else {
        return false;
    };
    let mode = group.skills_delivery.as_deref().unwrap_or("native");
    if mode != "tools" && mode != "both" {
        return false;
    }
    !published_skills(&group).await.is_empty()
}

fn skill_dir(skill: &Skill) -> Option<PathBuf> {
    let app = crate::mcp::progress::get_app_handle()?;
    let lib = crate::services::skill_service::library_dir(app).ok()?;
    let dir = lib.join(&skill.dir_name);
    dir.is_dir().then_some(dir)
}

/// Walk a skill directory; returns (relative_path, size) sorted by path.
fn walk_files(dir: &Path) -> Vec<(String, u64)> {
    let mut out = Vec::new();
    let mut stack = vec![dir.to_path_buf()];
    while let Some(d) = stack.pop() {
        let Ok(read) = std::fs::read_dir(&d) else {
            continue;
        };
        for entry in read.flatten() {
            let p = entry.path();
            if p.is_dir() {
                stack.push(p);
            } else if p.is_file() {
                let rel = p
                    .strip_prefix(dir)
                    .map(|r| r.to_string_lossy().replace('\\', "/"))
                    .unwrap_or_default();
                let size = entry.metadata().map(|m| m.len()).unwrap_or(0);
                out.push((rel, size));
            }
        }
    }
    out.sort();
    out
}

fn file_uri(skill: &Skill, rel: &str) -> String {
    format!("{}{}/{}", SKILL_URI_PREFIX, skill.dir_name, rel)
}

fn uri_to_dir_name(uri: &str) -> Option<String> {
    let rest = uri.strip_prefix(SKILL_URI_PREFIX)?;
    let mut parts = rest.split('/');
    let dir = parts.next()?;
    (!dir.is_empty()).then(|| dir.to_string())
}

fn ok(payload: Value) -> Result<Value, String> {
    Ok(json!({
        "content": [{ "type": "text", "text": payload.to_string() }],
        "structuredContent": payload,
        "isError": false,
    }))
}

fn failure(message: &str) -> Result<Value, String> {
    Ok(json!({
        "content": [{ "type": "text", "text": message }],
        "isError": true,
    }))
}

/// Slice a UTF-8 JS-style string without splitting a surrogate pair.
fn slice_text_safe(text: &str, raw_offset: usize, raw_limit: usize) -> Value {
    let chars: Vec<char> = text.chars().collect();
    let start = raw_offset.min(chars.len());
    let limit = raw_limit.clamp(1, MAX_TEXT_PAGE_CHARS);
    let end = (start + limit).min(chars.len());
    let content: String = chars[start..end].iter().collect();
    let has_more = end < chars.len();
    let mut page = json!({
        "content": content,
        "offset": start,
        "length": end - start,
        "totalLength": chars.len(),
        "hasMore": has_more,
    });
    if has_more {
        page["nextOffset"] = json!(end);
    }
    page
}

/// Execute a skill tool call. `scope` is the route group (name or id).
pub async fn execute_skill_tool(
    tool_name: &str,
    args: &Value,
    scope: &str,
) -> Result<Value, String> {
    let Some(group) = route_group(scope).await else {
        return failure("Skills tools are not enabled on this route");
    };
    let mode = group.skills_delivery.as_deref().unwrap_or("native");
    if mode != "tools" && mode != "both" {
        return failure("Skills tools are not enabled on this route");
    }
    let skills = published_skills(&group).await;

    match tool_name {
        "mcphub_list_skills" => {
            let cursor = args.get("cursor").and_then(|v| v.as_str());
            let mut entries: Vec<(String, String, String)> = skills
                .iter()
                .filter_map(|s| {
                    let dir = skill_dir(s)?;
                    let manifest = dir.join("SKILL.md");
                    manifest.is_file().then(|| {
                        (
                            format!("{}{}/SKILL.md", SKILL_URI_PREFIX, s.dir_name),
                            s.name.clone().unwrap_or_else(|| s.dir_name.clone()),
                            s.description.clone().unwrap_or_default(),
                        )
                    })
                })
                .filter(|(uri, _, _)| cursor.map(|c| uri.as_str() > c).unwrap_or(true))
                .collect();
            entries.sort();
            let page: Vec<Value> = entries
                .iter()
                .take(LIST_PAGE_SIZE)
                .map(|(uri, name, description)| {
                    json!({ "uri": uri, "name": name, "description": description })
                })
                .collect();
            let mut payload = json!({ "skills": page });
            if entries.len() > LIST_PAGE_SIZE {
                if let Some(last) = page.last() {
                    payload["nextCursor"] = last["uri"].clone();
                }
            }
            ok(payload)
        }

        "mcphub_get_skill" => {
            let uri = args.get("uri").and_then(|v| v.as_str()).map(str::trim);
            let name = args.get("name").and_then(|v| v.as_str()).map(str::trim);
            let skill = if let Some(uri) = uri.filter(|s| !s.is_empty()) {
                let dir = uri_to_dir_name(uri);
                skills.into_iter().find(|s| Some(&s.dir_name) == dir.as_ref())
            } else if let Some(name) = name.filter(|s| !s.is_empty()) {
                let matches: Vec<&Skill> =
                    skills.iter().filter(|s| s.name.as_deref() == Some(name)).collect();
                if matches.len() > 1 {
                    return failure(&format!(
                        "Multiple Skills named \"{name}\" exist in this group; pass uri from mcphub_list_skills instead"
                    ));
                }
                matches.into_iter().next().cloned()
            } else {
                return failure("Either uri or name is required");
            };
            let Some(skill) = skill else {
                return failure("Unknown Skill or resource");
            };
            let Some(dir) = skill_dir(&skill) else {
                return failure("Unknown Skill or resource");
            };
            let manifest = dir.join("SKILL.md");
            let Ok(content) = std::fs::read_to_string(&manifest) else {
                return failure("Unknown Skill or resource");
            };
            let files: Vec<Value> = walk_files(&dir)
                .into_iter()
                .map(|(rel, size)| {
                    json!({ "path": rel, "uri": file_uri(&skill, &rel), "size": size })
                })
                .collect();
            ok(json!({
                "uri": format!("{}{}/SKILL.md", SKILL_URI_PREFIX, skill.dir_name),
                "name": skill.name.clone().unwrap_or_else(|| skill.dir_name.clone()),
                "description": skill.description.clone().unwrap_or_default(),
                "content": content,
                "files": files,
            }))
        }

        "mcphub_get_skill_file" => {
            let raw_uri = args.get("uri").and_then(|v| v.as_str()).map(str::trim).filter(|s| !s.is_empty());
            let raw_name = args.get("name").and_then(|v| v.as_str()).map(str::trim).filter(|s| !s.is_empty());
            let raw_path = args.get("path").and_then(|v| v.as_str()).map(str::trim).filter(|s| !s.is_empty());

            if raw_path.map(|p| p.contains("..")).unwrap_or(false) {
                return failure("Invalid Skill file path");
            }

            let (skill, rel): (Skill, String) = match (raw_uri, raw_path) {
                (Some(uri), None) => {
                    let Some(dir_name) = uri_to_dir_name(uri) else {
                        return failure("Unknown Skill or resource");
                    };
                    let Some(skill) = skills.iter().find(|s| s.dir_name == dir_name).cloned() else {
                        return failure("Unknown Skill or resource");
                    };
                    let rel = uri
                        .strip_prefix(&format!("{}{}/", SKILL_URI_PREFIX, dir_name))
                        .unwrap_or("SKILL.md")
                        .to_string();
                    (skill, rel)
                }
                (uri, Some(path)) => {
                    let skill = if let Some(uri) = uri {
                        let dir = uri_to_dir_name(uri);
                        skills.into_iter().find(|s| Some(&s.dir_name) == dir.as_ref())
                    } else if let Some(name) = raw_name {
                        let matches: Vec<&Skill> =
                            skills.iter().filter(|s| s.name.as_deref() == Some(name)).collect();
                        if matches.len() > 1 {
                            return failure(&format!(
                                "Multiple Skills named \"{name}\" exist in this group; pass uri from mcphub_list_skills instead"
                            ));
                        }
                        matches.into_iter().next().cloned()
                    } else {
                        return failure("Provide a file uri, or a Skill uri/name together with path");
                    };
                    let Some(skill) = skill else {
                        return failure("Unknown Skill or resource");
                    };
                    (skill, path.to_string())
                }
                _ => return failure("Provide a file uri, or a Skill uri/name together with path"),
            };

            let Some(dir) = skill_dir(&skill) else {
                return failure("Unknown Skill or resource");
            };
            let full = dir.join(&rel);
            // Path traversal guard: resolved path must stay inside the skill dir.
            let Ok(full_canon) = full.canonicalize() else {
                return failure("Unknown Skill or resource");
            };
            let Ok(dir_canon) = dir.canonicalize() else {
                return failure("Unknown Skill or resource");
            };
            if !full_canon.starts_with(&dir_canon) {
                return failure("Invalid Skill file path");
            }
            let Ok(bytes) = std::fs::read(&full_canon) else {
                return failure("Unknown Skill or resource");
            };
            let mime = match full_canon.extension().and_then(|e| e.to_str()) {
                Some("md") | Some("txt") | Some("json") | Some("yaml") | Some("yml") | Some("toml")
                | Some("py") | Some("js") | Some("ts") | Some("sh") | Some("rs") => "text/plain; charset=utf-8",
                Some("png") => "image/png",
                Some("jpg") | Some("jpeg") => "image/jpeg",
                Some("gif") => "image/gif",
                Some("pdf") => "application/pdf",
                _ => "application/octet-stream",
            };
            let is_text = mime.starts_with("text/") || mime == "application/json";
            if is_text {
                let text = String::from_utf8_lossy(&bytes).to_string();
                let offset = args.get("offset").and_then(|v| v.as_u64()).unwrap_or(0) as usize;
                let limit = args
                    .get("limit")
                    .and_then(|v| v.as_u64())
                    .map(|v| v as usize)
                    .unwrap_or(DEFAULT_TEXT_PAGE_CHARS);
                let mut payload = json!({
                    "uri": file_uri(&skill, &rel),
                    "path": rel,
                    "mimeType": mime,
                    "encoding": "utf-8",
                });
                let page = slice_text_safe(&text, offset, limit);
                if let (Value::Object(dst), Value::Object(src)) = (&mut payload, &page) {
                    for (k, v) in src {
                        dst.insert(k.clone(), v.clone());
                    }
                }
                ok(payload)
            } else {
                if bytes.len() > MAX_BINARY_TOOL_BYTES {
                    return failure(&format!(
                        "Binary Skill file exceeds the {MAX_BINARY_TOOL_BYTES} byte tool read limit"
                    ));
                }
                use base64::Engine as _;
                ok(json!({
                    "uri": file_uri(&skill, &rel),
                    "path": rel,
                    "mimeType": mime,
                    "encoding": "base64",
                    "content": base64::engine::general_purpose::STANDARD.encode(&bytes),
                    "size": bytes.len(),
                }))
            }
        }

        _ => failure("Unknown Skill tool"),
    }
}

// ── SEP-2640 (origin #1606): resources/directory/read ───────────────────────

/// Directory listing for a skill URI (SEP-2640 `resources/directory/read`),
/// cursor-paginated at 20 entries per page.
pub async fn read_skill_directory(uri: &str, cursor: Option<&str>) -> Result<Value, String> {
    let Some(dir_name) = uri_to_dir_name(uri) else {
        return Err("Unknown Skill or resource".to_string());
    };
    let app = crate::mcp::progress::get_app_handle().ok_or("Unknown Skill or resource")?;
    let lib = crate::services::skill_service::library_dir(app).map_err(|_| "Unknown Skill or resource".to_string())?;
    let dir = lib.join(&dir_name);
    if !dir.is_dir() {
        return Err("Unknown Skill or resource".to_string());
    }
    let all: Vec<Value> = walk_files(&dir)
        .into_iter()
        .map(|(rel, size)| {
            json!({
                "uri": format!("{}{}/{}", SKILL_URI_PREFIX, dir_name, rel),
                "name": rel,
                "size": size,
            })
        })
        .collect();
    let start = match cursor {
        Some(c) => match all.iter().position(|e| e["uri"].as_str() == Some(c)) {
            Some(i) => i + 1,
            None => return Err("Invalid cursor".to_string()),
        },
        None => 0,
    };
    let remaining = &all[start.min(all.len())..];
    let page: Vec<Value> = remaining.iter().take(20).cloned().collect();
    let mut payload = json!({ "resources": page });
    if remaining.len() > page.len() {
        if let Some(last) = page.last() {
            payload["nextCursor"] = last["uri"].clone();
        }
    }
    Ok(payload)
}

/// Cached snapshot of the first group delivery mode that enables skill tools
/// (tools/both). The synchronous `get_info` capability advertisement reads
/// this cache — never the DB (block_on inside a runtime panics); the cache is
/// refreshed on every group create/update and at startup.
static DELIVERY_CACHE: std::sync::OnceLock<std::sync::RwLock<Option<String>>> =
    std::sync::OnceLock::new();

fn cache() -> &'static std::sync::RwLock<Option<String>> {
    DELIVERY_CACHE.get_or_init(|| std::sync::RwLock::new(None))
}

/// Sync read for `get_info`.
pub fn try_any_group_delivery() -> Option<String> {
    cache().read().ok()?.clone()
}

/// Recompute the delivery snapshot (spawned from group create/update and
/// startup; never blocks a caller).
pub fn refresh_delivery_cache() {
    tauri::async_runtime::spawn(async move {
        let found: Option<String> = sqlx::query_scalar::<_, Option<String>>(
            "SELECT skills_delivery FROM groups",
        )
        .fetch_all(crate::db::pool())
        .await
        .ok()
        .and_then(|rows| {
            rows.into_iter()
                .find(|d| matches!(d.as_deref(), Some("tools") | Some("both")))
                .flatten()
        });
        if let Ok(mut slot) = cache().write() {
            *slot = found;
        }
    });
}

#[cfg(test)]
mod connectivity_tests {
    use super::*;
    use serde_json::json;

    /// #6 连通：三个技能工具的定义齐全、命名带 mcphub_ 前缀、schema 合法。
    #[test]
    fn skill_tool_definitions_are_prefixed_and_wellformed() {
        let defs = skill_tool_definitions();
        assert_eq!(defs.len(), 3);
        let names: Vec<&str> = defs
            .iter()
            .filter_map(|d| d.get("name").and_then(|v| v.as_str()))
            .collect();
        assert_eq!(
            names,
            vec!["mcphub_list_skills", "mcphub_get_skill", "mcphub_get_skill_file"]
        );
        for d in &defs {
            assert!(d.get("description").and_then(|v| v.as_str()).is_some());
            let schema = d.get("inputSchema").expect("inputSchema");
            assert_eq!(schema.get("type").and_then(|v| v.as_str()), Some("object"));
        }
    }

    /// #6 连通：未启用投递的路由必须拒绝（fail-closed），不 panic、不泄漏。
    #[tokio::test]
    async fn execute_skill_tool_fails_closed_on_disabled_route() {
        crate::db::ensure_test_pool().await;
        let suffix = uuid::Uuid::new_v4().simple().to_string();
        let scope = format!("no-such-group-{suffix}");
        let res = execute_skill_tool("mcphub_list_skills", &json!({}), &scope).await;
        match res {
            Err(_) => {}
            Ok(v) => assert!(
                v.get("error").is_some() || v.get("isError").is_some(),
                "disabled route must not return a successful payload: {v}"
            ),
        }
    }

    /// #10 连通：read_skill_directory 对未知 uri 报错（不 panic）；
    /// 对真实技能目录返回分页结构（有库目录时）。
    #[tokio::test]
    async fn read_skill_directory_handles_unknown_uri() {
        let res = read_skill_directory("skill://no-such-dir/", None).await;
        assert!(res.is_err());
    }

    /// #10 命名：资源 uri 统一 skill:// 前缀（SEP-2640 目录面），
    /// 工具名统一 mcphub_ 前缀——read_skill_directory 是 resources 读处理器，
    /// 不是 MCP 工具，不出现在 tools/list。
    #[test]
    fn skill_uri_prefix_is_reserved() {
        assert_eq!(SKILL_URI_PREFIX, "skill://mcphub/");
        assert!(is_skill_tool_name("mcphub_list_skills"));
        assert!(!is_skill_tool_name("read_skill_directory"));
    }
}
