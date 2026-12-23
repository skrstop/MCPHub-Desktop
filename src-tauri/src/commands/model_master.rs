//! 向量/决策模型总开关 Tauri 命令（用户直接指令 2026-12-21）。

use tauri::{AppHandle, State};

use crate::commands::auth::SessionState;
use serde::Serialize;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MvMasterStatus {
    pub vector_master: bool,
    pub decision_master: bool,
}

/// 总开关状态（只读，不设门——与 rag_status 同口径的布尔面）。
#[tauri::command]
pub async fn mv_master_status() -> Result<MvMasterStatus, String> {
    Ok(MvMasterStatus {
        vector_master: crate::services::model_master::vector_master_enabled().await,
        decision_master: crate::services::model_master::decision_master_enabled().await,
    })
}

/// 向量总开关：ON 仅加载模型；OFF 关闭 RAG + Smart Routing 并卸载模型。
#[tauri::command]
pub async fn mv_set_vector_master(
    session: State<'_, SessionState>,
    app: AppHandle,
    enabled: bool,
) -> Result<(), String> {
    crate::commands::config::require_access(&session, "rag.manage").await?;
    crate::services::model_master::set_vector_master(&app, enabled)
        .await
        .map_err(|e| e.to_string())
}

/// 决策总开关：ON 仅预热模型；OFF 关闭决策支持并清模型缓存。
#[tauri::command]
pub async fn mv_set_decision_master(
    session: State<'_, SessionState>,
    app: AppHandle,
    enabled: bool,
) -> Result<(), String> {
    crate::commands::config::require_access(&session, "decision.manage").await?;
    crate::services::model_master::set_decision_master(&app, enabled)
        .await
        .map_err(|e| e.to_string())
}
