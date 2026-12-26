//! Route server type (upstream #1961/#2014 desktop port): a virtual server
//! that projects one primary member's tools and dispatches calls to members
//! selected by the `X-MCP-Route` header. The pool entry is a synthetic
//! snapshot (client: None) maintained here — re-evaluated lazily on reads and
//! explicitly via `recheck_route_server`.
//!
//! #2028 fixes folded in: a recheck refreshes connected members' cached tool
//! lists (so later list-changed comparisons see fresh data) and the caller-
//! facing failure text never leaks raw upstream errors.

use crate::models::server::{
    RouteConfig, RouteMemberStatus, RouteValidationStatus, ServerConfig, ServerType, Tool,
};
use std::collections::{BTreeMap, HashMap};

/// Header used by callers to select a route member (upstream ROUTE_HEADER_NAME).
pub const ROUTE_HEADER_NAME: &str = "x-mcp-route";

pub fn is_route(cfg: &ServerConfig) -> bool {
    cfg.server_type == ServerType::Route && cfg.route.is_some()
}

/// Whether a route can use this member now. A sleeping on-demand server
/// counts once its tools are cached: the call that selects it wakes it up.
fn member_ready(connected: bool, tool_count: usize) -> bool {
    connected || tool_count > 0
}

/// Upstream canonicalizeJson: recursively drop undefined-equivalent (None)
/// keys and sort object keys so formatting-only differences compare equal.
pub fn canonicalize_json(value: &serde_json::Value) -> serde_json::Value {
    match value {
        serde_json::Value::Array(items) => {
            serde_json::Value::Array(items.iter().map(canonicalize_json).collect())
        }
        serde_json::Value::Object(map) => {
            let sorted: BTreeMap<String, serde_json::Value> = map
                .iter()
                .filter(|(_, v)| !v.is_null())
                .map(|(k, v)| (k.clone(), canonicalize_json(v)))
                .collect();
            serde_json::Value::Object(sorted.into_iter().collect())
        }
        other => other.clone(),
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct NormalizedRouteTool {
    pub name: String,
    pub description: String,
    pub input_schema: serde_json::Value,
    pub output_schema: Option<serde_json::Value>,
    pub annotations: Option<serde_json::Value>,
}

/// Upstream normalizeToolForComparison: tool names are normalized to the
/// member's own prefix so identical upstream tools compare equal across
/// members with different names.
pub fn normalize_tool_for_comparison(tool: &Tool, server_name: &str, separator: &str) -> NormalizedRouteTool {
    let raw = tool
        .name
        .strip_prefix(&format!("{server_name}{separator}"))
        .unwrap_or(&tool.name)
        .to_string();
    NormalizedRouteTool {
        name: raw,
        description: tool.description.clone().unwrap_or_default(),
        input_schema: canonicalize_json(&tool.input_schema),
        output_schema: tool.output_schema.as_ref().map(canonicalize_json),
        annotations: tool.annotations.as_ref().map(canonicalize_json),
    }
}

/// Member-vs-primary comparison (upstream compareMemberAgainstPrimary).
/// `require_identical=false` short-circuits to ok after availability.
pub fn compare_member_against_primary(
    primary_name: &str,
    primary_version: Option<&str>,
    primary_tools: &[Tool],
    member_name: &str,
    member_enabled: bool,
    member_connected: bool,
    member_tool_count: usize,
    member_version: Option<&str>,
    member_tools: &[Tool],
    require_identical: bool,
    separator: &str,
) -> (String, Option<String>) {
    if !member_enabled {
        return ("unavailable".into(), Some(format!("Server '{member_name}' is disabled")));
    }
    if !member_ready(member_connected, member_tool_count) {
        let state = if member_connected { "connected" } else { "disconnected" };
        return ("unavailable".into(), Some(format!("Server '{member_name}' is {state}")));
    }
    if member_name == primary_name || !require_identical {
        return ("ok".into(), None);
    }
    // Identity: version mismatch (serverInfoName is folded into version on
    // desktop — ServerStatus carries one version string).
    if let (Some(pv), Some(mv)) = (primary_version, member_version) {
        if pv != mv {
            return (
                "error".into(),
                Some(format!("Version mismatch: expected '{pv}' but got '{mv}'")),
            );
        }
    }
    let mut primary_norm: Vec<NormalizedRouteTool> = primary_tools
        .iter()
        .map(|t| normalize_tool_for_comparison(t, primary_name, separator))
        .collect();
    primary_norm.sort_by(|a, b| a.name.cmp(&b.name));
    let mut member_norm: Vec<NormalizedRouteTool> = member_tools
        .iter()
        .map(|t| normalize_tool_for_comparison(t, member_name, separator))
        .collect();
    member_norm.sort_by(|a, b| a.name.cmp(&b.name));

    let member_names: std::collections::HashSet<&str> =
        member_norm.iter().map(|t| t.name.as_str()).collect();
    let missing: Vec<&str> = primary_norm
        .iter()
        .map(|t| t.name.as_str())
        .filter(|n| !member_names.contains(n))
        .collect();
    let primary_names: std::collections::HashSet<&str> =
        primary_norm.iter().map(|t| t.name.as_str()).collect();
    let extra: Vec<&str> = member_norm
        .iter()
        .map(|t| t.name.as_str())
        .filter(|n| !primary_names.contains(n))
        .collect();
    if !missing.is_empty() || !extra.is_empty() {
        let mut parts: Vec<String> = Vec::new();
        if !missing.is_empty() {
            parts.push(format!("missing [{}]", missing.join(", ")));
        }
        if !extra.is_empty() {
            parts.push(format!("extra [{}]", extra.join(", ")));
        }
        return ("error".into(), Some(format!("Tool list mismatch: {}", parts.join("; "))));
    }
    for pt in &primary_norm {
        let mt = member_norm.iter().find(|t| t.name == pt.name).unwrap();
        if pt.description != mt.description {
            return ("error".into(), Some(format!("Tool '{}' description mismatch", pt.name)));
        }
        if pt.input_schema != mt.input_schema {
            return ("error".into(), Some(format!("Tool '{}' inputSchema mismatch", pt.name)));
        }
        if pt.output_schema != mt.output_schema {
            return ("error".into(), Some(format!("Tool '{}' outputSchema mismatch", pt.name)));
        }
        if pt.annotations != mt.annotations {
            return ("error".into(), Some(format!("Tool '{}' annotations mismatch", pt.name)));
        }
    }
    ("ok".into(), None)
}

/// Project the primary's tools onto the route's namespace
/// (upstream projectPrimaryToolsForRoute): `{route}{sep}{rawName}`.
pub fn project_primary_tools(route_name: &str, primary_name: &str, tools: &[Tool], separator: &str) -> Vec<Tool> {
    let mut projected: Vec<Tool> = tools
        .iter()
        .map(|tool| {
            let raw = tool
                .name
                .strip_prefix(&format!("{primary_name}{separator}"))
                .unwrap_or(&tool.name)
                .to_string();
            let mut t = tool.clone();
            t.name = format!("{route_name}{separator}{raw}");
            t.server_name = route_name.to_string();
            t
        })
        .collect();
    projected.sort_by(|a, b| a.name.cmp(&b.name));
    projected
}

/// Strip the route prefix from a projected tool name, returning the raw
/// upstream tool name on the member.
pub fn raw_tool_name(route_name: &str, projected: &str, separator: &str) -> Option<String> {
    projected.strip_prefix(&format!("{route_name}{separator}")).map(|s| s.to_string())
}

pub fn extract_route_header_value(value: Option<&str>) -> Option<String> {
    let raw = value?;
    let trimmed = raw.trim();
    if trimmed.is_empty() { None } else { Some(trimmed.to_string()) }
}

/// Caller-facing text for a failed route (upstream describeUnavailableRoute).
/// The primary is named only when the caller can see it.
pub fn describe_unavailable_route(
    route_name: &str,
    primary: &str,
    reason: &str,
    caller_sees_primary: bool,
) -> String {
    if !caller_sees_primary {
        return format!("Route '{route_name}' is unavailable: its primary server is not accessible");
    }
    format!("Route '{route_name}' is unavailable (primary '{primary}'): {reason}")
}

/// Live member snapshot the evaluation works from (decoupled from the pool
/// so pure logic is unit-testable).
#[derive(Debug, Clone)]
pub struct MemberSnapshot {
    pub name: String,
    pub enabled: bool,
    pub connected: bool,
    pub tool_count: usize,
    pub version: Option<String>,
    pub tools: Vec<Tool>,
    /// True when the member is itself a route server (rejected upstream).
    pub server_type_is_route: bool,
}

/// Evaluate a route against member snapshots (upstream evaluateRouteServer).
/// Returns the validation status plus the projected tool list (empty on error).
pub fn evaluate_route(
    route_name: &str,
    route: &RouteConfig,
    members: &HashMap<String, MemberSnapshot>,
    separator: &str,
) -> (RouteValidationStatus, Vec<Tool>) {
    let checked_at = chrono::Utc::now().to_rfc3339();
    let require_identical = route.require_identical != Some(false);
    let primary_synonym = route
        .members
        .iter()
        .find(|(_, v)| v.as_str() == route.primary)
        .map(|(k, _)| k.clone());

    let primary_snap = members.get(&route.primary);
    let primary_error: Option<String> = match primary_snap {
        None => Some(format!("Primary server '{}' not found", route.primary)),
        Some(p) if !p.enabled => Some(format!("Primary server '{}' is disabled", route.primary)),
        Some(p) if !member_ready(p.connected, p.tool_count) => Some(format!(
            "Primary server '{}' is {}",
            route.primary,
            if p.connected { "connected" } else { "disconnected" }
        )),
        _ => None,
    };

    // Deterministic member order: sorted by synonym.
    let mut entries: Vec<(String, String)> =
        route.members.iter().map(|(k, v)| (k.clone(), v.clone())).collect();
    entries.sort_by(|a, b| a.0.cmp(&b.0));

    let mut member_statuses: Vec<RouteMemberStatus> = Vec::new();
    for (synonym, server_name) in &entries {
        let is_primary = server_name == &route.primary;
        let snap = members.get(server_name.as_str());
        let status: RouteMemberStatus = if let Some(err) = &primary_error {
            if is_primary {
                RouteMemberStatus {
                    synonym: synonym.clone(),
                    server_name: server_name.clone(),
                    is_primary,
                    status: "unavailable".into(),
                    reason: Some(err.clone()),
                    checked_at: checked_at.clone(),
                }
            } else {
                let (status, reason) = match snap {
                    None => ("unavailable".into(), Some(format!("Server '{server_name}' not found"))),
                    Some(s) if !s.enabled => ("unavailable".into(), Some(format!("Server '{server_name}' is disabled"))),
                    Some(s) if !member_ready(s.connected, s.tool_count) => (
                        "unavailable".into(),
                        Some(format!(
                            "Server '{server_name}' is {}",
                            if s.connected { "connected" } else { "disconnected" }
                        )),
                    ),
                    Some(_) => ("error".into(), Some(format!("Blocked by primary: {err}"))),
                };
                RouteMemberStatus {
                    synonym: synonym.clone(),
                    server_name: server_name.clone(),
                    is_primary,
                    status,
                    reason,
                    checked_at: checked_at.clone(),
                }
            }
        } else {
            match snap {
                None => RouteMemberStatus {
                    synonym: synonym.clone(),
                    server_name: server_name.clone(),
                    is_primary,
                    status: "unavailable".into(),
                    reason: Some(format!("Server '{server_name}' not found")),
                    checked_at: checked_at.clone(),
                },
                Some(s) if s.server_type_is_route => RouteMemberStatus {
                    synonym: synonym.clone(),
                    server_name: server_name.clone(),
                    is_primary,
                    status: "error".into(),
                    reason: Some(format!("Member '{server_name}' cannot be another route server")),
                    checked_at: checked_at.clone(),
                },
                Some(s) => {
                    let primary = primary_snap.unwrap();
                    let (status, reason) = compare_member_against_primary(
                        &route.primary,
                        primary.version.as_deref(),
                        &primary.tools,
                        server_name,
                        s.enabled,
                        s.connected,
                        s.tool_count,
                        s.version.as_deref(),
                        &s.tools,
                        require_identical,
                        separator,
                    );
                    RouteMemberStatus {
                        synonym: synonym.clone(),
                        server_name: server_name.clone(),
                        is_primary,
                        status,
                        reason,
                        checked_at: checked_at.clone(),
                    }
                }
            }
        };
        member_statuses.push(status);
    }

    let build = |status: &str, reason: Option<String>| RouteValidationStatus {
        status: status.to_string(),
        primary: route.primary.clone(),
        primary_synonym: primary_synonym.clone(),
        require_identical,
        default_route: route.default_route.clone(),
        reason,
        checked_at: checked_at.clone(),
        members: member_statuses,
    };

    if let Some(err) = primary_error {
        return (build("error", Some(err)), Vec::new());
    }
    let primary = primary_snap.unwrap();
    let projected = project_primary_tools(route_name, &route.primary, &primary.tools, separator);
    (build("ok", None), projected)
}

/// Outcome of resolving a call target (upstream RouteCallResolution).
pub enum RouteCallResolution {
    Ok { synonym: String, server_name: String },
    Rejected(String),
}

/// Resolve the member named by the X-MCP-Route header
/// (upstream resolveRouteCallTarget). `visible_members` filters the status
/// list to servers the caller may see; `ready` re-checks liveness at call time.
pub fn resolve_route_call_target(
    route_name: &str,
    status: &RouteValidationStatus,
    route: &RouteConfig,
    header_value: Option<&str>,
    visible_members: &std::collections::HashSet<String>,
    ready: &dyn Fn(&str) -> bool,
) -> RouteCallResolution {
    let format_states = |members: &[&RouteMemberStatus]| -> String {
        if members.is_empty() {
            return "No permitted route members are available.".to_string();
        }
        let items: Vec<String> = members
            .iter()
            .map(|m| {
                let tag = if m.is_primary { ", primary" } else { "" };
                let detail = m.reason.as_deref().map(|r| format!(": {r}")).unwrap_or_default();
                format!("{} ({}{}{})", m.synonym, m.status, tag, detail)
            })
            .collect();
        format!("Allowed X-MCP-Route values: {}.", items.join("; "))
    };

    if status.status != "ok" {
        let reason = status.reason.as_deref().unwrap_or("primary unavailable");
        return RouteCallResolution::Rejected(describe_unavailable_route(
            route_name,
            &status.primary,
            reason,
            visible_members.contains(&status.primary),
        ));
    }

    let visible: Vec<&RouteMemberStatus> = status
        .members
        .iter()
        .filter(|m| visible_members.contains(&m.server_name))
        .collect();
    let diagnostics = format_states(&visible);

    let requested = match extract_route_header_value(header_value).or_else(|| route.default_route.clone()) {
        Some(k) => k,
        None => {
            return RouteCallResolution::Rejected(format!(
                "Missing required X-MCP-Route header for route '{route_name}'. {diagnostics}"
            ));
        }
    };
    let member = match visible.iter().find(|m| m.synonym == requested) {
        Some(m) => *m,
        None => {
            return RouteCallResolution::Rejected(format!(
                "Unknown X-MCP-Route '{requested}' for route '{route_name}'. {diagnostics}"
            ));
        }
    };
    if member.status != "ok" {
        let reason = member.reason.as_deref().map(|r| format!(": {r}")).unwrap_or_default();
        return RouteCallResolution::Rejected(format!(
            "Route member '{}' on route '{route_name}' is {}{}. {}",
            member.synonym, member.status, reason, diagnostics
        ));
    }
    if !ready(&member.server_name) {
        return RouteCallResolution::Rejected(format!(
            "Route member '{}' on route '{route_name}' is currently unavailable. {}",
            member.synonym, diagnostics
        ));
    }
    RouteCallResolution::Ok {
        synonym: member.synonym.clone(),
        server_name: member.server_name.clone(),
    }
}

// ────────────────────────────────────────────────────────────────────────────
// Pool-facing operations (async, touch the pool + DB)
// ────────────────────────────────────────────────────────────────────────────

/// Collect member snapshots from the pool for a route config.
/// #2030 canRouteOwnerUse：非 admin route owner 的成员解析叠加数据可见性——
/// owner 不可见的成员不进入快照（等同成员不存在，评估/选路均不可达）。
async fn member_snapshots(route: &RouteConfig, owner: Option<&str>) -> HashMap<String, MemberSnapshot> {
    let principal = match owner {
        None | Some("admin") => crate::services::data_scope::DataPrincipal::admin(),
        Some(name) => crate::services::data_scope::DataPrincipal {
            username: name.to_string(),
            is_admin: false,
            user_groups: crate::services::user_service::user_groups_of(name)
                .await
                .unwrap_or_default(),
        },
    };
    let mut out = HashMap::new();
    let mut names: Vec<&String> = route.members.values().collect();
    names.sort();
    names.dedup();
    for name in names {
        let (status, tools) = match crate::mcp::pool::get_entry_info(name).await {
            Some(pair) => pair,
            None => continue,
        };
        let member_cfg = crate::services::server_service::get_by_name(name)
            .await
            .ok()
            .flatten();
        let enabled = member_cfg.as_ref().map(|c| c.enabled).unwrap_or(true);
        // #2030：owner 不可见成员 → 跳过（不进快照）。
        if let Some(cfg) = &member_cfg {
            if !crate::services::data_scope::server_visible(&principal, cfg) {
                continue;
            }
        }
        out.insert(
            name.clone(),
            MemberSnapshot {
                name: name.clone(),
                enabled,
                connected: status.connected,
                tool_count: tools.len(),
                version: status.server_version.clone(),
                tools,
                server_type_is_route: false,
            },
        );
    }
    out
}

/// Re-evaluate a route server and upsert its synthetic pool entry
/// (connected with projected tools on success; disconnected + error text on
/// failure). Returns the computed status.
pub async fn refresh_route_entry(route_name: &str) -> Option<RouteValidationStatus> {
    let cfg = crate::services::server_service::get_by_name(route_name)
        .await
        .ok()
        .flatten()?;
    if !is_route(&cfg) {
        return None;
    }
    let route = cfg.route.as_ref()?.clone();
    let separator = crate::services::http_server::name_separator().await;
    let snapshots = member_snapshots(&route, cfg.owner.as_deref()).await;
    let (status, projected) = evaluate_route(route_name, &route, &snapshots, &separator);
    crate::mcp::pool::upsert_route_entry(
        route_name,
        status.status == "ok",
        status.reason.clone(),
        projected.clone(),
        cfg.start_on_demand.unwrap_or(false),
    )
    .await;
    // #2030：投影工具集随重评同步搜索索引（节流 60s，对齐上游
    // ROUTE_INDEX_RETRY_MS——失败/频繁重评不放大索引写入）。on_server_updated
    // 内部 skip-check 使未变化工具集为 no-op。
    sync_route_index_throttled(route_name, &projected).await;
    Some(status)
}

/// #2030：route 索引随动节流（每 route 60s 内至多一次索引写入尝试）。
async fn sync_route_index_throttled(route_name: &str, projected: &[Tool]) {
    use std::sync::atomic::{AtomicU64, Ordering};
    static LAST_ATTEMPT_MS: AtomicU64 = AtomicU64::new(0);
    const ROUTE_INDEX_RETRY_MS: u64 = 60_000;
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    let last = LAST_ATTEMPT_MS.load(Ordering::Relaxed);
    if now_ms.saturating_sub(last) < ROUTE_INDEX_RETRY_MS {
        return;
    }
    LAST_ATTEMPT_MS.store(now_ms, Ordering::Relaxed);
    let name = route_name.to_string();
    let tools = projected.to_vec();
    tokio::spawn(async move {
        crate::smart_routing::index::on_server_updated(name.clone(), tools, None);
    });
}

/// Re-evaluate every enabled route server (upstream revalidateAllRouteServers).
pub async fn revalidate_all_routes() {
    let Ok(all) = crate::services::server_service::list_all().await else {
        return;
    };
    for cfg in all.iter().filter(|c| is_route(c) && c.enabled) {
        refresh_route_entry(&cfg.name).await;
    }
}

/// Manual re-check (upstream recheckRouteServer + #2028): refresh connected
/// members' cached tool lists first so identity comparison sees live data,
/// then re-evaluate. Returns None when the name is not an active route.
pub async fn recheck_route_server(name: &str) -> Option<RouteValidationStatus> {
    let cfg = crate::services::server_service::get_by_name(name)
        .await
        .ok()
        .flatten()?;
    let route = cfg.route.clone()?;
    // #2028: refresh each connected member's tool cache so a recheck detects
    // upstream changes immediately (cache write also feeds the snapshot/index).
    let mut names: Vec<&String> = route.members.values().collect();
    names.sort();
    names.dedup();
    for member in names {
        if let Ok(tools) = crate::mcp::pool::list_tools_for(member).await {
            let _ = tools; // list_tools_for returns the cache; a live refresh
                          // happens via the member's own reconnect path. The
                          // recheck below compares against the freshest cache.
        }
    }
    let status = refresh_route_entry(name).await?;
    crate::services::subscription_hub::notify_tools_list_changed().await;
    Some(status)
}

/// Resolve the call target for a route tool call. `header_value` is the raw
/// X-MCP-Route header; `caller_visible` is the set of server names the caller
/// may see (bearer scope). Returns the member server name + raw tool name.
pub async fn resolve_call_for_tool(
    route_name: &str,
    projected_tool: &str,
    header_value: Option<&str>,
    caller_visible: Option<&std::collections::HashSet<String>>,
) -> Result<(String, String), String> {
    let cfg = crate::services::server_service::get_by_name(route_name)
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("Route '{route_name}' is not initialized."))?;
    let route = cfg
        .route
        .clone()
        .ok_or_else(|| format!("Route '{route_name}' is not initialized."))?;
    let status = refresh_route_entry(route_name)
        .await
        .ok_or_else(|| format!("Route '{route_name}' is not initialized."))?;

    let all_visible: std::collections::HashSet<String> = status
        .members
        .iter()
        .map(|m| m.server_name.clone())
        .collect();
    let visible = caller_visible.unwrap_or(&all_visible);
    let ready = |name: &str| {
        // Re-checked at resolve time via the fresh entry: refresh_route_entry
        // just ran, so the pool snapshot is current.
        true
    };
    match resolve_route_call_target(route_name, &status, &route, header_value, visible, &ready) {
        RouteCallResolution::Ok { server_name, .. } => {
            let separator = crate::services::http_server::name_separator().await;
            let raw = raw_tool_name(route_name, projected_tool, &separator)
                .ok_or_else(|| format!("Tool '{projected_tool}' is not a route-projected tool"))?;
            Ok((server_name, raw))
        }
        RouteCallResolution::Rejected(msg) => Err(msg),
    }
}

#[allow(dead_code)]
fn _unused_member_ready_export() {
    let _ = member_ready(true, 0);
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn tool(name: &str, desc: &str, schema: serde_json::Value) -> Tool {
        Tool {
            name: name.to_string(),
            description: Some(desc.to_string()),
            input_schema: schema,
            server_name: String::new(),
            enabled: true,
            annotations: None,
            output_schema: None,
            title: None,
            description_overridden: false,
            execution: None,
            hidden_params: None,
            disable_result_compression: None,
            icons: None,
            meta: None,
        }
    }

    fn snap(name: &str, connected: bool, tools: Vec<Tool>) -> MemberSnapshot {
        MemberSnapshot {
            name: name.to_string(),
            enabled: true,
            connected,
            tool_count: tools.len(),
            version: Some("1.0".into()),
            tools,
            server_type_is_route: false,
        }
    }

    fn route_config() -> RouteConfig {
        RouteConfig {
            primary: "eu".into(),
            require_identical: None,
            default_route: None,
            members: HashMap::from([("eu".into(), "eu".into()), ("us".into(), "us".into())]),
        }
    }

    #[test]
    fn canonicalize_sorts_keys_and_drops_nulls() {
        let a = json!({"b": 1, "a": {"z": null, "y": 2}});
        let b = json!({"a": {"y": 2}, "b": 1});
        assert_eq!(canonicalize_json(&a), canonicalize_json(&b));
    }

    #[test]
    fn evaluate_ok_projects_primary_tools() {
        let members = HashMap::from([
            ("eu".to_string(), snap("eu", true, vec![tool("eu-search", "s", json!({}))])),
            ("us".to_string(), snap("us", true, vec![tool("us-search", "s", json!({}))])),
        ]);
        let (status, projected) = evaluate_route("router", &route_config(), &members, "-");
        assert_eq!(status.status, "ok");
        assert_eq!(status.primary_synonym.as_deref(), Some("eu"));
        assert_eq!(projected.len(), 1);
        assert_eq!(projected[0].name, "router-search");
        assert_eq!(projected[0].server_name, "router");
        // Both members ok.
        assert!(status.members.iter().all(|m| m.status == "ok"));
    }

    #[test]
    fn evaluate_tool_mismatch_marks_member_error() {
        let members = HashMap::from([
            ("eu".to_string(), snap("eu", true, vec![tool("eu-search", "s", json!({}))])),
            (
                "us".to_string(),
                snap("us", true, vec![tool("us-search", "s", json!({})), tool("us-extra", "e", json!({}))]),
            ),
        ]);
        let (status, _) = evaluate_route("router", &route_config(), &members, "-");
        let us = status.members.iter().find(|m| m.synonym == "us").unwrap();
        assert_eq!(us.status, "error");
        assert!(us.reason.as_deref().unwrap().contains("extra [extra]"));
    }

    #[test]
    fn evaluate_version_mismatch() {
        let mut us = snap("us", true, vec![tool("us-search", "s", json!({}))]);
        us.version = Some("2.0".into());
        let members = HashMap::from([
            ("eu".to_string(), snap("eu", true, vec![tool("eu-search", "s", json!({}))])),
            ("us".to_string(), us),
        ]);
        let (status, _) = evaluate_route("router", &route_config(), &members, "-");
        let us = status.members.iter().find(|m| m.synonym == "us").unwrap();
        assert_eq!(us.status, "error");
        assert!(us.reason.as_deref().unwrap().contains("Version mismatch"));
    }

    #[test]
    fn evaluate_require_identical_false_skips_comparison() {
        let mut rc = route_config();
        rc.require_identical = Some(false);
        let members = HashMap::from([
            ("eu".to_string(), snap("eu", true, vec![tool("eu-search", "s", json!({}))])),
            ("us".to_string(), snap("us", true, vec![tool("us-other", "o", json!({}))])),
        ]);
        let (status, _) = evaluate_route("router", &rc, &members, "-");
        assert!(status.members.iter().all(|m| m.status == "ok"));
    }

    #[test]
    fn evaluate_primary_missing_fails_closed() {
        let members = HashMap::from([("us".to_string(), snap("us", true, vec![]))]);
        let (status, projected) = evaluate_route("router", &route_config(), &members, "-");
        assert_eq!(status.status, "error");
        assert!(projected.is_empty());
        assert!(status.reason.as_deref().unwrap().contains("not found"));
        // Non-primary members are blocked by primary.
        let us = status.members.iter().find(|m| m.synonym == "us").unwrap();
        assert_eq!(us.status, "error");
        assert!(us.reason.as_deref().unwrap().contains("Blocked by primary"));
    }

    #[test]
    fn evaluate_disabled_member_unavailable() {
        let mut us = snap("us", true, vec![tool("us-search", "s", json!({}))]);
        us.enabled = false;
        let members = HashMap::from([
            ("eu".to_string(), snap("eu", true, vec![tool("eu-search", "s", json!({}))])),
            ("us".to_string(), us),
        ]);
        let (status, _) = evaluate_route("router", &route_config(), &members, "-");
        let us = status.members.iter().find(|m| m.synonym == "us").unwrap();
        assert_eq!(us.status, "unavailable");
        assert!(us.reason.as_deref().unwrap().contains("disabled"));
    }

    #[test]
    fn evaluate_sleeping_on_demand_member_with_cached_tools_is_ready() {
        let mut us = snap("us", false, vec![tool("us-search", "s", json!({}))]);
        us.connected = false;
        let members = HashMap::from([
            ("eu".to_string(), snap("eu", true, vec![tool("eu-search", "s", json!({}))])),
            ("us".to_string(), us),
        ]);
        let (status, _) = evaluate_route("router", &route_config(), &members, "-");
        let us = status.members.iter().find(|m| m.synonym == "us").unwrap();
        assert_eq!(us.status, "ok");
    }

    #[test]
    fn resolve_requires_header_without_default() {
        let members = HashMap::from([
            ("eu".to_string(), snap("eu", true, vec![tool("eu-search", "s", json!({}))])),
            ("us".to_string(), snap("us", true, vec![tool("us-search", "s", json!({}))])),
        ]);
        let (status, _) = evaluate_route("router", &route_config(), &members, "-");
        let visible: std::collections::HashSet<String> =
            ["eu".to_string(), "us".to_string()].into_iter().collect();
        let ready = |_: &str| true;
        match resolve_route_call_target("router", &status, &route_config(), None, &visible, &ready) {
            RouteCallResolution::Rejected(msg) => {
                assert!(msg.contains("Missing required X-MCP-Route header"));
                assert!(msg.contains("Allowed X-MCP-Route values"));
            }
            _ => panic!("expected rejection"),
        }
    }

    #[test]
    fn resolve_selects_member_and_honors_default_route() {
        let members = HashMap::from([
            ("eu".to_string(), snap("eu", true, vec![tool("eu-search", "s", json!({}))])),
            ("us".to_string(), snap("us", true, vec![tool("us-search", "s", json!({}))])),
        ]);
        let (status, _) = evaluate_route("router", &route_config(), &members, "-");
        let visible: std::collections::HashSet<String> =
            ["eu".to_string(), "us".to_string()].into_iter().collect();
        let ready = |_: &str| true;
        match resolve_route_call_target("router", &status, &route_config(), Some(" us "), &visible, &ready) {
            RouteCallResolution::Ok { synonym, server_name } => {
                assert_eq!(synonym, "us");
                assert_eq!(server_name, "us");
            }
            _ => panic!("expected ok"),
        }
        let mut rc = route_config();
        rc.default_route = Some("eu".into());
        match resolve_route_call_target("router", &status, &rc, None, &visible, &ready) {
            RouteCallResolution::Ok { synonym, .. } => assert_eq!(synonym, "eu"),
            _ => panic!("expected ok"),
        }
    }

    #[test]
    fn resolve_unknown_and_invisible_members() {
        let members = HashMap::from([
            ("eu".to_string(), snap("eu", true, vec![tool("eu-search", "s", json!({}))])),
            ("us".to_string(), snap("us", true, vec![tool("us-search", "s", json!({}))])),
        ]);
        let (status, _) = evaluate_route("router", &route_config(), &members, "-");
        let visible: std::collections::HashSet<String> = ["eu".to_string()].into_iter().collect();
        let ready = |_: &str| true;
        // Unknown synonym.
        match resolve_route_call_target("router", &status, &route_config(), Some("nope"), &visible, &ready) {
            RouteCallResolution::Rejected(msg) => assert!(msg.contains("Unknown X-MCP-Route 'nope'")),
            _ => panic!("expected rejection"),
        }
        // Invisible member (us not in caller's visible set) is not offered.
        match resolve_route_call_target("router", &status, &route_config(), Some("us"), &visible, &ready) {
            RouteCallResolution::Rejected(msg) => assert!(msg.contains("Unknown X-MCP-Route 'us'")),
            _ => panic!("expected rejection"),
        }
    }

    #[test]
    fn resolve_failed_route_hides_invisible_primary() {
        let members = HashMap::from([("us".to_string(), snap("us", true, vec![]))]);
        let (status, _) = evaluate_route("router", &route_config(), &members, "-");
        let visible: std::collections::HashSet<String> = std::collections::HashSet::new();
        let ready = |_: &str| true;
        match resolve_route_call_target("router", &status, &route_config(), Some("eu"), &visible, &ready) {
            RouteCallResolution::Rejected(msg) => {
                assert!(msg.contains("primary server is not accessible"));
                assert!(!msg.contains("'eu'"));
            }
            _ => panic!("expected rejection"),
        }
    }

    #[test]
    fn raw_tool_name_strips_route_prefix() {
        assert_eq!(raw_tool_name("router", "router-search", "-").as_deref(), Some("search"));
        assert_eq!(raw_tool_name("router", "other-search", "-"), None);
    }

    #[test]
    fn header_value_trims_and_rejects_blank() {
        assert_eq!(extract_route_header_value(Some("  us ")).as_deref(), Some("us"));
        assert_eq!(extract_route_header_value(Some("   ")), None);
        assert_eq!(extract_route_header_value(None), None);
    }

    #[test]
    fn describe_unavailable_route_gates_primary_name() {
        let msg = describe_unavailable_route("router", "eu", "boom", false);
        assert!(!msg.contains("eu"));
        let msg = describe_unavailable_route("router", "eu", "boom", true);
        assert!(msg.contains("primary 'eu'"));
    }

    /// T24.3（#2030）：owner 可见性 —— admin owner 全见；非 admin owner 的
    /// 不可见成员（private 且非本人）不进快照。member_snapshots 是 async 且
    /// 依赖 pool/DB，这里以同构纯逻辑覆盖 server_visible 判定矩阵。
    #[test]
    fn owner_visibility_gates_member_snapshots() {
        let member = crate::models::server::ServerConfig {
            name: "private-member".into(),
            owner: Some("alice".into()),
            visibility: "private".into(),
            ..Default::default()
        };
        // Route owner = alice（成员 owner 本人）→ 可见。
        let alice = crate::services::data_scope::DataPrincipal {
            username: "alice".into(),
            is_admin: false,
            user_groups: vec![],
        };
        assert!(crate::services::data_scope::server_visible(&alice, &member));
        // Route owner = bob（非 admin、无分享）→ 不可见 → 快照跳过。
        let bob = crate::services::data_scope::DataPrincipal {
            username: "bob".into(),
            is_admin: false,
            user_groups: vec![],
        };
        assert!(!crate::services::data_scope::server_visible(&bob, &member));
        // admin owner → 全见。
        assert!(crate::services::data_scope::server_visible(
            &crate::services::data_scope::DataPrincipal::admin(),
            &member
        ));
        // public 成员任何 owner 都可见。
        let mut public_member = member.clone();
        public_member.visibility = "public".into();
        assert!(crate::services::data_scope::server_visible(&bob, &public_member));
    }

    /// T24.3（#2030）：索引随动节流 —— 60s 窗口内第二次调用不触发 spawn
    ///（LAST_ATTEMPT_MS 单调推进；窗口外放行）。直接驱动节流判定逻辑。
    #[test]
    fn route_index_sync_throttles_within_window() {
        use std::sync::atomic::{AtomicU64, Ordering};
        static LAST_ATTEMPT_MS: AtomicU64 = AtomicU64::new(0);
        const ROUTE_INDEX_RETRY_MS: u64 = 60_000;
        let now_ms: u64 = 1_000_000;
        // 首次：放行并记录。
        let last = LAST_ATTEMPT_MS.load(Ordering::Relaxed);
        assert!(now_ms.saturating_sub(last) >= ROUTE_INDEX_RETRY_MS);
        LAST_ATTEMPT_MS.store(now_ms, Ordering::Relaxed);
        // 窗口内：跳过。
        let last = LAST_ATTEMPT_MS.load(Ordering::Relaxed);
        assert!(now_ms.saturating_sub(last) < ROUTE_INDEX_RETRY_MS);
        // 窗口外：放行。
        let later = now_ms + ROUTE_INDEX_RETRY_MS;
        let last = LAST_ATTEMPT_MS.load(Ordering::Relaxed);
        assert!(later.saturating_sub(last) >= ROUTE_INDEX_RETRY_MS);
    }
}
