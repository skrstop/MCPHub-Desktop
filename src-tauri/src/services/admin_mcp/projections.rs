//! admin 面秘密投影层（照抄上游 projections.ts；秘密隐藏语义对齐 services/server_value_visibility.rs）。
//! 字段允许清单：一个字段到达 agent 仅当某投影函数点名它；管理 API 载荷绝不透传。

use serde_json::{json, Map, Value};

/// 字段类型（投影器分发表的行类型）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FieldKind {
    /// 凭据类：只报 `{"set": bool}`「已设/未设」。
    SecretLike,
    /// 名字映射类（headers/env）：只报排序名字数组。
    NameOnlyMap,
    /// URL 类：redact_url（去 userinfo/query 值/hash）。
    Url,
    /// 普通字段：原样透传。
    Plain,
    /// 不透明字段：省略（fail-closed 默认）。
    Opaque,
}

/// 唯一的「字段路径→类型」映射表；新增敏感字段 = 这里加一行。
const FIELD_TABLE: &[(&str, FieldKind)] = &[
    ("url", FieldKind::Url),
    ("openapi_url", FieldKind::Url),
    ("openapi.url", FieldKind::Url),
    ("install_base_url", FieldKind::Url),
    ("install.baseUrl", FieldKind::Url),
    ("headers", FieldKind::NameOnlyMap),
    ("env", FieldKind::NameOnlyMap),
    ("password", FieldKind::SecretLike),
    ("secret", FieldKind::SecretLike),
    ("client_secret", FieldKind::SecretLike),
    ("token", FieldKind::SecretLike),
    ("api_key", FieldKind::SecretLike),
    ("api_key_set", FieldKind::SecretLike),
    ("database_url", FieldKind::SecretLike),
    ("db_url", FieldKind::SecretLike),
    ("llm_provider_api_key", FieldKind::SecretLike),
    ("azure_openai_api_key", FieldKind::SecretLike),
    ("authorization", FieldKind::SecretLike),
];

/// 字段路径 → 投影类型（未知路径 fail-closed 归 Opaque）。
pub fn classify_field(path: &str) -> FieldKind {
    FIELD_TABLE
        .iter()
        .find(|(name, _)| *name == path)
        .map(|(_, kind)| *kind)
        .unwrap_or(FieldKind::Opaque)
}

fn is_set(value: &Value) -> bool {
    matches!(value, Value::String(s) if !s.trim().is_empty())
}

/// 按类型分发投影：SecretLike → {"set": bool}；NameOnlyMap → 排序名字数组；
/// Url → redact_url（解析失败/缺失 → Null，由调用方省略）；Plain → 原样；Opaque → Null（省略）。
pub fn project_value(kind: FieldKind, value: &Value) -> Value {
    match kind {
        FieldKind::SecretLike => json!({ "set": is_set(value) }),
        FieldKind::NameOnlyMap => match value {
            Value::Object(map) => {
                let mut names: Vec<&String> = map.keys().collect();
                names.sort();
                Value::Array(names.into_iter().map(|n| Value::String(n.clone())).collect())
            }
            _ => Value::Null,
        },
        FieldKind::Url => match redact_url(value.as_str()) {
            Some(url) => Value::String(url),
            None => Value::Null,
        },
        FieldKind::Plain => value.clone(),
        FieldKind::Opaque => Value::Null,
    }
}

/// SecretLike 投影的便捷读取：`{"set": bool}` → bool（system config 的 `*Set` 布尔用）。
pub fn secret_flag(value: &Value) -> bool {
    project_value(FieldKind::SecretLike, value)
        .get("set")
        .and_then(Value::as_bool)
        .unwrap_or(false)
}

fn is_object(value: &Value) -> bool {
    value.is_object()
}

fn string_or_undefined(value: &Value) -> Option<String> {
    match value {
        Value::String(s) if !s.is_empty() => Some(s.clone()),
        _ => None,
    }
}

/// 去掉值为 Null 的键（照抄上游 compact()）。
fn compact(value: Value) -> Value {
    match value {
        Value::Object(map) => {
            let kept: Map<String, Value> =
                map.into_iter().filter(|(_, v)| !v.is_null()).collect();
            Value::Object(kept)
        }
        other => other,
    }
}

/// 照抄 redactUrl()：去 userinfo/query 值/hash，query 只留参数名（`name=…`）；
/// 解析失败返回 "[unparseable URL]"；空/非字符串返回 None。
pub fn redact_url(raw: Option<&str>) -> Option<String> {
    let raw = raw?;
    if raw.is_empty() {
        return None;
    }
    match url::Url::parse(raw) {
        Ok(mut parsed) => {
            let names: Vec<String> = parsed
                .query_pairs()
                .map(|(name, _)| name.to_string())
                .collect::<std::collections::BTreeSet<_>>()
                .into_iter()
                .collect();
            let _ = parsed.set_username("");
            let _ = parsed.set_password(None);
            parsed.set_query(None);
            parsed.set_fragment(None);
            if names.is_empty() {
                Some(parsed.to_string())
            } else {
                let query = names.iter().map(|n| format!("{n}=…")).collect::<Vec<_>>().join("&");
                Some(format!("{parsed}?{query}"))
            }
        }
        Err(_) => Some("[unparseable URL]".to_string()),
    }
}

/// headers/env 只报名字：visible + hiddenValues 合并去重排序；空 → None。
fn value_names(config: &Value, field: &str) -> Option<Value> {
    let mut names: Vec<String> = Vec::new();
    if let Some(map) = config.get(field).and_then(Value::as_object) {
        names.extend(map.keys().cloned());
    }
    if let Some(hidden) = config
        .get("hiddenValues")
        .and_then(|hv| hv.get(field))
        .and_then(Value::as_array)
    {
        names.extend(
            hidden
                .iter()
                .filter_map(|v| v.as_str())
                .map(str::to_string),
        );
    }
    names.sort();
    names.dedup();
    if names.is_empty() {
        None
    } else {
        Some(Value::Array(names.into_iter().map(Value::String).collect()))
    }
}

/// 照抄 projectInputSchema()：只回 {parameters: {参数名: {type?, required}}}——
/// 参数 description 永不返回；type 数组 join('|')。
pub fn project_input_schema(schema: &Value) -> Value {
    let properties = schema
        .get("properties")
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    let required: std::collections::HashSet<String> = schema
        .get("required")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str())
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();
    let mut parameters = Map::new();
    for (name, property) in &properties {
        let type_str = property.get("type").map(|t| match t {
            Value::Array(items) => items
                .iter()
                .filter_map(|v| v.as_str())
                .collect::<Vec<_>>()
                .join("|"),
            Value::String(s) if !s.is_empty() => s.clone(),
            _ => String::new(),
        });
        let mut entry = Map::new();
        if let Some(t) = type_str.filter(|t| !t.is_empty()) {
            entry.insert("type".to_string(), Value::String(t));
        }
        if required.contains(name) {
            entry.insert("required".to_string(), Value::Bool(true));
        }
        parameters.insert(name.clone(), Value::Object(entry));
    }
    json!({ "parameters": parameters })
}

fn server_type(config: &Value) -> Option<String> {
    string_or_undefined(config.get("type").unwrap_or(&Value::Null))
        .or_else(|| {
            if config.get("command").is_some() {
                Some("stdio".to_string())
            } else if config.get("url").is_some() {
                Some("sse".to_string())
            } else {
                None
            }
        })
}

/// 照抄 projectServerSummary()：name/type/status/enabled/hasError/owner/visibility/toolCount…
pub fn project_server_summary(server: &Value) -> Value {
    let config = server.get("config").cloned().unwrap_or(Value::Null);
    let tools = server.get("tools").and_then(Value::as_array).cloned().unwrap_or_default();
    let enabled_tool_count =
        tools.iter().filter(|t| t.get("enabled") != Some(&Value::Bool(false))).count();
    compact(json!({
        "name": server.get("name"),
        "type": server_type(&config),
        "status": server.get("status"),
        "enabled": server.get("enabled") != Some(&Value::Bool(false)),
        "hasError": if server.get("error").is_some_and(|e| !e.is_null()) { json!(true) } else { Value::Null },
        "owner": string_or_undefined(server.get("owner").unwrap_or(&Value::Null)),
        "visibility": string_or_undefined(server.get("visibility").unwrap_or(&Value::Null)),
        "toolCount": tools.len(),
        "enabledToolCount": enabled_tool_count,
    }))
}

/// 照抄 projectServerDetail()：在 summary 之上加 redact_url(url)、headers/env 只报名字、
/// stdio 只报可执行文件与参数个数；每项 secret 报 {set: bool}「已设/未设」。
pub fn project_server_detail(server: &Value) -> Value {
    let config = server.get("config").cloned().unwrap_or(Value::Null);
    let config_ref = &config;
    let empty = Value::Null;
    let config_obj = if is_object(config_ref) { config_ref } else { &empty };
    let type_str = server_type(config_obj);
    let is_stdio = type_str.as_deref() == Some("stdio");
    compact(json!({
        "name": server.get("name"),
        "status": server.get("status"),
        "type": type_str,
        "enabled": config_obj.get("enabled") != Some(&Value::Bool(false)),
        "description": string_or_undefined(config_obj.get("description").unwrap_or(&Value::Null)),
        "owner": string_or_undefined(config_obj.get("owner").unwrap_or(&Value::Null)),
        "visibility": string_or_undefined(config_obj.get("visibility").unwrap_or(&Value::Null)),
        "sharedWithUsers": config_obj.get("sharedWithUsers").filter(|v| v.is_array()),
        "sharedWithUserGroups": config_obj.get("sharedWithUserGroups").filter(|v| v.is_array()),
        "tags": config_obj.get("tags").filter(|v| v.is_array()),
        "url": redact_url(config_obj.get("url").and_then(Value::as_str)),
        "openapiUrl": redact_url(config_obj.get("openapi").and_then(|o| o.get("url")).and_then(Value::as_str)),
        // stdio 命令行常在参数里夹带凭据：只报可执行文件与参数个数，绝不报值。
        "command": if is_stdio { string_or_undefined(config_obj.get("command").unwrap_or(&Value::Null)) } else { None },
        "argumentCount": if is_stdio { config_obj.get("args").and_then(Value::as_array).map(|a| a.len()) } else { None },
        // header 与环境变量值只报名字。
        "headerNames": value_names(config_obj, "headers"),
        "envNames": value_names(config_obj, "env"),
        "toolCount": server.get("tools").and_then(Value::as_array).map(|a| a.len()),
    }))
}

/// projectTool 的选项。
pub struct ProjectToolOpts {
    pub include_upstream_description: bool,
    pub selected: Option<bool>,
}

/// 照抄 projectTool()：effective description（hub 覆盖值）、project_input_schema、
/// include_upstream_description=false 时剥离 upstream description；group 视图带 selected。
pub fn project_tool(tool: &Value, opts: ProjectToolOpts) -> Value {
    let mut out = json!({
        "name": tool.get("name"),
        "enabled": tool.get("enabled") != Some(&Value::Bool(false)),
        "selected": opts.selected,
        "description": string_or_undefined(tool.get("description").unwrap_or(&Value::Null)),
        "hasDescriptionOverride": if tool.get("hasDescriptionOverride") == Some(&Value::Bool(true)) { json!(true) } else { Value::Null },
        "upstreamDescription": if opts.include_upstream_description {
            string_or_undefined(tool.get("defaultDescription").unwrap_or(&Value::Null))
        } else {
            None
        },
    });
    if let Value::Object(map) = &mut out {
        if let Value::Object(params) = project_input_schema(tool.get("inputSchema").unwrap_or(&Value::Null)) {
            for (key, value) in params {
                map.insert(key, value);
            }
        }
    }
    compact(out)
}

fn project_group_server(entry: &Value) -> Option<Value> {
    if let Some(name) = entry.as_str() {
        return Some(json!({ "name": name, "tools": "all" }));
    }
    let entry = entry.as_object()?;
    Some(compact(json!({
        "name": entry.get("name"),
        "alias": string_or_undefined(entry.get("alias").unwrap_or(&Value::Null)),
        "preserveToolNames": if entry.get("preserveToolNames") == Some(&Value::Bool(true)) { json!(true) } else { Value::Null },
        "tools": entry.get("tools").cloned().unwrap_or_else(|| json!("all")),
    })))
}

/// 照抄 projectGroup()：detail=true 时带每成员服务器 alias 与工具选择。
pub fn project_group(group: &Value, detail: bool) -> Value {
    let servers: Vec<Value> = group
        .get("servers")
        .and_then(Value::as_array)
        .map(|arr| arr.iter().filter_map(project_group_server).collect())
        .unwrap_or_default();
    let base = json!({
        "id": group.get("id"),
        "name": group.get("name"),
        "description": string_or_undefined(group.get("description").unwrap_or(&Value::Null)),
        "visibility": string_or_undefined(group.get("visibility").unwrap_or(&Value::Null))
            .unwrap_or_else(|| "private".to_string()),
        "owner": string_or_undefined(group.get("owner").unwrap_or(&Value::Null)),
    });
    if detail {
        let mut out = base;
        if let Value::Object(map) = &mut out {
            map.insert(
                "instructions".to_string(),
                string_or_undefined(group.get("instructions").unwrap_or(&Value::Null))
                    .map(Value::String)
                    .unwrap_or(Value::Null),
            );
            map.insert("sharedWithUsers".to_string(), group.get("sharedWithUsers").filter(|v| v.is_array()).cloned().unwrap_or(Value::Null));
            map.insert("sharedWithUserGroups".to_string(), group.get("sharedWithUserGroups").filter(|v| v.is_array()).cloned().unwrap_or(Value::Null));
            map.insert("servers".to_string(), Value::Array(servers));
        }
        compact(out)
    } else {
        let mut out = base;
        if let Value::Object(map) = &mut out {
            map.insert("serverCount".to_string(), json!(servers.len()));
            map.insert(
                "servers".to_string(),
                Value::Array(
                    servers
                        .iter()
                        .filter_map(|s| s.get("name").cloned())
                        .collect(),
                ),
            );
        }
        compact(out)
    }
}

/// 照抄 projectKey()：id/name/kind/owner/scope/expiresAt/lastUsed/enabled——
/// key 值与哈希永不出现。
pub fn project_key(key: &Value) -> Value {
    compact(json!({
        "id": key.get("id"),
        "name": key.get("name"),
        "kind": key.get("kind").cloned().unwrap_or_else(|| json!("system")),
        "owner": string_or_undefined(key.get("owner").unwrap_or(&Value::Null)),
        "enabled": key.get("enabled") != Some(&Value::Bool(false)),
        "accessType": key.get("accessType"),
        "allowedGroups": key.get("allowedGroups").filter(|v| v.is_array()),
        "allowedServers": key.get("allowedServers").filter(|v| v.is_array()),
        "excludedGroups": key.get("excludedGroups").filter(|v| v.is_array()),
        "excludedServers": key.get("excludedServers").filter(|v| v.is_array()),
        "expiresAt": key.get("expiresAt"),
        "lastUsedAt": key.get("lastUsedAt"),
    }))
}

/// 照抄 projectSystemConfig()：路由/智能路由/压缩/命名/OAuth server/adminMcp 投影，
/// 全部凭据与连接串 → {set: bool}（经投影器分发表 SecretLike 分支）。
pub fn project_system_config(config: Option<&Value>) -> Value {
    let system_config = config.cloned().unwrap_or(Value::Null);
    let empty = Value::Null;
    let sc = if is_object(&system_config) { &system_config } else { &empty };
    let routing = sc.get("routing").cloned().unwrap_or(Value::Null);
    let smart = sc.get("smartRouting").cloned().unwrap_or(Value::Null);
    let compression = sc.get("toolResultCompression").cloned().unwrap_or(Value::Null);
    let empty_obj = json!({});
    let routing = if is_object(&routing) { &routing } else { &empty_obj };
    let smart = if is_object(&smart) { &smart } else { &empty_obj };
    let compression = if is_object(&compression) { &compression } else { &empty_obj };
    compact(json!({
        "dashboardName": string_or_undefined(sc.get("dashboardName").unwrap_or(&Value::Null)),
        "nameSeparator": string_or_undefined(sc.get("nameSeparator").unwrap_or(&Value::Null)),
        "normalizeToolNames": sc.get("normalizeToolNames") == Some(&Value::Bool(true)),
        "enableSessionRebuild": sc.get("enableSessionRebuild") == Some(&Value::Bool(true)),
        "routing": compact(json!({
            "enableGlobalRoute": routing.get("enableGlobalRoute").cloned().unwrap_or_else(|| json!(true)),
            "enableGroupNameRoute": routing.get("enableGroupNameRoute").cloned().unwrap_or_else(|| json!(true)),
            "enableBearerAuth": routing.get("enableBearerAuth").cloned().unwrap_or_else(|| json!(true)),
            "skipAuth": routing.get("skipAuth") == Some(&Value::Bool(true)),
            "bearerAuthHeaderName": string_or_undefined(routing.get("bearerAuthHeaderName").unwrap_or(&Value::Null)),
            "allowAuthorizationPassthrough": routing.get("allowAuthorizationPassthrough") == Some(&Value::Bool(true)),
        })),
        "smartRouting": compact(json!({
            "enabled": smart.get("enabled") == Some(&Value::Bool(true)),
            "embeddingProvider": string_or_undefined(smart.get("embeddingProvider").unwrap_or(&Value::Null)),
            "embeddingModel": string_or_undefined(smart.get("embeddingModel").unwrap_or(&Value::Null)),
            "progressiveDisclosure": smart.get("progressiveDisclosure").filter(|v| v.is_boolean()),
            "serverDescriptionMode": string_or_undefined(smart.get("serverDescriptionMode").unwrap_or(&Value::Null)),
            "similarityThreshold": smart.get("similarityThreshold").filter(|v| v.is_number()),
            "fullSchemaTopN": smart.get("fullSchemaTopN").filter(|v| v.is_number()),
            "toolDefinitionFields": smart.get("toolDefinitionFields").filter(|v| v.is_array()),
            "databaseUrlSet": secret_flag(smart.get("dbUrl").unwrap_or(&Value::Null)),
            "providerApiKeySet": secret_flag(smart.get("llmProviderApiKey").unwrap_or(&Value::Null))
                || secret_flag(smart.get("azureOpenaiApiKey").unwrap_or(&Value::Null)),
        })),
        "toolResultCompression": compact(json!({
            "enabled": compression.get("enabled") == Some(&Value::Bool(true)),
            "minTokens": compression.get("minTokens").filter(|v| v.is_number()),
            "maxOutputTokens": compression.get("maxOutputTokens").filter(|v| v.is_number()),
            "strategy": string_or_undefined(compression.get("strategy").unwrap_or(&Value::Null)),
        })),
        "discoveryEnabled": sc.get("discovery").and_then(|d| d.get("enabled")) == Some(&Value::Bool(true)),
        "activityLogStoresToolPayload": sc.get("activityLog").and_then(|a| a.get("storeToolPayload")) != Some(&Value::Bool(false)),
        "auditRetentionDays": sc.get("audit").and_then(|a| a.get("retentionDays")).filter(|v| v.is_number()),
        "installBaseUrl": redact_url(sc.get("install").and_then(|i| i.get("baseUrl")).and_then(Value::as_str)),
        "oauthServerEnabled": sc.get("oauthServer").and_then(|o| o.get("enabled")) == Some(&Value::Bool(true)),
        "forwardAuthEnabled": sc.get("auth").and_then(|a| a.get("forwardAuth")).and_then(|f| f.get("enabled")) == Some(&Value::Bool(true)),
        "adminMcp": compact(json!({
            "enabled": sc.get("adminMcp").and_then(|a| a.get("enabled")) == Some(&Value::Bool(true)),
            "readOnly": sc.get("adminMcp").and_then(|a| a.get("readOnly")) != Some(&Value::Bool(false)),
        })),
    }))
}
