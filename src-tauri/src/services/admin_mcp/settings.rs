//! systemConfig.adminMcp 配置与 resolve 等价 + update_system_config 字段白名单
//! （白名单只拦 admin 工具，不进共享 service、不约束 Tauri 命令）。

use serde_json::Value;

/// resolve 后的 adminMcp 生效值。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedAdminMcpSettings {
    pub enabled: bool,
    pub read_only: bool,
    pub env_overridden: bool,
}

fn env_flag(name: &str) -> Option<bool> {
    match std::env::var(name).ok()?.to_lowercase().as_str() {
        "1" | "true" | "yes" | "on" => Some(true),
        "0" | "false" | "no" | "off" => Some(false),
        _ => None,
    }
}

/// 解析 adminMcp 生效值：
/// - 默认 enabled=false、readOnly=true；
/// - env `MCPHUB_ADMIN_MCP` 覆盖 enabled（命中置 env_overridden）；
/// - 进程环境 `READONLY` truthy 时强制 read_only=true（复刻上游 defaultConfig.readonly）。
pub fn resolve_admin_mcp_settings(cfg: &Value) -> ResolvedAdminMcpSettings {
    let admin_mcp = cfg.get("adminMcp");
    let mut enabled = admin_mcp
        .and_then(|a| a.get("enabled"))
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let mut env_overridden = false;
    if let Some(v) = env_flag("MCPHUB_ADMIN_MCP") {
        enabled = v;
        env_overridden = true;
    }
    let read_only = if env_flag("READONLY").unwrap_or(false) {
        true
    } else {
        admin_mcp
            .and_then(|a| a.get("readOnly"))
            .and_then(Value::as_bool)
            .unwrap_or(true)
    };
    ResolvedAdminMcpSettings { enabled, read_only, env_overridden }
}

/// 从 config_service::get() 读 adminMcp 生效值（get_settings/get_system_config 返回用）。
pub async fn resolved_admin_mcp_settings() -> ResolvedAdminMcpSettings {
    let cfg = crate::services::config_service::get().await.unwrap_or_else(|_| Value::Null);
    resolve_admin_mcp_settings(&cfg)
}

/// Settings `update_system_config` 工具可写字段（照上游 governanceTools.ts
/// WRITABLE_SYSTEM_CONFIG；allow-list 而非 deny-list）。空切片 = 标量字段。
pub const WRITABLE_SYSTEM_CONFIG: &[(&str, &[&str])] = &[
    ("dashboardName", &[]),
    ("normalizeToolNames", &[]),
    ("nameSeparator", &[]),
    (
        "smartRouting",
        &[
            "enabled",
            "progressiveDisclosure",
            "serverDescriptionMode",
            "similarityThreshold",
            "fullSchemaTopN",
            "toolDefinitionFields",
        ],
    ),
    (
        "toolResultCompression",
        &["enabled", "minTokens", "maxOutputTokens", "strategy"],
    ),
];

/// changes 中白名单未点名的全部路径（照上游 findNonWritableConfigPaths）。
pub fn find_non_writable_config_paths(changes: &Value) -> Vec<String> {
    let mut refused: Vec<String> = Vec::new();
    let Some(record) = changes.as_object() else {
        return refused;
    };
    for (field, value) in record {
        let Some((_, nested)) = WRITABLE_SYSTEM_CONFIG.iter().find(|(name, _)| name == field) else {
            refused.push(field.clone());
            continue;
        };
        if nested.is_empty() {
            continue;
        }
        let Some(inner) = value.as_object() else {
            refused.push(field.clone());
            continue;
        };
        for name in inner.keys() {
            if !nested.contains(&name.as_str()) {
                refused.push(format!("{field}.{name}"));
            }
        }
    }
    refused
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn resolve_defaults_disabled_readonly() {
        let r = resolve_admin_mcp_settings(&json!({}));
        assert_eq!(
            r,
            ResolvedAdminMcpSettings { enabled: false, read_only: true, env_overridden: false }
        );
    }

    #[test]
    fn resolve_reads_config_values() {
        let r = resolve_admin_mcp_settings(&json!({"adminMcp": {"enabled": true, "readOnly": false}}));
        assert_eq!(
            r,
            ResolvedAdminMcpSettings { enabled: true, read_only: false, env_overridden: false }
        );
    }

    #[test]
    fn allowlist_flags_unknown_and_nested_paths() {
        let changes = json!({
            "dashboardName": "x",
            "smartRouting": {"enabled": true, "dbUrl": "y"},
            "routing": {"skipAuth": true}
        });
        let refused = find_non_writable_config_paths(&changes);
        assert_eq!(refused, vec!["smartRouting.dbUrl".to_string(), "routing".to_string()]);
    }

    #[test]
    fn allowlist_accepts_fully_writable_changes() {
        let changes = json!({
            "normalizeToolNames": true,
            "nameSeparator": "-",
            "toolResultCompression": {"enabled": true, "minTokens": 1, "maxOutputTokens": 2, "strategy": "s"}
        });
        assert!(find_non_writable_config_paths(&changes).is_empty());
    }
}
