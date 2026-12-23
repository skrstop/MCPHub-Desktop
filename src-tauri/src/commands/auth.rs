use crate::{
    auth as auth_util,
    models::{
        auth::{AuthToken, LoginRequest, LoginResponse},
        user::{UserInfo, UserRole},
    },
    services::{config_service, user_service},
};
use tauri::State;
use tokio::sync::Mutex;

/// In-memory session: stores current user token
pub struct SessionState(pub Mutex<Option<AuthToken>>);

/// Check if skipAuth is enabled in config.
/// Defaults to true (desktop): when the config read fails, the frontend enters
/// guest mode while require_admin would reject — a mismatch that breaks
/// settings export / bearer-key management. Migration 0005 seeds this key, so
/// the fallback only triggers on corrupted configs.
pub(crate) async fn is_skip_auth_enabled() -> bool {
    // Use get_strict(): config_service::get() backs up corrupt JSON and returns
    // Ok({}) — an auth-enabled deployment would silently flip to guest mode
    // (skipAuth=true) on bit-rot, propping open every require_admin gate
    // (round 15 review; mirrors http_server's hub_admin_gate). NULL config is
    // still Ok({}) here, so fresh installs keep the default-true behavior.
    match config_service::get_strict().await {
        Ok(c) => c
            .get("routing")
            .and_then(|r| r.get("skipAuth"))
            .and_then(|v| v.as_bool())
            .unwrap_or(true),
        // DB read failure: fail CLOSED — an auth-enabled deployment must not
        // have every require_admin gate propped open by a transient DB error
        // (round 14 review). In skipAuth desktops the DB being unreadable
        // breaks every command anyway, so no new lock-out is introduced.
        Err(e) => {
            log::warn!("[auth] skipAuth config read failed ({e}); failing closed (skipAuth=false)");
            false
        }
    }
}

/// Multi-user mode: when off (default), only the fixed admin account can log
/// in — the login page keeps a readonly username and any crafted IPC call
/// naming another user is redirected to "admin" here.
pub(crate) async fn is_multi_user_enabled() -> bool {
    // 免登录模式与多用户体系互斥：skipAuth 开启时多用户一律视为关闭
    //（与 update_system_config 的保存端清零互为双保险）。
    if is_skip_auth_enabled().await {
        return false;
    }
    match config_service::get_strict().await {
        Ok(c) => c
            .get("routing")
            .and_then(|r| r.get("multiUser"))
            .and_then(|v| v.as_bool())
            .unwrap_or(false),
        Err(e) => {
            log::warn!("[auth] multiUser config read failed ({e}); failing closed (multiUser=false)");
            false
        }
    }
}

/// #1685 (D8): 失败登录日志节流窗口（秒）。同用户名窗口内至多 1 条失败日志，
/// 防密码爆破把 app_log 灌水（成功登录不节流）。
const LOGIN_FAIL_LOG_WINDOW_SECS: u64 = 60;

/// 失败登录节流状态：用户名（小写）→ 最近一次失败留痕时刻。进程内存即可——
/// app_log 是持久审计，节流只控制「重复告警密度」，重启后重置无害。
static LOGIN_FAIL_LOG_SEEN: std::sync::LazyLock<
    std::sync::Mutex<std::collections::HashMap<String, std::time::Instant>>,
> = std::sync::LazyLock::new(|| std::sync::Mutex::new(std::collections::HashMap::new()));

/// 失败日志节流判定（纯函数，可单测）：
/// - `username`（按小写键）从未记录 → 记录 `now` 并返回 true；
/// - 距上次记录 < `window_secs` → 返回 false（不记录）；
/// - 距上次记录 >= `window_secs` → 更新记录并返回 true。
/// 插入前顺带清掉所有超窗旧项（表大小有界，防长跑累积）。
pub(crate) fn should_log_login_failure(
    seen: &mut std::collections::HashMap<String, std::time::Instant>,
    username: &str,
    now: std::time::Instant,
    window_secs: u64,
) -> bool {
    seen.retain(|_, at| now.duration_since(*at).as_secs() < window_secs);
    let key = username.to_lowercase();
    match seen.get(&key) {
        Some(at) if now.duration_since(*at).as_secs() < window_secs => false,
        _ => {
            seen.insert(key, now);
            true
        }
    }
}

/// 登录尝试结果（审计维度）。加新失败原因 = 本 enum 加变体 + `login_audit_line` 加行。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum LoginOutcome {
    Success,
    InvalidCredentials,
    AccountSuspended,
    LookupError,
    TokenIssueError,
}

/// 登录审计消息（纯函数）：返回 (level, message)。
/// - username 按**尝试提交值**原样记录（审计以提交值为准，即使单用户模式把它钉成 admin）；
/// - 时间由 app_log.created_at 承载（log_to_db 链路自动落库），不重复写进消息；
/// - 消息**绝不包含**密码/哈希/token。
pub(crate) fn login_audit_line(outcome: LoginOutcome, username: &str) -> (&'static str, String) {
    match outcome {
        LoginOutcome::Success => ("info", format!("[auth] login succeeded username={username}")),
        LoginOutcome::InvalidCredentials => (
            "warn",
            format!("[auth] login failed username={username} reason=invalid_credentials"),
        ),
        LoginOutcome::AccountSuspended => (
            "warn",
            format!("[auth] login failed username={username} reason=account_suspended"),
        ),
        LoginOutcome::LookupError => (
            "warn",
            format!("[auth] login failed username={username} reason=lookup_error"),
        ),
        LoginOutcome::TokenIssueError => (
            "warn",
            format!("[auth] login failed username={username} reason=token_issue_error"),
        ),
    }
}

/// 落一条登录审计：成功恒记；失败经 60s 同用户名节流。fire-and-forget（log_to_db 异步入库）。
fn record_login(outcome: LoginOutcome, username: &str) {
    let (level, message) = login_audit_line(outcome, username);
    let loggable = matches!(outcome, LoginOutcome::Success)
        || should_log_login_failure(
            &mut LOGIN_FAIL_LOG_SEEN.lock().unwrap_or_else(|p| p.into_inner()),
            username,
            std::time::Instant::now(),
            LOGIN_FAIL_LOG_WINDOW_SECS,
        );
    if loggable {
        crate::services::app_logger::log_to_db(level, &message);
    }
}

#[tauri::command]
pub async fn login(
    request: LoginRequest,
    session: State<'_, SessionState>,
) -> Result<LoginResponse, String> {
    let attempted_username = request.username.clone();
    // Single-user mode pins the username to the fixed admin account.
    let username = if is_multi_user_enabled().await {
        request.username
    } else {
        "admin".to_string()
    };
    let user = match user_service::find_by_username(&username).await {
        Ok(Some(u)) => Some(u),
        Ok(None) => None,
        Err(e) => {
            record_login(LoginOutcome::LookupError, &attempted_username);
            return Err(e.to_string());
        }
    };

    // Constant-time-ish login: when the user doesn't exist, verify against a
    // dummy hash so the response time matches the "wrong password" path
    // (prevents username enumeration via bcrypt timing).
    let (password_hash, user) = match user {
        Some(u) => (u.password_hash.clone(), Some(u)),
        None => (
            // bcrypt hashes are exactly 60 bytes (7-byte prefix + 53 chars);
            // bcrypt::verify rejects any other length in microseconds without
            // running the KDF, which would reintroduce the timing oracle.
            "$2b$12$00000000000000000000000000000000000000000000000000000"
                .to_string(),
            None,
        ),
    };
    let valid = auth_util::verify_password(&request.password, &password_hash)
        // A malformed stored hash (or the dummy) must NOT leak a different
        // error string than the wrong-password path — that difference is a
        // username-enumeration oracle. Treat verify errors as "invalid".
        .unwrap_or(false);

    let Some(user) = user.filter(|_| valid) else {
        record_login(LoginOutcome::InvalidCredentials, &attempted_username);
        return Err("Invalid username or password".to_string());
    };

    // Suspended accounts are rejected after credential verification so the
    // error is unambiguous (and the timing profile stays uniform).
    if user.suspended {
        record_login(LoginOutcome::AccountSuspended, &attempted_username);
        return Err("Account is suspended".to_string());
    }

    let role_str = match user.role {
        crate::models::user::UserRole::Admin => "admin",
        crate::models::user::UserRole::User => "user",
        crate::models::user::UserRole::Guest => "guest",
    };

    let token = match auth_util::issue_token(&user.id, &user.username, role_str, &user.password_hash) {
        Ok(token) => token,
        Err(e) => {
            record_login(LoginOutcome::TokenIssueError, &attempted_username);
            return Err(e.to_string());
        }
    };
    record_login(LoginOutcome::Success, &attempted_username);

    let mut guard = session.0.lock().await;
    *guard = Some(token.clone());

    // Return the permission list alongside the token so the frontend never
    // has to rely on a second get_current_user round-trip to render menus.
    // 默认密码检测：admin/admin 存续时前端弹强制改密提醒（此前字段从未
    // 设置，弹窗是死代码）。
    let is_using_default_password = user.username == "admin"
        && auth_util::verify_password("admin", &user.password_hash).unwrap_or(false);
    Ok(LoginResponse {
        token,
        permissions: user.permissions,
        is_using_default_password,
    })
}

// Logout user
#[tauri::command]
pub async fn logout(session: State<'_, SessionState>) -> Result<(), String> {
    let mut guard = session.0.lock().await;
    *guard = None;
    Ok(())
}

/// Register a new (non-admin) user. Disabled on desktop: the app ships a
/// fixed admin account and has no open-registration flow — leaving the
/// endpoint ungated would let any local IPC caller create accounts in
/// auth-enabled mode.
#[tauri::command]
pub async fn register(
    username: String,
    password: String,
    session: State<'_, SessionState>,
) -> Result<AuthToken, String> {
    let _ = (username, password, session);
    Err("Registration is disabled in the desktop app".to_string())
}

#[tauri::command]
pub async fn get_current_user(session: State<'_, SessionState>) -> Result<Option<UserInfo>, String> {
    // Clone the token string while holding the lock, then release before any async work
    let token_str = {
        let guard = session.0.lock().await;
        guard.as_ref().map(|t| t.token.clone())
    };
    let Some(token_str) = token_str else {
        // If no token and skipAuth is enabled, return a guest user
        if is_skip_auth_enabled().await {
            let guest_token = auth_util::issue_guest_token().map_err(|e| e.to_string())?;
            let mut guard = session.0.lock().await;
            *guard = Some(guest_token);
            return Ok(Some(UserInfo {
                id: "guest".to_string(),
                username: "guest".to_string(),
                role: UserRole::Guest,
                suspended: false,
                suspended_until: None,
                permissions: None,
                user_groups: None,
                allow_user_skill_import: false,
                allow_stdio_install: false,
                created_at: chrono::Utc::now().to_rfc3339(),
            }));
        }
        return Ok(None);
    };
    let claims = auth_util::verify_token_fresh(&token_str).await.map_err(|e| e.to_string())?;
    let user = user_service::find_by_username(&claims.username)
        .await
        .map_err(|e| e.to_string())?;
    Ok(user.map(UserInfo::from))
}

#[tauri::command]
pub async fn change_password(
    old_password: String,
    new_password: String,
    session: State<'_, SessionState>,
) -> Result<(), String> {
    // Clone the token string while holding the lock, then release before any async work
    let token_str = {
        let guard = session.0.lock().await;
        guard.as_ref().ok_or("Not authenticated")?.token.clone()
    };
    let claims = auth_util::verify_token_fresh(&token_str).await.map_err(|e| e.to_string())?;

    let user = user_service::find_by_username(&claims.username)
        .await
        .map_err(|e| e.to_string())?
        .ok_or("User not found")?;

    // Verify errors (corrupt hash) must read as "incorrect", not a
    // distinguishable InvalidHash oracle — same decision as login (round 14).
    let valid = auth_util::verify_password(&old_password, &user.password_hash).unwrap_or(false);
    if !valid {
        return Err("Current password is incorrect".to_string());
    }

    user_service::update_password(&user.id, &new_password)
        .await
        .map_err(|e| e.to_string())?;

    // 改密使 session_version 立即失配：不重签的话当前会话在下一次
    // get_current_user 就被踢出（用户看到"修改成功"后 2s 被甩到登录页）。
    // 重签并写回 SessionState，参照 update_user 自改名的处理。
    let role_str = match user.role {
        crate::models::user::UserRole::Admin => "admin",
        crate::models::user::UserRole::User => "user",
        crate::models::user::UserRole::Guest => "guest",
    };
    let fresh = user_service::find_by_username(&user.username)
        .await
        .map_err(|e| e.to_string())?
        .ok_or("User not found")?;
    let new_token = auth_util::issue_token(&fresh.id, &fresh.username, role_str, &fresh.password_hash)
        .map_err(|e| e.to_string())?;
    {
        let mut guard = session.0.lock().await;
        *guard = Some(new_token);
    }
    Ok(())
}

#[cfg(test)]
mod login_audit_tests {
    use super::*;
    use std::collections::HashMap;
    use std::time::{Duration, Instant};

    #[test]
    fn login_audit_line_formats_all_outcomes() {
        const CASES: [(LoginOutcome, &str, &str, &str); 5] = [
            (LoginOutcome::Success, "info",
             "[auth] login succeeded username=bob", ""),
            (LoginOutcome::InvalidCredentials, "warn",
             "[auth] login failed username=bob reason=invalid_credentials", ""),
            (LoginOutcome::AccountSuspended, "warn",
             "[auth] login failed username=bob reason=account_suspended", ""),
            (LoginOutcome::LookupError, "warn",
             "[auth] login failed username=bob reason=lookup_error", ""),
            (LoginOutcome::TokenIssueError, "warn",
             "[auth] login failed username=bob reason=token_issue_error", ""),
        ];
        for (outcome, want_level, want_msg, _) in CASES {
            let (level, msg) = login_audit_line(outcome, "bob");
            assert_eq!(level, want_level, "{outcome:?} level");
            assert_eq!(msg, want_msg, "{outcome:?} message");
            assert!(!msg.contains("password") && !msg.contains("hash") && !msg.contains("Bearer"), "{outcome:?} leaks secrets");
        }
    }

    /// 窗口语义：首次 true；窗内 false；到窗 true；不同用户名独立；键大小写不敏感。
    #[test]
    fn login_fail_throttle_window_semantics() {
        let mut seen: HashMap<String, Instant> = HashMap::new();
        let now = Instant::now();
        const W: u64 = 60;

        assert!(should_log_login_failure(&mut seen, "bob", now, W), "首次必须记录");
        assert!(!should_log_login_failure(&mut seen, "bob", now + Duration::from_secs(59), W),
                "59s 仍在窗内 → 不记");
        assert!(should_log_login_failure(&mut seen, "bob", now + Duration::from_secs(60), W),
                "60s 到窗 → 记");
        assert!(should_log_login_failure(&mut seen, "alice", now, W), "alice 独立于 bob");
        assert!(!should_log_login_failure(&mut seen, "BOB", now + Duration::from_secs(61), W),
                "BOB 与 bob 共享 60s 窗口（键为小写）");
    }

    /// 超窗旧项被 retain 清掉（表大小有界，防长跑累积）。
    #[test]
    fn login_fail_throttle_prunes_stale_entries() {
        let mut seen: HashMap<String, Instant> = HashMap::new();
        let now = Instant::now();
        const W: u64 = 60;

        for u in ["a", "b", "c"] {
            assert!(should_log_login_failure(&mut seen, u, now, W));
        }
        assert_eq!(seen.len(), 3);
        assert!(should_log_login_failure(&mut seen, "d", now + Duration::from_secs(61), W));
        assert!(seen.len() <= 2, "超窗旧项必须被清掉，实际 len={}", seen.len());
        assert!(seen.contains_key("d"));
    }
}
