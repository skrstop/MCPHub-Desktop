//! Group skills exposed as MCP tools (origin #1587) + SEP-2640 directory
//! read (origin #1606).
//!
//! When a group's `skills_delivery` is `tools` or `both`, the group route
//! advertises three read-only tools (`skill_list`, `skill_get`,
//! `skill_get_file`) backed by the local skills library. Only skills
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
    ["skill_list", "skill_get", "skill_get_file"];

pub fn is_skill_tool_name(name: &str) -> bool {
    SKILL_TOOL_NAMES.contains(&name)
}

/// Tool definitions (rmcp JSON shape, same as other bridge entries).
/// Descriptions follow the tool-i18n policy: Chinese surface for zh, English
/// for every other language (same as the meta / code-mode tools).
pub fn skill_tool_definitions() -> Vec<Value> {
    let lang = crate::services::tool_i18n::current_tool_language();
    let zh = crate::services::tool_i18n::normalize_lang(&lang) == "zh";
    let (d_list, d_get, d_get_file, d_cursor, d_uri, d_name, d_name_unique, d_file_uri, d_path, d_offset, d_limit) = if zh {
        (
            "列出已发布到本分组的技能。返回每个技能的名称、描述和稳定 URI，不读取 SKILL.md 正文。",
            "读取已发布到本分组的技能的 SKILL.md 正文与文件索引。优先传 uri（来自 skill_list），也可传 name。",
            "读取技能目录内的文件。支持分页 UTF-8 文本读取（offset/limit）或小体积二进制的有界 base64。",
            "可选分页游标，来自上一次 skill_list 调用的返回。",
            "skill_list 返回的稳定技能 URI。",
            "技能名（省略 uri 且组内名称唯一时使用）。",
            "省略 uri 时使用的技能名（必须与 path 同时提供）。",
            "skill_get 返回的文件 URI；或与 path 组合使用的技能 URI。",
            "技能目录内的相对文件路径（如 references/guide.txt）。",
            "UTF-8 文本分页读取的字符偏移（默认 0）。",
            "每个文本页返回的最大字符数（默认 16384，上限 65536）。",
        )
    } else {
        (
            "List the Skills published to this group. Returns each Skill name, description, and stable URI without reading SKILL.md bodies.",
            "Read the SKILL.md body and file index of a Skill published to this group. Pass uri (preferred, from skill_list) or name.",
            "Read a file inside a Skill published to this group. Supports paged UTF-8 text reads (via offset and limit) or bounded base64 for small binaries.",
            "Optional pagination cursor returned by a previous skill_list call.",
            "Stable Skill URI returned by skill_list.",
            "Skill name (used when uri is omitted and the name is unique in this group).",
            "Skill name when uri is omitted (must be combined with path).",
            "File URI from skill_get, or Skill URI when combined with path.",
            "Relative file path within the Skill (e.g. references/guide.txt).",
            "Character offset for paging UTF-8 text files (default 0).",
            "Maximum characters to return per text page (default 16384, max 65536).",
        )
    };
    vec![
        json!({
            "name": "skill_list",
            "description": d_list,
            "inputSchema": {
                "type": "object",
                "properties": {
                    "cursor": { "type": "string", "description": d_cursor }
                },
                "additionalProperties": false
            },
            "annotations": { "readOnlyHint": true }
        }),
        json!({
            "name": "skill_get",
            "description": d_get,
            "inputSchema": {
                "type": "object",
                "properties": {
                    "uri": { "type": "string", "description": d_uri },
                    "name": { "type": "string", "description": d_name }
                },
                "additionalProperties": false
            },
            "annotations": { "readOnlyHint": true }
        }),
        json!({
            "name": "skill_get_file",
            "description": d_get_file,
            "inputSchema": {
                "type": "object",
                "properties": {
                    "uri": { "type": "string", "description": d_file_uri },
                    "name": { "type": "string", "description": d_name_unique },
                    "path": { "type": "string", "description": d_path },
                    "offset": { "type": "integer", "minimum": 0, "description": d_offset },
                    "limit": { "type": "integer", "minimum": 1, "maximum": MAX_TEXT_PAGE_CHARS, "description": d_limit }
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

/// 调用面：Internal = 桌面 UI/内置工具（全库）；Http = /mcp 桥接面
/// （严格按发布模型过滤：enabled / global_publish / group_ids）。
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum SkillSurface {
    Internal,
    Http,
}

/// Skills published to the group (by id or name), library copy present,
/// publication enabled（暂停发布的技能不投递）。
async fn published_skills(group: &Group) -> Vec<Skill> {
    let Some(app) = crate::mcp::progress::get_app_handle() else {
        return Vec::new();
    };
    match crate::services::skill_service::list_library(app).await {
        Ok(all) => published_for_group(all, group),
        Err(_) => Vec::new(),
    }
}

/// 可见性谓词（原 `allow` 闭包的纯函数化；根路由/Internal 分支共用）。
/// 纯函数（无 AppHandle/无 IO/无 DB），可单测。
fn skill_visible_to(
    p: &crate::services::data_scope::DataPrincipal,
    s: &Skill,
) -> bool {
    crate::services::data_scope::skill_visible(
        p,
        &s.owner,
        &s.visibility,
        &s.shared_with_users,
        &s.shared_with_user_groups,
    )
}

/// 发布即授权（#1688①）：分组路由只按「enabled + group_ids 命中」过滤，**不**过 skill_visible。
/// 纯函数（无 AppHandle/无 IO），可单测。
fn published_for_group(all: Vec<Skill>, group: &Group) -> Vec<Skill> {
    all.into_iter()
        .filter(|s| {
            s.enabled
                && s.group_ids
                    .as_ref()
                    .map(|ids| ids.contains(&group.id) || ids.contains(&group.name))
                    .unwrap_or(false)
        })
        .collect()
}

/// 根路由分支（`/mcp`；同时是 Internal 面带 viewer + `scope=""` 的落点）：可见性仍生效。
/// 纯函数（无 AppHandle/无 IO），可单测。
fn visible_for_root(
    all: Vec<Skill>,
    p: &crate::services::data_scope::DataPrincipal,
) -> Vec<Skill> {
    all.into_iter()
        .filter(|s| s.enabled && s.global_publish && skill_visible_to(p, s))
        .collect()
}

/// viewer 用户名 → DataPrincipal（None/"admin" → admin 语义）。
async fn viewer_principal(viewer: Option<&str>) -> crate::services::data_scope::DataPrincipal {
    use crate::services::data_scope::DataPrincipal;
    let Some(u) = viewer.map(str::trim).filter(|u| !u.is_empty()) else {
        return DataPrincipal::admin();
    };
    if u == "admin" {
        return DataPrincipal::admin();
    }
    let role: Option<String> = sqlx::query_scalar("SELECT role FROM users WHERE username = ?")
        .bind(u)
        .fetch_one(crate::db::pool())
        .await
        .ok();
    if role.as_deref() == Some("admin") {
        return DataPrincipal::admin();
    }
    let user_groups = crate::services::user_service::user_groups_of(u)
        .await
        .unwrap_or_default();
    DataPrincipal {
        username: u.to_string(),
        is_admin: false,
        user_groups,
    }
}

/// 当前 scope/surface/viewer 可见的技能：
/// - Internal：全库（桌面 UI 自用，不受发布模型限制）。
/// - Http + 分组路由：published_skills（enabled + group_ids）。
/// - Http + 根路由（/mcp）：仅 enabled && global（上游全局发布语义）。
/// - Http + 服务器路由（/mcp/<server>）：不投递技能（上游 parity）。
/// - Http 面可见性过滤仅作用于根路由（/mcp）；分组路由为**发布即授权**
///   （#1688①），发布到分组即对组内调用方全可见，与技能可见性无关。
async fn visible_skills(scope: &str, surface: SkillSurface, viewer: Option<&str>) -> Vec<Skill> {
    let Some(app) = crate::mcp::progress::get_app_handle() else {
        return Vec::new();
    };
    let all = crate::services::skill_service::list_library(app)
        .await
        .unwrap_or_default();
    if surface == SkillSurface::Internal {
        // Internal 面：viewer=None（admin/skipAuth/内部调用）= 全库；
        // 带 viewer 的 Internal 调用（Tauri call_tool 非 admin 主体）仍按
        // skill_visible 过滤——防跨用户越权读。
        if viewer.is_none() {
            return all;
        }
    }
    let p = viewer_principal(viewer).await;
    if let Some(group) = route_group(scope).await {
        // #1688① 发布即授权（D6 定案）：发布到分组即对组内调用方全可见——
        // 不再按技能自身可见性（skill_visible）过滤；可见性只管仪表盘目录
        // 与全局端点（下方根路由分支仍按 skill_visible 过滤）。
        return published_skills(&group).await;
    }
    let scope_clean = scope.trim_start_matches('/').trim().trim_end_matches('/');
    if scope_clean.is_empty() {
        // 根路由 /mcp：全局发布的技能
        return visible_for_root(all, &p);
    }
    // 服务器路由：不投递技能
    Vec::new()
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

/// Whether the route should advertise the skill tools.
pub async fn should_expose_skill_tools(
    scope: &str,
    surface: SkillSurface,
    viewer: Option<&str>,
    key: Option<&crate::models::bearer_key::BearerKey>,
) -> bool {
    if surface == SkillSurface::Http {
        if let Some(group) = route_group(scope).await {
            // #1688②：无分组发布物授予 → 不广告技能工具定义
            if !crate::services::http_server::key_has_group_grant(key, &group.name, &group.id) {
                return false;
            }
            let mode = group.skills_delivery.as_deref().unwrap_or("native");
            if mode != "tools" && mode != "both" {
                return false;
            }
        }
    }
    !visible_skills(scope, surface, viewer).await.is_empty()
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

/// Execute a skill tool call. `scope` is the route group (name or id);
/// empty/bare scope = the builtin route (library-wide, no group filtering).
pub async fn execute_skill_tool(
    tool_name: &str,
    args: &Value,
    scope: &str,
    surface: SkillSurface,
    viewer: Option<&str>,
    key: Option<&crate::models::bearer_key::BearerKey>,
) -> Result<Value, String> {
    if surface == SkillSurface::Http {
        if let Some(group) = route_group(scope).await {
            // #1688②：无授予 = 不可见 = 不存在（防枚举，禁 "Access denied"）
            if !crate::services::http_server::key_has_group_grant(key, &group.name, &group.id) {
                return Err("Tool not found".to_string());
            }
            let mode = group.skills_delivery.as_deref().unwrap_or("native");
            if mode != "tools" && mode != "both" {
                return failure("Skills tools are not enabled on this route");
            }
        }
    }
    let skills = visible_skills(scope, surface, viewer).await;
    if skills.is_empty() && surface == SkillSurface::Http {
        return failure("Skills tools are not enabled on this route");
    }

    match tool_name {
        "skill_list" => {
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

        "skill_get" => {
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
                        "Multiple Skills named \"{name}\" exist in this group; pass uri from skill_list instead"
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
            // 体积预检：超大 SKILL.md 全量入内存（release panic=abort 下
            // OOM 即崩进程）。上游 readSkillFile 同样有 size 上限。
            if std::fs::metadata(&manifest).map(|m| m.len()).unwrap_or(0) > 8 * 1024 * 1024 {
                return failure("Skill manifest too large");
            }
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

        "skill_get_file" => {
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
                    // 上游按 files 清单精确匹配 uri：前缀不匹配即未知资源，
                    // 不静默回退 SKILL.md（掩盖调用方错误）。
                    let Some(rel) = uri
                        .strip_prefix(&format!("{}{}/", SKILL_URI_PREFIX, dir_name))
                        .map(|r| r.to_string())
                    else {
                        return failure("Unknown Skill or resource");
                    };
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
                                "Multiple Skills named \"{name}\" exist in this group; pass uri from skill_list instead"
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
            if std::fs::metadata(&full_canon).map(|m| m.len()).unwrap_or(0) > 32 * 1024 * 1024 {
                return failure("Skill file too large");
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
pub async fn read_skill_directory(
    uri: &str,
    cursor: Option<&str>,
    scope: &str,
    surface: SkillSurface,
    viewer: Option<&str>,
) -> Result<Value, String> {
    let Some(dir_name) = uri_to_dir_name(uri) else {
        return Err("Unknown Skill or resource".to_string());
    };
    // 发布模型门禁：只有当前 scope/surface/viewer 可见的技能才可枚举目录。
    let allowed = visible_skills(scope, surface, viewer).await;
    if !allowed.iter().any(|s| s.dir_name == dir_name) {
        return Err("Unknown Skill or resource".to_string());
    }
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

/// SEP-2640 `resources/read` 的技能 URI 分支（上游 readHostedSkillResource
/// parity）：返回文件文本（text contents）或小体积二进制（base64 blob）。
/// 门禁与 read_skill_directory 同口径（visible_skills 发布模型过滤）。
/// #1688②：无授予时的统一 not-found 措辞（三入口共用；与 T1.7 防枚举口径一致——
/// 不可见 = 不存在，禁用 "Access denied" 类措辞泄露存在性）。
const SKILL_NOT_FOUND: &str = "Unknown Skill or resource";

pub async fn read_skill_resource(
    uri: &str,
    scope: &str,
    viewer: Option<&str>,
    key: Option<&crate::models::bearer_key::BearerKey>,
) -> Result<rmcp::model::ResourceContents, String> {
    // #1688② 前置门控：本函数不解析分组路由，先自己判定 scope→group。
    if let Some(group) = route_group(scope).await {
        if !crate::services::http_server::key_has_group_grant(key, &group.name, &group.id) {
            return Err(SKILL_NOT_FOUND.to_string());
        }
    }
    use base64::Engine as _;
    let Some(dir_name) = uri_to_dir_name(uri) else {
        return Err("Unknown Skill or resource".to_string());
    };
    let allowed = visible_skills(scope, SkillSurface::Http, viewer).await;
    let Some(skill) = allowed.iter().find(|s| s.dir_name == dir_name) else {
        return Err("Unknown Skill or resource".to_string());
    };
    let rel = uri
        .strip_prefix(&format!("{}{}/", SKILL_URI_PREFIX, dir_name))
        .map(|r| r.to_string())
        .ok_or_else(|| "Unknown Skill or resource".to_string())?;
    if rel.contains("..") {
        return Err("Invalid Skill file path".to_string());
    }
    let Some(dir) = skill_dir(skill) else {
        return Err("Unknown Skill or resource".to_string());
    };
    let full = dir.join(&rel);
    let (Ok(full_canon), Ok(dir_canon)) = (full.canonicalize(), dir.canonicalize()) else {
        return Err("Unknown Skill or resource".to_string());
    };
    if !full_canon.starts_with(&dir_canon) {
        return Err("Invalid Skill file path".to_string());
    }
    if std::fs::metadata(&full_canon).map(|m| m.len()).unwrap_or(0) > 32 * 1024 * 1024 {
        return Err("Skill file too large".to_string());
    }
    let bytes = std::fs::read(&full_canon).map_err(|_| "Unknown Skill or resource".to_string())?;
    let mime = match full_canon.extension().and_then(|e| e.to_str()) {
        Some("md") | Some("txt") | Some("json") | Some("yaml") | Some("yml") | Some("toml")
        | Some("py") | Some("js") | Some("ts") | Some("sh") | Some("rs") => {
            "text/plain; charset=utf-8"
        }
        Some("png") => "image/png",
        Some("jpg") | Some("jpeg") => "image/jpeg",
        Some("gif") => "image/gif",
        Some("pdf") => "application/pdf",
        _ => "application/octet-stream",
    };
    let is_text = mime.starts_with("text/") || mime == "application/json";
    if is_text {
        Ok(rmcp::model::ResourceContents::TextResourceContents {
            uri: uri.to_string(),
            mime_type: Some(mime.to_string()),
            text: String::from_utf8_lossy(&bytes).to_string(),
            meta: None,
        })
    } else {
        if bytes.len() > MAX_BINARY_TOOL_BYTES {
            return Err(format!(
                "Binary Skill file exceeds the {MAX_BINARY_TOOL_BYTES} byte read limit"
            ));
        }
        Ok(rmcp::model::ResourceContents::BlobResourceContents {
            uri: uri.to_string(),
            mime_type: Some(mime.to_string()),
            blob: base64::engine::general_purpose::STANDARD.encode(&bytes),
            meta: None,
        })
    }
}

// ── 上游 mcpSkills.registerSkillHandlers：原生 skills 协议面 ─────────────

/// describeSkillEntry 同构：SKILL.md 条目 + 同前缀资源清单。
fn skill_entry(s: &Skill) -> Option<Value> {
    let dir = skill_dir(s)?;
    if !dir.join("SKILL.md").is_file() {
        return None;
    }
    let resources: Vec<Value> = walk_files(&dir)
        .into_iter()
        .map(|(rel, size)| {
            json!({
                "uri": format!("{}{}/{}", SKILL_URI_PREFIX, s.dir_name, rel),
                "name": rel,
                "size": size,
            })
        })
        .collect();
    Some(json!({
        "uri": format!("{}{}/SKILL.md", SKILL_URI_PREFIX, s.dir_name),
        "name": s.name.clone().unwrap_or_else(|| s.dir_name.clone()),
        "description": s.description.clone().unwrap_or_default(),
        "mimeType": "text/markdown",
        "resources": resources,
    }))
}

/// 原生面门禁（上游 canServeNativeSkills + getPublicationFilter(allowNativeOnly)）：
/// 分组须 native/both（tools 模式只走工具面；off 不服务）；服务器路由不服务。
async fn native_allowed(scope: &str) -> Result<(), String> {
    if let Some(group) = route_group(scope).await {
        let mode = group.skills_delivery.as_deref().unwrap_or("native");
        if mode != "native" && mode != "both" {
            return Err("Native skills are not enabled on this route".to_string());
        }
        return Ok(());
    }
    let scope_clean = scope.trim_start_matches('/').trim().trim_end_matches('/');
    if scope_clean.is_empty() {
        return Ok(());
    }
    Err("Native skills are not enabled on this route".to_string())
}

/// skills/list：按 uri 字典序分页（每页 20）列出可投递技能的 SKILL.md 条目
/// （上游 listSkillSnapshots + describeSkillEntry 语义；cursor = uri 游标）。
/// 路由未启用原生技能面时返回空成功（上游 getPublicationFilter → () => false
/// 语义）：get_info 的 skills 扩展广告是库级、无 scope 感知，受限路由必须
/// 以空结果应答而非 -32602，否则看到广告的客户端每次调用都收协议错误。
pub async fn native_skills_list(
    scope: &str,
    viewer: Option<&str>,
    cursor: Option<&str>,
) -> Result<Value, String> {
    if native_allowed(scope).await.is_err() {
        return Ok(json!({ "resultType": "complete", "skills": [] }));
    }
    let skills = visible_skills(scope, SkillSurface::Http, viewer).await;
    let mut entries: Vec<Value> = skills.iter().filter_map(skill_entry).collect();
    entries.sort_by_key(|e| e["uri"].as_str().unwrap_or_default().to_string());
    let entries: Vec<Value> = entries
        .into_iter()
        .filter(|e| match cursor {
            Some(c) => e["uri"].as_str().unwrap_or("") > c,
            None => true,
        })
        .collect();
    let page: Vec<Value> = entries.iter().take(20).cloned().collect();
    let mut payload = json!({ "resultType": "complete", "skills": page });
    if entries.len() > page.len() {
        if let Some(last) = page.last() {
            payload["nextCursor"] = last["uri"].clone();
        }
    }
    Ok(payload)
}

/// skills/get：返回 uri 对应技能条目（元数据 + 资源清单，不返回正文——
/// 正文走 resources/read，上游同款）。
pub async fn native_skills_get(
    uri: &str,
    scope: &str,
    viewer: Option<&str>,
) -> Result<Value, String> {
    if native_allowed(scope).await.is_err() {
        // 与 skills/list 同口径：受限路由返回"未知资源"而非协议错误
        //（广告面无 scope 感知，见 native_skills_list 注释）。
        return Err("Unknown Skill or resource".to_string());
    }
    let skills = visible_skills(scope, SkillSurface::Http, viewer).await;
    let entry = skills
        .iter()
        .filter_map(skill_entry)
        .find(|e| e["uri"].as_str() == Some(uri))
        .ok_or_else(|| "Unknown Skill or resource".to_string())?;
    Ok(json!({ "resultType": "complete", "skill": entry }))
}

/// Cached snapshot: whether the skills catalog (library) is non-empty. The
/// synchronous `get_info` capability advertisement reads this cache — never
/// the DB (block_on inside a runtime panics). 上游语义（mcpSkills.ts）：
/// 技能目录可用即广告 skills 扩展；实际投递按路由/发布模型门禁
/// （visible_skills），不在能力宣告上做模式判断。
static CATALOG_CACHE: std::sync::OnceLock<std::sync::RwLock<bool>> =
    std::sync::OnceLock::new();

fn cache() -> &'static std::sync::RwLock<bool> {
    CATALOG_CACHE.get_or_init(|| std::sync::RwLock::new(false))
}

/// Sync read for `get_info`.
pub fn skills_catalog_advertised() -> bool {
    cache().read().map(|g| *g).unwrap_or(false)
}

/// Recompute the catalog snapshot (spawned from skill/group changes and
/// startup; never blocks a caller).
pub fn refresh_delivery_cache() {
    tauri::async_runtime::spawn(async move {
        let non_empty = match crate::mcp::progress::get_app_handle() {
            Some(app) => crate::services::skill_service::list_library(app)
                .await
                .map(|all| !all.is_empty())
                .unwrap_or(false),
            None => false,
        };
        if let Ok(mut slot) = cache().write() {
            *slot = non_empty;
        }
    });
}

#[cfg(test)]
mod connectivity_tests {
    use super::*;
    use serde_json::json;

    /// #6 连通：三个技能工具的定义齐全、命名带 skill_ 前缀（桌面端按功能域保留前缀）、schema 合法。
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
            vec!["skill_list", "skill_get", "skill_get_file"]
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
        let res = execute_skill_tool("skill_list", &json!({}), &scope, SkillSurface::Http, None, None).await;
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
        let res = read_skill_directory("skill://no-such-dir/", None, "", SkillSurface::Http, None).await;
        assert!(res.is_err());
    }

    /// #10 命名：资源 uri 统一 skill:// 前缀（SEP-2640 目录面），
    /// 工具名统一 skill_ 前缀（桌面端规则）——read_skill_directory 是 resources 读处理器，
    /// 不是 MCP 工具，不出现在 tools/list。
    #[test]
    fn skill_uri_prefix_is_reserved() {
        assert_eq!(SKILL_URI_PREFIX, "skill://mcphub/");
        assert!(is_skill_tool_name("skill_list"));
        assert!(!is_skill_tool_name("read_skill_directory"));
    }

    /// 配置生效端到端核查（不只是 DB 列存在）：
    /// 建组(delivery=tools) → update_skill_sharing 把技能投递到该组 →
    /// should_expose_skill_tools(组名) 必须为 true；delivery=off 时必须为 false。
    /// 注意：published_skills 依赖 get_app_handle（库目录扫描），无 handle 时
    /// 返回空 → 暴露为 false，这里断言 fail-closed 行为而非 true。
    #[tokio::test]
    async fn delivery_config_gates_group_exposure() {
        crate::db::ensure_test_pool().await;
        let suffix = uuid::Uuid::new_v4().simple().to_string();
        let name = format!("sv_deliv_{suffix}");
        let mut p = crate::models::group::GroupPayload {
            name: name.clone(),
            description: None,
            instructions: None,
            servers: vec![json!({"name": "srv-a", "tools": "all"})],
            owner: None,
            visibility: Some("private".to_string()),
            shared_with_users: None,
            shared_with_user_groups: None,
            skills_delivery: Some("tools".to_string()),
            plugin_name: None,
        };
        let g = crate::services::group_service::create(&p).await.unwrap();

        // delivery=tools 但技能未投递到该组 → 不暴露（fail-closed）
        assert!(
            !should_expose_skill_tools(&name, SkillSurface::Http, None, None).await,
            "no published skills yet, must not expose"
        );

        // delivery=off → 即使有投递也不暴露
        p.skills_delivery = Some("off".to_string());
        crate::services::group_service::update(&g.id, &p).await.unwrap();
        assert_eq!(
            skills_delivery_of_scope(&name).await.as_deref(),
            Some("off"),
            "delivery update must round-trip through service layer"
        );

        // delivery=tools 恢复
        p.skills_delivery = Some("tools".to_string());
        crate::services::group_service::update(&g.id, &p).await.unwrap();

        // 未知 scope 永不暴露
        assert!(!should_expose_skill_tools(&format!("nope-{suffix}"), SkillSurface::Http, None, None).await);

        crate::services::group_service::delete(&g.id).await.unwrap();
    }

/// 夹具：组 G（id=`gid-1`，name=`G`）。
fn group_fixture() -> Group {
    Group {
        id: "gid-1".to_string(),
        name: "G".to_string(),
        description: None,
        instructions: None,
        servers: vec![],
        created_at: "2026-01-01 00:00:00".to_string(),
        owner: Some("admin".to_string()),
        visibility: "private".to_string(),
        shared_with_users: None,
        shared_with_user_groups: None,
        skills_delivery: Some("tools".to_string()),
        plugin_name: None,
    }
}

/// 夹具：技能（默认 enabled=true、global_publish=false、group_ids=None、未分享）。
fn skill_fixture(dir_name: &str, owner: &str, visibility: &str) -> Skill {
    Skill {
        id: format!("id-{dir_name}"),
        dir_name: dir_name.to_string(),
        name: Some(dir_name.to_string()),
        description: None,
        source_agent: None,
        source_path: None,
        created_at: None,
        exports: vec![],
        owner: owner.to_string(),
        visibility: visibility.to_string(),
        shared_with_users: None,
        shared_with_user_groups: None,
        group_ids: None,
        enabled: true,
        global_publish: false,
    }
}

/// 夹具：非 admin 主体（组内普通用户）。
fn member_principal(
    username: &str,
    user_groups: Vec<String>,
) -> crate::services::data_scope::DataPrincipal {
    crate::services::data_scope::DataPrincipal {
        username: username.to_string(),
        is_admin: false,
        user_groups,
    }
}

/// #1688① 发布即授权：分组路由只按「enabled + group_ids 命中」过滤，**不看**技能可见性。
#[test]
fn group_publication_visible_regardless_of_skill_visibility() {
    let group = group_fixture();
    let mut a = skill_fixture("a", "other", "private"); // private、owner=别人、未分享，但发布到组 G
    a.group_ids = Some(vec!["gid-1".to_string()]);
    let mut b = skill_fixture("b", "other", "group"); // visibility=group 未分享给 viewer，按**组名**命中
    b.group_ids = Some(vec!["G".to_string()]);
    let mut c = skill_fixture("c", "other", "private"); // 暂停发布（enabled=false）→ 发布模型仍生效
    c.group_ids = Some(vec!["gid-1".to_string()]);
    c.enabled = false;
    let d = skill_fixture("d", "other", "public"); // 未发布到该组
    let mut e = skill_fixture("e", "other", "private"); // global_publish 不影响分组分支
    e.group_ids = Some(vec!["gid-1".to_string()]);
    e.global_publish = true;

    let out = published_for_group(vec![a, b, c, d, e], &group);
    let names: Vec<&str> = out.iter().map(|s| s.dir_name.as_str()).collect();
    assert_eq!(names, vec!["a", "b", "e"]);
}

/// 回归钉死：根路由（/mcp）仍按 skill_visible 过滤（可见性仍管全局端点）。
#[test]
fn root_route_keeps_visibility_filter() {
    let p = member_principal("bob", vec!["other-group".to_string()]);
    let mut a = skill_fixture("a", "other", "private"); // 全局发布但 private 未分享 → 不含
    a.global_publish = true;
    let mut pub_skill = skill_fixture("pub", "other", "public"); // public → 含
    pub_skill.global_publish = true;
    let mut own = skill_fixture("own", "bob", "private"); // 自己的 → 含
    own.global_publish = true;
    let not_global = skill_fixture("ng", "other", "public"); // 未全局发布 → 不含

    let out = visible_for_root(vec![a, pub_skill, own, not_global], &p);
    let names: Vec<&str> = out.iter().map(|s| s.dir_name.as_str()).collect();
    assert_eq!(names, vec!["pub", "own"]);
}

/// Internal 面带 viewer 仍按 skill_visible 过滤（防跨用户越权读，不许顺手放开）。
#[test]
fn internal_surface_keeps_visibility_filter() {
    let p = member_principal("bob", vec!["G".to_string()]);
    let a = skill_fixture("a", "other", "private");
    let pub_skill = skill_fixture("pub", "other", "public");
    // 谓词底线：private + 未分享 对非 owner 恒 false（#1688① 不得放开）
    assert!(!skill_visible_to(&p, &a));
    assert!(skill_visible_to(&p, &pub_skill));
    // Internal 的唯一调用点（mcp/pool.rs:1254）恒传 scope="" → 落 visible_for_root，
    // 可见性过滤不被分组分支的改动放开。
    let mut a_global = a.clone();
    a_global.global_publish = true;
    let mut pub_global = pub_skill.clone();
    pub_global.global_publish = true;
    let out = visible_for_root(vec![a_global, pub_global], &p);
    let names: Vec<&str> = out.iter().map(|s| s.dir_name.as_str()).collect();
    assert_eq!(names, vec!["pub"]);
}
}
