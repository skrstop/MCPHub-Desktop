use crate::{
    commands::auth::SessionState,
    models::prompt::{BuiltinPrompt, BuiltinPromptPayload, PromptPage},
    services::prompt_service,
};
use tauri::State;

#[tauri::command]
pub async fn list_builtin_prompts(session: State<'_, SessionState>) -> Result<Vec<BuiltinPrompt>, String> {
    // Read op: backend enforcement of the `prompts` permission point — the
    // sidebar hides the entry for users without it, but the IPC command must
    // not stay open (upstream #1661 parity: enforce read/discover actions).
    crate::commands::config::require_access(&session, "prompts").await?;
    prompt_service::list_all().await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_builtin_prompt(
    session: State<'_, SessionState>,
    id: String,
) -> Result<Option<BuiltinPrompt>, String> {
    crate::commands::config::require_access(&session, "prompts").await?;
    prompt_service::find_by_id(&id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn create_builtin_prompt(
    session: State<'_, SessionState>,
    payload: BuiltinPromptPayload,
) -> Result<BuiltinPrompt, String> {
    // Write op: shared builtin prompts are exposed to every MCP client —
    // non-admin sessions must not create them (review round 8, 2026-10-04).
    crate::commands::config::require_access(&session, "prompts.manage").await?;
    prompt_service::create(&payload)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn update_builtin_prompt(
    session: State<'_, SessionState>,
    id: String,
    payload: BuiltinPromptPayload,
) -> Result<BuiltinPrompt, String> {
    crate::commands::config::require_access(&session, "prompts.manage").await?;
    prompt_service::update(&id, &payload)
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("Prompt '{}' not found", id))
}

#[tauri::command]
pub async fn delete_builtin_prompt(
    session: State<'_, SessionState>,
    id: String,
) -> Result<bool, String> {
    crate::commands::config::require_access(&session, "prompts.manage").await?;
    prompt_service::delete(&id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn call_builtin_prompt(
    session: State<'_, SessionState>,
    id: String,
    args: serde_json::Value,
) -> Result<String, String> {
    crate::commands::config::require_access(&session, "prompts").await?;
    let prompt = prompt_service::find_by_id(&id)
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("Prompt '{}' not found", id))?;

    if !prompt.enabled {
        return Err(format!("Prompt '{}' is disabled", id));
    }

    prompt_service::validate_required_args(&prompt.arguments, &args)
        .map_err(|e| e)?;

    Ok(prompt_service::render_template(&prompt.template, &args))
}

/// Paginated builtin-prompt search for the Prompts page's toolbar:
/// `search_key` (name/title/description substring, empty = all) + `filter`
/// ("all" | "active" | "inactive"), SQL-level LIMIT/OFFSET. `page` is 0-based.
#[tauri::command]
pub async fn search_builtin_prompts(
    session: State<'_, SessionState>,
    search_key: String,
    filter: String,
    page: u32,
    page_size: u32,
) -> Result<PromptPage, String> {
    crate::commands::config::require_access(&session, "prompts").await?;
    prompt_service::search_paged(&search_key, &filter, page, page_size)
        .await
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod read_gate_tests {
    use super::*;
    use crate::commands::auth::SessionState;
    use crate::models::auth::AuthToken;
    use crate::models::user::{UserPayload, UserRole};
    use uuid::Uuid;

    /// #1661 read-gate tests. The skipAuth flag is injected via
    /// require_access_with_skip so no test mutates the shared config row
    /// (config mutation raced with concurrent config-reading tests).
    async fn gated_session(grants: &[&str]) -> SessionState {
        crate::db::ensure_test_pool().await;
        let username = format!("gate_{}", Uuid::new_v4().simple());
        let payload = UserPayload {
            username: username.clone(),
            password: "Passw0rd!gate".into(),
            role: Some(UserRole::User),
            permissions: Some(grants.iter().map(|s| s.to_string()).collect()),
            user_groups: None,
            allow_user_skill_import: false,
            allow_stdio_install: false,
        };
        let info = crate::services::user_service::create(&payload)
            .await.expect("create gate user");
        let user = crate::services::user_service::find_by_username(&username)
            .await.expect("lookup").expect("user row");
        let token = crate::auth::issue_token(&info.id, &username, "user", &user.password_hash)
            .expect("issue token");
        SessionState(tokio::sync::Mutex::new(Some(AuthToken {
            token: token.token,
            expires_at: token.expires_at,
            user_id: token.user_id,
            username: token.username,
            role: token.role,
        })))
    }

    #[tokio::test]
    async fn prompts_read_gate_rejects_user_without_grant() {
        let session = gated_session(&["dashboard"]).await;
        let err = crate::commands::config::require_access_with_skip(false, &session, "prompts")
            .await.expect_err("no prompts grant must be rejected");
        assert_eq!(err, "Permission denied");
    }

    #[tokio::test]
    async fn prompts_read_gate_allows_parent_grant() {
        let session = gated_session(&["prompts"]).await;
        crate::commands::config::require_access_with_skip(false, &session, "prompts")
            .await.expect("parent grant passes");
    }

    #[tokio::test]
    async fn prompts_read_gate_allows_child_manage_grant() {
        let session = gated_session(&["prompts.manage"]).await;
        crate::commands::config::require_access_with_skip(false, &session, "prompts")
            .await.expect("child manage grant passes read");
    }

    #[tokio::test]
    async fn resources_read_gate_rejects_user_without_grant() {
        let session = gated_session(&["dashboard"]).await;
        let err = crate::commands::config::require_access_with_skip(false, &session, "resources")
            .await.expect_err("no resources grant must be rejected");
        assert_eq!(err, "Permission denied");
    }

    #[tokio::test]
    async fn resources_read_gate_allows_parent_grant() {
        let session = gated_session(&["resources"]).await;
        crate::commands::config::require_access_with_skip(false, &session, "resources")
            .await.expect("parent grant passes");
    }

    #[tokio::test]
    async fn read_gate_rejects_missing_session() {
        crate::db::ensure_test_pool().await;
        let session = SessionState(tokio::sync::Mutex::new(None));
        for point in ["prompts", "resources"] {
            let err = crate::commands::config::require_access_with_skip(false, &session, point)
                .await.expect_err("missing session must be rejected");
            assert_eq!(err, "Not authenticated");
        }
    }

    #[tokio::test]
    async fn read_gate_admin_role_bypasses() {
        crate::db::ensure_test_pool().await;
        // Use the seeded admin row's real password_hash so session_version
        // verifies (issue_token derives it from the hash).
        let admin = crate::services::user_service::find_by_username("admin")
            .await.expect("lookup").expect("seeded admin row");
        let token = crate::auth::issue_token(&admin.id, "admin", "admin", &admin.password_hash)
            .expect("token");
        let session = SessionState(tokio::sync::Mutex::new(Some(AuthToken {
            token: token.token,
            expires_at: token.expires_at,
            user_id: token.user_id,
            username: token.username,
            role: token.role,
        })));
        for point in ["prompts", "resources"] {
            crate::commands::config::require_access_with_skip(false, &session, point)
                .await.expect("admin bypasses");
        }
    }

    #[tokio::test]
    async fn read_gate_skip_auth_short_circuits() {
        // skipAuth=true (single-user desktop default): everything passes even
        // with no session and no grants.
        let session = SessionState(tokio::sync::Mutex::new(None));
        for point in ["prompts", "resources"] {
            crate::commands::config::require_access_with_skip(true, &session, point)
                .await.expect("skipAuth short-circuits");
        }
    }
}
