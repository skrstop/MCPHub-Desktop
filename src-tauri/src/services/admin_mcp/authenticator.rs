//! /mcp-admin 连接凭据（照上游 authenticator.ts 裁剪：桌面无 forward-auth 域）。

use axum::http::HeaderMap;

/// admin MCP 主体。
#[derive(Debug, Clone)]
pub enum AdminMcpPrincipal {
    /// skipAuth 放行：游客=本地 admin（用户拍板 §14.2：放行而非上游的全拒 403）。
    LocalAdmin { actor: String },
    /// system key / OAuth（仅 kind=='system' && access_type=='all'）。
    User { username: String, role: String },
}

/// 鉴权失败（HTTP 映射由调用方做：Missing/Invalid → 401 challenge）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AdminMcpAuthError {
    Missing,
    Invalid,
}

/// 判定顺序（照上游裁剪）：
/// 1. skipAuth 放行 → LocalAdmin（记日志）；
/// 2. enableBearerAuth（默认开）下 bearer token：仅 `kind=='system' && access_type=='all'`
///    且未过期 → User{admin}；user key / scoped key → Invalid（log::warn）；
/// 3. OAuth：复用 http_server::check_bearer_auth_at 的 T2.1 受众校验
///    （derive_expected_resource 同口径，path=/mcp-admin）；group token 拒。
pub async fn authenticate_admin_mcp(
    headers: &HeaderMap,
    peer: &str,
) -> Result<AdminMcpPrincipal, AdminMcpAuthError> {
    let _ = peer;
    // 1. skipAuth 放行（桌面拍板：游客=本地 admin）。
    if crate::commands::auth::is_skip_auth_enabled().await {
        log::info!("[admin_mcp] skipAuth enabled: admitting local admin principal");
        return Ok(AdminMcpPrincipal::LocalAdmin { actor: "admin".to_string() });
    }
    // 2/3. bearer key 与 OAuth 统一走 http_server 的既有校验（含受众绑定）。
    match crate::services::http_server::check_bearer_auth_at(headers, "/mcp-admin").await {
        Ok(Some(key)) => {
            if key.kind == "system" && key.access_type == "all" && key.enabled {
                Ok(AdminMcpPrincipal::User { username: "admin".to_string(), role: "admin".to_string() })
            } else {
                log::warn!(
                    "[admin_mcp] rejected key id={} kind={} access_type={}: only unrestricted system keys may use the admin endpoint",
                    key.id, key.kind, key.access_type
                );
                Err(AdminMcpAuthError::Invalid)
            }
        }
        Ok(None) => Err(AdminMcpAuthError::Missing),
        Err(_) => Err(AdminMcpAuthError::Invalid),
    }
}
