//! rmcp bridge: official rmcp `StreamableHttpService` handler backed by the
//! MCP pool. Replaces the hand-written JSON-RPC dispatch (`dispatch_mcp`) on
//! the `/mcp` access point while `/rest`, `/api`, `/health` stay untouched.
//!
//! Scope strategy: one `HubBridge` instance per mounted path — the scope
//! (`""` global / `$smart` / group name / server name) is fixed at
//! construction, so the handler needs no per-request path parsing.
//! Bearer-key auth is resolved per-request from `http::request::Parts`
//! injected by the rmcp tower layer into `RequestContext.extensions`.

use std::collections::BTreeMap;
use std::borrow::Cow;

use rmcp::model::{
    CallToolRequestParams, CallToolResponse, CallToolResult, CancelTaskParams, CompleteRequestParams,
    CompleteRequestMethod, CompleteResult, ContentBlock,
    CustomRequest, CustomResult, ErrorCode, GetPromptRequestParams, GetPromptResult,
    GetTaskParams, GetTaskResult, ListPromptsResult, ListResourcesResult,
    ListToolsResult, PaginatedRequestParams, Prompt,
    PromptArgument, PromptMessage, Role as PromptRole, ProtocolVersion,
    ReadResourceRequestParams, ReadResourceResult, ResourceContents, ServerCapabilities,
    ServerConfig, ToolAnnotations, UpdateTaskParams,
};
use rmcp::model::InputRequiredResult;
use rmcp::model::{GetPromptResponse, ReadResourceResponse};
use rmcp::service::{NotificationContext, Peer, RequestContext, RoleServer};
use rmcp::{ErrorData, ServerHandler};
use serde_json::{json, Value};
use std::sync::OnceLock;
use futures_util::FutureExt;

// ─── Native list_changed notifications (2025-03/06/11 clients) ─────────────
// rmcp sessions are owned by LocalSessionManager; the handler only sees a
// `Peer` handle inside request/notification contexts. We remember each
// client's peer on `notifications/initialized` and fan out native
// `notifications/tools|prompts|resources/list_changed` from the change
// points in `subscription_hub`. Dead peers are pruned when a send fails.

static NATIVE_PEERS: OnceLock<tokio::sync::RwLock<Vec<(std::sync::Arc<()>, Peer<RoleServer>)>>> =
    OnceLock::new();

fn native_peers()
-> &'static tokio::sync::RwLock<Vec<(std::sync::Arc<()>, Peer<RoleServer>)>> {
    NATIVE_PEERS.get_or_init(|| tokio::sync::RwLock::new(Vec::new()))
}

async fn remember_native_peer(peer: Peer<RoleServer>) {
    const MAX_NATIVE_PEERS: usize = 128;
    let mut peers = native_peers().write().await;
    // Identity tag: each registration gets a unique Arc<()> so pruning can
    // remove exactly the peers that failed THIS fan-out pass (by Arc pointer
    // identity) — immune to the index-shift race caused by concurrent
    // cap-drain in remember_native_peer.
    peers.push((std::sync::Arc::new(()), peer));
    // Cap: Peer exposes no stable identity (tx/id_provider are private), so
    // reconnecting clients can accumulate clones. Duplicate notifications are
    // idempotent for clients (they just re-list), but unbounded growth is a
    // leak — drop the oldest entries beyond the cap.
    if peers.len() > MAX_NATIVE_PEERS {
        let excess = peers.len() - MAX_NATIVE_PEERS;
        peers.drain(0..excess);
    }
}

/// Best-effort fan-out of a native list_changed notification to every live
/// 2025-style client session. Fire-and-forget: failures (session gone) just
/// prune the peer.
async fn fan_out_native_list_changed(kind: NativeListChanged) {
    // Note: a client that both sent `notifications/initialized` (registered
    // here) and opened a `subscriptions/listen` stream receives each
    // list_changed twice — once on its session stream, once on the listen
    // stream. Both are valid channels per rmcp; duplicates are idempotent
    // for clients (they just re-list). Upstream rmcp treats the streams as
    // independent and exposes no peer identity to dedupe safely.
    use std::collections::HashSet;
    use std::sync::Arc as StdArc;
    let snapshot = native_peers().read().await.clone();
    if snapshot.is_empty() {
        return;
    }
    let mut dead_tokens: Vec<StdArc<()>> = Vec::new();
    for (token, peer) in snapshot.iter() {
        let res = match kind {
            NativeListChanged::Tools => peer.notify_tool_list_changed().await,
            NativeListChanged::Prompts => peer.notify_prompt_list_changed().await,
            NativeListChanged::Resources => peer.notify_resource_list_changed().await,
        };
        if let Err(e) = res {
            crate::services::app_logger::log_to_db(
                "[rmcp] native list_changed send failed (pruning peer)",
                &format!("{:?}: {}", kind, e),
            );
            dead_tokens.push(token.clone());
        }
    }
    if !dead_tokens.is_empty() {
        let dead_ptrs: HashSet<usize> = dead_tokens
            .iter()
            .map(|t| StdArc::as_ptr(t) as usize)
            .collect();
        let mut peers = native_peers().write().await;
        peers.retain(|(token, _)| !dead_ptrs.contains(&(StdArc::as_ptr(token) as usize)));
    }
}

#[derive(Debug, Clone, Copy)]
enum NativeListChanged {
    Tools,
    Prompts,
    Resources,
}

/// Public hooks called from `subscription_hub` change points (fire-and-forget).
pub fn spawn_native_notify(kind: &'static str) {
    let kind = match kind {
        "tools" => NativeListChanged::Tools,
        "prompts" => NativeListChanged::Prompts,
        "resources" => NativeListChanged::Resources,
        _ => return,
    };
    tokio::spawn(async move {
        fan_out_native_list_changed(kind).await;
    });
}

// ─── Legacy resources/subscribe (2025-03/06/11 clients) ────────────────────
// We advertise `resources.subscribe` in capabilities (needed so the 2026
// `subscriptions/listen` resourceSubscriptions filter is not stripped), so
// legacy clients per spec may call `resources/subscribe`. Registry of
// (identity token, peer, uri, session fingerprint); fan-out on resource
// content change, pruning dead peers by Arc pointer identity (same pattern as
// NATIVE_PEERS). The fingerprint is a Weak to the peer's per-session PeerInfo
// Arc — it lets unsubscribe match the exact session instead of "most recent
// matching uri", which could delete ANOTHER client's registration (review
// round 8, 2026-10-04). Weak (not a raw address) because rmcp re-runs
// set_peer_info on a repeated initialize in the same session, REPLACING the
// Arc: a raw address would go stale and the session could never unsubscribe
// (review round 9, 2026-10-04). Dead Weak = re-initialized session.
static LEGACY_RESOURCE_SUBS: OnceLock<
    tokio::sync::RwLock<Vec<(std::sync::Arc<()>, Peer<RoleServer>, String, Option<std::sync::Weak<rmcp::model::InitializeRequestParams>>)>>,
> = OnceLock::new();

fn legacy_resource_subs() -> &'static tokio::sync::RwLock<
    Vec<(std::sync::Arc<()>, Peer<RoleServer>, String, Option<std::sync::Weak<rmcp::model::InitializeRequestParams>>)>,
> {
    LEGACY_RESOURCE_SUBS.get_or_init(|| tokio::sync::RwLock::new(Vec::new()))
}

fn peer_session_fingerprint(
    peer: &Peer<RoleServer>,
) -> Option<std::sync::Weak<rmcp::model::InitializeRequestParams>> {
    peer.peer_info().map(|i| std::sync::Arc::downgrade(&i))
}

const MAX_LEGACY_SUBS: usize = 256;
// Known cap tradeoff (same as NATIVE_PEERS): drain(0..excess) evicts the
// OLDEST entries, and dead sessions are only pruned on fan-out send failure —
// a swarm of silent dead sessions can evict live subscribers. Accepted bound;
// documented in the round-8 review record.

pub async fn legacy_resource_subscribe(peer: Peer<RoleServer>, uri: String) {
    let fp = peer_session_fingerprint(&peer);
    let mut subs = legacy_resource_subs().write().await;
    // Dedup on (uri, fingerprint): a repeated subscribe from the same session
    // must not stack duplicate entries (duplicate notifications) (review
    // round 10).
    let fp_now = fp.as_ref();
    subs.retain(|(_, _, u, f)| {
        !(u == &uri
            && match (f, fp_now) {
                (Some(f), Some(fp)) => f.ptr_eq(fp) || f.strong_count() == 0,
                (None, None) => true,
                _ => false,
            })
    });
    // Drop stale entries (dead fingerprint = the session re-initialized and
    // its PeerInfo Arc was replaced): the Peer channel is still alive so
    // fan-out never prunes them naturally — left alone they duplicate
    // deliveries and the 256 cap drain can evict LIVE subscribers (review
    // round 10).
    subs.retain(|(_, _, _, f)| match f {
        Some(f) => f.strong_count() > 0,
        None => true,
    });
    subs.push((std::sync::Arc::new(()), peer, uri, fp));
    if subs.len() > MAX_LEGACY_SUBS {
        let excess = subs.len() - MAX_LEGACY_SUBS;
        subs.drain(0..excess);
    }
}

pub async fn legacy_resource_unsubscribe(peer: &Peer<RoleServer>, uri: &str) {
    // Match the exact session first (PeerInfo Weak identity); then fall back
    // to a stale fingerprint (dead Weak, same uri) — that is the SAME session
    // after a repeated initialize replaced its PeerInfo Arc. Never fall back
    // to "most recent matching uri" with a live foreign fingerprint: that
    // would delete ANOTHER client's registration.
    let fp = peer_session_fingerprint(peer);
    let mut subs = legacy_resource_subs().write().await;
    let pos = subs
        .iter()
        .rposition(|(_, _, u, f)| {
            u == uri
                && match (f, &fp) {
                    (Some(f), Some(fp)) => f.ptr_eq(fp) || f.strong_count() == 0,
                    _ => false,
                }
        })
        // unsubscribed before initialize (no info on either side)
        .or_else(|| subs.iter().rposition(|(_, _, u, f)| u == uri && f.is_none() && fp.is_none()));
    if let Some(pos) = pos {
        subs.remove(pos);
    }
}

/// Fan out `notifications/resources/updated` to legacy subscribers of `uri`.
pub async fn fan_out_legacy_resource_updated(uri: &str) {
    use std::collections::HashSet;
    use std::sync::Arc as StdArc;
    let snapshot = legacy_resource_subs().read().await.clone();
    if snapshot.is_empty() {
        return;
    }
    let mut dead_tokens: Vec<StdArc<()>> = Vec::new();
    for (token, peer, sub_uri, _) in snapshot.iter() {
        if sub_uri != uri {
            continue;
        }
        if let Err(e) = peer.notify_resource_updated(rmcp::model::ResourceUpdatedNotificationParam::new(uri)).await {
            dead_tokens.push(token.clone());
            let _ = e;
        }
    }
    if !dead_tokens.is_empty() {
        let dead_ptrs: HashSet<usize> = dead_tokens
            .iter()
            .map(|t| StdArc::as_ptr(t) as usize)
            .collect();
        let mut subs = legacy_resource_subs().write().await;
        subs.retain(|(token, _, _, _)| !dead_ptrs.contains(&(StdArc::as_ptr(token) as usize)));
    }
}
use crate::smart_routing::meta::GroupToolGate;
use super::http_server::builtin_allowed;

use super::http_server::{
    bearer_excludes_group, check_bearer_auth, get_allowed_servers, mcp_scope_server_filters,
    name_separator, resolve_on_demand_candidate, ServerFilter,
};
use crate::mcp::pool;
use crate::models::server::Tool;

pub struct HubBridge;

impl HubBridge {

    /// MCP Apps（origin mcpResources.ts stripMcpAppsMetadata parity）：非
    /// Apps 能力客户端不得收到 ui 元数据（规范上面向宿主 UI 层）。
    fn strip_mcp_apps_meta(res: &mut rmcp::model::Resource) {
        if let Some(m) = res.meta.as_mut() {
            m.0.remove("ui");
            m.0.remove("ui/resourceUri");
            if m.0.is_empty() {
                res.meta = None;
            }
        }
    }

    /// 2026-07-28-only per-request version (modern requests carry `_meta`
    /// protocolVersion); false on legacy sessions. Aligned with the SDK's own
    /// SEP-2322 gating (service.rs `RequestContext::protocol_version`): the
    /// per-request `_meta.protocolVersion` takes precedence over peer_info so
    /// response shaping (resultType/ttlMs/cacheScope) can't contradict the
    /// SDK's strip decision on the same response.
    fn is_2026_session(context: &RequestContext<RoleServer>) -> bool {
        context
            .protocol_version()
            .is_some_and(|v| v.as_str() == "2026-07-28")
    }

    /// 2024-11-05 legacy sessions: the spec predates annotations/outputSchema,
    /// so the retired dispatch stripped them from tools/list — restore that
    /// contract (e2e TC-06).
    fn is_2024_session(context: &RequestContext<RoleServer>) -> bool {
        context
            .protocol_version()
            .is_some_and(|v| v.as_str() == "2024-11-05")
    }

    pub fn new() -> Self {
        Self
    }

    /// Per-request scope from the mounted path: `/mcp` -> "" (global),
    /// `/mcp/$smart`, `/mcp/{group}` etc. Mirror the dispatch semantics
    /// (scope = the raw path segment after /mcp).
    /// 上游 #1787：直连路由（scope == 单个 streamable-http 服务器名，非组）
    /// 的上游 Skills 代理。门禁（上游 getMcpServerDescriptor proxy 条件 +
    /// upstreamSkills() 前置）任一不过 → None，调用方回退本地目录。
    async fn direct_route_skills_proxy(
        &self,
        scope: &str,
        bearer: Option<&crate::models::bearer_key::BearerKey>,
        context: &RequestContext<RoleServer>,
    ) -> Option<crate::mcp::upstream_skills::UpstreamSkillsProxy> {
        let name = scope.trim_start_matches('/').trim().trim_end_matches('/');
        if name.is_empty() || name.starts_with("$smart") {
            return None;
        }
        // scope 必须是服务器名而非组（上游 !findRouteGroup(group)）。
        if crate::services::group_service::find_by_name_or_id(name)
            .await
            .ok()
            .flatten()
            .is_some()
        {
            return None;
        }
        // 可见性：scope filters 必须恰好解析到该服务器（单服务器直连路由）。
        let filters = self.scope_filters(name, bearer).await;
        if filters.len() != 1 || filters[0].name != name {
            return None;
        }
        // 下游客户端广告 skills 扩展（上游 clientAdvertisesSkills）。
        let advertises = context
            .peer
            .peer_info()
            .and_then(|info| {
                info.capabilities
                    .extensions
                    .as_ref()
                    .map(|ext| ext.contains_key(crate::mcp::upstream_skills::SKILLS_EXTENSION_ID))
            })
            .unwrap_or(false);
        if !advertises {
            return None;
        }
        crate::mcp::upstream_skills::UpstreamSkillsProxy::for_direct_route(name).await
    }

    fn scope_from_ctx(context: &RequestContext<RoleServer>) -> String {        context
            .extensions
            .get::<http::request::Parts>()
            .map(|p| p.uri.path().to_string())
            .and_then(|path| path.strip_prefix("/mcp").map(|s| s.to_string()))
            .map(|rest| rest.trim_start_matches('/').to_string())
            // axum exposes the raw percent-encoded path; server/group names
            // with non-ASCII chars (e.g. 本机公网ip查询) arrive as %XX sequences
            // and would never match the pool — decode before scope matching.
            .map(|rest| percent_encoding::percent_decode_str(&rest).decode_utf8_lossy().into_owned())
            // Single normalization point: trailing slashes must be trimmed
            // here or `$smart/{group}/` reaches pinned_tools_for_scope with a
            // trailing-slash group name (list_all lookup fails → group-level
            // pins silently vanish, while server-level pins via
            // mcp_scope_server_filters — which trims — still work).
            .map(|rest| rest.trim_end_matches('/').to_string())
            .unwrap_or_default()
    }

    fn err(message: String) -> ErrorData {
        // R28: transport error Display can embed credential-bearing URLs
        // (https://user:token@host) — scrub before the text reaches external
        // MCP clients (parity with the log-path scrubbing from R21/R25).
        ErrorData::new(ErrorCode::INTERNAL_ERROR, crate::rag::git::scrub_credentials(&message), None)
    }

    fn invalid_params(message: String) -> ErrorData {
        ErrorData::new(ErrorCode::INVALID_PARAMS, message, None)
    }

    /// Resolve bearer key (and 401 response as error) from the request Parts.
    async fn bearer_from_ctx(
        context: &RequestContext<RoleServer>,
    ) -> Result<Option<crate::models::bearer_key::BearerKey>, ErrorData> {
        let Some(parts) = context.extensions.get::<http::request::Parts>() else {
            return Ok(None);
        };
        match check_bearer_auth(&parts.headers).await {
            Ok(key) => Ok(key),
            Err(_resp) => Err(ErrorData::new(
                ErrorCode::INTERNAL_ERROR,
                "unauthorized".to_string(),
                None,
            )),
        }
    }

    /// Servers visible in this scope after bearer-key access control.
    async fn scope_filters(
        &self,
        scope: &str,
        bearer: Option<&crate::models::bearer_key::BearerKey>,
    ) -> Vec<ServerFilter> {
        // #1413: an 'exclude' key that names this group (by name or id) in
        // excludedGroups denies the whole group route — empty catalog here,
        // and resolve_target finds nothing on the call side. The "all members
        // excluded" variant needs no extra check: the allowed-set difference
        // from get_allowed_servers already intersects every member away.
        if let Some(key) = bearer {
            if key.access_type == "exclude" {
                let g = scope.trim_start_matches('/').trim().trim_end_matches('/');
                let g = g.strip_prefix("$smart/").unwrap_or(g);
                if !g.is_empty() && g != "$smart" {
                    if let Ok(groups) = crate::services::group_service::list_all().await {
                        if let Some(grp) = groups.iter().find(|gr| gr.name == g || gr.id == g) {
                            if bearer_excludes_group(bearer, &grp.name, &grp.id).await {
                                return Vec::new();
                            }
                        }
                    }
                }
            }
        }
        let mut filters = mcp_scope_server_filters(scope).await;
        // A group listing the same server twice must not duplicate tools/pins.
        let mut seen = std::collections::HashSet::new();
        filters.retain(|s| seen.insert(s.name.clone()));
        if let Some(allowed) = get_allowed_servers(bearer).await {
            filters.retain(|s| allowed.contains(&s.name));
        }
        filters
    }

    /// #1399: servers whose potential tool access the policy denies are
    /// excluded from every listing face (origin withToolPolicy candidate
    /// filtering — `authorize(name, undefined, potential=true)`).
    async fn policy_visible_filters(
        &self,
        scope: &str,
        bearer: Option<&crate::models::bearer_key::BearerKey>,
        policy: &crate::services::tool_policy::ToolPolicy,
    ) -> Vec<ServerFilter> {
        let filters = self.scope_filters(scope, bearer).await;
        if !policy.is_active() {
            return filters;
        }
        filters
            .into_iter()
            .filter(|sf| policy.authorize_potential(&sf.name, None, true).decision == "allow")
            .collect()
    }

    /// Per-member pinned tool names for a `$smart/{group}` scope (origin
    /// `getPinnedSmartRoutingTools` selection rules at the name level): each
    /// member's `pinnedTools`, narrowed to its tools selection ("all" / absent
    /// selection = everything allowed).
    /// Pinned `(server, [tool])` pairs visible in this $smart scope — the
    /// single source for both the listing parity gate and the resolve
    /// fallback. Group scope: member pins ∪ server-level pins per visible
    /// member; root scope: server-level pins across bearer-visible servers.
    async fn smart_pinned_servers(
        &self,
        scope: &str,
        bearer: Option<&crate::models::bearer_key::BearerKey>,
    ) -> Vec<(String, Vec<String>)> {
        let scope_clean = scope.trim_start_matches('/').trim();
        let mut out: Vec<(String, Vec<String>)> = Vec::new();
        let member_pins: std::collections::HashMap<String, Vec<String>> =
            if scope_clean.starts_with("$smart/") {
                Self::pinned_tools_for_scope(scope_clean)
                    .await
                    .into_iter()
                    .collect()
            } else {
                std::collections::HashMap::new()
            };
        for sf in self.scope_filters(scope, bearer).await {
            let mut pins = member_pins.get(&sf.name).cloned().unwrap_or_default();
            match crate::services::server_tool_config_service::list_pinned_tools(&sf.name).await {
                Ok(extra) => {
                    for p in extra {
                        if !pins.contains(&p) {
                            pins.push(p);
                        }
                    }
                }
                Err(e) => log::warn!("[smart] list_pinned_tools({}) failed: {}", sf.name, e),
            }
            if !pins.is_empty() {
                out.push((sf.name.clone(), pins));
            }
        }
        out
    }

    /// Resolve a pinned direct-call name on a $smart scope under the same
    /// parity rules as the listing: prefixed form when multiple servers are
    /// visible, bare name only in single-server scopes, meta-named pins never
    /// callable. Unlike `resolve_target`, this does NOT consult the pool's
    /// tool cache — a pin on a sleeping (never-woken) on-demand server still
    /// resolves, and the subsequent `pool::call_tool` path cold-starts it.
    pub(crate) async fn resolve_pinned_target(
        &self,
        pinned: Vec<(String, Vec<String>)>,
        scope: &str,
        bearer: Option<&crate::models::bearer_key::BearerKey>,
        tool_name: &str,
    ) -> Option<(String, String)> {
        // `pinned` is precomputed ONCE per request by the caller (the
        // registry read costs a DB query per visible server — recomputing
        // it per face was 3-4x the intended hot-path cost; re-applied round
        // 12 after a concurrent-edit clobber).
        let server_filters = self.scope_filters(scope, bearer).await;
        let name_sep = name_separator().await;
        let use_prefix = server_filters.len() > 1;
        let try_pin = |exact_only: bool| -> Option<(String, String)> {
            for (server, pins) in &pinned {
                for p in pins {
                    // A pin named like a meta tool (or a Code Mode entry
                    // point) is never listed — its prefixed form must not be
                    // callable either (parity).
                    if crate::smart_routing::meta::is_reserved_smart_name(p) {
                        continue;
                    }
                    // The search surface (display_tool_name) ALWAYS emits the
                    // prefixed "{server}{sep}{tool}" name, even in single-server
                    // scopes where tools/list exposes the bare name — accept both
                    // spellings whenever the prefix names a visible server,
                    // otherwise smart_route_call would refuse the toolName the
                    // search result itself handed out (single-server deployments).
                    let display = server_filters
                        .iter()
                        .find(|f| f.name == *server)
                        .map(|f| f.display_name().to_string())
                        .unwrap_or_else(|| server.clone());
                    let prefixed = format!("{}{}{}", display, name_sep, p);
                    let hit = if use_prefix {
                        prefixed == tool_name
                    } else if exact_only {
                        *p == tool_name
                    } else {
                        prefixed == tool_name
                    };
                    if !hit {
                        continue;
                    }
                    // Group selection whitelist parity: the listing narrows every
                    // pin (server-level ones included) to the member's `tools`
                    // selection; the call side must refuse the same set.
                    if let Some(sf) = server_filters.iter().find(|f| f.name == *server) {
                        if let Some(ref allowed) = sf.tools {
                            if !allowed.contains(p) {
                                continue;
                            }
                        }
                    }
                    return Some((server.clone(), p.clone()));
                }
            }
            None
        };
        // Deterministic resolution: an exact bare-name match always wins over
        // a prefixed match — pins `a` and `s-a` (separator `-`, server `s`)
        // must not resolve ambiguously by pin-vector order. (Multi-server
        // scopes only ever accept the prefixed form inside try_pin — the
        // round-6 bare-name contract — so the two passes are unambiguous.)
        try_pin(true).or_else(|| try_pin(false))
    }

    /// Pin gate ACTIVE only when at least one pin exists in the scope: an
    /// empty registry must mean "no restriction" on ALL four faces
    /// (list/search/describe/call) — round 9 fixed list/search/describe but
    /// left the call lanes refusing everything, recreating the same
    /// dead-end on the call face (round 10 review).
    async fn pinned_tools_for_scope(scope: &str) -> Vec<(String, Vec<String>)> {
        let clean = scope.trim_start_matches('/').trim();
        let Some(group_name) = clean.strip_prefix("$smart/") else {
            return Vec::new();
        };
        let Ok(groups) = crate::services::group_service::list_all().await else {
            return Vec::new();
        };
        let Some(g) = groups
            .iter()
            .find(|g| g.name == group_name || g.id == group_name)
        else {
            return Vec::new();
        };
        Self::group_member_pins(&g.servers)
    }

    /// Pure core of `pinned_tools_for_scope`: collect (server, pinned tools)
    /// from group member objects. Extracted so the gate semantics
    /// ("gate active iff smart_pinned_servers returns non-empty for the
    /// scope") are unit-testable without a live pool.
    fn group_member_pins(members: &[Value]) -> Vec<(String, Vec<String>)> {
        let mut out = Vec::new();
        for member in members {
            let Some(name) = member.get("name").and_then(|v| v.as_str()) else {
                continue;
            };
            let selection: Option<Vec<String>> = member.get("tools").and_then(|v| v.as_array()).map(
                |a| {
                    a.iter()
                        .filter_map(|x| x.as_str().map(|s| s.to_string()))
                        .collect()
                },
            );
            let pinned: Vec<String> = member
                .get("pinnedTools")
                .and_then(|v| v.as_array())
                .map(|a| {
                    a.iter()
                        .filter_map(|x| x.as_str().map(|s| s.to_string()))
                        .filter(|t| match &selection {
                            Some(sel) => sel.contains(t),
                            None => true,
                        })
                        .collect()
                })
                .unwrap_or_default();
            if !pinned.is_empty() {
                out.push((name.to_string(), pinned));
            }
        }
        out
    }
    /// Aggregate visible tools for this scope. Mirrors the dispatch
    /// `tools/list` semantics: bearer filter, group allow-list, disabled skip,
    /// server-prefix when multiple servers are in scope, RAG builtin, smart
    /// meta tools on $smart scopes.
    async fn aggregate_tools(
        &self,
        scope: &str,
        bearer: Option<&crate::models::bearer_key::BearerKey>,
        strip_2024: bool,
        policy: &crate::services::tool_policy::ToolPolicy,
    ) -> Result<Vec<rmcp::model::Tool>, ErrorData> {
        // $smart scopes expose the meta tools plus — on group scopes only —
        // each member's pinned tools (origin parity). The root $smart scope
        // stays meta-only.
        if crate::smart_routing::meta::is_smart_scope(scope) {
            if let Some(msg) = crate::smart_routing::meta::not_ready_message().await {
                return Err(Self::err(msg));
            }
            let settings = crate::smart_routing::models::get_settings().await;
            let bearer_list = get_allowed_servers(bearer)
                .await
                .map(|set| set.into_iter().collect::<Vec<_>>());
            let (scope_description, servers_list, scope_allowed) =
                crate::smart_routing::meta::compute_scope_with(scope, bearer_list).await;
            let full_n = if settings.progressive_disclosure {
                None
            } else {
                settings.full_schema_top_n
            };
            let available_tags =
                crate::smart_routing::meta::scope_available_tags(scope_allowed.as_deref()).await;
            let meta = crate::smart_routing::meta::build_meta_tools(
                &scope_description,
                &servers_list,
                settings.progressive_disclosure,
                full_n,
                &available_tags,
            );
            let mut tools = to_rmcp_tools(&meta)?;
            // Code Mode (origin #1572): opt-in smart_code_execute(_read) on $smart
            // routes only.
            if let Some(cm) = &settings.code_mode {
                let cm = cm.clone().normalized();
                let cm_tools = crate::smart_routing::code_mode::build_listing_tools(&cm);
                if !cm_tools.is_empty() {
                    tools.extend(to_rmcp_tools(&cm_tools)?);
                }
            }
            let scope_clean = scope.trim_start_matches('/').trim();
            if scope_clean.starts_with("$smart/") {
                let server_filters = self.policy_visible_filters(scope, bearer, policy).await;
                let name_sep = name_separator().await;
                let use_prefix = server_filters.len() > 1;
                let member_pins: std::collections::HashMap<String, Vec<String>> =
                    Self::pinned_tools_for_scope(scope)
                        .await
                        .into_iter()
                        .collect();
                // Iterate ALL visible members (not just ones with group pins):
                // server-level pins must surface even when the group member
                // entry carries none.
                for sf in &server_filters {
                    let mut pinned_names = member_pins
                        .get(&sf.name)
                        .cloned()
                        .unwrap_or_default();
                    match crate::services::server_tool_config_service::list_pinned_tools(&sf.name)
                        .await
                    {
                        Ok(pins) => {
                            for p in pins {
                                if !pinned_names.contains(&p) {
                                    pinned_names.push(p);
                                }
                            }
                        }
                        Err(e) => log::warn!("[smart] list_pinned_tools({}) failed: {}", sf.name, e),
                    }
                    if pinned_names.is_empty() {
                        continue;
                    }
                    let Ok(ts) = pool::list_tools_for(&sf.name).await else {
                        continue;
                    };
                    let filtered = crate::services::server_tool_config_service::apply_tool_filters(
                        &sf.name, ts,
                    )
                    .await
                    .unwrap_or_else(|e| {
                        log::warn!("[{}] apply_tool_filters failed: {}", sf.name, e);
                        Vec::new()
                    });
                    for t in &filtered {
                        if !t.enabled || !pinned_names.contains(&t.name) {
                            continue;
                        }
                        if let Some(ref allowed) = sf.tools {
                            if !allowed.contains(&t.name) {
                                continue;
                            }
                        }
                        // #1399: a policy-denied tool must not surface as a
                        // pin either (list/call parity).
                        if policy.is_active()
                            && policy.authorize(&sf.name, Some(&t.name)).decision != "allow"
                        {
                            continue;
                        }
                        // A pin named like a meta tool (or a Code Mode entry
                        // point) would be intercepted by it on call — never
                        // list it (origin parity).
                        if crate::smart_routing::meta::is_reserved_smart_name(&t.name) {
                            continue;
                        }
                        let exposed_name = if use_prefix {
                            format!("{}{}{}", sf.display_name(), name_sep, t.name)
                        } else {
                            t.name.clone()
                        };
                        let mut entry = json!({
                            "name": exposed_name,
                            "description": t.description.as_deref().unwrap_or(""),
                            "inputSchema": t.input_schema,
                        });
                        // title/_meta 透传：与主分支同口径（pinned 分支此前
                        // 丢失 title 与 MCP Apps ui hints）。
                        if let Some(ti) = &t.title {
                            entry["title"] = json!(ti);
                        }
                        if let Some(m) = &t.meta {
                            entry["meta"] = m.clone();
                        }
                        if !strip_2024 {
                            if let Some(a) = &t.annotations {
                                entry["annotations"] = a.clone();
                            }
                            if let Some(s) = &t.output_schema {
                                entry["outputSchema"] = s.clone();
                            }
                        }
                        tools.push(
                            to_rmcp_tools(std::slice::from_ref(&entry))
                                .map(|mut v| v.pop().unwrap())?,
                        );
                    }
                }
            } else if scope_clean == "$smart" {
                // Root smart scope with server-level pins: the desktop-only
                // "server smart" surface — meta tools plus every visible
                // server's own pinned tools (origin only pins at group level).
                let server_filters = self.policy_visible_filters(scope, bearer, policy).await;
                let name_sep = name_separator().await;
                let use_prefix = server_filters.len() > 1;
                for sf in &server_filters {
                    let Ok(pins) =
                        crate::services::server_tool_config_service::list_pinned_tools(&sf.name)
                            .await
                    else {
                        continue;
                    };
                    if pins.is_empty() {
                        continue;
                    }
                    let Ok(ts) = pool::list_tools_for(&sf.name).await else {
                        continue;
                    };
                    let filtered = crate::services::server_tool_config_service::apply_tool_filters(
                        &sf.name, ts,
                    )
                    .await
                    .unwrap_or_else(|e| {
                        log::warn!("[{}] apply_tool_filters failed: {}", sf.name, e);
                        Vec::new()
                    });
                    for t in &filtered {
                        if !t.enabled || !pins.contains(&t.name) {
                            continue;
                        }
                        if let Some(ref allowed) = sf.tools {
                            if !allowed.contains(&t.name) {
                                continue;
                            }
                        }
                        // #1399: a policy-denied tool must not surface as a
                        // pin either (list/call parity).
                        if policy.is_active()
                            && policy.authorize(&sf.name, Some(&t.name)).decision != "allow"
                        {
                            continue;
                        }
                        if crate::smart_routing::meta::is_reserved_smart_name(&t.name) {
                            continue;
                        }
                        let exposed_name = if use_prefix {
                            format!("{}{}{}", sf.display_name(), name_sep, t.name)
                        } else {
                            t.name.clone()
                        };
                        let mut entry = json!({
                            "name": exposed_name,
                            "description": t.description.as_deref().unwrap_or(""),
                            "inputSchema": t.input_schema,
                        });
                        // title/_meta 透传：与主分支同口径（pinned 分支此前
                        // 丢失 title 与 MCP Apps ui hints）。
                        if let Some(ti) = &t.title {
                            entry["title"] = json!(ti);
                        }
                        if let Some(m) = &t.meta {
                            entry["meta"] = m.clone();
                        }
                        if !strip_2024 {
                            if let Some(a) = &t.annotations {
                                entry["annotations"] = a.clone();
                            }
                            if let Some(s) = &t.output_schema {
                                entry["outputSchema"] = s.clone();
                            }
                        }
                        tools.push(
                            to_rmcp_tools(std::slice::from_ref(&entry))
                                .map(|mut v| v.pop().unwrap())?,
                        );
                    }
                }
            }
            return Ok(tools);
        }

        let server_filters = self.policy_visible_filters(scope, bearer, policy).await;
        let name_sep = name_separator().await;
        let use_prefix = server_filters.len() > 1;
        let mut tools: Vec<Value> = Vec::new();
        for sf in &server_filters {
            let is_builtin = sf.name == crate::rag::service::BUILTIN_SERVER_NAME;
            let ts: Vec<Tool> = if is_builtin {
                if !crate::rag::service::builtin_server_active() {
                    continue;
                }
                crate::rag::service::builtin_tools()
            } else {
                match pool::list_tools_for(&sf.name).await {
                    Ok(ts) => ts,
                    Err(_) => continue,
                }
            };
            // Filters apply to the builtin server too: the servers panel can
            // disable rag_* tools and the HTTP /mcp path must honour it
            // (parity with the Tauri command path and execute_tool_call).
            let filtered =
                crate::services::server_tool_config_service::apply_tool_filters(&sf.name, ts)
                    .await
                    .unwrap_or_else(|e| {
                        // Fail-open only for tool LISTING (visibility); log it
                        // so a broken filter store is visible in the logs.
                        log::warn!("[{}] apply_tool_filters failed: {}", sf.name, e);
                        Vec::new()
                    });
            for t in &filtered {
                if !t.enabled {
                    continue;
                }
                if let Some(ref allowed_tools) = sf.tools {
                    if !allowed_tools.contains(&t.name) {
                        continue;
                    }
                }
                // #1399: unified tool access policy — per-tool filter
                // (origin filterToolsByGroup → policy.filterTools).
                if policy.is_active()
                    && policy.authorize(&sf.name, Some(&t.name)).decision != "allow"
                {
                    continue;
                }
                let exposed_name = if sf.preserve_tool_names {
                    // Origin #1391: preserve members expose the raw upstream
                    // tool name, even in multi-server groups.
                    t.name.clone()
                } else if use_prefix {
                    format!("{}{}{}", sf.display_name(), name_sep, t.name)
                } else {
                    t.name.clone()
                };
                let mut entry = json!({
                    "name": exposed_name,
                    "description": t.description.as_deref().unwrap_or(""),
                    "inputSchema": t.input_schema,
                });
                if !strip_2024 {
                    if let Some(a) = &t.annotations {
                        entry["annotations"] = a.clone();
                    }
                    if let Some(s) = &t.output_schema {
                        entry["outputSchema"] = s.clone();
                    }
                    // MCP Apps (origin #1600): pass tool `_meta` through so
                    // app-only tools carry their ui hints to end clients.
                    if let Some(m) = &t.meta {
                        entry["meta"] = m.clone();
                    }
                }
                tools.push(entry);
            }
        }
        // 上游 #1587：分组技能投递（tools/both）——组路由追加三个只读技能
        // 工具（skill_list / skill_get / skill_get_file）。
        if crate::services::skill_mcp_tools::should_expose_skill_tools(
            scope,
            crate::services::skill_mcp_tools::SkillSurface::Http,
            bearer
                .filter(|k| k.kind == "user")
                .map(|k| k.owner.as_str()),
            bearer, // #1688②：bearer 已是 Option<&BearerKey>，禁 .as_ref()
        )
        .await
        {
            for def in crate::services::skill_mcp_tools::skill_tool_definitions() {
                tools.push(def);
            }
        }
        // Origin #1391: validate the full catalog before answering tools/list
        // (uniqueness + no meta-tool collision) whenever any member preserves
        // original names OR carries an alias — alias 前缀同样可能产生重名
        //（两个成员同 alias，或 alias 撞上另一成员真名），resolve_target 的
        // 最长前缀匹配会按池序静默错路由。Failure surfaces as -32603.
        if server_filters
            .iter()
            .any(|sf| sf.preserve_tool_names || sf.alias.as_deref().map_or(false, |a| !a.trim().is_empty()))
        {
            let names: Vec<&str> = tools
                .iter()
                .filter_map(|e| e.get("name").and_then(|v| v.as_str()))
                .collect();
            if let Err(msg) = assert_valid_group_tool_names(&names) {
                return Err(ErrorData::new(ErrorCode::INTERNAL_ERROR, msg, None));
            }
        }
        to_rmcp_tools(&tools)
    }

    /// Resolve `(server_name, original_tool_name)` from an exposed tool name,
    /// mirroring the dispatch `tools/call` resolution (prefix strip, group
    /// allow-list, fallback by bare name).
    async fn resolve_target(
        &self,
        scope: &str,
        bearer: Option<&crate::models::bearer_key::BearerKey>,
        tool_name: &str,
    ) -> Option<(String, String)> {
        let server_filters = self.scope_filters(scope, bearer).await;
        let name_sep = name_separator().await;
        let use_prefix = server_filters.len() > 1;

        async fn tools_for(sf: &ServerFilter) -> Option<Vec<Tool>> {
            if sf.name == crate::rag::service::BUILTIN_SERVER_NAME {
                Some(crate::rag::service::builtin_tools())
            } else {
                pool::list_tools_for(&sf.name).await.ok()
            }
        }

        // Origin #1391: members with `preserveToolNames` are called by their
        // raw upstream tool name. Resolve those first — a bare name matching
        // more than one preserve member (or a Smart Routing meta tool name)
        // is ambiguous and refused, mirroring the tools/list validation even
        // when the client skips tools/list.
        if server_filters.iter().any(|sf| sf.preserve_tool_names) {
            if crate::smart_routing::meta::is_reserved_smart_name(tool_name) {
                return None;
            }
            let mut hits: Vec<(String, String)> = Vec::new();
            for sf in server_filters.iter().filter(|sf| sf.preserve_tool_names) {
                if let Some(ref allowed_tools) = sf.tools {
                    if !allowed_tools.contains(&tool_name.to_string()) {
                        continue;
                    }
                }
                if let Some(ts) = tools_for(sf).await {
                    // Same visibility口径 as aggregate_tools: disabled tools
                    // and hidden/filtered params must not count toward the
                    // ambiguity decision, otherwise a disabled duplicate on
                    // member A makes the advertised (enabled) tool on member
                    // B uncallable.
                    let visible = crate::services::server_tool_config_service::apply_tool_filters(
                        &sf.name, ts,
                    )
                    .await
                    .unwrap_or_else(|e| {
                        log::warn!("[{}] apply_tool_filters failed: {}", sf.name, e);
                        Vec::new()
                    });
                    if visible.iter().any(|t| t.enabled && t.name == tool_name) {
                        hits.push((sf.name.clone(), tool_name.to_string()));
                    }
                }
            }
            if hits.len() > 1 {
                return None;
            }
            if let Some(hit) = hits.pop() {
                return Some(hit);
            }
            // No preserve-member match: fall through to the legacy
            // prefix-strip / bare-name resolution below.
        }

        if use_prefix {
            // Longest prefix first: `web` must not shadow `web-search` when
            // separator-stripping `web-search-x` (server order is pool order,
            // not length order — first-match otherwise hijacks the target).
            let mut ordered: Vec<&ServerFilter> = server_filters.iter().collect();
            ordered.sort_by(|a, b| {
                let la = a.display_name().len() + name_sep.len();
                let lb = b.display_name().len() + name_sep.len();
                lb.cmp(&la)
            });
            for sf in ordered {
                let prefix = format!("{}{}", sf.display_name(), name_sep);
                if let Some(orig_name) = tool_name.strip_prefix(&prefix) {
                    if let Some(ref allowed_tools) = sf.tools {
                        if !allowed_tools.contains(&orig_name.to_string()) {
                            continue;
                        }
                    }
                    if let Some(ts) = tools_for(sf).await {
                        if ts.iter().any(|t| t.name == orig_name) {
                            return Some((sf.name.clone(), orig_name.to_string()));
                        }
                    }
                }
            }
        }
        for sf in &server_filters {
            if let Some(ref allowed_tools) = sf.tools {
                if !allowed_tools.contains(&tool_name.to_string()) {
                    continue;
                }
            }
            if let Some(ts) = tools_for(sf).await {
                if ts.iter().any(|t| t.name == tool_name) {
                    return Some((sf.name.clone(), tool_name.to_string()));
                }
            }
        }
        // origin #1569: a never-woken on-demand server keeps an empty pool
        // tool cache, so the cache-only resolution above cannot see its
        // tools. When the wake candidate is unambiguous, resolve to it — the
        // pool::call_tool path below cold-starts the process.
        if let Some(hit) = resolve_on_demand_candidate(&server_filters, tool_name, &name_sep).await
        {
            return Some(hit);
        }
        None
    }
}

/// Origin #1391 parity: when any group member sets `preserveToolNames`, the
/// full exposed catalog must be unambiguous — no duplicate names and no
/// collision with the Smart Routing meta tools (a raw tool named like a meta
/// tool would be shadowed on the `$smart/{group}` endpoint).
pub(crate) fn assert_valid_group_tool_names(names: &[&str]) -> Result<(), String> {
    let mut seen = std::collections::HashSet::new();
    for name in names {
        if crate::smart_routing::meta::is_reserved_smart_name(name) {
            return Err(
                "Original tool names must not collide with Smart Routing meta-tools".to_string(),
            );
        }
        if !seen.insert(*name) {
            return Err(format!(
                "Ambiguous group tool name '{name}'; use a server prefix to disambiguate"
            ));
        }
    }
    Ok(())
}

/// Convert our JSON tool entries (dispatch wire shape) into rmcp `Tool`s.
fn to_rmcp_tools(entries: &[Value]) -> Result<Vec<rmcp::model::Tool>, ErrorData> {
    let mut out = Vec::with_capacity(entries.len());
    for e in entries {
        let name = e
            .get("name")
            .and_then(|v| v.as_str())
            .ok_or_else(|| ErrorData::new(ErrorCode::INTERNAL_ERROR, "tool entry missing name".to_string(), None))?;
        let input_schema: std::sync::Arc<serde_json::Map<String, Value>> = match e.get("inputSchema") {
            Some(Value::Object(m)) => std::sync::Arc::new(m.clone()),
            _ => std::sync::Arc::new(serde_json::Map::new()),
        };
        let output_schema = match e.get("outputSchema") {
            Some(Value::Object(m)) => Some(std::sync::Arc::new(m.clone())),
            _ => None,
        };
        let annotations = e.get("annotations").and_then(|a| {
            serde_json::from_value::<ToolAnnotations>(a.clone()).ok()
        });
        let tool = rmcp::model::Tool::new_with_raw(
            name.to_string(),
            e.get("description")
                .and_then(|v| v.as_str())
                .map(|s| Cow::Owned(s.to_string())),
            input_schema,
        );
        let tool = match output_schema {
            Some(o) => tool.with_raw_output_schema(o),
            None => tool,
        };
        let tool = match annotations {
            Some(a) => tool.with_annotations(a),
            None => tool,
        };
        // MCP Apps (origin #1600): tool `_meta` passthrough (ui hints etc.).
        let tool = match e.get("meta").and_then(|m| m.as_object()) {
            Some(m) => tool.with_meta(rmcp::model::MetaObject(m.clone())),
            None => tool,
        };
        // 规范 2025-06-18 §Tools：title 透传（上游 origin 直接保留上游
        // Tool.title；此前 hub 静默丢弃，客户端只能回退显示 name）。
        let mut tool = tool;
        if let Some(t) = e.get("title").and_then(|v| v.as_str()) {
            tool.title = Some(t.to_string());
        }
        out.push(tool);
    }
    Ok(out)
}

/// Convert a `ToolCallResult` into an rmcp response (MRTR aware: an upstream
/// `input_required` `_meta` becomes `CallToolResponse::InputRequired`).
fn to_call_response(
    result: crate::models::server::ToolCallResult,
    strip_2024: bool,
    sep_2322: bool,
) -> CallToolResponse {
    // MRTR: upstream asked for client-side input before completing.
    if !result.is_error {
        if let Some(meta) = &result.raw_meta {
            let rt = meta
                .get("io.modelcontextprotocol/resultType")
                .or_else(|| meta.get("resultType"))
                .and_then(|v| v.as_str());
            if rt == Some("input_required") {
                // Distinguish "key absent" from "key present but unparsable":
                // a malformed payload collapsed to None by .ok() must NOT fall
                // through to a request-less InputRequired (client cannot
                // construct inputResponses — the interaction dead-ends).
                let raw_input_requests = meta
                    .get("io.modelcontextprotocol/inputRequests")
                    .or_else(|| meta.get("inputRequests"));
                let input_requests: Option<BTreeMap<String, rmcp::model::InputRequest>> = raw_input_requests
                    .and_then(|v| serde_json::from_value(v.clone()).ok());
                let request_state = meta
                    .get("io.modelcontextprotocol/requestState")
                    .or_else(|| meta.get("requestState"))
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string());
                // SDK invariant (model/mrtr.rs deserializer): at least one of
                // inputRequests/requestState MUST be present — a bare
                // `{"resultType":"input_required"}` cannot be deserialized by
                // strict downstream clients. The hand-written SSE transport can
                // fold such raw upstream JSON; fall back to an errored Complete
                // instead of an unanswerable InputRequired.
                if raw_input_requests.is_some() && input_requests.is_none() {
                    // Present but unparsable — same unanswerable-outcome guard
                    // as the both-absent case.
                    let mut out = CallToolResult::default();
                    out.is_error = Some(true);
                    out.content = vec![ContentBlock::text(
                        "upstream declared input_required with an unparseable inputRequests payload",
                    )];
                    return CallToolResponse::Complete(out);
                }
                if input_requests.is_none() && request_state.is_none() {
                    let mut out = CallToolResult::default();
                    out.is_error = Some(true);
                    out.content = vec![ContentBlock::text("upstream declared input_required without inputRequests/requestState")];
                    return CallToolResponse::Complete(out);
                }
                // SEP-2322 gating (SDK handler/server.rs:245): the SDK folds an
                // InputRequiredResult returned to a pre-2026 peer into an
                // opaque INVALID_REQUEST, losing the upstream semantics AND the
                // tool content. Preserve visibility with an errored Complete.
                // #1669：隔离连接 + relay 场景已在 input_fulfillment 内消解，
                // 此处兜底无中继/共享池。
                if !sep_2322 {
                    let mut out = CallToolResult::default();
                    out.is_error = Some(true);
                    out.content = vec![ContentBlock::text(
                        "upstream requested client input (input_required) — the negotiated protocol version does not support task input; re-negotiate 2026-07-28 or call without requiring input",
                    )];
                    out.meta = result.raw_meta.as_ref().and_then(|m| serde_json::from_value(m.clone()).ok());
                    return CallToolResponse::Complete(out);
                }
                let mut ir = InputRequiredResult::new(input_requests, request_state);
                // Preserve unconsumed raw_meta keys (OTel trace, progress
                // receipts, SEP extensions) instead of dropping them.
                if let Some(obj) = result.raw_meta.as_ref().and_then(|m| m.as_object()) {
                    let leftover: serde_json::Map<String, Value> = obj
                        .iter()
                        .filter(|(k, _)| {
                            !k.ends_with("/resultType")
                                && k.as_str() != "resultType"
                                && !k.ends_with("/inputRequests")
                                && k.as_str() != "inputRequests"
                                && !k.ends_with("/requestState")
                                && k.as_str() != "requestState"
                        })
                        .map(|(k, v)| (k.clone(), v.clone()))
                        .collect();
                    if !leftover.is_empty() {
                        ir.meta = Some(rmcp::model::MetaObject(rmcp::model::JsonObject::from_iter(leftover)));
                    }
                }
                return CallToolResponse::InputRequired(ir);
            }
        }
    }
    let mut out = CallToolResult::default();
    out.content = result
        .content
        .iter()
        .filter_map(|c| match serde_json::from_value::<ContentBlock>(c.clone()) {
            Ok(b) => Some(b),
            Err(e) => {
                // Never silently drop content: an unrecognized block shape
                // (e.g. a new content type folded through the hand-written
                // SSE transport) degrades to a text block so the payload
                // survives to the client.
                log::warn!("[rmcp] unmappable content block degraded to text: {e}");
                Some(ContentBlock::text(c.to_string()))
            }
        })
        .collect();
    // structuredContent postdates the 2024-11-05 spec (e2e TC-07): strip for
    // legacy sessions, exactly as the retired dispatch did.
    out.structured_content = if strip_2024 {
        None
    } else {
        result.structured_content
    };
    out.is_error = Some(result.is_error);
    out.meta = result.raw_meta.and_then(|m| serde_json::from_value(m).ok());
    CallToolResponse::Complete(out)
}

impl HubBridge {
    /// Origin #1370: build the per-call elicitation relay for isolated
    /// (perSessionClient) tool calls. The relay forwards upstream
    /// `elicitation/create` requests to the downstream client via its
    /// `Peer<RoleServer>` handle, gated on the modes the downstream client
    /// declared at initialize (rmcp's `supported_elicitation_modes` treats a
    /// legacy empty `elicitation: {}` capability as form-only). Clients that
    /// did not declare elicitation get no relay — upstream elicitation then
    /// fails with "Elicitation requires an active tool call", mirroring
    /// origin's shared-path behaviour. Modern 2026 downstream sessions are
    /// naturally excluded: rmcp's SEP-2260 enforcement rejects
    /// server-initiated requests outside the originating handler scope, and
    /// origin likewise does not support modern multi-round-trip elicitation.
    ///
    /// Origin #1959 (stateless form elicitation) is NOT mirrored here, and
    /// deliberately so: rmcp 3.15's stateless request path rejects client
    /// Response POSTs outright ("A stateless request has no pending
    /// server-to-client request to answer", tower.rs), so a downstream answer
    /// to a forwarded elicitation can never complete the round trip — forcing
    /// a Form relay would advertise a capability the client cannot fulfil and
    /// stall the tool call until the 600s forward timeout. Blocked on the SDK
    /// gaining stateless server-request correlation (crate-internal face,
    /// precedent #1902/#1895); until then stateless elicitation fails fast
    /// with "Elicitation requires an active tool call".
    fn downstream_elicitation_relay(
        context: &RequestContext<RoleServer>,
    ) -> Option<crate::mcp::elicitation::ElicitationRelay> {
        let modes = context.peer.supported_elicitation_modes();
        if modes.is_empty() {
            return None;
        }
        let peer = context.peer.clone();
        let notify_peer = context.peer.clone();
        Some(crate::mcp::elicitation::ElicitationRelay::new(
            modes,
            std::sync::Arc::new(move |params| {
                let peer = peer.clone();
                Box::pin(async move {
                    // Bound the downstream leg: a hung downstream client must
                    // not park the upstream handler task forever (origin
                    // bounds it via the downstream request signal + lifetime
                    // abort; rmcp gives no per-request cancel here, so a
                    // timeout is the equivalent guard). Matches the upstream
                    // call budget.
                    tokio::time::timeout(
                        std::time::Duration::from_secs(600),
                        peer.create_elicitation(params),
                    )
                    .await
                    .map_err(|_| {
                        rmcp::ErrorData::new(
                            rmcp::model::ErrorCode::INTERNAL_ERROR,
                            "elicitation forwarding timed out",
                            None,
                        )
                    })?
                    .map_err(|e| match e {
                        rmcp::service::ServiceError::McpError(err) => err,
                        other => rmcp::ErrorData::new(
                            rmcp::model::ErrorCode::INTERNAL_ERROR,
                            format!("elicitation forwarding failed: {other}"),
                            None,
                        ),
                    })
                }) as crate::mcp::elicitation::ForwardFuture
            }),
            // URL-mode completion: forward to the owning downstream session.
            Some(std::sync::Arc::new(move |params: Option<Value>| {
                let peer = notify_peer.clone();
                tokio::spawn(async move {
                    let notification = rmcp::model::ServerNotification::CustomNotification(
                        rmcp::model::CustomNotification::new(
                            "notifications/elicitation/complete",
                            params,
                        ),
                    );
                    if let Err(e) = peer.send_notification(notification).await {
                        log::debug!("[bridge] elicitation/complete forward failed: {e}");
                    }
                });
            })),
        ))
    }

    /// Request-level `_meta` passthrough (MRTR inputResponses retry, OTel).
    /// A downstream client retrying an input_required call sends
    /// `io.modelcontextprotocol/inputResponses` (+ requestState) as typed
    /// params fields — merge them into the upstream `_meta` so the upstream
    /// server can resume (mirrors the dispatch `tools/call` handling).
    fn upstream_meta_from(request: &CallToolRequestParams) -> Value {
        let mut upstream_meta = request
            .meta
            .clone()
            .map(|m| Value::Object(m.0 .0.clone()))
            .unwrap_or_else(|| json!({}));
        if let Some(obj) = upstream_meta.as_object_mut() {
            if let Some(ir) = &request.input_responses {
                obj.insert(
                    "io.modelcontextprotocol/inputResponses".to_string(),
                    serde_json::to_value(ir).unwrap_or_default(),
                );
            }
            if let Some(rs) = &request.request_state {
                obj.insert("io.modelcontextprotocol/requestState".to_string(), json!(rs));
            }
        }
        upstream_meta
    }

    /// Shared execution path for synchronous and task-directed tool calls:
    /// $smart meta tools, target resolution, RAG builtin, disabled checks,
    /// per-session isolation and the shared pool.
    async fn execute_tool_call(
        &self,
        scope: &str,
        tool_name: &str,
        args: Value,
        bearer: Option<&crate::models::bearer_key::BearerKey>,
        upstream_meta: Value,
        session_id: Option<String>,
        source_ip: Option<String>,
        strip_2024: bool,
        sep_2322: bool,
        elicitation: Option<crate::mcp::elicitation::ElicitationRelay>,
        route_header: Option<String>,
    ) -> Result<CallToolResponse, ErrorData> {
        let scope = scope.to_string();
        let tool_name = tool_name.to_string();
        let scope_clean = scope.trim_start_matches('/').trim().to_string();

        // #1399: unified tool access policy — resolved once per call and
        // applied to both the meta lane and the direct lane below.
        let policy = crate::services::tool_policy::get_tool_policy(
            if scope_clean.is_empty() { None } else { Some(scope_clean.as_str()) },
            bearer.as_ref().map(|k| k.id.as_str()),
        )
        .await;
        let policy_ref = if policy.is_active() { Some(&policy) } else { None };

        // #1299 parity: opt-in pre-call guard for high-risk arguments.
        // Origin surfaces a block as a tool-level error result (isError:true
        // + errorCode -32001 in the result), NOT a protocol-level JSON-RPC
        // error — strict clients treat protocol errors as transport/session
        // failures, so mirror the carrier too.
        // Code Mode exemption (origin parity): on $smart routes the `code`
        // field holds sandboxed JS (template literals false-positive the
        // shell-injection heuristics); each inner `tools.call(...)` re-enters
        // the guarded dispatch and is checked strictly there.
        let code_mode_invocation = (scope_clean == "$smart" || scope_clean.starts_with("$smart/"))
            && crate::smart_routing::code_mode::is_code_mode_tool(&tool_name);
        if !code_mode_invocation {
            if let Err(msg) = crate::services::tool_call_guard::assert_safe(&args).await {
                return Ok(CallToolResponse::Complete(CallToolResult::error(vec![
                    rmcp::model::ContentBlock::text(msg),
                ])));
            }
        }

        // $smart scopes: intercept the three meta tools. A non-meta name on a
        // smart scope is a pinned tool called directly — fall through to the
        // normal call path below ($smart resolves to all pool servers,
        // $smart/{group} to the group's members, so resolve_target / bearer /
        // disabled gates all apply unchanged). This mirrors origin, where a
        // raw tool name on a smart session routes through the normal path.
        let smart_group_direct = scope_clean == "$smart"
            || scope_clean.starts_with("$smart/");
        let smart_group_direct = smart_group_direct
            && !crate::smart_routing::meta::is_meta_tool(&tool_name)
            && !crate::smart_routing::code_mode::is_code_mode_tool(&tool_name);
        // List/call gate symmetry: SR disabled / runtime not ready refuses the
        // whole $smart surface (tools/list and the meta branch both gate on
        // not_ready) — a remembered pin name must not stay callable when the
        // listing is down.
        if smart_group_direct {
            if let Some(msg) = crate::smart_routing::meta::not_ready_message().await {
                return Err(Self::err(msg));
            }
        }
        // Direct calls on a $smart scope must target a pinned tool visible in
        // that scope — the listing only exposes pinned tools, so the call side
        // enforces the same set (list/call parity). Allowed set = group-member
        // pins ∪ server-level pins (group scope), or server-level pins across
        // all bearer-visible servers (root scope).
        if smart_group_direct {
            // One registry read per request feeds gate + resolve + fallback.
            let pinned_servers = self.smart_pinned_servers(&scope, bearer).await;
            if !pinned_servers.is_empty()
                && Self::resolve_pinned_target(self, pinned_servers.clone(), &scope, bearer, &tool_name)
                    .await
                    .is_none()
            {
                return Err(Self::invalid_params(format!(
                    "Tool '{}' is not a pinned tool of this $smart scope",
                    tool_name
                )));
            }
        }
        if crate::smart_routing::meta::is_smart_scope(&scope_clean) && !smart_group_direct {
            if let Some(msg) = crate::smart_routing::meta::not_ready_message().await {
                return Err(Self::err(msg));
            }
            let allowed = {
                let (_, _, scope_allowed) =
                    crate::smart_routing::meta::compute_scope(&scope_clean).await;
                match (
                    scope_allowed,
                    get_allowed_servers(bearer).await,
                ) {
                    (Some(list), Some(keys_allowed)) => {
                        Some(list.into_iter().filter(|s| keys_allowed.contains(s)).collect::<Vec<_>>())
                    }
                    (Some(list), None) => Some(list),
                    (None, Some(keys_allowed)) => Some(keys_allowed.into_iter().collect()),
                    (None, None) => None,
                }
            };
            // #1399 (origin getAvailableServers): servers the policy denies
            // outright are not searchable either (potential evaluation).
            let allowed = match allowed {
                Some(list) if policy.is_active() => Some(
                    list.into_iter()
                        .filter(|s| policy.authorize_potential(s, None, true).decision == "allow")
                        .collect::<Vec<_>>(),
                ),
                other => other,
            };
            let group_gate: Option<GroupToolGate> = if scope_clean.starts_with("$smart/") {
                Some(
                    mcp_scope_server_filters(&scope)
                        .await
                        .into_iter()
                        .map(|sf| (sf.name, sf.tools))
                        .collect(),
                )
            } else {
                None
            };
            // 分组成员 alias → server 名映射（meta 通道与桥接面 tools/list
            // 命名一致：alias 优先前缀在 search/describe/call 三面都可解析）。
            let meta_aliases: std::collections::HashMap<String, String> =
                if scope_clean.starts_with("$smart/") {
                    mcp_scope_server_filters(&scope)
                        .await
                        .into_iter()
                        .filter_map(|sf| {
                            let alias = sf
                                .alias
                                .as_deref()
                                .map(str::trim)
                                .filter(|a| !a.is_empty())?;
                            Some((alias.to_string(), sf.name))
                        })
                        .collect()
                } else {
                    std::collections::HashMap::new()
                };
            // Disabled-tool gate for the meta tools themselves (fail-closed):
            // the servers panel can disable smart_route_* like any other
            // builtin tool (they ride on the builtin server's tool list); a
            // filter-store error must refuse the call, not bypass the check.
            let meta_gate = match pool::list_tools_for(crate::rag::service::BUILTIN_SERVER_NAME).await {
                Ok(ts) => {
                    match crate::services::server_tool_config_service::apply_tool_filters(
                        crate::rag::service::BUILTIN_SERVER_NAME,
                        ts,
                    )
                    .await
                    {
                        Ok(filtered) => Ok(filtered
                            .iter()
                            .find(|t| t.name == tool_name)
                            .map(|t| !t.enabled)
                            .unwrap_or(false)),
                        Err(e) => Err(e),
                    }
                }
                Err(e) => Err(anyhow::anyhow!(e.to_string())),
            };
            // Pin parity set for $smart scopes: search/describe must agree
            // with the tools/list face and the call gates — only pinned
            // tools are exposed on a $smart scope.
            // One registry read per request feeds pinned_ref + gate + resolve.
            let pinned_servers: Vec<(String, Vec<String>)> = if scope_clean.starts_with("$smart") {
                self.smart_pinned_servers(&scope_clean, bearer).await
            } else {
                Vec::new()
            };
            let pinned_set: std::collections::HashSet<(String, String)> = pinned_servers
                .iter()
                .flat_map(|(srv, pins)| pins.iter().map(move |p| (srv.clone(), p.clone())))
                .collect();
            // Pin gate is ACTIVE only when at least one pin exists on the
            // scope: an empty set must mean "no restriction" (normal gates
            // apply), not "expose nothing" — otherwise an unpinned root
            // $smart search would refuse every hit and the endpoint would
            // be unusable. (Regression from round 8; caught by r460 B1.)
            let pinned_ref = if scope_clean.starts_with("$smart") && !pinned_set.is_empty() {
                Some(&pinned_set)
            } else {
                None
            };
            // Timer BEFORE the meta dispatch so activity duration covers the
            // actual upstream work (self-review: measuring after the await
            // recorded ~0ms for every smart call).
            let started = std::time::Instant::now();
            match meta_gate {
                Ok(true) => {
                    return Err(Self::invalid_params(format!(
                        "Tool '{}' is disabled",
                        tool_name
                    )));
                }
                Err(e) => {
                    log::warn!("[smart] disabled-tool check failed for '{}': {} — refusing call", tool_name, e);
                    return Err(Self::err(format!(
                        "Tool '{}' unavailable (tool filter check failed)",
                        tool_name
                    )));
                }
                Ok(false) => {}
            }
            let result: Result<Value, String> = match tool_name.as_str() {
                "smart_route_search" => {
                    let q = args.get("query").and_then(|v| v.as_str()).unwrap_or("");
                    let limit = args.get("limit").cloned().unwrap_or(json!(10));
                    // #1720 L1: tags/servers 过滤（null/缺失 = 空过滤；非法形状 → invalid params）
                    let filters = crate::smart_routing::meta::search_filters_from_args(&args)
                        .map_err(|e| Self::invalid_params(e))?;
                    crate::smart_routing::meta::handle_search_tools(q, limit, allowed, group_gate.as_ref(), pinned_ref, policy_ref, &meta_aliases, &filters).await
                }
                "smart_route_describe" => {
                    let tn = args.get("toolName").and_then(|v| v.as_str()).unwrap_or("");
                    crate::smart_routing::meta::handle_describe_tool(tn, allowed, group_gate.as_ref(), pinned_ref, policy_ref, &meta_aliases).await
                }
                "smart_route_call" => {
                    let tn = args.get("toolName").and_then(|v| v.as_str()).unwrap_or("");
                    // Pin parity for the meta lane too: the listing only
                    // exposes pinned tools, so routing a toolName through
                    // smart_route_call must not reach an unpinned tool (the
                    // raw-name direct-call lane is already gated above; this
                    // is the same gate applied to the meta wrapper).
                    if !pinned_servers.is_empty()
                        && Self::resolve_pinned_target(self, pinned_servers.clone(), &scope, bearer, tn)
                            .await
                            .is_none()
                    {
                        return Err(Self::invalid_params(format!(
                            "Tool '{}' is not a pinned tool of this $smart scope",
                            tn
                        )));
                    }
                    let tool_args = args.get("arguments").cloned().unwrap_or(json!({}));
                    crate::smart_routing::meta::handle_call_tool(tn, tool_args, allowed, group_gate.as_ref(), Some(upstream_meta.clone()), policy_ref, &meta_aliases).await
                }
                "smart_code_execute" | "smart_code_execute_read" => {
                    // Code Mode (origin #1572): sandboxed JS orchestration.
                    let read_only = tool_name == "smart_code_execute_read";
                    let cm = crate::smart_routing::models::get_settings()
                        .await
                        .code_mode
                        .unwrap_or_default()
                        .normalized();
                    if !cm.enabled {
                        Err("Code Mode is not enabled".to_string())
                    } else if read_only && !cm.read_only_variant_enabled {
                        Err("smart_code_execute_read is not enabled".to_string())
                    } else {
                        let code = args.get("code").and_then(Value::as_str).unwrap_or("");
                        let cm_ctx = crate::smart_routing::code_mode::CodeModeRequestContext {
                            allowed: allowed.clone(),
                            group_gate: group_gate.clone(),
                            pinned_set: pinned_set.clone(),
                            policy: policy_ref.map(|p| std::sync::Arc::new(p.clone())),
                            aliases: meta_aliases.clone(),
                        };
                        match crate::smart_routing::code_mode::run_code(code, read_only, cm, cm_ctx)
                            .await
                        {
                            Ok(r) => Ok(json!({
                                "value": r.value,
                                "logs": r.logs,
                                "truncatedLogs": r.truncated_logs,
                                "toolCalls": r.tool_calls,
                            })),
                            Err(e) => match &e.partial {
                                // #1863：失败响应携带 checkpoint 部分结果。
                                Some(p) => Err(json!({
                                    "kind": e.kind.as_str(),
                                    "message": e.message,
                                    "partial": p,
                                })
                                .to_string()),
                                None => Err(e.to_string()),
                            },
                        }
                    }
                }
                other => Err(format!(
                    "Unknown smart routing tool '{}'. Available: smart_route_search, smart_route_describe, smart_route_call, smart_code_execute, smart_code_execute_read",
                    other
                )),
            };
            let value = match result {
                Ok(v) => v,
                Err(e) => {
                    let _ = crate::services::log_service::write_activity(
                        "smart",
                        tool_name.as_str(),
                        Some(started.elapsed().as_millis() as i64),
                        "error",
                        Some(args.clone()),
                        None,
                        Some(e.as_str()),
                        source_ip.as_deref(),
                    )
                    .await;
                    // #1399: a policy denial surfaces like the disabled gate
                    // (protocol-level invalid_params), not a generic 500.
                    if let Some(msg) = e.strip_prefix("[tool-policy] ") {
                        return Err(Self::invalid_params(msg.to_string()));
                    }
                    return Err(Self::err(e));
                }
            };
            // Meta hop must preserve the same result semantics as the direct
            // path: upstream isError and MRTR input_required (raw_meta) are
            // re-assembled into a ToolCallResult so to_call_response maps them
            // (flattening both into a bare Complete text was a parity break —
            // clients could not see failures or answer input requests).
            let tcr = crate::models::server::ToolCallResult {
                content: value
                    .get("content")
                    .and_then(|v| v.as_array())
                    .cloned()
                    .unwrap_or_default(),
                is_error: value.get("isError").and_then(|v| v.as_bool()).unwrap_or(false),
                structured_content: value.get("structuredContent").cloned(),
                raw_meta: value.get("_meta").cloned(),
            };
            let _ = crate::services::log_service::write_activity(
                "smart",
                tool_name.as_str(),
                Some(started.elapsed().as_millis() as i64),
                if tcr.is_error { "error" } else { "success" },
                Some(args.clone()),
                serde_json::to_value(&tcr).ok(),
                None,
                source_ip.as_deref(),
            )
            .await;
            return Ok(to_call_response(tcr, strip_2024, sep_2322));
        }

        // 上游 #1587：技能工具本地执行（不路由到任何上游服务器）。
        if crate::services::skill_mcp_tools::is_skill_tool_name(&tool_name) {
            let scope_for_skill = scope.trim_start_matches('/').trim().to_string();
            return match crate::services::skill_mcp_tools::execute_skill_tool(
                &tool_name,
                &args,
                &scope_for_skill,
                crate::services::skill_mcp_tools::SkillSurface::Http,
                bearer
                    .filter(|k| k.kind == "user")
                    .map(|k| k.owner.as_str()),
                bearer, // #1688② 第 6 参 key：bearer 已是 Option<&BearerKey>
            )
            .await
            {
                Ok(value) => {
                    let tcr = crate::models::server::ToolCallResult {
                        content: value
                            .get("content")
                            .and_then(|v| v.as_array())
                            .cloned()
                            .unwrap_or_default(),
                        is_error: value.get("isError").and_then(|v| v.as_bool()).unwrap_or(false),
                        structured_content: value.get("structuredContent").cloned(),
                        raw_meta: None,
                    };
                    Ok(to_call_response(tcr, strip_2024, sep_2322))
                }
                Err(e) => Err(Self::err(e)),
            };
        }

        let resolved = match self.resolve_target(&scope, bearer, &tool_name).await {
            Some(hit) => Some(hit),
            None => {
                // Pool-cache miss fallback: on a $smart scope the tool may be
                // a pin on a sleeping (never-woken) on-demand server whose
                // cached tool list is empty — resolve from the pin registry
                // and let the pool::call_tool path below cold-start it.
                if smart_group_direct {
                    self.resolve_pinned_target(
                        self.smart_pinned_servers(&scope, bearer).await,
                        &scope,
                        bearer,
                        &tool_name,
                    )
                    .await
                } else {
                    None
                }
            }
        };
        let Some((sn, orig_name)) = resolved else {
            // `[tool-not-found]` sentinel: REST callers classify 404 by this
            // stable prefix (prose matching would false-positive on upstream
            // error text that happens to contain the same substrings).
            return Err(Self::invalid_params(format!(
                "[tool-not-found] Tool '{}' not found",
                tool_name
            )));
        };

        // #1399: unified tool access policy — deny before any execution
        // (origin reserveHostedIfNeeded authorize + ToolUnavailableError).
        if policy.is_active() {
            let decision = policy.authorize(&sn, Some(&orig_name));
            if decision.decision == "deny" {
                let _ = crate::services::log_service::write_activity(
                    &sn,
                    &orig_name,
                    Some(0),
                    "error",
                    Some(args.clone()),
                    None,
                    Some(&crate::services::tool_policy::audit_text(
                        &decision,
                        policy.server_id(&sn),
                        policy.group_id(),
                    )),
                    source_ip.as_deref(),
                )
                .await;
                return Err(Self::invalid_params(format!(
                    "Tool not available: {orig_name}"
                )));
            }
        }

        // Disabled-tool check — MUST run before the RAG builtin early-return:
        // the servers panel can disable rag_* tools like any other server and
        // the Tauri command path enforces it; without this check the HTTP
        // /mcp path would still list/call disabled builtin tools.
        //
        // ⚠️ NOT fail-open: an empty filter result (store read error) would
        // make find() miss the tool and silently bypass the disable check —
        // an execution-layer fail-open, not just a listing gap. On error the
        // tool is treated as unavailable.
        let disabled_gate = match pool::list_tools_for(&sn).await {
            Ok(ts) => match crate::services::server_tool_config_service::apply_tool_filters(&sn, ts).await {
                Ok(filtered) => {
                    let disabled = match filtered.iter().find(|t| t.name == orig_name) {
                        Some(t) => Ok(!t.enabled),
                        None => {
                            // Absent from the pool cache: benign for
                            // builtin/meta resolution paths, but a smart pin
                            // fallback can resolve a NEVER-WOKEN on-demand
                            // server whose cache is empty — a disabled config
                            // row there would bypass the gate. Consult the
                            // config store directly (fail-closed on error).
                            match crate::services::server_tool_config_service::get_config(
                                &sn, "tool", &orig_name,
                            )
                            .await
                            {
                                Ok(Some(cfg)) => Ok(!cfg.enabled),
                                Ok(None) => Ok(false),
                                Err(e) => Err(anyhow::anyhow!(e.to_string())),
                            }
                        }
                    };
                    disabled
                }
                Err(e) => Err(e),
            },
            Err(e) => Err(anyhow::anyhow!(e.to_string())),
        };
        match disabled_gate {
            Ok(true) => {
                return Err(Self::invalid_params(format!(
                    "Tool '{}' is disabled",
                    orig_name
                )));
            }
            Err(e) => {
                log::warn!("[{}] disabled-tool check failed for '{}': {} — refusing call", sn, orig_name, e);
                return Err(Self::err(format!(
                    "Tool '{}' unavailable (tool filter check failed)",
                    orig_name
                )));
            }
            Ok(false) => {}
        }

        // Route server dispatch (upstream #2014): the target is a virtual
        // route — resolve the member named by the X-MCP-Route header, strip
        // the route prefix, and call the member through the shared pool.
        // The activity log records the ROUTE name (caller-facing parity with
        // origin, which attributes the call to the route server).
        if crate::services::server_service::get_by_name(&sn)
            .await
            .ok()
            .flatten()
            .map(|c| crate::services::route_server_service::is_route(&c))
            .unwrap_or(false)
        {
            let caller_visible = crate::services::http_server::get_allowed_servers(bearer).await;
            let (member_name, raw_tool) = match crate::services::route_server_service::resolve_call_for_tool(
                &sn,
                &orig_name,
                route_header.as_deref(),
                caller_visible.as_ref(),
            )
            .await
            {
                Ok(hit) => hit,
                Err(msg) => {
                    let _ = crate::services::log_service::write_activity(
                        &sn, &orig_name, Some(0), "error", Some(args.clone()), None,
                        Some(&msg), source_ip.as_deref(),
                    )
                    .await;
                    return Err(Self::invalid_params(msg));
                }
            };
            // Route-level tool config/policy already applied above against the
            // route name (projected tool); the member's own hidden params are
            // stripped by the member's normal dispatch path.
            let start = std::time::Instant::now();
            let result = crate::mcp::time::timeout_tool_call(pool::call_tool_with_meta(
                &member_name,
                &raw_tool,
                args.clone(),
                Some(upstream_meta),
            ))
            .await;
            let dur = start.elapsed().as_millis() as i64;
            Self::log_call_activity(&sn, &orig_name, dur, &args, result.as_ref(), source_ip.as_deref(), bearer).await;
            let result = result.map_err(|e| Self::err(e.to_string()))?;
            let result = Self::maybe_compress_result(result, &sn, &orig_name).await;
            return Ok(to_call_response(result, strip_2024, sep_2322));
        }

        // RAG builtin server: local dispatch, no pool entry.
        if sn == crate::rag::service::BUILTIN_SERVER_NAME {
            let Some(app) = crate::mcp::progress::get_app_handle() else {
                return Err(Self::err("app handle unavailable".to_string()));
            };
            let start = std::time::Instant::now();
            // Timeout parity: every other execution path (shared pool, meta
            // tools) is wrapped — a hung local model call / long-held runtime
            // lock (large reindex under the same mutex) would otherwise block
            // the /mcp call indefinitely (task stuck `working` for background
            // callers with no ttl).
            let result = crate::mcp::time::timeout_tool_call(
                crate::rag::service::call_builtin_tool(&app, &orig_name, &args),
            )
            .await;
            // rmcp migration parity: /mcp tool calls must hit the activity log
            // like the /rest and /api faces (migration dropped this — the
            // Activity page went blind to all /mcp traffic).
            let dur = start.elapsed().as_millis() as i64;
            match &result {
                Ok(r) => {
                    let _ = crate::services::log_service::write_activity(
                        &sn, &orig_name, Some(dur),
                        if r.is_error { "error" } else { "success" },
                        Some(args.clone()),
                        serde_json::to_value(r).ok(), None, source_ip.as_deref(),
                    ).await;
                }
                Err(e) => {
                    let _ = crate::services::log_service::write_activity(
                        &sn, &orig_name, Some(dur), "error",
                        Some(args.clone()), None, Some(&crate::rag::git::scrub_credentials(&e.to_string())), source_ip.as_deref(),
                    ).await;
                }
            }
            let result = result.map_err(|e| {
                let m = e.to_string();
                // Caller-side argument validation failures (sentinel-tagged
                // by parse_decision_tool_args) map to -32602 so MCP clients
                // can distinguish "fix your arguments" from a retryable
                // server error; everything else stays INTERNAL_ERROR.
                if crate::services::decision_service::is_invalid_params_error(&m) {
                    Self::invalid_params(m)
                } else {
                    Self::err(m)
                }
            })?;
            return Ok(to_call_response(result, strip_2024, sep_2322));
        }

        // Per-session upstream isolation: caller passes rmcp's session id.
        // principal_user 提前解析（见下 P3-6）：per-session 隔离客户端也必须
        // 以正确身份构建，不能拿 admin 的绑定值注入用户连接。
        let principal_user = bearer.filter(|k| k.kind == "user").map(|k| k.owner.clone());
        let is_isolated = session_id.is_some() && pool::is_per_session_client(&sn).await;

        if is_isolated {
            let sid = session_id.unwrap();
            let start = std::time::Instant::now();
            let result = crate::mcp::time::timeout_tool_call(
                crate::mcp::session_pool::call_tool_isolated(
                    &sid,
                    &sn,
                    &orig_name,
                    args.clone(),
                    elicitation.clone(),
                    principal_user.as_deref(),
                    // #1669 (D7): input_required fulfillment only for legacy
                    // downstreams that registered a relay; 2026 (sep_2322)
                    // sessions keep the pass-through + input_responses retry.
                    !sep_2322 && elicitation.is_some(),
                ),
            )
            .await;
            // Origin parity (elicitationService lifetime abort): a call that
            // ended by TIMEOUT abandoned its upstream request — rmcp sends no
            // per-request cancel on drop, so a late-upstream elicitation
            // could otherwise reach the successor call's relay. Evict the
            // isolated client so the successor rebuilds a fresh connection.
            // ONLY on timeout: run_call's own Err path already evicts on
            // connection-class failures, and tool-level errors must keep the
            // per-session state (e.g. a Playwright browser session).
            if let Err(e) = &result {
                // Match OUR timeout prefix only ("upstream tool call timed
                // out after Ns", mcp/time.rs). A bare "timed out" substring
                // would also hit upstream tool-level error text (e.g. "git
                // fetch timed out") and evict a healthy per-session client.
                if e.to_string().starts_with("upstream tool call timed out") {
                    crate::mcp::session_pool::evict_isolated(&sid, &sn).await;
                }
            }
            let dur = start.elapsed().as_millis() as i64;
            Self::log_call_activity(&sn, &orig_name, dur, &args, result.as_ref(), source_ip.as_deref(), bearer).await;
            let result = result.map_err(|e| Self::err(e.to_string()))?;
            let result = Self::maybe_compress_result(result, &sn, &orig_name).await;
            return Ok(to_call_response(result, strip_2024, sep_2322));
        }

        // P3-6 personal upstream OAuth: a user-kind bearer key whose owner
        // holds a personal grant for this server routes to a principal-
        // isolated client built with THEIR token. Admin/system keys and
        // grant-less users keep the shared pool (status quo).
        if let Some(user) = principal_user.as_deref() {
            if crate::mcp::principal_pool::needs_principal_client(user, &sn).await {
                let start = std::time::Instant::now();
                let result = crate::mcp::time::timeout_tool_call(
                    crate::mcp::principal_pool::call_tool_as_principal(
                        user,
                        &sn,
                        &orig_name,
                        args.clone(),
                        elicitation.clone(),
                    ),
                )
                .await;
                let dur = start.elapsed().as_millis() as i64;
                Self::log_call_activity(&sn, &orig_name, dur, &args, result.as_ref(), source_ip.as_deref(), bearer).await;
                let result = result.map_err(|e| Self::err(e.to_string()))?;
                let result = Self::maybe_compress_result(result, &sn, &orig_name).await;
                return Ok(to_call_response(result, strip_2024, sep_2322));
            }
        }

        let start = std::time::Instant::now();
        let result = crate::mcp::time::timeout_tool_call(pool::call_tool_with_meta(
            &sn,
            &orig_name,
            args.clone(),
            Some(upstream_meta),
        ))
        .await;
        let dur = start.elapsed().as_millis() as i64;
        Self::log_call_activity(&sn, &orig_name, dur, &args, result.as_ref(), source_ip.as_deref(), bearer).await;
        let result = result.map_err(|e| Self::err(e.to_string()))?;
        let result = Self::maybe_compress_result(result, &sn, &orig_name).await;
        Ok(to_call_response(result, strip_2024, sep_2322))
    }

    /// Origin #1627: compress a tool result's text blocks before the client
    /// sees them. Runs AFTER the activity-log write, so the log keeps the
    /// ORIGINAL upstream output (operator visibility parity). The per-tool
    /// opt-out (`server_tool_config.disable_result_compression`) bypasses
    /// compression entirely; a disabled global setting is a no-op.
    async fn maybe_compress_result(
        result: crate::models::server::ToolCallResult,
        server: &str,
        tool: &str,
    ) -> crate::models::server::ToolCallResult {
        let disable = crate::services::server_tool_config_service::get_config(server, "tool", tool)
            .await
            .ok()
            .flatten()
            .and_then(|c| c.disable_result_compression)
            .unwrap_or(false);
        let config = crate::services::tool_result_compression::ToolResultCompressionConfig::runtime(
        )
        .await;
        let serialized = match serde_json::to_value(&result) {
            Ok(v) => v,
            Err(_) => return result,
        };
        let ctx = crate::services::tool_result_compression::CompressionContext {
            server_name: Some(server.to_string()),
            tool_name: Some(tool.to_string()),
            group: None,
            disable_result_compression: disable,
        };
        let compressed = crate::services::tool_result_compression::maybe_compress_tool_result(
            serialized,
            &ctx,
            &config,
        );
        serde_json::from_value(compressed).unwrap_or(result)
    }

    /// Activity-log parity helper (see execute_tool_call comment).
    async fn log_call_activity(
        server: &str,
        tool: &str,
        duration_ms: i64,
        args: &Value,
        result: Result<&crate::models::server::ToolCallResult, &anyhow::Error>,
        source_ip: Option<&str>,
        bearer: Option<&crate::models::bearer_key::BearerKey>,
    ) {
        // R43: record the calling bearer key so the per-key audit dimension
        // (activity_log.key_id/key_name) is populated on the MCP lane too.
        // 活动日志异步落库：不阻塞工具调用返回路径。
        let log_key_id = bearer.map(|k| k.id.clone());
        let log_key_name = bearer.map(|k| k.name.clone());
        let log_result = match result {
            Ok(r) => Ok((r.is_error, serde_json::to_value(r).ok())),
            Err(e) => Err(e.to_string()),
        };
        let log_server = server.to_string();
        let log_tool = tool.to_string();
        let log_args = args.clone();
        let log_source_ip = source_ip.map(|s| s.to_string());
        tokio::spawn(async move {
            let ctx = crate::services::log_service::ActivityCtx {
                key_id: log_key_id.as_deref(),
                key_name: log_key_name.as_deref(),
                ..Default::default()
            };
            let _ = match log_result {
                Ok((is_error, output)) => crate::services::log_service::write_activity_ctx(
                    ctx, &log_server, &log_tool, Some(duration_ms),
                    if is_error { "error" } else { "success" },
                    Some(log_args), output, None, log_source_ip.as_deref(),
                ).await,
                Err(e) => crate::services::log_service::write_activity_ctx(
                    ctx, &log_server, &log_tool, Some(duration_ms), "error",
                    Some(log_args), None, Some(&crate::rag::git::scrub_credentials(&e)), log_source_ip.as_deref(),
                ).await,
            };
        });
    }

    async fn builtin_prompt_selection(&self, scope: &str) -> Option<Vec<String>> {
        let filters = mcp_scope_server_filters(scope).await;
        match filters.iter().find(|f| f.name == crate::rag::service::BUILTIN_SERVER_NAME) {
            Some(f) => f.prompts.clone(),
            None => None,
        }
    }

    /// GHSA-vgj6-pm6x-8g97 parity (origin f0867d5 part 4): builtin
    /// prompts/resources are hub-level content, served only when no specific
    /// non-builtin server is targeted. On desktop that means: the root scope,
    /// or a scope whose filter list actually includes the builtin server (its
    /// own single-server scope, or a group that has it as a member). A
    /// single-server scope for another server — or a group without the
    /// builtin member — must not serve builtin content even though the
    /// selection helper below returns `None` (allow-all) for it.
    async fn builtin_in_scope(scope: &str) -> bool {
        let s = scope.trim_start_matches('/').trim();
        if s.is_empty() {
            return true;
        }
        mcp_scope_server_filters(scope)
            .await
            .iter()
            .any(|f| f.name == crate::rag::service::BUILTIN_SERVER_NAME)
    }

    async fn builtin_resource_selection(&self, scope: &str) -> Option<Vec<String>> {
        let filters = mcp_scope_server_filters(scope).await;
        match filters.iter().find(|f| f.name == crate::rag::service::BUILTIN_SERVER_NAME) {
            Some(f) => f.resources.clone(),
            None => None,
        }
    }

    /// Bearer-key parity gate for builtin prompts/resources: aggregate_tools
    /// filters servers by the key's allowed set (builtin included), so the
    /// prompt/resource surfaces must hide builtin content too — otherwise a
    /// restricted key sees no builtin tools but can still read every builtin
    /// prompt template and resource body.
    async fn builtin_visible_for_bearer(
        bearer: Option<&crate::models::bearer_key::BearerKey>,
    ) -> bool {
        match get_allowed_servers(bearer).await {
            None => true,
            Some(set) => set.contains(crate::rag::service::BUILTIN_SERVER_NAME),
        }
    }

    async fn handle_custom_tasks(
        &self,
        method: &str,
        params: Option<Value>,
        stateless: bool,
        modern: bool,
        caller: Option<&str>,
    ) -> Option<Result<CustomResult, rmcp::ErrorData>> {
        let p = params.clone().unwrap_or_default();
        let task_id = p.get("taskId").and_then(|t| t.as_str()).unwrap_or("").to_string();
        let perr = |code: i32, msg: String| {
            rmcp::ErrorData::new(ErrorCode(code), msg, None)
        };
        match method {
            // `tasks/get` never reaches this custom path — rmcp 3.4.1 parses
            // it as a typed GetTaskRequest routed to ServerHandler::get_task.
            "tasks/result" => {
                if stateless {
                    return Some(Err(rmcp::ErrorData::new(ErrorCode::METHOD_NOT_FOUND, "tasks/result".to_string(), None)));
                }
                Some(match crate::services::mcp_tasks::result(&task_id, caller, modern).await {
                    Ok(r) => Ok(CustomResult::new(r)),
                    Err((code, msg)) => Err(perr(code as i32, msg)),
                })
            }
            "tasks/list" => {
                if stateless {
                    return Some(Err(rmcp::ErrorData::new(ErrorCode::METHOD_NOT_FOUND, "tasks/list".to_string(), None)));
                }
                Some(Ok(CustomResult::new(
                    crate::services::mcp_tasks::list_all(caller, modern).await,
                )))
            }
            _ => None,
        }
    }
}

impl ServerHandler for HubBridge {
    fn get_info(&self) -> ServerConfig {
        let mut caps = ServerCapabilities::builder()
            .enable_tools()
            .enable_tool_list_changed()
            .enable_prompts()
            .enable_prompts_list_changed()
            .enable_resources()
            .enable_resources_list_changed()
            // Hub pushes resource updates (subscription_hub::notify_resource_updated);
            // without `subscribe` rmcp strips resourceSubscriptions from every
            // subscriptions/listen honored filter (supported_by caps gate).
            .enable_resources_subscribe()
            .build();
        // 2026-07-28: tasks live in the SEP-1724 extensions map (not a core
        // capability); the bridge serves tasks/get|result|list|cancel.
        let mut extensions = rmcp::model::ExtensionCapabilities::new();
        extensions.insert(
            rmcp::model::TASKS_EXTENSION_ID.to_string(),
            serde_json::from_value(json!({})).expect("empty object is a valid JsonObject"),
        );
        // MCP Apps (origin #1600): advertise the ui extension under BOTH
        // `extensions` (SEP-1724 standard map) and `experimental` (legacy
        // key) — some hosts only read one of the two, so dual-key advertising
        // keeps app-only tools visible to every client. Detection
        // (mcp_apps::has_mcp_apps_capability) reads both keys too.
        crate::mcp::mcp_apps::insert_ui_extension(&mut extensions);
        // 上游 #1587/#1606（mcpSkills.ts parity）：技能目录可用即广告 skills
        // 扩展并声明 directoryRead（SEP-2640）；实际投递按路由/发布模型门禁
        // （visible_skills），不在能力宣告上做模式判断。
        if crate::services::skill_mcp_tools::skills_catalog_advertised() {
            extensions.insert(
                "skills".to_string(),
                serde_json::from_value(json!({ "directoryRead": true }))
                    .expect("static object is a valid JsonObject"),
            );
        }
        caps.extensions = Some(extensions);
        let mut experimental = rmcp::model::ExperimentalCapabilities::new();
        crate::mcp::mcp_apps::insert_ui_experimental(&mut experimental);
        caps.experimental = Some(experimental);
        ServerConfig::new(caps)
            .with_server_info(rmcp::model::Implementation::new("mcphub-desktop", env!("CARGO_PKG_VERSION")))
    }

    fn supported_protocol_versions(&self) -> Cow<'static, [ProtocolVersion]> {
        Cow::Borrowed(ProtocolVersion::KNOWN_VERSIONS)
    }

    // #1340 parity: group-level instructions on initialize. When the client
    // connects through a group route (/mcp/{group} or /mcp/$smart/{group}),
    // inject the group's instructions into the initialize result. Bare /mcp
    // and bare $smart have no group. A server-name route whose name collides
    // with a group name also injects that group's instructions — this mirrors
    // origin exactly (getGroupInstructions looks the segment up as a group
    // regardless of route kind), so the collision behavior is intentional
    // parity, not a bug.
    async fn initialize(
        &self,
        request: rmcp::model::InitializeRequestParams,
        context: RequestContext<RoleServer>,
    ) -> Result<rmcp::model::InitializeResult, ErrorData> {
        context.peer.set_peer_info(request.clone());
        let mut info = self.negotiate_initialize(&request)?;
        let scope = Self::scope_from_ctx(&context);
        let group_segment = scope.strip_prefix("$smart/").or(if scope.is_empty() {
            None
        } else {
            Some(scope.as_str())
        });
        // 裸 `$smart` 的 group_segment = Some("$smart")，find_by_name_or_id("$smart") →
        // Ok(None)，放进 if let Ok(Some(group)) 会被整块跳过（上游 ed67be88）。
        let builtin = if crate::smart_routing::meta::is_smart_scope(&scope) {
            let settings = crate::smart_routing::models::get_settings().await;
            crate::smart_routing::instructions::smart_routing_instructions(
                &settings,
                &crate::services::tool_i18n::current_tool_language(),
            )
        } else {
            None
        };
        let mut group_text: Option<String> = None;
        if let Some(segment) = group_segment {
            if let Ok(Some(group)) =
                crate::services::group_service::find_by_name_or_id(segment).await
            {
                group_text = group
                    .instructions
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string);
            }
        }
        if let Some(text) = match (builtin, group_text) {
            (Some(b), Some(g)) => Some(format!("{b}\n\n{g}")), // 内置在前、分组在后
            (b, g) => b.or(g),
        } {
            info.instructions = Some(text);
        }
        Ok(info)
    }

    // Discover answers static server info: cacheable for 1h and shareable
    // across clients (rmcp's from_server_info default is ttl=0/priv — that
    // would defeat the 2026 discovery cache contract, see doc/upgrade notes).
    async fn discover(
        &self,
        _context: RequestContext<RoleServer>,
    ) -> Result<rmcp::model::DiscoverResult, ErrorData> {
        Ok(rmcp::model::DiscoverResult::from_server_info(
            self.supported_protocol_versions().into_owned(),
            self.get_info(),
        )
        .with_ttl_ms(3_600_000)
        .with_cache_scope(rmcp::model::CacheScope::Public))
    }

    // Capabilities don't advertise completions — per spec, unadvertised
    // request methods answer -32601 instead of the SDK's empty-result default
    // (which would silently pretend the feature exists).
    async fn complete(
        &self,
        _request: CompleteRequestParams,
        _context: RequestContext<RoleServer>,
    ) -> Result<CompleteResult, ErrorData> {
        Err(ErrorData::method_not_found::<CompleteRequestMethod>())
    }
    async fn on_initialized(&self, context: NotificationContext<RoleServer>) {
        remember_native_peer(context.peer).await;
    }

    async fn list_tools(
        &self,
        _request: Option<PaginatedRequestParams>,
        context: RequestContext<RoleServer>,
    ) -> Result<ListToolsResult, ErrorData> {
        let started = std::time::Instant::now();
        let bearer = Self::bearer_from_ctx(&context).await?;
        let scope = Self::scope_from_ctx(&context);
        let scope_clean = scope.trim_start_matches('/').trim().to_string();
        // Route servers (upstream #2014): re-evaluate member states before the
        // listing so projected tools and availability reflect live members.
        crate::services::route_server_service::revalidate_all_routes().await;
        // #1399: unified tool access policy for the listing face.
        let policy = crate::services::tool_policy::get_tool_policy(
            if scope_clean.is_empty() { None } else { Some(scope_clean.as_str()) },
            bearer.as_ref().map(|k| k.id.as_str()),
        )
        .await;
        let tools = self
            .aggregate_tools(&scope, bearer.as_ref(), Self::is_2024_session(&context), &policy)
            .await?;
        let result = ListToolsResult::with_all_items(tools);
        Ok(if Self::is_2026_session(&context) {
            // Origin #1277 parity: a positive list TTL requires recorded
            // freshness from every participating upstream, capped at 5s minus
            // projection elapsed. $smart (gateway-generated meta tools) and
            // builtin-only scopes never advertise a positive TTL.
            let ttl = if crate::smart_routing::meta::is_smart_scope(&scope_clean) {
                0
            } else {
                let upstreams: Vec<String> = self
                    .scope_filters(&scope, bearer.as_ref())
                    .await
                    .into_iter()
                    .filter(|sf| sf.name != crate::rag::service::BUILTIN_SERVER_NAME)
                    .map(|sf| sf.name)
                    .collect();
                crate::services::list_freshness::remaining(
                    &upstreams,
                    "tools",
                    started.elapsed().as_millis() as u64,
                )
            };
            result
                .with_ttl_ms(ttl)
                .with_cache_scope(rmcp::model::CacheScope::Private)
        } else {
            result
        })
    }

    async fn call_tool(
        &self,
        request: CallToolRequestParams,
        context: RequestContext<RoleServer>,
    ) -> Result<CallToolResponse, ErrorData> {
        let bearer = Self::bearer_from_ctx(&context).await?;
        let scope = Self::scope_from_ctx(&context);
        let tool_name = request.name.to_string();
        let strip_2024 = Self::is_2024_session(&context);
        let args = Value::Object(request.arguments.clone().unwrap_or_default());

        // SEP-2663 client-directed task: the leniency middleware surfaces the
        // spec-level `params.task` (dropped by rmcp's typed params) as an
        // internal header. Materialize a task, run the real call in the
        // background, and return the CreateTaskResult handle immediately.
        let task_spec = context
            .extensions
            .get::<http::request::Parts>()
            .and_then(|p| p.headers.get("x-mcphub-task-requested"))
            .and_then(|v| v.to_str().ok())
            .and_then(|s| serde_json::from_str::<Value>(s).ok())
            .filter(|t| t.is_object());
        if let Some(task_spec) = task_spec {
            // $smart scope: tasks/get|result|list are METHOD_NOT_FOUND there
            // (global task store unreachable) — creating a task would hand the
            // client a handle it can never poll, so tasking is rejected and
            // the call does NOT fall back to synchronous execution (review
            // round 9: prior comment wrongly claimed a plain-call fallback).
            if crate::smart_routing::meta::is_smart_scope(scope.trim_start_matches('/').trim()) {
                return Err(ErrorData::new(
                    ErrorCode::METHOD_NOT_FOUND,
                    "tasks are not available on the $smart scope".to_string(),
                    None,
                ));
            }
            let ttl = task_spec
                .get("ttl")
                .and_then(|v| v.as_u64())
                .or_else(|| task_spec.get("ttlMs").and_then(|v| v.as_u64()));
            let task_id =
                match crate::services::mcp_tasks::create(ttl, bearer.as_ref().map(|k| k.id.clone())).await {
                    Ok(id) => id,
                    Err(msg) => {
                        return Err(rmcp::ErrorData::new(
                            rmcp::model::ErrorCode::INTERNAL_ERROR,
                            msg,
                            None,
                        ));
                    }
                };
            let task_id_bg = task_id.clone();
            let created = chrono::Utc::now().to_rfc3339();
            let this = Self;
            let scope = scope.clone();
            let tool_name = tool_name.clone();
            let bearer_ref = bearer.clone();
            let upstream_meta = Self::upstream_meta_from(&request);
            let session_id_bg = context
                .extensions
                .get::<http::request::Parts>()
                .and_then(|p| {
                    p.headers
                        .get("mcp-session-id")
                        .and_then(|v| v.to_str().ok())
                        .map(|s| s.to_string())
                })
                .filter(|s| !s.is_empty());
            // Task-directed calls still go through execute_tool_call for the
            // activity log — keep source_ip parity with the synchronous path.
            let source_ip_bg = context
                .extensions
                .get::<http::request::Parts>()
                .and_then(|p| crate::services::http_server::client_ip_of(&p.headers));
            let route_header_bg = context
                .extensions
                .get::<http::request::Parts>()
                .and_then(|p| {
                    p.headers
                        .get(crate::services::route_server_service::ROUTE_HEADER_NAME)
                        .and_then(|v| v.to_str().ok())
                        .map(|s| s.to_string())
                });
            let strip_2024_bg = strip_2024;
            let sep_2322_bg = Self::is_2026_session(&context);
            tokio::spawn(async move {
                // catch_unwind: a panicking execute_tool_call must not leave
                // the task stuck in `working` forever (with no TTL the sweeper
                // would never reap it and the client would poll indefinitely).
                let outcome = std::panic::AssertUnwindSafe(
                    this.execute_tool_call(&scope, &tool_name, args, bearer_ref.as_ref(), upstream_meta, session_id_bg, source_ip_bg, strip_2024_bg, sep_2322_bg, None, route_header_bg),
                )
                .catch_unwind()
                .await
                .unwrap_or_else(|p| {
                    let msg = p
                        .downcast_ref::<&str>()
                        .map(|s| s.to_string())
                        .or_else(|| p.downcast_ref::<String>().cloned())
                        .unwrap_or_else(|| "panic in background tool call".to_string());
                    Err(rmcp::ErrorData::new(
                        rmcp::model::ErrorCode::INTERNAL_ERROR,
                        format!("background task panicked: {msg}"),
                        None,
                    ))
                });
                match outcome {
                    // InputRequired payloads are stored as the task result and
                    // delivered in a TERMINAL completed state: the client reads
                    // them via tasks/result, then starts a NEW tools/call with
                    // `inputResponses` in `_meta`. There is no tasks/update
                    // reactivation path — update_input on a terminal task
                    // returns a clear error (see mcp_tasks::update_input).
                    Ok(resp) => {
                        // CallToolResponse is not Serialize; shape via the
                        // model's own conversion into a ServerResult JSON.
                        let shaped = match resp {
                            CallToolResponse::Complete(cr) => {
                                serde_json::to_value(&cr).unwrap_or_else(|_| json!({}))
                            }
                            CallToolResponse::InputRequired(ir) => {
                                serde_json::to_value(&ir).unwrap_or_else(|_| json!({}))
                            }
                            // Non-exhaustive enum: unknown future variants have
                            // no serializable shape — record an empty result.
                            _ => json!({}),
                        };
                        crate::services::mcp_tasks::complete(&task_id_bg, shaped).await;
                    }
                    Err(e) => {
                        crate::services::mcp_tasks::fail(&task_id_bg, e.message.to_string()).await;
                    }
                }
            });
            let mut task = rmcp::model::Task::new(
                task_id.clone(),
                rmcp::model::TaskStatus::Working,
                created.clone(),
                created,
            );
            if let Some(ttl) = ttl {
                task = task.with_ttl_ms(ttl);
            }
            return Ok(CallToolResponse::Task(rmcp::model::CreateTaskResult::new(task)));
        }
        self.execute_tool_call(
            &scope,
            &tool_name,
            args,
            bearer.as_ref(),
            Self::upstream_meta_from(&request),
            context
                .extensions
                .get::<http::request::Parts>()
                .and_then(|p| {
                    p.headers
                        .get("mcp-session-id")
                        .and_then(|v| v.to_str().ok())
                        .map(|s| s.to_string())
                })
                .filter(|s| !s.is_empty()),
            context
                .extensions
                .get::<http::request::Parts>()
                .and_then(|p| crate::services::http_server::client_ip_of(&p.headers)),
            strip_2024,
            Self::is_2026_session(&context),
            Self::downstream_elicitation_relay(&context),
            context
                .extensions
                .get::<http::request::Parts>()
                .and_then(|p| {
                    p.headers
                        .get(crate::services::route_server_service::ROUTE_HEADER_NAME)
                        .and_then(|v| v.to_str().ok())
                        .map(|s| s.to_string())
                }),
        )
        .await
    }


    // ── Prompts (builtin "mcphub-desktop" server only) ──────────────────

    // Legacy resources/subscribe: we advertise the capability (for the 2026
    // resourceSubscriptions filter), so honor it for 2025 clients instead of
    // rmcp's method_not_found default.
    async fn subscribe(
        &self,
        request: rmcp::model::SubscribeRequestParams,
        context: RequestContext<RoleServer>,
    ) -> Result<(), rmcp::ErrorData> {
        // R45: align the legacy subscribe path with read_resource visibility —
        // a restricted key must not be able to register for change
        // notifications on builtin resources it cannot read (metadata-only
        // leak: "when was this resource modified"). Non-builtin URIs keep the
        // permissive path (upstream relay semantics unchanged).
        let uri = request.uri.to_string();
        if !uri.starts_with("ui://") {
            let scope = Self::scope_from_ctx(&context);
            let bearer = Self::bearer_from_ctx(&context).await?;
            let smart_scope = crate::smart_routing::meta::is_smart_scope(
                scope.trim_start_matches('/').trim(),
            );
            let in_scope = !smart_scope
                && Self::builtin_in_scope(&scope).await
                && Self::builtin_visible_for_bearer(bearer.as_ref()).await;
            let resource_sel = if in_scope {
                Some(self.builtin_resource_selection(&scope).await)
            } else {
                None
            };
            let visible = match resource_sel {
                Some(sel) => crate::services::resource_service::list_all()
                    .await
                    .ok()
                    .map(|rs| {
                        rs.iter()
                            .any(|r| r.enabled && r.uri == uri && builtin_allowed(&sel, &r.uri))
                    })
                    .unwrap_or(false),
                None => false,
            };
            if !visible {
                // T20.10（origin #1965）：非内建资源 → 探测上游候选并转发订阅
                // （resolveResourceSubscriptionTarget 语义）。探测序对齐
                // read_resource 的 ui:// 探针：scope 过滤 + 资源策略门控 +
                // 已连接服务器；首个订阅成功者胜出。on-demand 睡眠服务器
                // 暂不参与（hold 机制未移植，见 runbook T20.10 未移植项）。
                if smart_scope {
                    return Err(Self::invalid_params(format!(
                        "Resource '{}' not found",
                        uri
                    )));
                }
                let filters = self.scope_filters(&scope, bearer.as_ref()).await;
                let all = crate::services::server_service::list_all()
                    .await
                    .unwrap_or_default();
                let mut forwarded = false;
                for f in &filters {
                    let name = &f.name;
                    if *name == crate::rag::service::BUILTIN_SERVER_NAME {
                        continue;
                    }
                    if all
                        .iter()
                        .find(|s| s.name == *name)
                        .map(|s| s.enabled)
                        .unwrap_or(true)
                        == false
                    {
                        continue;
                    }
                    if let Some(allowed) = &f.resources {
                        if !allowed.iter().any(|s| s == &uri) {
                            continue;
                        }
                    }
                    if let Ok(Some(cfg)) = crate::services::server_tool_config_service::get_config(
                        name, "resource", &uri,
                    )
                    .await
                    {
                        if !cfg.enabled {
                            continue;
                        }
                    }
                    let Some(st) = crate::mcp::pool::get_status(name).await else {
                        continue;
                    };
                    if !st.connected {
                        continue;
                    }
                    if crate::services::resource_subscription_forward::upstream_subscribe(name, &uri)
                        .await
                        .is_ok()
                    {
                        forwarded = true;
                        break;
                    }
                }
                if !forwarded {
                    return Err(Self::invalid_params(format!(
                        "Resource '{}' not found",
                        uri
                    )));
                }
            }
        }
        legacy_resource_subscribe(context.peer.clone(), uri).await;
        Ok(())
    }

    async fn unsubscribe(
        &self,
        request: rmcp::model::UnsubscribeRequestParams,
        context: RequestContext<RoleServer>,
    ) -> Result<(), rmcp::ErrorData> {
        legacy_resource_unsubscribe(&context.peer, request.uri.as_ref()).await;
        // T20.10：下游退订 → 上游引用计数递减（归零才向上游发退订）。
        crate::services::resource_subscription_forward::upstream_unsubscribe_any(
            request.uri.as_ref(),
        )
        .await;
        Ok(())
    }

    async fn list_prompts(
        &self,
        _request: Option<PaginatedRequestParams>,
        context: RequestContext<RoleServer>,
    ) -> Result<ListPromptsResult, rmcp::ErrorData> {
        let bearer = Self::bearer_from_ctx(&context).await?;
        let scope = Self::scope_from_ctx(&context);
        if crate::smart_routing::meta::is_smart_scope(scope.trim_start_matches('/').trim()) {
            let result = ListPromptsResult::with_all_items(Vec::new());
            // Origin #1277 parity: gateway-generated lists (prompts/resources/
            // $smart meta) never advertise a positive TTL — ttlMs 0.
            return Ok(if Self::is_2026_session(&context) {
                result
                    .with_ttl_ms(0)
                    .with_cache_scope(rmcp::model::CacheScope::Private)
            } else {
                result
            });
        }
        if !Self::builtin_visible_for_bearer(bearer.as_ref()).await {
            let result = ListPromptsResult::with_all_items(Vec::new());
            return Ok(result);
        }
        if !Self::builtin_in_scope(&scope).await {
            let result = ListPromptsResult::with_all_items(Vec::new());
            return Ok(result);
        }
        let prompt_sel = self.builtin_prompt_selection(&scope).await;
        let prompts = crate::services::prompt_service::list_all().await.unwrap_or_default();
        let mut list: Vec<Prompt> = prompts
            .into_iter()
            .filter(|p| p.enabled && builtin_allowed(&prompt_sel, &p.name))
            .map(|p| {
                let args: Option<Vec<PromptArgument>> = Some(
                    p.arguments
                        .into_iter()
                        .map(|a| {
                            PromptArgument::new(a.name)
                                .with_description(a.description.unwrap_or_default())
                                .with_required(a.required)
                        })
                        .collect(),
                );
                let mut pr = Prompt::new(p.name, Some(p.description.unwrap_or_default()), args);
                pr.title = p.title;
                pr
            })
            .collect();

        // #281 镜像：builtin 之后追加各可见服务器的上游 prompt。聚合链对齐
        // tools 面：scope_filters（bearer allowed_servers + 分组成员）→
        // #1399 policy → 命名（preserve 原名 / 多服务器加 display 前缀）。
        // 上游不按成员 tools allow-list 过滤 prompts（prompt 有独立配置面，
        // T18.2 接管 enabled/自定义描述），故此处不做 sf.tools 门。
        let policy = crate::services::tool_policy::get_tool_policy(
            {
                let sc = scope.trim_start_matches('/').trim();
                if sc.is_empty() { None } else { Some(sc) }
            },
            bearer.as_ref().map(|k| k.id.as_str()),
        )
        .await;
        let server_filters = self.scope_filters(&scope, bearer.as_ref()).await;
        let name_sep = name_separator().await;
        let use_prefix = server_filters.len() > 1;
        for sf in &server_filters {
            if sf.name == crate::rag::service::BUILTIN_SERVER_NAME {
                continue;
            }
            let Ok(ps) = pool::list_prompts_for(&sf.name).await else {
                continue;
            };
            // T18.2：serve 侧 prompt 配置消费（enabled 门 + 自定义描述，
            // item_type="prompt"）——激活前端 toggle/description 写路径。
            let ps = crate::services::server_tool_config_service::apply_prompt_filters(&sf.name, ps)
                .await
                .unwrap_or_else(|e| {
                    log::warn!("[{}] apply_prompt_filters failed: {}", sf.name, e);
                    Vec::new()
                });
            for p in ps {
                if policy.is_active()
                    && policy.authorize(&sf.name, Some(&p.name)).decision != "allow"
                {
                    continue;
                }
                let exposed_name = if sf.preserve_tool_names {
                    p.name.clone()
                } else if use_prefix {
                    format!("{}{}{}", sf.display_name(), name_sep, p.name)
                } else {
                    p.name.clone()
                };
                let mut pr = Prompt::new(
                    exposed_name,
                    p.description.clone(),
                    p.arguments.clone(),
                );
                pr.title = p.title.clone();
                list.push(pr);
            }
        }

        let result = ListPromptsResult::with_all_items(list);
        Ok(if Self::is_2026_session(&context) {
            result
                .with_ttl_ms(0)
                .with_cache_scope(rmcp::model::CacheScope::Private)
        } else {
            result
        })
    }

    async fn get_prompt(
        &self,
        request: GetPromptRequestParams,
        context: RequestContext<RoleServer>,
    ) -> Result<GetPromptResponse, rmcp::ErrorData> {
        let scope = Self::scope_from_ctx(&context);
        let name = request.name.to_string();
        // Bearer auth must be evaluated before any scope shortcut so an
        // invalid key surfaces 401 rather than a silent "not found" (auth
        // errors must not degrade to anonymous — round-9 F-3 parity).
        let bearer = Self::bearer_from_ctx(&context).await?;
        if !Self::builtin_visible_for_bearer(bearer.as_ref()).await {
            return Err(Self::invalid_params(format!("Prompt '{}' not found", name)));
        }
        // $smart scope: builtin prompts are not part of the smart meta-tool
        // surface — list_prompts returns empty here, so get must not serve
        // content the list hides (list/read gating parity).
        if crate::smart_routing::meta::is_smart_scope(scope.trim_start_matches('/').trim()) {
            return Err(Self::invalid_params(format!("Prompt '{}' not found", name)));
        }
        if !Self::builtin_in_scope(&scope).await {
            return Err(Self::invalid_params(format!("Prompt '{}' not found", name)));
        }
        let args: Value = Value::Object(request.arguments.clone().unwrap_or_default());
        let prompt_sel = self.builtin_prompt_selection(&scope).await;
        let prompt = crate::services::prompt_service::list_all()
            .await
            .ok()
            .and_then(|ps| {
                ps.into_iter()
                    .find(|p| p.enabled && p.name == name && builtin_allowed(&prompt_sel, &p.name))
            });
        match prompt {
            Some(p) => {
                // Required-arg validation: a missing arg would otherwise leak
                // the literal {{placeholder}} into LLM-bound content.
                crate::services::prompt_service::validate_required_args(&p.arguments, &args)
                    .map_err(Self::invalid_params)?;
                let text = crate::services::prompt_service::render_template(&p.template, &args);
                let mut gpr = GetPromptResult::default();
                gpr.description = p.description;
                gpr.messages = vec![PromptMessage::new_text(PromptRole::User, text)];
                Ok(gpr.into())
            }
            None => {
                // #281 镜像：builtin 未命中 → 上游 prompt 代理。解析持有
                // 服务器（对齐 list 的命名规则：原名 / display 前缀 /
                // preserve 原名），常驻走 pool、on-demand 走 on_demand
                // 路径（in_flight 守卫，#1921 桌面等价物）。$smart 已在
                // 上方短路；policy 与 list 同口径（list/read gating parity）。
                let policy = crate::services::tool_policy::get_tool_policy(
                    {
                        let sc = scope.trim_start_matches('/').trim();
                        if sc.is_empty() { None } else { Some(sc) }
                    },
                    bearer.as_ref().map(|k| k.id.as_str()),
                )
                .await;
                let server_filters = self.scope_filters(&scope, bearer.as_ref()).await;
                let name_sep = name_separator().await;
                let use_prefix = server_filters.len() > 1;
                for sf in &server_filters {
                    if sf.name == crate::rag::service::BUILTIN_SERVER_NAME {
                        continue;
                    }
                    if policy.is_active()
                        && policy.authorize(&sf.name, Some(&name)).decision != "allow"
                    {
                        continue;
                    }
                    let Ok(ps) = pool::list_prompts_for(&sf.name).await else {
                        continue;
                    };
                    // 命名解析：请求名可能是裸名（单服务器/preserve）或
                    // `{display}{sep}{name}` 前缀名（多服务器聚合面）。
                    let upstream_name = ps
                        .iter()
                        .find(|p| {
                            p.name == name
                                || (use_prefix
                                    && !sf.preserve_tool_names
                                    && format!("{}{}{}", sf.display_name(), name_sep, p.name)
                                        == name)
                        })
                        .map(|p| p.name.clone());
                    if let Some(un) = upstream_name {
                        // T18.2：disabled 的 prompt 不得经 get 旁路 list 的
                        // 隐藏（list/read gating parity）。
                        if !crate::services::server_tool_config_service::prompt_enabled(&sf.name, &un)
                            .await
                        {
                            continue;
                        }
                        return pool::call_prompt_for(&sf.name, &un, args)
                            .await
                            .map(|r| r.into())
                            .map_err(|e| Self::invalid_params(e.to_string()));
                    }
                }
                Err(Self::invalid_params(format!("Prompt '{}' not found", name)))
            }
        }
    }

    // ── Resources (builtin only) ────────────────────────────────────────

    async fn list_resources(
        &self,
        _request: Option<PaginatedRequestParams>,
        context: RequestContext<RoleServer>,
    ) -> Result<ListResourcesResult, rmcp::ErrorData> {
        let scope = Self::scope_from_ctx(&context);
        // Bearer auth must be evaluated before any scope shortcut so an
        // invalid key surfaces 401 rather than a silent empty list.
        let bearer = Self::bearer_from_ctx(&context).await?;
        if !Self::builtin_visible_for_bearer(bearer.as_ref()).await {
            let result = ListResourcesResult::with_all_items(Vec::new());
            return Ok(result);
        }
        if crate::smart_routing::meta::is_smart_scope(scope.trim_start_matches('/').trim()) {
            let result = ListResourcesResult::with_all_items(Vec::new());
            return Ok(if Self::is_2026_session(&context) {
                result
                    .with_ttl_ms(0)
                    .with_cache_scope(rmcp::model::CacheScope::Private)
            } else {
                result
            });
        }
        if !Self::builtin_in_scope(&scope).await {
            let result = ListResourcesResult::with_all_items(Vec::new());
            return Ok(result);
        }
        let resource_sel = self.builtin_resource_selection(&scope).await;
        let resources = crate::services::resource_service::list_all().await.unwrap_or_default();
        let mut list: Vec<rmcp::model::Resource> = resources
            .into_iter()
            .filter(|r| r.enabled && builtin_allowed(&resource_sel, &r.uri))
            .map(|r| {
                let mut res = rmcp::model::Resource::new(r.uri.clone(), r.name.clone().unwrap_or_default());
                res.description = Some(r.description.unwrap_or_default());
                res.mime_type = Some(r.mime_type);
                res
            })
            .collect();
        // 上游 handleListResourcesRequestImpl parity：聚合 scope 内上游
        // 服务器的已启用资源（Apps 能力客户端保留 _meta.ui，其余剥离——
        // ui 元数据按规范只面向宿主 UI 层）。
        let apps_client = context
            .peer
            .peer_info()
            .map(|info| crate::mcp::mcp_apps::has_mcp_apps_capability(Some(&info.capabilities)))
            .unwrap_or(false);
        let filters = self.scope_filters(&scope, bearer.as_ref()).await;
        for f in &filters {
            if f.name == crate::rag::service::BUILTIN_SERVER_NAME {
                continue;
            }
            let Ok(upstream) = crate::mcp::pool::list_upstream_resources(&f.name).await else {
                continue;
            };
            for mut res in upstream {
                // 与读取路径同口径（见下方 ui:// fallback 的门控）：分组成员
                // 的资源白名单 + 每资源禁用开关都必须约束列表面，否则受限
                // 分组广告全量目录（越界泄露 + list/read 矛盾）。
                if let Some(allowed) = &f.resources {
                    if !allowed.iter().any(|s| s == &res.uri) {
                        continue;
                    }
                }
                if let Ok(Some(cfg)) = crate::services::server_tool_config_service::get_config(
                    &f.name,
                    "resource",
                    &res.uri,
                )
                .await
                {
                    if !cfg.enabled {
                        continue;
                    }
                }
                if !apps_client {
                    Self::strip_mcp_apps_meta(&mut res);
                }
                list.push(res);
            }
        }
        let result = ListResourcesResult::with_all_items(list);
        Ok(if Self::is_2026_session(&context) {
            result
                .with_ttl_ms(0)
                .with_cache_scope(rmcp::model::CacheScope::Private)
        } else {
            result
        })
    }

    async fn read_resource(
        &self,
        request: ReadResourceRequestParams,
        context: RequestContext<RoleServer>,
    ) -> Result<ReadResourceResponse, rmcp::ErrorData> {
        let scope = Self::scope_from_ctx(&context);
        let uri = request.uri.clone();
        // Bearer auth must be evaluated before any scope shortcut so an
        // invalid key surfaces 401 rather than a silent "not found".
        let bearer = Self::bearer_from_ctx(&context).await?;
        if !Self::builtin_visible_for_bearer(bearer.as_ref()).await {
            return Err(Self::invalid_params(format!("Resource '{}' not found", uri)));
        }
        // $smart scope: builtin resources are not part of the smart meta-tool
        // surface — list_resources returns empty here, so read must not serve
        // content the list hides (list/read gating parity).
        if crate::smart_routing::meta::is_smart_scope(scope.trim_start_matches('/').trim()) {
            return Err(Self::invalid_params(format!("Resource '{}' not found", uri)));
        }
        // 上游 #1787：直连路由代理——URI 命中上游技能 manifest 时从 upstream
        // 读取（完整性校验）；未命中 → None，回退普通资源处理（上游 read()
        // 返回 None 的语义：catalog 失败不授权访问，仅普通资源处理器可继续
        // 鉴权该 URI）。
        if let Some(proxy) =
            self.direct_route_skills_proxy(&scope, bearer.as_ref(), &context).await
        {
            if let Some(result) = proxy.read(&uri).await {
                let value = result?;
                let contents: Vec<ResourceContents> = serde_json::from_value(
                    value.get("contents").cloned().unwrap_or(Value::Null),
                )
                .map_err(|e| Self::invalid_params(format!("invalid skill contents: {e}")))?;
                return Ok(ReadResourceResult::new(contents).into());
            }
        }
        // SEP-2640 技能资源（skill://mcphub/<dir>/...）：上游在 resources/read
        // 拦截技能 URI（isHostedSkillUri → readHostedSkillResource）。技能面
        // 自带 visible_skills 门控（viewer= bearer owner），smart scope 已在
        // 上方拒绝。二进制走 base64 blob，文本走 text contents。
        if uri.starts_with(crate::services::skill_mcp_tools::SKILL_URI_PREFIX) {
            let viewer = bearer
                .as_ref()
                .filter(|k| k.kind == "user")
                .map(|k| k.owner.clone());
            let scope_clean = scope.trim_start_matches('/').trim().to_string();
            let contents = crate::services::skill_mcp_tools::read_skill_resource(
                &uri,
                &scope_clean,
                viewer.as_deref(),
                bearer.as_ref(), // #1688②：bearer 是 owned Option<BearerKey>
            )
            .await
            .map_err(Self::invalid_params)?;
            return Ok(ReadResourceResult::new(vec![contents]).into());
        }
        // GHSA part 4 gates the BUILTIN lookup only — a ui:// dynamic widget
        // read must still reach the upstream fallback on non-builtin scopes
        // (policy-gated inside the loop below). The exemption covers ONLY the
        // early return: the builtin lookup itself stays scope-gated, or a
        // hub-registered `ui://` resource would be served from any scope
        // (selection helper returns allow-all there).
        let builtin_in_scope_now = Self::builtin_in_scope(&scope).await;
        if !builtin_in_scope_now && !uri.starts_with("ui://") {
            return Err(Self::invalid_params(format!("Resource '{}' not found", uri)));
        }
        let resource = if builtin_in_scope_now {
            let resource_sel = self.builtin_resource_selection(&scope).await;
            crate::services::resource_service::list_all()
                .await
                .ok()
                .and_then(|rs| {
                    rs.into_iter()
                        .find(|r| r.enabled && r.uri == uri && builtin_allowed(&resource_sel, &r.uri))
                })
        } else {
            None
        };
        match resource {
            Some(r) => {
                let result: ReadResourceResponse = ReadResourceResult::new(vec![ResourceContents::TextResourceContents {
                    uri: r.uri,
                    mime_type: Some(r.mime_type),
                    text: r.content,
                    meta: None,
                }])
                .into();
                // CacheableResult contract (2026-07-28): resources/read is a
                // cacheable list-shaped read like prompts/get — without
                // ttlMs/cacheScope a 2026 client never caches the content and
                // every read hits the hub again.
                Ok(if Self::is_2026_session(&context) {
                    match result {
                        ReadResourceResponse::Complete(res) => {
                            ReadResourceResponse::Complete(
                                res.with_ttl_ms(0)
                                    .with_cache_scope(rmcp::model::CacheScope::Private),
                            )
                        }
                        other => other,
                    }
                } else {
                    result
                })
            }
            None => {
                // MCP Apps #1303: dynamic `ui://` widget URIs are generated at
                // tool-call time and never appear in `resources/list`, so the
                // builtin miss is not final. Probe upstream candidates the
                // same way origin does: a single-server scope goes straight
                // to that server; group/multi-server scopes probe each
                // connected candidate in order and take the first that
                // answers. ($smart scopes already returned not-found above —
                // no ui:// reads through the meta surface.)
                if uri.starts_with("ui://") {
                    let mut filters = self.scope_filters(&scope, bearer.as_ref()).await;
                    // Stable probe order for the root scope (origin iterates
                    // its serverInfos in registration order) + disabled
                    // servers are never probed.
                    let all = crate::services::server_service::list_all()
                        .await
                        .unwrap_or_default();
                    if scope.trim_start_matches('/').trim().is_empty() {
                        filters.sort_by_key(|f| {
                            all.iter().position(|s| s.name == f.name).unwrap_or(usize::MAX)
                        });
                    }
                    filters.retain(|f| {
                        all.iter().find(|s| s.name == f.name).map(|s| s.enabled).unwrap_or(true)
                    });

                    for f in &filters {
                        let name = &f.name;
                        if *name == crate::rag::service::BUILTIN_SERVER_NAME {
                            continue;
                        }
                        // GHSA-vgj6-pm6x-8g97 parity (origin f0867d5 part 3):
                        // enforce resource policy BEFORE the ui:// fallback
                        // probe — a group's per-member resource selection and
                        // a per-server resource disablement must both gate
                        // dynamic widget reads, not just resources/list.
                        if let Some(allowed) = &f.resources {
                            if !allowed.iter().any(|s| s == &uri) {
                                continue;
                            }
                        }
                        if let Ok(Some(cfg)) = crate::services::server_tool_config_service::get_config(
                            name,
                            "resource",
                            &uri,
                        )
                        .await
                        {
                            if !cfg.enabled {
                                continue;
                            }
                        }
                        let Some(st) = pool::get_status(name).await else {
                            continue;
                        };
                        if !st.connected && !st.start_on_demand {
                            continue;
                        }
                        let read = if st.start_on_demand {
                            // Wake an idle on-demand upstream the same way the
                            // tool-call path does; the read holds its idle
                            // timer off for the whole duration (in_flight).
                            crate::mcp::on_demand::read_resource_on_demand(name, &uri).await
                        } else {
                            pool::read_resource(name, &uri).await
                        };
                        match read {
                            Ok(contents) => {
                                log::debug!(
                                    "[apps] ui:// resource '{}' served by upstream '{}'",
                                    uri, name
                                );
                                let result: ReadResourceResponse =
                                    ReadResourceResult::new(contents).into();
                                // Same CacheableResult contract as the builtin
                                // branch above (2026-07-28 resources/read).
                                return Ok(if Self::is_2026_session(&context) {
                                    match result {
                                        ReadResourceResponse::Complete(res) => {
                                            ReadResourceResponse::Complete(
                                                res.with_ttl_ms(0)
                                                    .with_cache_scope(rmcp::model::CacheScope::Private),
                                            )
                                        }
                                        other => other,
                                    }
                                } else {
                                    result
                                });
                            }
                            Err(e) => {
                                // This candidate doesn't own the resource (or
                                // failed to wake); try the next one. Probe
                                // details stay in debug logs only.
                                log::debug!(
                                    "[apps] ui:// probe '{}' on '{}' failed: {}",
                                    uri, name, e
                                );
                            }
                        }
                    }
                }
                Err(Self::invalid_params(format!("Resource '{}' not found", uri)))
            }
        }
    }

    // ── Tasks (SEP-2663 + 2025-11-25 snapshots) ─────────────────────────

    async fn get_task(
        &self,
        request: GetTaskParams,
        context: RequestContext<RoleServer>,
    ) -> Result<GetTaskResult, rmcp::ErrorData> {
        let scope = Self::scope_from_ctx(&context);
        // Auth-first (round-9 F-3 parity): evaluate bearer before any scope
        // shortcut so auth errors never degrade to a scope-gate message.
        let caller = Self::bearer_from_ctx(&context).await?.map(|k| k.id);
        // $smart scope has its own meta-tool surface — the global task store is
        // not reachable there (same gate as custom tasks/result|list paths).
        if crate::smart_routing::meta::is_smart_scope(scope.trim_start_matches('/').trim()) {
            return Err(ErrorData::new(
                ErrorCode::METHOD_NOT_FOUND,
                "tasks are not available on the $smart scope".to_string(),
                None,
            ));
        }
        // The hub's task store produces the wire shape directly (2026 ext or
        // 2025-11 snapshot); rmcp's DetailedTask cannot express both, so the
        // typed tasks/get serves rmcp-native clients from the same store via
        // serde round-trip when possible. Version split: legacy (2025-11)
        // sessions must receive the legacy field names (pollInterval/ttl) —
        // get_ext always emits 2026 names (pollIntervalMs/ttlMs), which a
        // legacy client would read as missing fields. Same modern gate as the
        // custom tasks/result|list paths.
        let modern = Self::is_2026_session(&context);
        let fetched = if modern {
            crate::services::mcp_tasks::get_ext(&request.task_id, caller.as_deref()).await
        } else {
            crate::services::mcp_tasks::get(&request.task_id, caller.as_deref()).await
        };
        match fetched {
            Some(mut t) => {
                // ⚠️ Typed round-trip limitation: rmcp 3.4.1's `Task` struct has
                // no legacy aliases (`ttl`/`pollInterval`) — a serde
                // from_value::<GetTaskResult> round-trip silently DROPS the
                // legacy field names and re-serializes `ttlMs: null`. Rename the
                // legacy keys to their modern counterparts BEFORE the round-trip
                // so the values survive (a legacy client reading typed tasks/get
                // sees the modern names it ignores; the authoritative legacy wire
                // shape remains tasks/result, which keeps pollInterval/ttl).
                if let Some(map) = t.as_object_mut() {
                    if let Some(ttl) = map.remove("ttl") {
                        map.entry("ttlMs".to_string()).or_insert(ttl);
                    }
                    if let Some(pi) = map.remove("pollInterval") {
                        map.entry("pollIntervalMs".to_string()).or_insert(pi);
                    }
                }
                serde_json::from_value::<GetTaskResult>(t)
                    .map_err(|e| Self::err(format!("task shape mismatch: {e}")))
            }
            None => Err(Self::invalid_params(format!(
                "Task '{}' not found",
                request.task_id
            ))),
        }
    }

    async fn update_task(
        &self,
        request: UpdateTaskParams,
        context: RequestContext<RoleServer>,
    ) -> Result<(), rmcp::ErrorData> {
        // Same $smart gate as get_task (global task store is not reachable on
        // the $smart scope). Auth-first: bearer before scope shortcut.
        let scope = Self::scope_from_ctx(&context);
        let caller = Self::bearer_from_ctx(&context).await?.map(|k| k.id);
        if crate::smart_routing::meta::is_smart_scope(scope.trim_start_matches('/').trim()) {
            return Err(ErrorData::new(
                ErrorCode::METHOD_NOT_FOUND,
                "tasks are not available on the $smart scope".to_string(),
                None,
            ));
        }
        crate::services::mcp_tasks::update_input(
            &request.task_id,
            serde_json::to_value(request.input_responses).unwrap_or_default(),
            caller.as_deref(),
        )
        .await
        .map_err(|(code, msg)| rmcp::ErrorData::new(ErrorCode(code), msg, None))
    }

    async fn cancel_task(
        &self,
        request: CancelTaskParams,
        context: RequestContext<RoleServer>,
    ) -> Result<(), rmcp::ErrorData> {
        // Same $smart gate as get_task (global task store is not reachable on
        // the $smart scope). Auth-first: bearer before scope shortcut.
        let scope = Self::scope_from_ctx(&context);
        let caller = Self::bearer_from_ctx(&context).await?.map(|k| k.id);
        if crate::smart_routing::meta::is_smart_scope(scope.trim_start_matches('/').trim()) {
            return Err(ErrorData::new(
                ErrorCode::METHOD_NOT_FOUND,
                "tasks are not available on the $smart scope".to_string(),
                None,
            ));
        }
        crate::services::mcp_tasks::cancel(&request.task_id, caller.as_deref())
            .await
            .map(|_| ())
            .map_err(|(code, msg)| rmcp::ErrorData::new(ErrorCode(code), msg, None))
    }

    // ─── 2026-07-28 subscriptions/listen (rmcp-native) ────────────────────
    //
    // The hub advertises listChanged for tools/prompts/resources in get_info
    // and pushes resource updates via subscription_hub, so the accepted
    // filter is simply the requested categories intersected with what this
    // server can deliver (all four). Returning None here would leave
    // subscriptions/listen unimplemented (rmcp default).

    fn accepted_subscription_filter(
        &self,
        requested: &rmcp::model::SubscriptionFilter,
    ) -> Option<rmcp::model::SubscriptionFilter> {
        // Advertise everything this hub can deliver: the three list_changed
        // lanes (declared in get_info) plus any requested resource URI (the
        // hub pushes resource updates for arbitrary URIs). The intersection
        // yields exactly the requested categories.
        let requested_uris = requested.resource_subscriptions.clone().unwrap_or_default();
        let advertised = rmcp::model::SubscriptionFilter::builder()
            .tools_list_changed()
            .prompts_list_changed()
            .resources_list_changed()
            .resource_subscriptions(requested_uris)
            .build();
        Some(advertised.intersection(requested))
    }

    async fn listen(
        &self,
        context: rmcp::service::SubscriptionContext,
    ) -> Result<(), rmcp::ErrorData> {
        use crate::services::subscription_hub::HubEvent;
        use rmcp::model::{ResourceUpdatedNotification, ResourceUpdatedNotificationParam, ServerNotification};
        let sink = context.sink().clone();
        // Local URI gate: the hub bus broadcasts resource updates for ALL uris
        // to every listener, but this sink's accepted filter only carries the
        // uris THIS subscriber requested — an out-of-filter send returns
        // Err(NotificationNotAccepted), which must NOT terminate the stream
        // (an unrelated client's resource update would otherwise kill this
        // subscription). Pre-filter locally and only skip the event.
        let accepted_uris = sink
            .accepted()
            .resource_subscriptions
            .clone()
            .unwrap_or_default();
        // Symmetric lane pre-filter: the sink's accepted filter is the
        // INTERSECTION of advertised and requested lanes — a client that
        // subscribed to a single lane must not receive the others (their send
        // would return Err(NotificationNotAccepted), which must NOT terminate
        // the stream — it is filter rejection, not transport death).
        let accepted_lanes = sink.accepted().clone();
        let lane_ok = |lane: Option<bool>| lane != Some(false);
        let mut rx = crate::services::subscription_hub::subscribe_events();
        loop {
            tokio::select! {
                _ = context.cancelled() => return Ok(()),
                ev = rx.recv() => match ev {
                    Ok(ev) => {
                        // The sink offers typed helpers for the three
                        // list_changed lanes; resource updates build the
                        // notification directly.
                        let result = match ev {
                            HubEvent::ToolsListChanged => {
                                if !lane_ok(accepted_lanes.tools_list_changed) { continue; }
                                sink.notify_tool_list_changed().await
                            }
                            HubEvent::PromptsListChanged => {
                                if !lane_ok(accepted_lanes.prompts_list_changed) { continue; }
                                sink.notify_prompt_list_changed().await
                            }
                            HubEvent::ResourcesListChanged => {
                                if !lane_ok(accepted_lanes.resources_list_changed) { continue; }
                                sink.notify_resource_list_changed().await
                            }
                            HubEvent::ResourceUpdated(uri) => {
                                if !accepted_uris.contains(&uri) {
                                    continue;
                                }
                                sink.send(ServerNotification::ResourceUpdatedNotification(
                                    ResourceUpdatedNotification::new(ResourceUpdatedNotificationParam::new(uri)),
                                )).await
                            }
                            // Task status push rides the tasks extension, not the
                            // core subscription sink (filter has no taskIds lane).
                            HubEvent::TaskStatus(_) => continue,
                        };
                        // A send failure here means the stream itself is gone
                        // (client disconnected / transport closed) — terminate
                        // this forwarder. Filter rejections
                        // (NotificationNotAccepted / UnsupportedNotification)
                        // are NOT transport errors: skip the event and keep
                        // the subscription alive.
                        if result.is_err() {
                            use rmcp::service::SubscriptionSendError;
                            let e = result.unwrap_err();
                            match e {
                                SubscriptionSendError::NotificationNotAccepted(_)
                                | SubscriptionSendError::UnsupportedNotification(_) => continue,
                                _ => return Ok(()),
                            }
                        }
                    }
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(n)) => {
                        // Dropped notifications: the client's CacheableResult
                        // ttl (30s) self-heals the cache, but record the loss.
                        crate::services::app_logger::log_to_db(
                            "warn",
                            &format!("[rmcp] subscription listener lagged, {} notifications dropped", n),
                        );
                        continue;
                    }
                    Err(tokio::sync::broadcast::error::RecvError::Closed) => return Ok(()),
                }
            }
        }
    }

    // tasks/result, tasks/list ride the custom path (tasks/get is typed).

    async fn on_custom_request(
        &self,
        request: CustomRequest,
        _context: RequestContext<RoleServer>,
    ) -> Result<CustomResult, rmcp::ErrorData> {
        let scope = Self::scope_from_ctx(&_context);
        // Stateless gate: $smart scope only. 2026 clients DO get tasks/get|
        // result|list|cancel (modern field names per the R158 fix); the 2026
        // extension redesign did not delete them.
        let stateless = crate::smart_routing::meta::is_smart_scope(scope.trim_start_matches('/').trim());
        // 2026-07-28 sessions speak the extension task field names
        // (pollIntervalMs/ttlMs) in tasks/list and working-state tasks/result
        // snapshots — legacy sessions keep the 2025-11 core names.
        let modern = Self::is_2026_session(&_context);
        // Auth error (not "no key") propagates rather than downgrading to
        // anonymous caller (review round 9 F-3).
        let caller = match Self::bearer_from_ctx(&_context).await {
            Ok(k) => k.map(|key| key.id),
            Err(e) => return Err(e),
        };
        if let Some(r) = self
            .handle_custom_tasks(&request.method, request.params.clone(), stateless, modern, caller.as_deref())
            .await
        {
            return r;
        }
        // 上游 #1606（SEP-2640）：resources/directory/read —— 技能目录分页读取。
        // 上游 mcpSkills.registerSkillHandlers：原生 skills 协议面
        // （skills/list、skills/get）。native/both 投递 + 发布模型过滤。
        if request.method == "skills/list" || request.method == "skills/get" {
            let params = request.params.clone().unwrap_or(Value::Null);
            let key = Self::bearer_from_ctx(&_context).await?;
            // 上游 #1787：直连路由代理分支——代理激活时完全替代本地目录
            // （上游 skillsDelivery 'off' 语义：绝不以本地目录顶替缺失的
            // upstream 能力，反之亦然）。
            if let Some(proxy) =
                self.direct_route_skills_proxy(&scope, key.as_ref(), &_context).await
            {
                return match request.method.as_str() {
                    "skills/list" => {
                        let cursor = params.get("cursor").and_then(|v| v.as_str());
                        proxy.list(cursor).await.map(CustomResult::new)
                    }
                    _ => {
                        let uri = params.get("uri").and_then(|v| v.as_str()).unwrap_or("");
                        if uri.is_empty() {
                            Err(rmcp::ErrorData::new(
                                ErrorCode::INVALID_PARAMS,
                                "skills/get requires a uri",
                                None,
                            ))
                        } else {
                            proxy.get(uri).await.map(CustomResult::new)
                        }
                    }
                };
            }
            let viewer = key
                .as_ref()
                .filter(|k| k.kind == "user")
                .map(|k| k.owner.clone());
            let scope = Self::scope_from_ctx(&_context);
            return match request.method.as_str() {
                "skills/list" => {
                    let cursor = params.get("cursor").and_then(|v| v.as_str());
                    match crate::services::skill_mcp_tools::native_skills_list(
                        &scope,
                        viewer.as_deref(),
                        cursor,
                    )
                    .await
                    {
                        Ok(payload) => Ok(CustomResult::new(payload)),
                        Err(e) => Err(rmcp::ErrorData::new(
                            if e.starts_with("Native skills are not enabled") {
                                ErrorCode::INVALID_PARAMS
                            } else {
                                ErrorCode::INTERNAL_ERROR
                            },
                            e,
                            None,
                        )),
                    }
                }
                _ => {
                    let uri = params.get("uri").and_then(|v| v.as_str()).unwrap_or("");
                    match crate::services::skill_mcp_tools::native_skills_get(
                        uri,
                        &scope,
                        viewer.as_deref(),
                    )
                    .await
                    {
                        Ok(payload) => Ok(CustomResult::new(payload)),
                        Err(e) => Err(rmcp::ErrorData::new(
                            if e == "Unknown Skill or resource"
                                || e.starts_with("Native skills are not enabled")
                            {
                                ErrorCode::INVALID_PARAMS
                            } else {
                                ErrorCode::INTERNAL_ERROR
                            },
                            e,
                            None,
                        )),
                    }
                }
            };
        }
        if request.method == "resources/directory/read" {
            let params = request.params.clone().unwrap_or(Value::Null);
            let uri = params.get("uri").and_then(|v| v.as_str()).unwrap_or("");
            let cursor = params.get("cursor").and_then(|v| v.as_str());
            // Bearer 门控与 read_resource 同口径：鉴权失败直接拒绝。
            if let Err(e) = Self::bearer_from_ctx(&_context).await {
                return Err(e);
            }
            // 发布模型门禁：按当前路由 scope 过滤可枚举的技能（BUG 12）。
            let scope = Self::scope_from_ctx(&_context);
            let key = Self::bearer_from_ctx(&_context).await?;
            // 上游 #1787：直连路由代理分支（同 skills/list|get）。
            if let Some(proxy) =
                self.direct_route_skills_proxy(&scope, key.as_ref(), &_context).await
            {
                return proxy.read_directory(uri, cursor).await.map(CustomResult::new);
            }
            return match crate::services::skill_mcp_tools::read_skill_directory(
                uri,
                cursor,
                &scope,
                crate::services::skill_mcp_tools::SkillSurface::Http,
                key.as_ref()
                    .filter(|k| k.kind == "user")
                    .map(|k| k.owner.as_str()),
            )
            .await
            {
                Ok(payload) => Ok(CustomResult::new(payload)),
                Err(e) => Err(rmcp::ErrorData::new(
                    if e == "Invalid cursor" { ErrorCode::INVALID_PARAMS } else { ErrorCode::INTERNAL_ERROR },
                    e,
                    None,
                )),
            };
        }
        Err(rmcp::ErrorData::new(ErrorCode::METHOD_NOT_FOUND, request.method.clone(), None))
    }
}


#[cfg(test)]
mod group_tool_names_tests {
    use super::assert_valid_group_tool_names;

    #[test]
    fn unique_names_pass() {
        assert!(assert_valid_group_tool_names(&["a", "b", "c"]).is_ok());
    }

    #[test]
    fn duplicate_name_is_ambiguous() {
        let err = assert_valid_group_tool_names(&["a", "b", "a"]).unwrap_err();
        assert_eq!(
            err,
            "Ambiguous group tool name 'a'; use a server prefix to disambiguate"
        );
    }

    #[test]
    fn meta_tool_collision_is_refused() {
        for meta in ["smart_route_search", "smart_route_describe", "smart_route_call"] {
            let err = assert_valid_group_tool_names(&[meta]).unwrap_err();
            assert_eq!(
                err,
                "Original tool names must not collide with Smart Routing meta-tools"
            );
        }
    }
}

#[cfg(test)]
mod native_notify_tests {
    use super::*;
    use rmcp::service::RoleClient;
    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};

    #[derive(Clone)]
    struct ProbeClient {
        tool_changes: Arc<AtomicUsize>,
        prompt_changes: Arc<AtomicUsize>,
        resource_changes: Arc<AtomicUsize>,
        seen: Arc<tokio::sync::Notify>,
    }

    impl rmcp::ClientHandler for ProbeClient {
        fn on_tool_list_changed(
            &self,
            _context: NotificationContext<RoleClient>,
        ) -> impl std::future::Future<Output = ()> + std::marker::Send + '_ {
            self.tool_changes.fetch_add(1, Ordering::SeqCst);
            self.seen.notify_one();
            std::future::ready(())
        }
        fn on_prompt_list_changed(
            &self,
            _context: NotificationContext<RoleClient>,
        ) -> impl std::future::Future<Output = ()> + std::marker::Send + '_ {
            self.prompt_changes.fetch_add(1, Ordering::SeqCst);
            self.seen.notify_one();
            std::future::ready(())
        }
        fn on_resource_list_changed(
            &self,
            _context: NotificationContext<RoleClient>,
        ) -> impl std::future::Future<Output = ()> + std::marker::Send + '_ {
            self.resource_changes.fetch_add(1, Ordering::SeqCst);
            self.seen.notify_one();
            std::future::ready(())
        }
    }

    #[tokio::test]
    async fn native_list_changed_fans_out_to_registered_peers() {
        let server = HubBridge::new();
        let client = ProbeClient {
            tool_changes: Arc::new(AtomicUsize::new(0)),
            prompt_changes: Arc::new(AtomicUsize::new(0)),
            resource_changes: Arc::new(AtomicUsize::new(0)),
            seen: Arc::new(tokio::sync::Notify::new()),
        };

        let (server_transport, client_transport) = tokio::io::duplex(4096);
        let _server_handle = tokio::spawn(async move {
            use rmcp::ServiceExt;
            server.serve(server_transport).await
        });
        use rmcp::ServiceExt as _;
        let client_service = client.clone().serve(client_transport).await.unwrap();
        let _ = client_service.peer().peer_info().expect("client initialized");
        // Wait for the server side to register our peer (NATIVE_PEERS) by
        // polling instead of a fixed sleep — a slow CI machine could miss the
        // registration window entirely and silently drop all three notifies.
        // Registration happens on notifications/initialized, so a no-op
        // list_changed probe arriving on the peer means we're registered.
        let reg_deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(5);
        loop {
            let registered = match NATIVE_PEERS.get() {
                Some(rw) => {
                    let peers = rw.read().await;
                    !peers.is_empty()
                }
                None => false,
            };
            if registered
                || tokio::time::Instant::now() >= reg_deadline
            {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(25)).await;
        }

        spawn_native_notify("tools");
        spawn_native_notify("prompts");
        spawn_native_notify("resources");

        // Poll counters: Notify permits don't accumulate, so 3 rapid
        // notifications can leave waiters stuck. Counters are the truth.
        let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(5);
        loop {
            let t = client.tool_changes.load(Ordering::SeqCst);
            let p = client.prompt_changes.load(Ordering::SeqCst);
            let r = client.resource_changes.load(Ordering::SeqCst);
            if t >= 1 && p >= 1 && r >= 1 {
                break;
            }
            assert!(
                tokio::time::Instant::now() < deadline,
                "timed out: tools={t} prompts={p} resources={r}"
            );
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }

        // >= 1 not == 1: NATIVE_PEERS is process-global and cargo runs test
        // modules in parallel — subscription_hub's notify tests can fan out
        // extra notifications to this probe concurrently (exact-count would
        // flake).
        assert!(client.tool_changes.load(Ordering::SeqCst) >= 1, "tools/list_changed");
        assert!(client.prompt_changes.load(Ordering::SeqCst) >= 1, "prompts/list_changed");
        assert!(client.resource_changes.load(Ordering::SeqCst) >= 1, "resources/list_changed");
        client_service.cancel().await;
    }
}

#[cfg(test)]
mod upstream_meta_tests {
    use super::*;
    use rmcp::model::{MetaObject, RequestMetaObject};
    use std::collections::BTreeMap;

    #[test]
    fn upstream_meta_passthrough_keeps_request_meta() {
        let mut m = serde_json::Map::new();
        m.insert("traceparent".to_string(), json!("00-trace-span-01"));
        let mut params = CallToolRequestParams::new("tool_a");
        params.meta = Some(RequestMetaObject(MetaObject(m)));
        let out = HubBridge::upstream_meta_from(&params);
        assert_eq!(out["traceparent"], json!("00-trace-span-01"));
    }

    #[test]
    fn upstream_meta_merges_input_responses_and_request_state() {
        let mut responses: BTreeMap<String, Value> = BTreeMap::new();
        responses.insert("req-1".to_string(), json!({"value": 42}));
        let mut params = CallToolRequestParams::new("tool_a");
        params.input_responses = Some(responses);
        params.request_state = Some("state-xyz".to_string());
        let out = HubBridge::upstream_meta_from(&params);
        assert_eq!(out["io.modelcontextprotocol/inputResponses"]["req-1"]["value"], json!(42));
        assert_eq!(out["io.modelcontextprotocol/requestState"], json!("state-xyz"));
    }

    #[test]
    fn upstream_meta_without_any_meta_is_empty_object() {
        let params = CallToolRequestParams::new("tool_a");
        let out = HubBridge::upstream_meta_from(&params);
        assert!(out.as_object().is_some_and(|o| o.is_empty()));
    }

    /// Pin-gate semantics via the pure core of `pinned_tools_for_scope`:
    /// Gate active = non-empty pin registry. Selection narrowing, string
    /// members, missing names and empty pin vectors must behave exactly as the
    /// call/list parity contract requires.
    #[test]
    fn group_member_pins_selection_and_gate_semantics() {
        // Object members with pinnedTools: kept, narrowed by `tools` selection.
        let members = vec![
            json!({"name": "s-a", "tools": ["t1", "t2"], "pinnedTools": ["t1", "t3"]}),
            json!({"name": "s-b", "pinnedTools": ["px"]}),
        ];
        let out = HubBridge::group_member_pins(&members);
        assert_eq!(out, vec![("s-a".to_string(), vec!["t1".to_string()]),
                             ("s-b".to_string(), vec!["px".to_string()])]);

        // Selection narrowing to empty ⇒ the member contributes nothing (a
        // pinned-but-unselected tool must NOT make the gate active).
        let empty_sel = vec![json!({"name": "s", "tools": [], "pinnedTools": ["t1"]})];
        assert!(HubBridge::group_member_pins(&empty_sel).is_empty());

        // Plain string member (origin string[] shape): no pinnedTools object.
        let strings = vec![json!("s-a"), json!({"name": "s-c"})];
        assert!(HubBridge::group_member_pins(&strings).is_empty());

        // Empty pinnedTools ⇒ gate-inactive for that member.
        let empty_pins = vec![json!({"name": "s", "pinnedTools": []})];
        assert!(HubBridge::group_member_pins(&empty_pins).is_empty());
    }
}

#[cfg(test)]
mod t181_bridge_prompt_tests {
    use super::*;

    /// T18.1 双源面单元验证（不构造完整 rmcp RequestContext——聚合链的
    /// 输入面拆开验证）：①scope→filter 解析含组内服务器；②$smart scope
    /// 的 bridge 短路语义保持（list/get 都排除 prompt）；③pool 缓存 +
    /// 配置门组合出最终可见集。
    #[tokio::test]
    async fn dual_source_visible_set_composition() {
        crate::db::ensure_test_pool().await;
        let suffix = uuid::Uuid::new_v4().simple().to_string();
        // ① 建组（组名 = scope），成员为 e2e 服务器。
        let srv = format!("e2e-br-{suffix}");
        let group_name = format!("grp-br-{suffix}");
        let script = "/tmp/mcp_prompt_e2e/server.py";
        if !std::path::Path::new(script).exists() {
            return;
        }
        crate::services::server_service::add_server_service(
            serde_json::from_value(serde_json::json!({
                "name": srv, "type": "stdio", "command": "python3",
                "args": [script], "enabled": false
            }))
            .unwrap(),
            &crate::services::data_scope::DataPrincipal::admin(),
        )
        .await
        .unwrap();
        crate::services::group_service::add_group_service(
            crate::models::group::GroupPayload {
                name: group_name.clone(),
                description: None,
                instructions: None,
                servers: vec![serde_json::json!({"name": srv, "tools": "all"})],
                owner: None,
                visibility: None,
                shared_with_users: None,
                shared_with_user_groups: None,
                skills_delivery: None,
                plugin_name: None,
            },
            &crate::services::data_scope::DataPrincipal::admin(),
        )
        .await
        .unwrap();

        // ② pool 缓存注入（真实 stdio 客户端）。
        let mut transport = crate::mcp::rmcp_stdio_transport::RmcpStdioTransport::new(
            srv.clone(),
            "python3".to_string(),
            vec![script.to_string()],
            std::collections::HashMap::new(),
        );
        crate::mcp::client::McpTransport::connect(&mut transport)
            .await
            .expect("handshake");
        let client = std::sync::Arc::new(tokio::sync::Mutex::new(
            crate::mcp::client::McpClient::new(srv.clone(), Box::new(transport)),
        ));
        let prompts = client.lock().await.list_prompts().await.expect("upstream list");
        assert_eq!(prompts.len(), 2, "fixture server has 2 prompts");
        let status = crate::models::server::ServerStatus {
            name: srv.clone(), connected: true, starting: false, start_on_demand: false,
            tool_count: 0, error: None, last_connected: None, server_version: None, protocol_version: None, server_info_name: None, capability_summary: None,
        };
        crate::mcp::pool::pool().write().await.insert(
            srv.clone(),
            crate::mcp::pool::PoolEntry {
                client: Some(client), status, tools: vec![], prompts,
                per_session_client: false, start_on_demand: false, is_remote: false,
            },
        );

        // ③ scope 过滤：组 scope 解析到该服务器。
        let filters = mcp_scope_server_filters(&format!("/{group_name}")).await;
        assert!(
            filters.iter().any(|f| f.name == srv),
            "group scope must resolve to the member server"
        );

        // ④ 配置门组合：disable "greet" → 可见集只剩 farewell。
        crate::services::server_tool_config_service::upsert(
            &crate::models::server_tool_config::ServerToolConfigPayload {
                server_name: srv.clone(),
                item_type: "prompt".to_string(),
                item_name: "greet".to_string(),
                enabled: false,
                description: None,
                pinned: None,
            },
        )
        .await
        .unwrap();
        let ps = crate::mcp::pool::list_prompts_for(&srv).await.unwrap();
        let visible = crate::services::server_tool_config_service::apply_prompt_filters(&srv, ps)
            .await
            .unwrap();
        let names: Vec<&str> = visible.iter().map(|p| p.name.as_str()).collect();
        assert_eq!(names, vec!["farewell"], "config gate must hide 'greet' from the composed set");

        // ⑤ $smart 排除语义：bridge 两个 handler 的 is_smart_scope 短路
        // 条件对 prompt 类请求保持成立。
        assert!(crate::smart_routing::meta::is_smart_scope("$smart"));
        assert!(crate::smart_routing::meta::is_smart_scope("$smart/thing"));

        // 清理
        crate::mcp::pool::pool().write().await.remove(&srv);
        let _ = crate::services::group_service::delete_group_service(
            &group_name,
            &crate::services::data_scope::DataPrincipal::admin(),
        )
        .await;
        let _ = sqlx::query("DELETE FROM server_tool_config WHERE server_name = ?")
            .bind(&srv)
            .execute(crate::db::pool())
            .await;
        let _ = sqlx::query("DELETE FROM servers WHERE name = ?")
            .bind(&srv)
            .execute(crate::db::pool())
            .await;
    }
}
