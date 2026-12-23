use tauri::State;

use crate::commands::auth::SessionState;
use crate::{
    models::log::{ActivityPage, ActivityQuery, ActivityStats, LogEntry, LogQuery},
    services::log_service,
};

const DAYS_OLD_DEFAULT: i64 = 30;
const DAYS_OLD_MIN: i64 = 1;
const DAYS_OLD_MAX: i64 = 3650;

/// #1734: 显式给定必须 1..=3650，否则拒绝；None 才用默认 30。
pub(crate) fn validate_days_old(days_old: Option<i64>) -> Result<i64, String> {
    match days_old {
        None => Ok(DAYS_OLD_DEFAULT),
        Some(d) if (DAYS_OLD_MIN..=DAYS_OLD_MAX).contains(&d) => Ok(d),
        Some(d) => Err(format!(
            "daysOld must be an integer between {DAYS_OLD_MIN} and {DAYS_OLD_MAX}, got {d}"
        )),
    }
}

/// Activity logs carry tool-call arguments verbatim (API keys/tokens appear
/// in inputs); reads and clears are admin-gated (skipAuth short-circuits).

#[tauri::command]
pub async fn get_logs(
    session: State<'_, SessionState>,
    query: LogQuery,
) -> Result<Vec<LogEntry>, String> {
    crate::commands::config::require_access(&session, "logs.view").await?;
    log_service::get_logs_service(&query).await
}

#[tauri::command]
pub async fn clear_logs(session: State<'_, SessionState>) -> Result<(), String> {
    crate::commands::config::require_access(&session, "logs.manage").await?;
    log_service::clear_logs().await.map_err(|e| e.to_string())
}

/// Write an app-level log entry from the frontend.
///
/// Routed through `app_logger::log_to_db` so it lands in the same `app_log`
/// table the Logs page reads (via `get_logs`). Used to record update-check
/// lifecycle events (check started, new version available, up-to-date, error).
/// `level` is one of: info | warn | error | debug.
#[tauri::command]
pub async fn log_event(session: State<'_, SessionState>, level: String, message: String) -> Result<(), String> {
    // 门控：未认证调用方不得伪造诊断日志（日志欺骗/误导取证）。
    // skipAuth 模式短路为 admin，桌面 guest 正常可用。
    crate::commands::config::require_access(&session, "activity.view").await?;
    // Whitelist the level: arbitrary strings would land in app_log but be
    // filtered out by the Logs page's known-level filters (invisible rows),
    // and the endpoint has no rate limit, so junk values shouldn't persist.
    let level = match level.as_str() {
        "info" | "warn" | "error" | "debug" => level,
        _ => "info".to_string(),
    };
    // Cap the message: the endpoint is unauthenticated by design (frontend
    // telemetry) — an unbounded string would bloat app_log (VACUUM-only
    // shrink) until the 15-day cleanup.
    let message = if message.len() > 4096 {
        let mut end = 4096;
        while !message.is_char_boundary(end) {
            end += 1;
        }
        message[..end].to_string()
    } else {
        message
    };
    crate::services::app_logger::log_to_db(&level, &message);
    Ok(())
}


/// 数据归属（上游 #1607 parity）：admin/免登录 → None（全量）；
/// 普通用户 → Some(自己的 username)（只看自己的活动记录）。
async fn activity_owner_scope(
    session: &SessionState,
) -> Result<Option<String>, String> {
    if crate::commands::auth::is_skip_auth_enabled().await {
        return Ok(None);
    }
    let token_str = {
        let guard = session.0.lock().await;
        guard.as_ref().ok_or("Not authenticated")?.token.clone()
    };
    let claims = crate::auth::verify_token_fresh(&token_str)
        .await
        .map_err(|e| e.to_string())?;
    if claims.role == "admin" {
        return Ok(None);
    }
    Ok(Some(claims.username))
}

/// Returns { available: true } — activity logging is always on in the desktop app.
#[tauri::command]
pub async fn get_activity_available() -> Result<serde_json::Value, String> {
    Ok(serde_json::json!({ "available": true }))
}

/// Returns a list of distinct server names seen in activity_log (for filter dropdowns).
#[tauri::command]
pub async fn get_activity_filters(session: State<'_, SessionState>) -> Result<Vec<String>, String> {
    // Admin-gated (matches get_activity_stats/get_tool_activities): the
    // candidate lists enumerate server/tool/bearer-key display names.
    crate::commands::config::require_access(&session, "activity.view").await?;
    log_service::get_activity_filters(activity_owner_scope(&session).await?.as_deref())
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_activity_stats(
    session: State<'_, SessionState>,
    server: Option<String>,
    status: Option<String>,
    tool: Option<String>,
    group_name: Option<String>,
    key_name: Option<String>,
) -> Result<ActivityStats, String> {
    crate::commands::config::require_access(&session, "activity.view").await?;
    log_service::get_activity_stats(
        server.as_deref(),
        status.as_deref(),
        tool.as_deref(),
        group_name.as_deref(),
        key_name.as_deref(),
        activity_owner_scope(&session).await?.as_deref(),
    )
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_tool_activities(
    session: State<'_, SessionState>,
    page: Option<u32>,
    page_size: Option<u32>,
    server: Option<String>,
    status: Option<String>,
    tool: Option<String>,
    group_name: Option<String>,
    key_name: Option<String>,
) -> Result<ActivityPage, String> {
    // Activity rows carry tool-call arguments verbatim — admin-gated read.
    crate::commands::config::require_access(&session, "activity.view").await?;
    let q = ActivityQuery {
        page,
        page_size,
        server,
        status,
        tool,
        group_name,
        key_name,
        // 上游 #1607 parity：非 admin 只见自己的活动记录（参数明文不外泄）。
        owner_username: activity_owner_scope(&session).await?,
    };
    log_service::query_tool_activities(&q)
        .await
        .map_err(|e| e.to_string())
}

/// 活动日志筛选候选（可搜索分页下拉，§8）：field ∈ server|tool|group|keyName
#[tauri::command]
pub async fn get_activity_filter_options(
    session: State<'_, SessionState>,
    field: String,
    search: Option<String>,
    page: Option<u32>,
    page_size: Option<u32>,
) -> Result<crate::models::log::ActivityFilterOptionsPage, String> {
    // Admin-gated (matches the other activity reads).
    crate::commands::config::require_access(&session, "activity.view").await?;
    log_service::get_activity_filter_options(
        &field,
        search.as_deref(),
        page.unwrap_or(1),
        page_size.unwrap_or(50),
    )
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn clear_tool_activities(
    session: State<'_, SessionState>,
) -> Result<serde_json::Value, String> {
    crate::commands::config::require_access(&session, "activity.manage").await?;
    let deleted = log_service::clear_activities()
        .await
        .map_err(|e| e.to_string())?;
    Ok(serde_json::json!({
        "deletedCount": deleted,
    }))
}

/// Manually trigger log cleanup: delete entries older than 15 days and VACUUM.
#[tauri::command]
pub async fn cleanup_old_logs(
    session: State<'_, SessionState>,
) -> Result<serde_json::Value, String> {
    crate::commands::config::require_access(&session, "logs.manage").await?;
    let (app_deleted, activity_deleted, vacuum_done, size_before, size_after) = log_service::cleanup_old_logs()
        .await
        .map_err(|e| e.to_string())?;
    // Decision history rides along with the manual cleanup so the Data
    // Cleanup section's "clean now" button prunes everything at once.
    // Same config-driven retention as the periodic task (default 15 days).
    let decision_days = crate::services::config_service::get()
        .await
        .ok()
        .and_then(|c| {
            c.get("dataCleanup")
                .and_then(|d| d.get("decisionHistoryRetentionDays"))
                .and_then(|v| v.as_i64())
        })
        .map(|d| d.clamp(1, 3650))
        .unwrap_or(15);
    let decision_deleted = match crate::services::decision_service::cleanup_history(decision_days)
        .await
    {
        Ok(n) => n,
        // R28: a failed sub-step must not masquerade as a successful cleanup
        // — mark the summary so the "last cleanup" timestamp stays honest.
        Err(e) => {
            let summary = format!(
                "Manual cleanup PARTIAL FAILURE (decision_history step failed: {e}); deleted {} app_log + {} activity_log, DB {} -> {}",
                app_deleted,
                activity_deleted,
                log_service::format_size(size_before),
                log_service::format_size(size_after),
            );
            log_service::record_cleanup_run("manual", &summary).await;
            return Err(e.to_string());
        }
    };
    let summary = format!(
        "Manual cleanup: deleted {} app_log + {} activity_log + {} decision_history, DB {} -> {}",
        app_deleted,
        activity_deleted,
        decision_deleted,
        log_service::format_size(size_before),
        log_service::format_size(size_after),
    );
    log_service::record_cleanup_run("manual", &summary).await;
    Ok(serde_json::json!({
        "appLogDeleted": app_deleted,
        "activityLogDeleted": activity_deleted,
        "decisionHistoryDeleted": decision_deleted,
        "vacuumDone": vacuum_done,
        "sizeBefore": size_before,
        "sizeAfter": size_after,
    }))
}

/// Last data-cleanup run timestamps (periodic + manual), for the
/// Data Cleanup section header. Null fields = never ran in this DB.
#[tauri::command]
pub async fn get_last_cleanup_time(
    session: State<'_, SessionState>,
) -> Result<serde_json::Value, String> {
    crate::commands::config::require_access(&session, "logs.view").await?;
    let runs = log_service::get_last_cleanup_runs()
        .await
        .map_err(|e| e.to_string())?;
    Ok(serde_json::json!({
        "periodic": runs.get("periodic"),
        "manual": runs.get("manual"),
    }))
}

/// Delete activity log entries older than `days_old` days.
/// Returns { deletedCount, cutoffDate }.
#[tauri::command]
pub async fn cleanup_activity_logs(
    session: State<'_, SessionState>,
    days_old: Option<i64>,
) -> Result<serde_json::Value, String> {
    crate::commands::config::require_access(&session, "activity.manage").await?;
    let days = validate_days_old(days_old)?;
    let (deleted, cutoff_date) = log_service::cleanup_by_days(days)
        .await
        .map_err(|e| e.to_string())?;
    Ok(serde_json::json!({
        "deletedCount": deleted,
        "cutoffDate": cutoff_date,
    }))
}
