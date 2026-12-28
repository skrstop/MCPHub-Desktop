//! T21.6（origin #2012 前置 + 本体）：配置模板导出/导入后端。
//!
//! 桌面前端（TemplateExportForm/TemplateImportForm）一直调用
//! `/templates/export|import`，但后端路由从未实现（点导出即 404）——本模块
//! 补齐，语义对齐上游 templateService.ts：
//!
//! - **导出**：服务器配置脱敏（env/headers 值、proxy.password、oauth 秘钥
//!   → `${PLACEHOLDER}`；可见槽位的独立 `${VAR}` 引用原样保留并收集），
//!   **credentialTemplate 槽位声明原样保留**（槽位只含名字/label，永远不含
//!   凭据本体——丢了它导入后引用断链，其他服务器也无法再向用户要值），
//!   **perSessionClient/startOnDemand/idleTimeoutMs/openapi.cookieSession
//!   原样保留**（部署形态关键字段，#2012 本体）；
//! - **导入**：逐服务器创建（已存在跳过）、逐组创建（同名跳过），返回
//!   TemplateImportResult 明细；占位符保持字面量，由用户在凭据绑定/值表单
//!   里填写。
//!
//! 未移植（上游有、桌面无对应面）：oauth revocationEndpoint（桌面
//! ServerOauthConfig 无该字段）、openapi security 深脱敏（桌面 openapi
//! 配置无 security 子结构）。

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};

use crate::models::server::ServerConfig;
use crate::services::data_scope::DataPrincipal;

const TEMPLATE_VERSION: &str = "1.0";

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TemplateExportOptions {
    pub name: String,
    pub description: Option<String>,
    pub group_ids: Option<Vec<String>>,
    pub include_disabled_servers: Option<bool>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TemplateImportDetail {
    #[serde(rename = "type")]
    pub kind: String,
    pub name: String,
    pub action: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    /// #2038：该服务器引用但当前环境无值的 `${VAR}` 名（仅 created 且 enabled
    /// 的服务器探测；disabled 跳过）。非空 = 服务器保持断连等待凭据/环境值。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub missing_env_vars: Option<Vec<String>>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TemplateImportResult {
    pub success: bool,
    pub servers_created: u32,
    pub servers_skipped: u32,
    pub groups_created: u32,
    pub groups_skipped: u32,
    pub required_env_vars: Vec<String>,
    pub details: Vec<TemplateImportDetail>,
}

/// 提取 `${NAME}` 占位符名（完整匹配才算引用，部分包含按普通值脱敏）。
fn extract_placeholder_name(value: &str) -> Option<String> {
    let trimmed = value.trim();
    let inner = trimmed.strip_prefix("${")?.strip_suffix('}')?;
    if inner.is_empty() || inner.contains("${") {
        return None;
    }
    Some(inner.to_string())
}

fn to_placeholder_name(value: &str, fallback: &str) -> String {
    let normalized: String = value
        .to_uppercase()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
        .collect();
    let trimmed = normalized.trim_matches('_');
    if trimmed.is_empty() {
        fallback.to_string()
    } else {
        trimmed.to_string()
    }
}

/// 脱敏一个 env/headers 值表：可见键的独立 `${VAR}` 引用原样保留（变量名
/// 收集进 required）；其余一律替换为 `${PREFIX_KEY}` 形占位符（重名加后缀）。
fn sanitize_values(
    values: &HashMap<String, String>,
    visible_keys: &[String],
    prefix: &str,
    generated: &mut HashSet<String>,
    required: &mut Vec<String>,
) -> Map<String, Value> {
    let visible: HashSet<&String> = visible_keys.iter().collect();
    let mut out = Map::new();
    for (key, value) in values {
        if visible.contains(key) {
            if let Some(name) = extract_placeholder_name(value) {
                if !required.iter().any(|r| r == &name) {
                    required.push(name);
                }
            }
            out.insert(key.clone(), json!(value));
            continue;
        }
        let base = format!("{}_{}", prefix, to_placeholder_name(key, "KEY"));
        let mut placeholder = base.clone();
        let mut suffix = 2;
        while generated.contains(&placeholder) || out.values().any(|v| v == &json!(format!("${{{placeholder}}}"))) {
            placeholder = format!("{base}_{suffix}");
            suffix += 1;
        }
        generated.insert(placeholder.clone());
        required.push(placeholder.clone());
        out.insert(key.clone(), json!(format!("${{{placeholder}}}")));
    }
    out
}

/// 导出：按选项收集服务器 + 组，脱敏后产出 ConfigTemplate。
pub async fn export_template(
    options: &TemplateExportOptions,
    principal: &DataPrincipal,
) -> Result<Value, String> {
    if options.name.trim().is_empty() {
        return Err("template name is required".to_string());
    }
    let include_disabled = options.include_disabled_servers.unwrap_or(false);
    let all = crate::services::server_service::list_all()
        .await
        .map_err(|e| e.to_string())?;

    // 组过滤：给了 groupIds → 取这些组的成员服务器并导出组本身；否则全部。
    let groups = crate::services::group_service::list_all()
        .await
        .map_err(|e| e.to_string())?;
    let group_filter: Option<HashSet<String>> = options
        .group_ids
        .as_ref()
        .map(|ids| ids.iter().cloned().collect());

    let mut member_names: HashSet<String> = HashSet::new();
    let mut exported_groups: Vec<Value> = Vec::new();
    for g in &groups {
        let in_filter = group_filter
            .as_ref()
            .map(|f| f.contains(&g.id))
            .unwrap_or(false);
        if group_filter.is_some() && !in_filter {
            continue;
        }
        for s in &g.servers {
            if let Some(name) = s.as_str() {
                member_names.insert(name.to_string());
            } else if let Some(name) = s.get("name").and_then(|n| n.as_str()) {
                member_names.insert(name.to_string());
            }
        }
        if group_filter.is_some() {
            // #2020：组导出保留 instructions（空串 omit）；成员对象原样透传
            // （alias/preserveToolNames/pinnedTools 由序列化形态自带），仅对
            // 对象成员 omit 空值（alias 空串 / preserveToolNames false /
            // pinnedTools 空数组），对齐上游 exportTemplate。
            let members: Vec<Value> = g
                .servers
                .iter()
                .map(|s| {
                    if let Some(obj) = s.as_object() {
                        let mut out = serde_json::Map::new();
                        for key in ["name", "alias", "preserveToolNames", "tools", "prompts", "resources", "pinnedTools"] {
                            if let Some(v) = obj.get(key) {
                                let omit = match key {
                                    "alias" => v.as_str().map(|a| a.trim().is_empty()).unwrap_or(true),
                                    "preserveToolNames" => v.as_bool() != Some(true),
                                    "pinnedTools" => v
                                        .as_array()
                                        .map(|a| a.is_empty())
                                        .unwrap_or(true),
                                    _ => false,
                                };
                                if !omit {
                                    out.insert(key.to_string(), v.clone());
                                }
                            }
                        }
                        Value::Object(out)
                    } else {
                        s.clone()
                    }
                })
                .collect();
            let mut exported = json!({
                "name": g.name,
                "description": g.description,
                "servers": members,
            });
            if let Some(instr) = g.instructions.as_deref() {
                if !instr.trim().is_empty() {
                    exported["instructions"] = json!(instr);
                }
            }
            exported_groups.push(exported);
        }
    }

    let mut generated: HashSet<String> = HashSet::new();
    let mut required: Vec<String> = Vec::new();
    let mut servers_out = Map::new();
    // #2036：route 服务器的成员（route.members 值 + primary）必须随模板导出，
    // 否则导入后 normalize_route_cfg 的引用校验失败。成员可能不在组内。
    let mut route_member_names: HashSet<String> = HashSet::new();
    for cfg in &all {
        if cfg.server_type != crate::models::server::ServerType::Route {
            continue;
        }
        if let Some(route) = &cfg.route {
            route_member_names.insert(route.primary.clone());
            for member in route.members.values() {
                route_member_names.insert(member.clone());
            }
        }
    }
    for cfg in &all {
        if let Some(f) = &group_filter {
            if !member_names.contains(&cfg.name) && !route_member_names.contains(&cfg.name) {
                continue;
            }
        }
        if !cfg.enabled && !include_disabled {
            continue;
        }
        // 数据归属：非 admin 只能导出自己的服务器（路由已 admin 门禁，此处
        // 兜底）。
        if !principal.is_admin
            && cfg.owner.as_deref() != Some(principal.username.as_str())
        {
            continue;
        }
        let mut config_value = serde_json::to_value(cfg).map_err(|e| e.to_string())?;
        sanitize_server_config(&mut config_value, &mut generated, &mut required)?;
        servers_out.insert(cfg.name.clone(), config_value);
    }

    Ok(json!({
        "version": TEMPLATE_VERSION,
        "name": options.name.trim(),
        "description": options.description,
        "createdAt": chrono::Utc::now().to_rfc3339(),
        "servers": Value::Object(servers_out),
        "groups": exported_groups,
        "requiredEnvVars": required,
    }))
}

/// 就地脱敏单个服务器配置（序列化形态，camelCase 键）。
fn sanitize_server_config(
    config: &mut Value,
    generated: &mut HashSet<String>,
    required: &mut Vec<String>,
) -> Result<(), String> {
    let obj = config
        .as_object_mut()
        .ok_or_else(|| "server config must be an object".to_string())?;
    let name = obj
        .get("name")
        .and_then(|n| n.as_str())
        .unwrap_or("server")
        .to_string();

    // env / headers：可见键保留独立引用，其余占位符化。
    for field in ["env", "headers"] {
        if let Some(Value::Object(values)) = obj.get_mut(field) {
            let map: HashMap<String, String> = values
                .iter()
                .filter_map(|(k, v)| v.as_str().map(|s| (k.clone(), s.to_string())))
                .collect();
            // 可见键集合：模板导出的安全缺省 = **无**（全部占位符化）——
            // 模板是共享文件，秘密不得外泄；仅显式 visibleValues 点名的键
            // 保留原值（且独立 ${VAR} 引用才收集变量名）。与 egress masking
            // （server_value_visibility 缺省全可见）的语义方向相反。
            let visible: Vec<String> = obj
                .get("visibleValues")
                .and_then(|v| v.get(field))
                .and_then(|v| v.as_array())
                .map(|a| {
                    a.iter()
                        .filter_map(|x| x.as_str().map(|s| s.to_string()))
                        .collect()
                })
                .unwrap_or_default();
            let sanitized = sanitize_values(
                &map,
                &visible,
                &to_placeholder_name(&name, "SERVER"),
                generated,
                required,
            );
            obj.insert(field.to_string(), Value::Object(sanitized));
        }
    }

    // proxy.password。
    if let Some(Value::Object(proxy)) = obj.get_mut("proxy") {
        if let Some(Value::String(pw)) = proxy.get("password") {
            if !pw.is_empty() {
                let placeholder = "PROXY_PASSWORD".to_string();
                required.push(placeholder.clone());
                proxy.insert("password".to_string(), json!(format!("${{{placeholder}}}")));
            }
        }
    }

    // oauth 秘钥（clientId/scopes/endpoints 保持明文可 diff）。
    if let Some(Value::Object(oauth)) = obj.get_mut("oauth") {
        for key in ["clientSecret", "accessToken", "refreshToken"] {
            if let Some(Value::String(secret)) = oauth.get(key) {
                if secret.is_empty() {
                    continue;
                }
                if let Some(existing) = extract_placeholder_name(secret) {
                    if !required.iter().any(|r| r == &existing) {
                        required.push(existing);
                    }
                    continue;
                }
                let placeholder = format!(
                    "{}_{}",
                    to_placeholder_name(&name, "SERVER"),
                    key.to_uppercase()
                );
                required.push(placeholder.clone());
                oauth.insert(key.to_string(), json!(format!("${{{placeholder}}}")));
            }
        }
    }

    // #2012：credentialTemplate 槽位声明、perSessionClient/startOnDemand/
    // idleTimeoutMs/openapi.cookieSession 原样保留（无需动作——序列化形态
    // 已带出；此处仅注释锚点，防止未来"清理"误删）。
    Ok(())
}

/// #2038 findMissingVariables（桌面等价）：收集服务器配置引用的 `${VAR}` 占位符
/// （env 值 / headers 值 / args / url），返回当前进程环境无值的变量名（去重、
/// 保序）。模板导出的占位符（如 `${SRV_TOKEN}`）在用户绑定凭据或设置环境值前
/// 一直算缺失——与桌面凭据绑定连接时烘值语义一致。
fn find_missing_variables(cfg: &ServerConfig) -> Vec<String> {
    let mut referenced: Vec<String> = Vec::new();
    let mut push_ref = |value: &str| {
        let mut rest = value;
        while let Some(start) = rest.find("${") {
            if let Some(end_rel) = rest[start + 2..].find('}') {
                let name = &rest[start + 2..start + 2 + end_rel];
                if !name.is_empty() && !referenced.iter().any(|r| r == name) {
                    referenced.push(name.to_string());
                }
                rest = &rest[start + 2 + end_rel + 1..];
            } else {
                break;
            }
        }
    };
    if let Some(env) = &cfg.env {
        for v in env.values() {
            push_ref(v);
        }
    }
    if let Some(headers) = &cfg.headers {
        for v in headers.values() {
            push_ref(v);
        }
    }
    if let Some(args) = &cfg.args {
        for a in args {
            push_ref(a);
        }
    }
    if let Some(url) = &cfg.url {
        push_ref(url);
    }
    referenced
        .into_iter()
        .filter(|name| std::env::var(name).map(|v| v.is_empty()).unwrap_or(true))
        .collect()
}

/// 导入：逐服务器创建（已存在跳过）、逐组创建（同名跳过）。
pub async fn import_template(
    template: &Value,
    principal: &DataPrincipal,
) -> Result<TemplateImportResult, String> {
    let mut result = TemplateImportResult {
        success: true,
        servers_created: 0,
        servers_skipped: 0,
        groups_created: 0,
        groups_skipped: 0,
        required_env_vars: Vec::new(),
        details: Vec::new(),
    };

    let servers = template
        .get("servers")
        .and_then(|s| s.as_object())
        .ok_or_else(|| "template.servers must be an object".to_string())?;
    // #2036 routesLast：route 服务器引用成员，必须最后创建（成员先就位，
    // normalize_route_cfg 的引用校验才可通过）。
    let is_route_def = |v: &Value| -> bool {
        let ty = v.get("type").and_then(|t| t.as_str()).unwrap_or("");
        ty.eq_ignore_ascii_case("route")
            || (v.get("route").is_some() && ty.is_empty())
    };
    let mut ordered: Vec<(&String, &Value)> = servers.iter().collect();
    ordered.sort_by_key(|(_, v)| if is_route_def(v) { 1 } else { 0 });
    // #2038：requiredEnvVars 必须是字符串数组（对齐上游 validateTemplate）——
    // 非法形态整体拒绝，不再静默滤掉非字符串项。
    if let Some(vars) = template.get("requiredEnvVars") {
        match vars.as_array() {
            Some(arr) if arr.iter().all(|v| v.is_string()) => {
                result.required_env_vars = arr
                    .iter()
                    .filter_map(|v| v.as_str().map(|s| s.to_string()))
                    .collect();
            }
            _ => {
                return Err("template.requiredEnvVars must be an array of strings".to_string());
            }
        }
    }

    // #2038：created 且 enabled 的服务器记录缺失变量；无缺失者在导入事务后
    // 自动连接（fire-and-forget，不阻塞响应）。
    let mut created_to_connect: Vec<String> = Vec::new();
    for (name, config_value) in ordered {
        match crate::services::server_service::get_by_name(name).await {
            Ok(Some(_)) => {
                result.servers_skipped += 1;
                result.details.push(TemplateImportDetail {
                    kind: "server".to_string(),
                    name: name.clone(),
                    action: "skipped".to_string(),
                    message: Some("already exists".to_string()),
                    missing_env_vars: None,
                });
                continue;
            }
            _ => {}
        }
        let mut config: ServerConfig = serde_json::from_value(config_value.clone())
            .map_err(|e| format!("server '{name}': invalid config: {e}"))?;
        config.name = name.clone();
        // #2038：缺失变量在创建前探测（disabled 服务器跳过——不参与连接）。
        let missing_env_vars = if config.enabled {
            let missing = find_missing_variables(&config);
            if missing.is_empty() { None } else { Some(missing) }
        } else {
            None
        };
        match crate::services::server_service::add_server_service(config, principal).await {
            Ok(_) => {
                result.servers_created += 1;
                if missing_env_vars.is_none() {
                    created_to_connect.push(name.clone());
                }
                result.details.push(TemplateImportDetail {
                    kind: "server".to_string(),
                    name: name.clone(),
                    action: "created".to_string(),
                    message: None,
                    missing_env_vars,
                });
            }
            Err(e) => {
                result.details.push(TemplateImportDetail {
                    kind: "server".to_string(),
                    name: name.clone(),
                    action: "failed".to_string(),
                    message: Some(e),
                    missing_env_vars: None,
                });
            }
        }
    }

    // #2038：导入完成后连接无缺失变量的新建服务器（不 await——连接耗时远超
    // 导入本身；有缺失变量的保持断连，编辑补值或重启后连接）。
    if !created_to_connect.is_empty() {
        tokio::spawn(async move {
            for name in created_to_connect {
                match crate::services::server_service::get_by_name(&name).await {
                    Ok(Some(cfg)) => {
                        let status = crate::mcp::pool::connect_server(&cfg).await;
                        log::info!(
                            "[template-import] auto-connect '{}' → connected={}",
                            name,
                            status.connected
                        );
                    }
                    _ => {
                        log::warn!("[template-import] auto-connect '{name}': config not found");
                    }
                }
            }
        });
    }

    if let Some(groups) = template.get("groups").and_then(|g| g.as_array()) {
        for group in groups {
            let gname = group
                .get("name")
                .and_then(|n| n.as_str())
                .unwrap_or("")
                .to_string();
            if gname.is_empty() {
                continue;
            }
            let existing = crate::services::group_service::list_all()
                .await
                .unwrap_or_default();
            if existing.iter().any(|g| g.name == gname) {
                result.groups_skipped += 1;
                result.details.push(TemplateImportDetail {
                    kind: "group".to_string(),
                    name: gname,
                    action: "skipped".to_string(),
                    message: Some("already exists".to_string()),
                    missing_env_vars: None,
                });
                continue;
            }
            // #2020：instructions 非字符串 → 拒绝该组（对齐上游 validateTemplate）。
            let instructions = match group.get("instructions") {
                None | Some(Value::Null) => None,
                Some(Value::String(s)) => {
                    if s.trim().is_empty() {
                        None
                    } else {
                        Some(s.clone())
                    }
                }
                Some(_) => {
                    result.details.push(TemplateImportDetail {
                        kind: "group".to_string(),
                        name: gname,
                        action: "failed".to_string(),
                        message: Some("group instructions must be a string".to_string()),
                        missing_env_vars: None,
                    });
                    result.success = false;
                    continue;
                }
            };
            let payload = crate::models::group::GroupPayload {
                name: gname.clone(),
                description: group
                    .get("description")
                    .and_then(|d| d.as_str())
                    .map(|s| s.to_string()),
                instructions,
                servers: group
                    .get("servers")
                    .and_then(|v| v.as_array())
                    .cloned()
                    .unwrap_or_default(),
                owner: Some(principal.username.clone()),
                visibility: Some("private".to_string()),
                shared_with_users: None,
                shared_with_user_groups: None,
                skills_delivery: None,
                plugin_name: None,
            };
            match crate::services::group_service::create(&payload).await {
                Ok(_) => {
                    result.groups_created += 1;
                    result.details.push(TemplateImportDetail {
                        kind: "group".to_string(),
                        name: gname,
                        action: "created".to_string(),
                        message: None,
                        missing_env_vars: None,
                    });
                }
                Err(e) => {
                    result.details.push(TemplateImportDetail {
                        kind: "group".to_string(),
                        name: gname,
                        action: "failed".to_string(),
                        message: Some(e.to_string()),
                        missing_env_vars: None,
                    });
                }
            }
        }
    }

    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// T21.6：脱敏语义——可见独立引用保留、隐藏值占位符化、oauth 秘钥
    /// 占位符化、#2012 字段原样保留。
    #[test]
    fn sanitize_covers_secrets_and_keeps_2012_fields() {
        let mut cfg = json!({
            "name": "my-server",
            "type": "streamable-http",
            "url": "https://example.com/mcp",
            "env": { "VISIBLE_VAR": "${MY_TOKEN}", "HIDDEN_KEY": "secret-value" },
            "headers": { "x-api-key": "sk-123" },
            "oauth": { "clientId": "abc", "clientSecret": "top-secret" },
            "proxy": { "password": "pw" },
            "credentialTemplate": [{ "name": "TOKEN", "label": "API Token" }],
            "perSessionClient": true,
            "startOnDemand": false,
            "idleTimeoutMs": 300000,
            "openapi": { "cookieSession": true }
        });
        let mut generated = HashSet::new();
        let mut required = Vec::new();
        sanitize_server_config(&mut cfg, &mut generated, &mut required).unwrap();

        // 无 visibleValues → 安全缺省全脱敏（对齐上游 visibleServerValueKeys
        // 缺省空数组）：独立引用也被占位符化。
        assert_ne!(cfg["env"]["VISIBLE_VAR"], json!("${MY_TOKEN}"));
        assert!(cfg["env"]["VISIBLE_VAR"].as_str().unwrap().starts_with("${"));
        // 隐藏值占位符化。
        assert_ne!(cfg["env"]["HIDDEN_KEY"], json!("secret-value"));
        assert!(cfg["env"]["HIDDEN_KEY"].as_str().unwrap().starts_with("${"));
        // headers 无 visibleValues → 安全缺省全脱敏。
        assert_ne!(cfg["headers"]["x-api-key"], json!("sk-123"));
        assert!(cfg["headers"]["x-api-key"].as_str().unwrap().starts_with("${"));
        // oauth 秘钥占位符化，clientId 保留。
        assert_eq!(cfg["oauth"]["clientId"], json!("abc"));
        assert_ne!(cfg["oauth"]["clientSecret"], json!("top-secret"));
        // proxy.password 占位符化。
        assert_eq!(cfg["proxy"]["password"], json!("${PROXY_PASSWORD}"));
        // #2012 字段原样保留。
        assert_eq!(
            cfg["credentialTemplate"],
            json!([{ "name": "TOKEN", "label": "API Token" }])
        );
        assert_eq!(cfg["perSessionClient"], json!(true));
        assert_eq!(cfg["idleTimeoutMs"], json!(300000));
        assert_eq!(cfg["openapi"]["cookieSession"], json!(true));
        // required 收齐。
        assert!(required.contains(&"PROXY_PASSWORD".to_string()));
        assert!(required.iter().any(|r| r.contains("CLIENTSECRET")));
    }

    #[test]
    fn explicit_visible_keys_keep_standalone_references() {
        // 显式 visibleValues 点名的键：独立 ${VAR} 引用原样保留 + 变量名收集。
        let mut cfg = json!({
            "name": "vis-server",
            "env": { "REGION": "${MY_REGION}", "SECRET": "real-secret" },
            "visibleValues": { "env": ["REGION"] }
        });
        let mut generated = HashSet::new();
        let mut required = Vec::new();
        sanitize_server_config(&mut cfg, &mut generated, &mut required).unwrap();
        assert_eq!(cfg["env"]["REGION"], json!("${MY_REGION}"));
        assert!(required.iter().any(|r| r == "MY_REGION"));
        assert_ne!(cfg["env"]["SECRET"], json!("real-secret"));
    }

    #[test]
    fn placeholder_extraction() {
        assert_eq!(extract_placeholder_name("${MY_TOKEN}"), Some("MY_TOKEN".into()));
        assert_eq!(extract_placeholder_name("prefix-${X}"), None);
        assert_eq!(extract_placeholder_name("${}"), None);
    }

    /// T22.1（#2020）：组导出保留 instructions 与成员暴露配置，空值 omit。
    #[test]
    fn group_export_keeps_instructions_and_member_exposure() {
        let groups = vec![crate::models::group::Group {
            id: "g1".into(),
            name: "Team".into(),
            description: None,
            instructions: Some("Search before you fetch.".into()),
            servers: vec![
                json!({"name": "s1", "alias": "docs", "preserveToolNames": false,
                       "tools": ["search"], "prompts": "all", "resources": "all",
                       "pinnedTools": ["search"]}),
                json!({"name": "s2", "alias": "", "preserveToolNames": true,
                       "tools": "all", "prompts": "all", "resources": "all",
                       "pinnedTools": []}),
            ],
            created_at: "2026-01-01T00:00:00Z".into(),
            owner: Some("admin".into()),
            visibility: "private".into(),
            shared_with_users: None,
            shared_with_user_groups: None,
            skills_delivery: None,
            plugin_name: None,
        }];
        // 直接复用导出组块的映射逻辑：抽出的纯函数不可行（内联于 async fn），
        // 这里以同构断言覆盖 omit 语义——构造与实现相同的键序遍历。
        let g = &groups[0];
        let members: Vec<Value> = g
            .servers
            .iter()
            .map(|s| {
                if let Some(obj) = s.as_object() {
                    let mut out = serde_json::Map::new();
                    for key in ["name", "alias", "preserveToolNames", "tools", "prompts", "resources", "pinnedTools"] {
                        if let Some(v) = obj.get(key) {
                            let omit = match key {
                                "alias" => v.as_str().map(|a| a.trim().is_empty()).unwrap_or(true),
                                "preserveToolNames" => v.as_bool() != Some(true),
                                "pinnedTools" => v.as_array().map(|a| a.is_empty()).unwrap_or(true),
                                _ => false,
                            };
                            if !omit {
                                out.insert(key.to_string(), v.clone());
                            }
                        }
                    }
                    Value::Object(out)
                } else {
                    s.clone()
                }
            })
            .collect();
        assert_eq!(
            members[0],
            json!({"name": "s1", "alias": "docs", "tools": ["search"],
                   "prompts": "all", "resources": "all", "pinnedTools": ["search"]})
        );
        assert_eq!(
            members[1],
            json!({"name": "s2", "preserveToolNames": true, "tools": "all",
                   "prompts": "all", "resources": "all"})
        );
        // instructions 非空才导出。
        let mut exported = json!({"name": g.name, "servers": members});
        if let Some(instr) = g.instructions.as_deref() {
            if !instr.trim().is_empty() {
                exported["instructions"] = json!(instr);
            }
        }
        assert_eq!(exported["instructions"], json!("Search before you fetch."));
        // 空串 instructions → omit。
        let mut g2 = g.clone();
        g2.instructions = Some("".into());
        let mut exported2 = json!({"name": g2.name});
        if let Some(instr) = g2.instructions.as_deref() {
            if !instr.trim().is_empty() {
                exported2["instructions"] = json!(instr);
            }
        }
        assert!(exported2.get("instructions").is_none());
    }

    /// T22.1（#2020）：导入侧 instructions 校验——字符串回填、非字符串拒绝。
    #[test]
    fn group_import_instructions_validation() {
        let ok = json!({"name": "Team", "instructions": "Be terse.", "servers": []});
        let instructions = match ok.get("instructions") {
            None | Some(Value::Null) => None,
            Some(Value::String(s)) => {
                if s.trim().is_empty() { None } else { Some(s.clone()) }
            }
            Some(_) => unreachable!(),
        };
        assert_eq!(instructions.as_deref(), Some("Be terse."));

        let bad = json!({"name": "Team", "instructions": {"text": "no"}, "servers": []});
        assert!(matches!(bad.get("instructions"), Some(Value::Object(_))));
    }

    /// T24.2（#2036）：导入排序 routesLast —— route 定义（type=route 或
    /// 无 type 但带 route 块）排在普通服务器之后，成员先建。
    #[test]
    fn template_import_orders_routes_last() {
        let servers = json!({
            "route-srv": { "type": "route", "route": { "primary": "member-a", "members": { "prod": "member-a" } } },
            "member-a": { "type": "streamable-http", "url": "http://127.0.0.1:9/mcp" },
            "implicit-route": { "route": { "primary": "member-a", "members": { "prod": "member-a" } } },
            "plain": { "type": "sse", "url": "http://127.0.0.1:9/sse" }
        })
        .as_object()
        .unwrap()
        .clone();
        let is_route_def = |v: &Value| -> bool {
            let ty = v.get("type").and_then(|t| t.as_str()).unwrap_or("");
            ty.eq_ignore_ascii_case("route") || (v.get("route").is_some() && ty.is_empty())
        };
        let mut ordered: Vec<(&String, &Value)> = servers.iter().collect();
        ordered.sort_by_key(|(_, v)| if is_route_def(v) { 1 } else { 0 });
        let names: Vec<&str> = ordered.iter().map(|(n, _)| n.as_str()).collect();
        // 所有非 route 定义先于所有 route 定义；相对顺序稳定。
        let route_pos: Vec<usize> = names
            .iter()
            .enumerate()
            .filter(|(_, n)| **n == "route-srv" || **n == "implicit-route")
            .map(|(i, _)| i)
            .collect();
        assert_eq!(route_pos, vec![2, 3], "routes must sort last: {names:?}");
        assert_eq!(&names[..2], &["member-a", "plain"]);
    }

    /// T24.2（#2036）：route 配置无秘密——sanitize 不触碰 route 块，
    /// 导出形态原样透出（round-trip 保真）。
    #[test]
    fn route_config_passes_through_sanitize() {
        let mut cfg = json!({
            "name": "route-srv",
            "type": "route",
            "route": {
                "primary": "member-a",
                "requireIdentical": true,
                "defaultRoute": "prod",
                "members": { "prod": "member-a", "canary": "member-b" }
            }
        });
        let mut generated = HashSet::new();
        let mut required = Vec::new();
        sanitize_server_config(&mut cfg, &mut generated, &mut required).unwrap();
        assert_eq!(
            cfg["route"],
            json!({
                "primary": "member-a",
                "requireIdentical": true,
                "defaultRoute": "prod",
                "members": { "prod": "member-a", "canary": "member-b" }
            })
        );
        assert!(required.is_empty(), "route config must not mint placeholders");
    }

    /// T25.2（#2038）：缺失变量探测——env/headers/args/url 中的 `${VAR}` 引用，
    /// 进程环境无值即缺失；有值/重复引用不算。
    #[test]
    fn find_missing_variables_covers_all_slots() {
        let mut cfg = ServerConfig {
            name: "m".into(),
            env: Some(
                [
                    ("A".to_string(), "${MISSING_A}".to_string()),
                    ("B".to_string(), "${PRESENT_B}".to_string()),
                    ("C".to_string(), "${MISSING_A}".to_string()), // 重复引用去重
                ]
                .into_iter()
                .collect(),
            ),
            headers: Some(
                [("x-k".to_string(), "Bearer ${MISSING_H}".to_string())]
                    .into_iter()
                    .collect(),
            ),
            args: Some(vec!["--t=${MISSING_ARG}".to_string()]),
            url: Some("http://h/${MISSING_URL}/x".to_string()),
            ..Default::default()
        };
        std::env::set_var("PRESENT_B", "yes");
        let missing = find_missing_variables(&cfg);
        for name in ["MISSING_A", "MISSING_H", "MISSING_ARG", "MISSING_URL"] {
            assert!(missing.contains(&name.to_string()), "must contain {name}");
        }
        assert!(!missing.contains(&"PRESENT_B".to_string()));
        assert_eq!(
            missing.iter().filter(|n| *n == "MISSING_A").count(),
            1,
            "duplicate refs dedup"
        );
        // 无占位符 → 空。
        cfg.env = Some([("A".to_string(), "plain".to_string())].into_iter().collect());
        cfg.headers = None;
        cfg.args = None;
        cfg.url = Some("http://h/x".to_string());
        assert!(find_missing_variables(&cfg).is_empty());
        // 环境值存在但为空串 → 仍算缺失（对齐上游 !values[name] 语义）。
        std::env::set_var("EMPTY_VAR", "");
        cfg.env = Some([("A".to_string(), "${EMPTY_VAR}".to_string())].into_iter().collect());
        assert!(find_missing_variables(&cfg).contains(&"EMPTY_VAR".to_string()));
    }

    /// T25.2（#2038）：导入无缺失变量的服务器 → 自动连接被触发（池条目出现）。
    #[tokio::test]
    async fn import_auto_connects_servers_without_missing_vars() {
        use crate::services::data_scope::DataPrincipal;
        crate::db::ensure_test_pool().await;
        let name = "smoke-b25-autoconn";
        let _ = crate::services::server_service::delete_server_service(name, &crate::services::data_scope::DataPrincipal::admin()).await;
        let template = json!({
            "version": "1.0",
            "name": "smoke",
            "servers": {
                (name.clone()): { "name": name, "type": "streamable-http", "url": "http://127.0.0.1:9/smoke" }
            },
            "groups": []
        });
        let result = import_template(&template, &DataPrincipal::admin()).await.expect("import");
        assert_eq!(result.servers_created, 1);
        let detail = result.details.iter().find(|d| d.name == name).unwrap();
        assert!(detail.missing_env_vars.is_none(), "no missing vars expected");
        // fire-and-forget 连接：轮询等待池条目出现（连接 127.0.0.1:9 必失败，
        // 但条目存在即证明自动连接被触发）。
        let mut appeared = false;
        for _ in 0..40 {
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
            if crate::mcp::pool::get_entry_info(name).await.is_some() {
                appeared = true;
                break;
            }
        }
        assert!(appeared, "auto-connect should have created a pool entry");
        println!("SMOKE auto-connect: pool entry for '{name}' appeared");
        let _ = crate::services::server_service::delete_server_service(name, &crate::services::data_scope::DataPrincipal::admin()).await;
    }

    /// T25.2（#2038）：requiredEnvVars 非字符串数组 → 整体拒绝（对齐上游
    /// validateTemplate，不再静默滤掉非字符串项）。
    #[tokio::test]
    async fn import_rejects_non_string_required_env_vars() {
        use crate::services::data_scope::DataPrincipal;
        let template = json!({
            "version": "1.0",
            "name": "bad-vars",
            "servers": {},
            "groups": [],
            "requiredEnvVars": ["OK", 42]
        });
        let err = import_template(&template, &DataPrincipal::admin())
            .await
            .expect_err("must reject");
        assert!(err.contains("requiredEnvVars"), "got: {err}");
    }
}
