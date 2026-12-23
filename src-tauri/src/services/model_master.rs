//! model_master — 向量/决策模型总开关（用户直接指令 2026-12-21）。
//!
//! 语义（用户裁定）：
//! - **向量总开关 ON**：仅加载共享 embedding 运行时（`manual` 消费者占位），
//!   不开启任何依赖功能。
//! - **向量总开关 OFF**：先关闭依赖功能（RAG + Smart Routing，均幂等），
//!   再释放 `manual` 消费者——无其他消费者时模型卸载。
//! - **依赖功能开启**（rag_toggle(true) / smartRouting.enabled=true）→ 自动把
//!   向量总开关置 ON（仅置位，不开启其他功能）。
//! - **决策总开关 ON**：预热当前选中决策模型（进缓存），不动 `decision.enabled`。
//! - **决策总开关 OFF**：关闭 `decision.enabled` + 清决策模型缓存。
//! - **decision.enabled=true** → 自动把决策总开关置 ON。
//!
//! 开关状态持久化：`mv.vectorMaster` / `decision.master`（缺省 false——所有
//! 模型默认关闭，重启后不自动加载）。

use anyhow::Result;
use serde_json::json;
use tauri::AppHandle;

use crate::services::config_service;

/// 向量总开关状态（`mv.vectorMaster`，缺省 false）。
pub async fn vector_master_enabled() -> bool {
    config_service::get()
        .await
        .ok()
        .and_then(|c| c.get("mv").and_then(|m| m.get("vectorMaster")).and_then(|v| v.as_bool()))
        .unwrap_or(false)
}

/// 决策总开关状态（`decision.master`，缺省 false）。
pub async fn decision_master_enabled() -> bool {
    config_service::get()
        .await
        .ok()
        .and_then(|c| c.get("decision").and_then(|d| d.get("master")).and_then(|v| v.as_bool()))
        .unwrap_or(false)
}

/// 置位向量总开关（仅持久化，不加载模型——加载由调用方/消费者路径负责）。
pub async fn persist_vector_master(enabled: bool) {
    if let Err(e) = config_service::update(&json!({ "mv": { "vectorMaster": enabled } })).await {
        crate::rag::service::rag_log("warn", format!("failed to persist mv.vectorMaster: {e}"));
    }
}

/// 置位决策总开关（仅持久化）。
pub async fn persist_decision_master(enabled: bool) {
    if let Err(e) = config_service::update(&json!({ "decision": { "master": enabled } })).await {
        crate::rag::service::rag_log("warn", format!("failed to persist decision.master: {e}"));
    }
}

/// 向量总开关切换。
pub async fn set_vector_master(app: &AppHandle, enabled: bool) -> Result<()> {
    if enabled {
        persist_vector_master(true).await;
        // 仅加载模型：manual 消费者占位，依赖功能开关不动。
        crate::mv::ensure_started("manual", app).await?;
    } else {
        // 依赖功能先关（均幂等）：RAG 走 toggle（含 stop + 持久化 + 索引同步），
        // Smart Routing 走 system_config 更新（触发既有 disable hook：release smart）。
        if crate::rag::service::config_enabled().await {
            crate::rag::service::toggle(app, false).await?;
        }
        let smart_enabled = config_service::get()
            .await
            .ok()
            .and_then(|c| {
                c.get("smartRouting")
                    .and_then(|r| r.get("enabled"))
                    .and_then(|v| v.as_bool())
            })
            .unwrap_or(false);
        if smart_enabled {
            config_service::update_system_config_service(
                json!({ "smartRouting": { "enabled": false } }),
            )
            .await
            .map_err(|e| anyhow::anyhow!(e))?;
        }
        persist_vector_master(false).await;
        // 最后释放 manual 占位：无其他消费者时模型卸载（mimalloc 归还）。
        crate::mv::release("manual").await;
    }
    Ok(())
}

/// 决策总开关切换。
pub async fn set_decision_master(app: &AppHandle, enabled: bool) -> Result<()> {
    if enabled {
        persist_decision_master(true).await;
        // 仅预热模型：把当前选中模型加载进缓存，decision.enabled 不动。
        crate::services::decision_service::warm_model_cache(app).await;
    } else {
        if crate::services::decision_service::is_enabled() {
            crate::services::decision_service::set_enabled(app, false).await?;
        }
        persist_decision_master(false).await;
        crate::services::decision_service::invalidate_model_cache().await;
    }
    Ok(())
}
