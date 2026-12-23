//! 上游 #1840 brandingController 的桌面 Tauri 命令面：
//! - upload/delete：admin 门禁（require_access "settings"）
//! - 元数据列表：登录可见（设置页展示）
//! - 资产字节：公共（对齐上游 GET /branding/:kind 无鉴权端点）

use base64::Engine;
use serde_json::json;
use tauri::State;

use crate::commands::auth::SessionState;
use crate::models::branding::BrandingAssetKind;
use crate::services::{branding_image, branding_service};

fn parse_kind(kind: &str) -> Result<BrandingAssetKind, String> {
    BrandingAssetKind::parse(kind)
        .ok_or_else(|| "Branding asset kind must be \"logo\" or \"favicon\"".to_string())
}

/// PUT /branding/:kind —— 上传并校验（data = base64 编码的图片字节）。
#[tauri::command]
pub async fn upload_branding_asset(
    session: State<'_, SessionState>,
    kind: String,
    data: String,
) -> Result<serde_json::Value, String> {
    crate::commands::config::require_access(&session, "settings").await?;
    let kind = parse_kind(&kind)?;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data.as_bytes())
        .map_err(|_| "No image file provided".to_string())?;
    let validated = branding_image::validate_branding_image(kind, &bytes)
        .map_err(|e| e.0)?;
    let meta = branding_service::upsert(
        kind,
        validated.mime_type,
        &validated.sha256,
        Some(validated.width as i64),
        Some(validated.height as i64),
        &bytes,
    )
    .await
    .map_err(|e| e.to_string())?;
    Ok(json!({ "success": true, "data": meta }))
}

/// DELETE /branding/:kind —— 重置回默认。
#[tauri::command]
pub async fn delete_branding_asset(
    session: State<'_, SessionState>,
    kind: String,
) -> Result<serde_json::Value, String> {
    crate::commands::config::require_access(&session, "settings").await?;
    let kind = parse_kind(&kind)?;
    let deleted = branding_service::delete(kind).await.map_err(|e| e.to_string())?;
    Ok(json!({ "success": true, "data": { "kind": kind.as_str(), "deleted": deleted } }))
}

/// GET /branding（元数据列表，设置页/公共配置用）。
#[tauri::command]
pub async fn get_branding_assets(
    _session: State<'_, SessionState>,
) -> Result<serde_json::Value, String> {
    let logo = branding_service::get_metadata(BrandingAssetKind::Logo)
        .await
        .map_err(|e| e.to_string())?;
    let favicon = branding_service::get_metadata(BrandingAssetKind::Favicon)
        .await
        .map_err(|e| e.to_string())?;
    Ok(json!({ "success": true, "data": { "logo": logo, "favicon": favicon } }))
}

/// GET /branding/:kind —— 公共资产字节（base64；无鉴权，对齐上游公共端点）。
#[tauri::command]
pub async fn get_branding_asset_data(kind: String) -> Result<serde_json::Value, String> {
    let kind = parse_kind(&kind)?;
    match branding_service::get_data(kind).await.map_err(|e| e.to_string())? {
        None => Ok(json!({ "success": false, "message": "not found" })),
        Some((mime, bytes)) => Ok(json!({
            "success": true,
            "data": {
                "mimeType": mime,
                "base64": base64::engine::general_purpose::STANDARD.encode(bytes),
            }
        })),
    }
}
