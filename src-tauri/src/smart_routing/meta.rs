//! Smart Routing meta tools (`smart_route_search` / `smart_route_describe` / `smart_route_call`)
//! served on the `$smart` and `$smart/{group}` MCP scopes. Description text is
//! origin-verbatim (`smartRoutingService.ts`) so LLM clients see the same
//! workflow prompts; the search itself is the desktop hybrid retrieval.

use serde_json::{json, Value};

use super::index;
use super::models;
use super::search;

/// True for `$smart` and `$smart/{group}` scopes.
pub fn is_smart_scope(scope_clean: &str) -> bool {
    scope_clean == "$smart" || scope_clean.starts_with("$smart/")
}

fn target_group(scope_clean: &str) -> Option<String> {
    scope_clean
        .strip_prefix("$smart/")
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

/// Gate for every `$smart` access point: when Smart Routing is disabled (or
/// the shared model runtime is down), return a bilingual "how to enable"
/// message instead of a bare protocol error. The MCP layer wraps it in a
/// JSON-RPC error; the REST layer returns it as an HTTP 403 JSON body.
pub async fn not_ready_message() -> Option<String> {
    let settings = models::get_settings().await;
    if !settings.enabled {
        return Some(
            "Smart Routing 未开启（Smart Routing is not enabled）。\
             请在 设置 → Smart Routing（智能路由）打开开关后重试 / \
             Enable it in Settings → Smart Routing, then retry."
                .to_string(),
        );
    }
    if !crate::mv::is_running() {
        return Some(
            "Smart Routing 已开启但本地模型未运行（model runtime not running）。\
             请在 设置 → 模型和向量 查看模型状态，或重启应用后重试 / \
             Check the model status in Settings → Model & Vector, or restart the app."
                .to_string(),
        );
    }
    None
}

/// Compute the scope: allowed servers (group filter applied when scoped) +
/// the origin-formatted description/servers list for the meta tool prompts.
pub async fn compute_scope(scope_clean: &str) -> (String, String, Option<Vec<String>>) {
    compute_scope_with(scope_clean, None).await
}

/// Like `compute_scope`, but with an optional bearer-key server allow-list
/// applied BEFORE the servers list is formatted — the meta tool descriptions
/// must not leak server names the bearer key cannot access.
pub async fn compute_scope_with(
    scope_clean: &str,
    bearer_allowed: Option<Vec<String>>,
) -> (String, String, Option<Vec<String>>) {
    let description_mode = crate::services::config_service::get()
        .await
        .ok()
        .and_then(|c| {
            c.get("smartRouting")
                .and_then(|r| r.get("serverDescriptionMode"))
                .and_then(|v| v.as_str())
                .map(str::to_string)
        })
        .unwrap_or_else(|| "names".to_string());

    let target = target_group(scope_clean);
    let mut allowed: Vec<String> = crate::mcp::pool::get_all_statuses()
        .await
        .into_iter()
        // Sleeping on-demand servers keep their cached tools discoverable —
        // same rule as the global scope filter and reindex_all
        // (connected || start_on_demand); pool::call_tool wakes them on demand.
        .filter(|s| s.connected || s.start_on_demand)
        .map(|s| s.name)
        .collect();
    // The builtin "mcphub-desktop" server is virtual (no pool entry) — add it
    // when its tools are live (RAG enabled). Without this, a $smart/{builtin}
    // scope retains against a list that doesn't contain the name → empty
    // allowed → zero search results, and global searches would never surface
    // its rag_* tools to resolve_tool either.
    if crate::rag::service::builtin_server_active() {
        allowed.push(crate::rag::service::BUILTIN_SERVER_NAME.to_string());
    }
    if let Some(g) = &target {
        // Group scope: retain only the group's members (group servers are
        // `{ "name": ... }` entries, same as http_server's extract_server_names).
        let mut matched = false;
        if let Ok(groups) = crate::services::group_service::list_all().await {
            if let Some(grp) = groups.iter().find(|gr| &gr.name == g || &gr.id == g) {
                allowed.retain(|s| {
                    grp.servers.iter().any(|sv| {
                        sv.get("name").and_then(|n| n.as_str()) == Some(s.as_str())
                    })
                });
                matched = true;
            }
        }
        // Single-server scope ($smart/{serverName}): retain just that server.
        // NOT matching a group falls through here — otherwise the allowed set
        // would stay "all connected servers" and the single-server scope would
        // silently degrade to a global search (observed with $smart/mcphub-desktop).
        if !matched {
            allowed.retain(|s| s == g);
        }
    }
    if let Some(keys_allowed) = &bearer_allowed {
        allowed.retain(|s| keys_allowed.contains(s));
    }
    // Bearer access control is applied by the caller (http_server) on the
    // returned list where relevant; here we keep the scope-level view.

    let servers_list = format_servers_list(&allowed, description_mode == "full").await;

    let scope_description = match &target {
        Some(g) => format!("servers in the \"{g}\" group"),
        None => "all available servers".to_string(),
    };
    (scope_description, servers_list, Some(allowed))
}

/// Format the "Available servers" list for the meta tool descriptions.
/// `full` mode = one `- name: description` line per server; otherwise a
/// comma-separated names list. Shared by compute_scope and the bearer-aware
/// tools/list rewrite in http_server.
pub async fn format_servers_list(allowed: &[String], full: bool) -> String {
    if !full {
        return allowed.join(", ");
    }
    let mut lines: Vec<String> = Vec::new();
    for name in allowed {
        let desc = crate::services::server_service::get_by_name(name)
            .await
            .ok()
            .flatten()
            .and_then(|c| c.description)
            .unwrap_or_default();
        let desc = desc.trim().split_whitespace().collect::<Vec<_>>().join(" ");
        if desc.is_empty() {
            lines.push(format!("- {name}"));
        } else {
            lines.push(format!("- {name}: {desc}"));
        }
    }
    if lines.is_empty() {
        String::new()
    } else {
        format!("\n{}", lines.join("\n"))
    }
}

/// Origin #1234 `describeFullSchemaTopN`: sentence telling the model which
/// search_tools hits come without an inputSchema (without the leading blank
/// line). Shared by the meta-tool description and the result guideline so the
/// N=0 / N=1 wordings stay in sync.
fn describe_full_schema_top_n(full_schema_top_n: u32, lang: &str) -> String {
    crate::services::tool_i18n::schema_note_full_schema_top_n(full_schema_top_n, lang)
}

/// Trimmed-results guideline (origin #1234) including the localized schema
/// note. Reads the tool language internally so call sites cannot hardcode
/// one — the seam itself is unit-tested under the lang lock.
fn trimmed_results_guideline(full_schema_top_n: u32) -> String {
    format!(
        "Found relevant tools, most relevant first. {}. If these tools don't match exactly what you need, try another search with more specific keywords.",
        describe_full_schema_top_n(
            full_schema_top_n,
            &crate::services::tool_i18n::current_tool_language()
        )
    )
}

/// Build the meta tool definitions (origin `buildSmartRoutingMetaTools`).
/// `full_schema_top_n` (origin #1234) only applies to standard mode: when
/// set, search_tools says which hits lack a schema and describe_tool is
/// listed so the model can fetch it. None keeps the standard mode's two
/// tools as they were.
pub fn build_meta_tools(
    scope_description: &str,
    servers_list: &str,
    progressive: bool,
    full_schema_top_n: Option<u32>,
) -> Vec<Value> {
    use crate::services::tool_i18n as ti;
    let lang = ti::current_tool_language();
    if progressive {
        vec![
            json!({
                "name": "smart_route_search",
                "description": ti::smart_route_search_desc(&lang, true, &scope_description, &servers_list, ""),
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "query": {"type": "string", "description": ti::prop_description("smart_query", &lang),},
                        "limit": {"type": "integer", "description": ti::prop_description("smart_limit", &lang), "default": 10}
                    },
                    "required": ["query"]
                },
                "annotations": {"title": ti::smart_tool_title("search", &lang), "readOnlyHint": true}
            }),
            json!({
                "name": "smart_route_describe",
                "description": ti::smart_route_describe_desc(&lang, true),
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "toolName": {"type": "string", "description": ti::prop_description("smart_tool_name_describe", &lang),}
                    },
                    "required": ["toolName"]
                },
                "annotations": {"title": ti::smart_tool_title("describe", &lang), "readOnlyHint": true}
            }),
            json!({
                "name": "smart_route_call",
                "description": ti::smart_route_call_desc(&lang, true),
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "toolName": {"type": "string", "description": ti::prop_description("smart_tool_name_call", &lang),},
                        "arguments": {"type": "object", "additionalProperties": true, "description": ti::prop_description("smart_arguments_full", &lang),}
                    },
                    "required": ["toolName"]
                },
                "annotations": {"title": ti::smart_tool_title("call", &lang), "openWorldHint": true}
            }),
        ]
    } else {
        // Standard mode: search_tools returns the full schema for the top N
        // hits when full_schema_top_n is set; describe_tool is listed so the
        // model can fetch schemas for the trimmed results (origin #1234).
        let schema_note = full_schema_top_n
            .map(|n| format!("\n\n{}", describe_full_schema_top_n(n, &lang)))
            .unwrap_or_default();
        let mut tools = vec![
            json!({
                "name": "smart_route_search",
                "description": ti::smart_route_search_desc(&lang, false, &scope_description, &servers_list, &schema_note),
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "query": {"type": "string", "description": ti::prop_description("smart_query", &lang),},
                        "limit": {"type": "integer", "description": ti::prop_description("smart_limit", &lang), "default": 10}
                    },
                    "required": ["query"]
                },
                "annotations": {"title": ti::smart_tool_title("search", &lang), "readOnlyHint": true}
            }),
        ];
        if full_schema_top_n.is_some() {
            tools.push(json!({
                "name": "smart_route_describe",
                "description": ti::smart_route_describe_desc(&lang, false),
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "toolName": {"type": "string", "description": ti::prop_description("smart_tool_name_describe", &lang),}
                    },
                    "required": ["toolName"]
                },
                "annotations": {"title": ti::smart_tool_title("describe", &lang), "readOnlyHint": true}
            }));
        }
        tools.push(json!({
            "name": "smart_route_call",
                "description": ti::smart_route_call_desc(&lang, false),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "toolName": {"type": "string", "description": ti::prop_description("smart_tool_name_call", &lang),},
                    "arguments": {"type": "object", "additionalProperties": true, "description": ti::prop_description("smart_arguments", &lang),}
                },
                "required": ["toolName"]
            },
            "annotations": {"title": ti::smart_tool_title("call", &lang), "openWorldHint": true}
        }));
        tools
    }
}

fn text_response(payload: Value) -> Value {
    // Pretty-print: the text lands in UI test dialogs and MCP client logs —
    // a single escaped line is unreadable; 2-space JSON is the norm.
    json!({"content": [{"type": "text", "text": serde_json::to_string_pretty(&payload).unwrap_or_default()}]})
}

/// Origin #1286 `buildModelFacingTool` fields extension: given the tool's
/// metadata object (as indexed) and the configured field whitelist, return the
/// extra JSON fields to include next to name/description/inputSchema/serverName.
/// Unknown/absent fields are skipped; metadata is the indexed copy, so only
/// fields the index captured can appear.
fn optional_tool_fields(metadata: Option<&serde_json::Value>, fields: &[String]) -> Vec<(String, serde_json::Value)> {
    let mut out = Vec::new();
    if fields.is_empty() {
        return out;
    }
    let Some(meta) = metadata else { return out };
    for f in fields {
        let key = match f.as_str() {
            "title" => "title",
            "annotations" => "annotations",
            "outputSchema" => "outputSchema",
            "execution" => "execution",
            "icons" => "icons",
            "_meta" => "_meta",
            _ => continue,
        };
        if let Some(v) = meta.get(key) {
            if !v.is_null() {
                out.push((key.to_string(), v.clone()));
            }
        }
    }
    out
}

/// Same field selection for the describe_tool path, sourced from the live
/// `Tool` definition. The desktop Tool model carries only annotations and
/// output_schema of the optional fields (no title/execution/icons/_meta from
/// upstream) — those silently drop out, matching origin's `!== undefined`
/// filter.
fn attach_optional_fields_from_tool(
    mut entry: serde_json::Value,
    t: &crate::models::server::Tool,
    fields: &[String],
) -> serde_json::Value {
    if fields.is_empty() {
        return entry;
    }
    let meta = serde_json::json!({
        "annotations": t.annotations,
        "outputSchema": t.output_schema,
        "title": t.title,
        "execution": t.execution,
        "icons": t.icons,
        "_meta": t.meta,
    });
    if let Some(obj) = entry.as_object_mut() {
        for (k, v) in optional_tool_fields(Some(&meta), fields) {
            obj.insert(k, v);
        }
    }
    entry
}

/// Optional-field (key, value) pairs sourced from a live `Tool` — used by the
/// search path (hits map to pool-cached tool definitions).
fn attach_optional_pairs(
    t: &crate::models::server::Tool,
    fields: &[String],
) -> Vec<(String, serde_json::Value)> {
    let meta = serde_json::json!({
        "annotations": t.annotations,
        "outputSchema": t.output_schema,
        "title": t.title,
        "execution": t.execution,
        "icons": t.icons,
        "_meta": t.meta,
    });
    optional_tool_fields(Some(&meta), fields)
}

/// Handle `smart_route_search` (meta). `limit` defaults to 10 (origin), clamped
/// [1, settings.max_results] on top of the settings-driven scoring.
pub async fn handle_search_tools(
    query: &str,
    limit: Value,
    allowed: Option<Vec<String>>,
    group_gate: Option<&GroupToolGate>,
    pinned: Option<&std::collections::HashSet<(String, String)>>,
    policy: Option<&crate::services::tool_policy::ToolPolicy>,
    aliases: &std::collections::HashMap<String, String>,
) -> Result<Value, String> {
    if query.is_empty() {
        return Err("Query parameter is required and must be a string".to_string());
    }
    let settings = models::get_settings().await;
    // 宽松客户端可能传数字字符串（上游 parseInt(String(limit)) || 10）。
    let limit_n = limit
        .as_u64()
        .or_else(|| limit.as_str().and_then(|s| s.trim().parse::<u64>().ok()))
        .unwrap_or(10)
        // 上游 parity（smartRoutingService.ts:975）：客户端 limit 钳制
        // [1,100]，不随服务端 max_results 窗口收缩。
        .clamp(1, 100) as u32;

    // When a group gate or pin filter will run post-merge, keep ALL fetched
    // candidates through the merge (merge_limit = 4x window): truncating to
    // the window before filtering could hide valid gated/pinned hits ranked
    // below the cut (the old over-fetch was exactly the final window size).
    let filtered = group_gate.is_some() || pinned.is_some() || policy.is_some();
    let search_limit = if filtered {
        settings.max_results.max(1)
    } else {
        limit_n
    };
    let results = search::search(
        query,
        Some(search_limit),
        allowed.clone(),
        if filtered {
            // The merge input is the UNION of two per-channel candidate sets
            // (each fetched at search_limit*4) — a cut at 4x could still hide
            // keyword-only matches ranked in the lower half. No-cut: let the
            // caller's take(limit_n) bound the response.
            Some(usize::MAX)
        } else {
            None
        },
        None,
    )
    .await
    .map_err(|e| e.to_string())?;
    let progressive = settings.progressive_disclosure;
    let name_sep = tool_name_separator().await;
    // Alias-aware display names: in group scope the caller passes the
    // server → exposed-name map; unmapped servers keep their real name.
    let display_name = |r: &crate::smart_routing::search::SmartSearchResult| {
        let server = aliases.get(&r.server_name).map(String::as_str).unwrap_or(&r.server_name);
        display_tool_name(&name_sep, server, &r.tool_name)
    };
    // Origin #1286: default (title, annotations) when unset; empty list = core four only.
    let tool_fields: Vec<String> = settings
        .tool_definition_fields
        .clone()
        .unwrap_or_else(|| vec!["title".to_string(), "annotations".to_string()]);

    // Tools-only view (server rows have an empty tool_name — skip them).
    // Group allow-list parity with describe/call: a tool excluded by the
    // group's servers[].tools whitelist must not surface in search results
    // either (info-leak + broken workflow otherwise).
    let full_schema_top_n = if progressive {
        None
    } else {
        settings.full_schema_top_n
    };
    // Origin #1286: optional fields attach from the LIVE tool definitions (the
    // index metadata only carries name/description/inputSchema, so title/
    // annotations/outputSchema would never appear if sourced from the index).
    // Fetch the cached tool list once per distinct server among the hits.
    // The live list serves TWO purposes: optional-field attachment (only
    // meaningful when toolDefinitionFields is non-empty) AND the description
    // override refresh — the latter matters even with `toolDefinitionFields:
    // []` (core-four-only), so the fetch is NOT gated on tool_fields.
    let mut live_tools: std::collections::HashMap<String, Vec<crate::models::server::Tool>> =
        std::collections::HashMap::new();
    // Skip the per-server pool fetch entirely when nothing can change the
    // result: no optional fields requested AND no description overrides
    // exist anywhere (the fetch exists only to apply overrides). Every hit
    // server otherwise pays a full live list + apply_tool_filters on the
    // hot discovery path (round 10 review).
    let overrides_exist =
        crate::services::server_tool_config_service::any_description_override().await;
    // #1343: hidden parameters change the model-visible schema too — the
    // fetch must not be skipped when any exist.
    let hidden_exist =
        crate::services::server_tool_config_service::any_hidden_params().await;
    if !tool_fields.is_empty() || overrides_exist || hidden_exist {
        for sn in results
            .iter()
            .filter(|r| !r.tool_name.is_empty())
            .filter(|r| group_tool_allowed(group_gate, &r.server_name, &r.tool_name))
            .map(|r| r.server_name.clone())
            .collect::<std::collections::HashSet<_>>()
        {
            // Apply per-tool config (description overrides / disabled
            // removal) — pool list_tools_for returns the RAW connect-time
            // list; using it verbatim made search show the upstream raw
            // description while describe showed the user override.
            match crate::services::server_tool_config_service::apply_tool_filters(&sn, {
                crate::mcp::pool::list_tools_for(&sn).await.unwrap_or_default()
            })
            .await
            {
                Ok(ts) => live_tools.insert(sn, ts),
                Err(_) => continue,
            };
        }
    }
    let mut hit_index: u32 = 0;
    let tools: Vec<Value> = results
        .iter()
        .filter(|r| !r.tool_name.is_empty())
        .filter(|r| group_tool_allowed(group_gate, &r.server_name, &r.tool_name))
        // Pin parity: the tools/list face (and both call lanes) only expose
        // pinned tools on $smart scopes — the search face must agree, or the
        // advertised search->describe->call workflow dead-ends on exactly
        // the hits the search itself recommended.
        .filter(|r| {
            pinned
                .map(|p| p.contains(&(r.server_name.clone(), r.tool_name.clone())))
                .unwrap_or(true)
        })
        // #1399: unified tool access policy — a hit the subject is not
        // allowed to call must not surface in search results either.
        .filter(|r| {
            policy.map_or(true, |p| {
                p.authorize(&r.server_name, Some(&r.tool_name)).decision == "allow"
            })
        })
        .map(|r| {
            let idx = hit_index;
            hit_index += 1;
            let full_schema =
                full_schema_top_n.is_none() || idx < full_schema_top_n.unwrap_or(0);
            if progressive || !full_schema {
                // Origin #1234: past the first fullSchemaTopN hits (standard
                // mode), keep only what is needed to pick a tool — describe_tool
                // fetches the schema.
                // Progressive mode: origin returns name/description/serverName
                // only (no optional fields) — matching the meta tool's own
                // "names and descriptions only" description.
                let from_live = live_tools.get(&r.server_name).and_then(|ts| {
                    ts.iter().find(|t| t.name == r.tool_name)
                });
                let live_desc = from_live
                    .and_then(|t| t.description.as_deref())
                    .filter(|d| !d.is_empty());
                json!({
                    "name": display_name(&r),
                    "description": live_desc
                        .or(r.metadata.as_ref()
                            .and_then(|m| m.get("description"))
                            .and_then(|d| d.as_str()))
                        .unwrap_or(""),
                    "serverName": r.server_name,
                    // Relevance score in [0,1] — lets external clients rank /
                    // threshold results themselves (parity with RAG search).
                    "score": (r.score * 1000.0).round() / 1000.0,
                })
            } else {
                let mut entry = json!({
                    "name": display_name(&r),
                    "description": r.metadata.as_ref()
                        .and_then(|m| m.get("description"))
                        .and_then(|d| d.as_str())
                        .unwrap_or(""),
                    "inputSchema": r.metadata.as_ref()
                        .and_then(|m| m.get("inputSchema"))
                        .cloned()
                        .unwrap_or(json!({})),
                    "serverName": r.server_name,
                    "score": (r.score * 1000.0).round() / 1000.0,
                });
                if let Some(obj) = entry.as_object_mut() {
                    let from_live = live_tools.get(&r.server_name).and_then(|ts| {
                        ts.iter().find(|t| t.name == r.tool_name)
                    });
                    // #1343: the live (post-filter) schema already has hidden
                    // parameters removed — prefer it over the indexed
                    // snapshot, which still carries the full schema.
                    if let Some(t) = from_live {
                        obj.insert("inputSchema".to_string(), t.input_schema.clone());
                    }
                    // Origin re-reads the live (post-override) description on
                    // every request; the indexed snapshot can go stale after a
                    // description-override edit (toolsetHash excludes
                    // description, so no reindex is triggered).
                    if let Some(t) = from_live {
                        if let Some(d) = t.description.as_deref() {
                            if !d.is_empty() {
                                obj.insert("description".to_string(), json!(d));
                            }
                        }
                    }
                    let pairs = match from_live {
                        Some(t) => attach_optional_pairs(t, &tool_fields),
                        None => optional_tool_fields(r.metadata.as_ref(), &tool_fields),
                    };
                    for (k, v) in pairs {
                        obj.insert(k, v);
                    }
                }
                entry
            }
        })
        .collect();
    // Re-apply the caller's limit after gate filtering (over-fetch above).
    let tools = if tools.len() > limit_n as usize {
        tools.into_iter().take(limit_n as usize).collect()
    } else {
        tools
    };

    // Origin #1234: zero results must say what was searched (threshold +
    // server names), so the model can conclude the capability is not here
    // instead of retrying the same search with other words.
    let (guideline, next_steps): (String, String) = if tools.is_empty() {
        no_match_message(allowed.as_deref(), group_gate, settings.score_threshold).await
    } else if progressive {
        ("Found relevant tools. Use smart_route_describe to get the full parameter schema before calling. If these tools don't match exactly what you need, try another search with more specific keywords.".to_string(),
         "Use smart_route_describe with the toolName to get the full inputSchema, then use smart_route_call to execute.".to_string())
    } else {
        // Standard mode with fullSchemaTopN trimming: point the model at
        // describe_tool for hits without a schema (origin #1234 parity).
        let trimmed = settings.full_schema_top_n.is_some()
            && tools.len() > settings.full_schema_top_n.unwrap_or(0) as usize;
        (
            if trimmed {
                trimmed_results_guideline(settings.full_schema_top_n.unwrap_or(0))
            } else {
                "Found relevant tools. If these tools don't match exactly what you need, try another search with more specific keywords.".to_string()
            },
            if trimmed {
                "To use a tool, call smart_route_call with the toolName and required arguments; call smart_route_describe first for a result without an inputSchema.".to_string()
            } else {
                "To use a tool, call smart_route_call with the toolName and required arguments.".to_string()
            },
        )
    };

    Ok(text_response(json!({
        "tools": tools,
        "metadata": {
            "query": query,
            "totalResults": tools.len(),
            "progressiveDisclosure": progressive,
            "guideline": guideline,
            "nextSteps": next_steps,
        }
    })))
}

/// Group-level tool whitelist, keyed by server name (`None` entry value =
/// server not group-restricted at tool level). Sourced from
/// `mcp_scope_server_filters` by the HTTP layer for `$smart/{group}` scopes;
/// `None` (the whole map) = no group tool restriction in this scope.
pub type GroupToolGate = std::collections::HashMap<String, Option<Vec<String>>>;

/// Origin #1234 zero-result message: name the searched scope so the model can
/// conclude the capability is not available here instead of retrying the same
/// search. When no connected server was searchable at all, say that instead.
async fn no_match_message(
    allowed: Option<&[String]>,
    group_gate: Option<&GroupToolGate>,
    threshold: f32,
) -> (String, String) {
    // The servers actually searched = the scope's allowed list (connected /
    // on-demand / builtin), further restricted by the bearer allow-list.
    let mut names: Vec<String> = crate::mcp::pool::get_all_statuses()
        .await
        .into_iter()
        .filter(|s| s.connected || s.start_on_demand)
        .map(|s| s.name)
        .collect();
    if crate::rag::service::builtin_server_active() {
        names.push(crate::rag::service::BUILTIN_SERVER_NAME.to_string());
    }
    if let Some(list) = allowed {
        names.retain(|n| list.contains(n));
    }
    if let Some(gate) = group_gate {
        names.retain(|n| gate.contains_key(n));
    }
    if names.is_empty() {
        return (
            "No tools found: no connected server is available to search.".to_string(),
            "Tell the user that no tools are currently available.".to_string(),
        );
    }
    names.sort();
    names.dedup();
    // Snapshot passed in by the caller — the same settings actually applied to
    // the query (re-reading here could race a concurrent settings change).
    let threshold_fmt = (threshold * 100.0).round() / 100.0;
    (
        format!(
            "No tool matched the query with a similarity of at least {threshold_fmt}. Searched servers: {}. If none of them covers the task, it is not available here.",
            names.join(", ")
        ),
        "Try different keywords for the same task, or tell the user that no available tool covers it.".to_string(),
    )
}

/// Check the group tool whitelist for (server, tool). `Some(map)` gates;
/// missing server entry / `None` whitelist / containing the tool all pass.
fn group_tool_allowed(gate: Option<&GroupToolGate>, server: &str, tool: &str) -> bool {
    match gate {
        None => true,
        Some(map) => match map.get(server) {
            None => true,
            Some(None) => true,
            Some(Some(list)) => list.iter().any(|t| t == tool),
        },
    }
}

/// Public display name for a tool: `{server}{nameSeparator}{tool}` — the same
/// naming the /mcp endpoint uses for grouped tools, so external clients see one
/// consistent identifier across search results, describe output and direct
/// MCP calls. `exposed` 覆盖分组成员的对外名（alias 优先，见
/// ServerFilter::display_name）——与桥接面 tools/list 命名一致，否则别名
/// 配置下 search_tools 返回的名字在 smart_route_call 里解析不到。
pub(crate) fn display_tool_name(sep: &str, server: &str, tool: &str) -> String {
    format!("{server}{sep}{tool}")
}

/// 分组 scope 下 server → 对外暴露名（alias 优先）的映射；非分组 scope 返回空。
async fn exposed_names_for_scope(scope_clean: &str) -> std::collections::HashMap<String, String> {
    let mut map = std::collections::HashMap::new();
    let Some(group) = target_group(scope_clean) else {
        return map;
    };
    if let Ok(groups) = crate::services::group_service::list_all().await {
        if let Some(grp) = groups.iter().find(|gr| gr.name == group || gr.id == group) {
            for sv in &grp.servers {
                let Some(name) = sv.get("name").and_then(|n| n.as_str()) else {
                    continue;
                };
                let alias = sv
                    .get("alias")
                    .and_then(|a| a.as_str())
                    .map(str::trim)
                    .filter(|a| !a.is_empty());
                if let Some(a) = alias {
                    map.insert(name.to_string(), a.to_string());
                }
            }
        }
    }
    map
}

/// Read the configured tool-name separator (`nameSeparator`, default `-`).
pub(crate) async fn tool_name_separator() -> String {
    crate::services::config_service::get()
        .await
        .ok()
        .and_then(|c| c.get("nameSeparator").and_then(|v| v.as_str()).map(str::to_string))
        .unwrap_or_else(|| "-".to_string())
}

/// Resolve a (possibly `{server}{sep}tool` prefixed) meta smart_route_call name to
/// (server, original tool) within `allowed`.
pub(crate) async fn resolve_tool(
    tool_name: &str,
    allowed: Option<&[String]>,
) -> Option<(String, String)> {
    resolve_tool_with_aliases(tool_name, allowed, &std::collections::HashMap::new()).await
}

/// 同 resolve_tool，另支持分组成员 alias 前缀（上游 routing resolver 的
/// longest-exposed-prefix 语义）：`{alias}{sep}tool` 与 `{server}{sep}tool`
/// 都可解析，alias 命中映射回真实 server 名。alias 与 server 名都参与
/// 最长前缀排序，避免 `git`/`github` 型前缀抢占。
pub(crate) async fn resolve_tool_with_aliases(
    tool_name: &str,
    allowed: Option<&[String]>,
    aliases: &std::collections::HashMap<String, String>,
) -> Option<(String, String)> {
    let servers: Vec<String> = match allowed {
        Some(list) => list.to_vec(),
        None => {
            let mut names: Vec<String> = crate::mcp::pool::get_all_statuses()
                .await
                .into_iter()
                // Same rule as compute_scope_with / reindex_all: include
                // sleeping on-demand servers (their cached tools are indexed).
                .filter(|s| s.connected || s.start_on_demand)
                .map(|s| s.name)
                .collect();
            // resolve_tool only looks at tools of servers in this list; the
            // builtin server lives outside the pool, so add it when live —
            // otherwise smart_route_describe/call can't resolve rag_* tools.
            if crate::rag::service::builtin_server_active() {
                names.push(crate::rag::service::BUILTIN_SERVER_NAME.to_string());
            }
            names
        }
    };
    let sep = crate::services::config_service::get()
        .await
        .ok()
        .and_then(|c| c.get("nameSeparator").and_then(|v| v.as_str()).map(str::to_string))
        .unwrap_or_else(|| "-".to_string());
    // Longest server name first: with prefix-stripping servers (`git` vs
    // `github`), a short name could otherwise steal a prefix match whose
    // remainder happens to collide with one of its own tools (review round 8).
    // alias 前缀同样参与最长优先（alias→server 映射回真实名）。
    let mut candidates: Vec<(String, Option<&String>)> = servers
        .iter()
        .map(|s| (s.clone(), None))
        .chain(
            aliases
                .iter()
                .filter(|(a, s)| servers.contains(*s))
                .map(|(a, s)| (a.clone(), Some(s))),
        )
        .collect();
    candidates.sort_by_key(|(n, _)| std::cmp::Reverse(n.len()));
    for (exposed, real) in &candidates {
        let sn: &String = real.unwrap_or(exposed);
        let prefix = format!("{exposed}{sep}");
        let prefixed = tool_name.starts_with(&prefix);
        let orig = tool_name.strip_prefix(&prefix).unwrap_or(tool_name);
        // Meta tools (smart_route_*) must never resolve onto the BUILTIN
        // server: pool::call_tool(BUILTIN, meta) re-enters handle_call_tool,
        // and the builtin server's list_tools includes the meta tools — a
        // bare or builtin-prefixed meta name would recurse without bound
        // (async Box::pin per level) until the process aborts (review round
        // 8, 2026-10-04). A server-PREFIXED meta name targets a real
        // upstream server and is safe — only the builtin/bare branch is
        // skipped (review round 9).
        // skill_* 同样排除：技能工具在 $smart 通道没有发布模型/scope 语义
        //（Internal 全库面），经 meta 通道解析会绕过分组投递过滤与 viewer
        // 可见性——直接调用面已正确拒绝，meta 通道必须一致。
        if sn == crate::rag::service::BUILTIN_SERVER_NAME
            && (is_meta_tool(orig) || crate::services::skill_mcp_tools::is_skill_tool_name(orig))
        {
            continue;
        }
        // 多 server scope 只接受前缀名（round-6 契约对称性）：tools/list
        // 只暴露 {server}{sep}{tool}，裸名可调用 list 面从未广告的工具，
        // 且同名工具按"最长 server 名优先"可能命中与 search 推荐不同的
        // server。单 server scope 保留裸名（无歧义）。
        if prefixed || servers.len() == 1 {
            if let Ok(ts) = crate::mcp::pool::list_tools_for(sn).await {
                if ts.iter().any(|t| t.name == orig) {
                    return Some((sn.clone(), orig.to_string()));
                }
            }
        }
        // Sleeping (never-woken) on-demand servers hold an EMPTY pool cache —
        // tools/list only runs on first wake. The direct lane (bridge) resolves
        // such pins from the server_tool_config registry and lets pool::call_tool
        // cold-start; the meta lane must honor the same fallback or a pinned
        // tool would be callable by raw name but permanently "not available"
        // via smart_route_call.
        // The config fallback exists for PINS the pool cannot see (sleeping
        // on-demand). Restrict it to the server whose prefix actually matched
        // (bare names on multi-server scopes stay with the bridge resolver,
        // which enforces the round-6 contract) and never resolve meta-named
        // pins — matching resolve_pinned_target's exclusion (round 10).
        if (prefixed || servers.len() == 1) && !is_meta_tool(orig) {
            if let Ok(Some(cfg)) =
                crate::services::server_tool_config_service::get_config(sn, "tool", orig).await
            {
                if cfg.pinned {
                    return Some((sn.clone(), orig.to_string()));
                }
            }
        }
    }
    None
}

/// Handle `smart_route_describe` (meta, progressive mode). Returns the full tool
/// info (origin response shape) or an isError response.
pub async fn handle_describe_tool(
    tool_name: &str,
    allowed: Option<Vec<String>>,
    group_tools: Option<&GroupToolGate>,
    pinned: Option<&std::collections::HashSet<(String, String)>>,
    policy: Option<&crate::services::tool_policy::ToolPolicy>,
    aliases: &std::collections::HashMap<String, String>,
) -> Result<Value, String> {
    if tool_name.is_empty() {
        return Err("toolName parameter is required and must be a string".to_string());
    }
    let tool_fields: Vec<String> = models::get_settings()
        .await
        .tool_definition_fields
        .unwrap_or_else(|| vec!["title".to_string(), "annotations".to_string()]);
    if let Some((server, orig)) = resolve_tool_with_aliases(tool_name, allowed.as_deref(), aliases).await {
        if !group_tool_allowed(group_tools, &server, &orig) {
            return Ok(text_response(json!({
                "error": format!("Tool '{tool_name}' is not available in this group scope"),
                "metadata": {"message": "The tool is excluded by the group's tool filter. Use smart_route_search to discover available tools."}
            })));
        }
        if let Some(p) = pinned {
            if !p.contains(&(server.clone(), orig.clone())) {
                return Ok(text_response(json!({
                    "error": format!("Tool '{tool_name}' is not available in this $smart scope"),
                    "metadata": {"message": "Only pinned tools are exposed on this scope. Use smart_route_search to discover available tools."}
                })));
            }
        }
        // #1399: unified tool access policy — describe must not hand out the
        // schema of a tool the subject is denied (list/call parity).
        if let Some(p) = policy {
            if p.authorize(&server, Some(&orig)).decision == "deny" {
                return Ok(text_response(json!({
                    "error": format!("Tool not available: {tool_name}"),
                    "metadata": {"message": "The tool is denied by the tool access policy. Use smart_route_search to discover available tools."}
                })));
            }
        }
        let mut live_nonempty = false;
        if let Ok(ts) = crate::mcp::pool::list_tools_for(&server).await {
            live_nonempty = !ts.is_empty();
            let filtered = crate::services::server_tool_config_service::apply_tool_filters(&server, ts)
                .await
                .unwrap_or_default();
            if let Some(t) = filtered.iter().find(|t| t.name == orig) {
                if !t.enabled {
                    return Ok(text_response(json!({
                        "error": format!("Tool '{tool_name}' is disabled"),
                        "metadata": {"message": "The specified tool is disabled. Use smart_route_search to discover available tools."}
                    })));
                }
                // 与 search/tools/list 三面统一：describe 输出名同样走
                // alias 映射（alias 优先），否则模型按 describe 回填的名字
                // 与 search 广告的标识不一致。
                let display_server = aliases.get(&server).map(String::as_str).unwrap_or(&server);
                let tool_info = json!({
                    "name": display_tool_name(&tool_name_separator().await, display_server, &t.name),
                    "description": t.description,
                    "inputSchema": t.input_schema,
                    "serverName": server,
                });
                // Origin #1286: describe_tool carries the same optional fields
                // as a search_tools hit (from the live tool definition).
                let tool_info = attach_optional_fields_from_tool(tool_info, t, &tool_fields);
                return Ok(text_response(json!({
                    "tool": tool_info,
                    "metadata": {"message": format!("Full schema for tool '{tool_name}'. Use smart_route_call with the toolName and arguments based on the inputSchema.")}
                })));
            }
        }
        // Live-list miss (e.g. a pinned tool on a never-woken on-demand
        // server — pool cache empty) must not dead-end the advertised
        // search→describe→call workflow: resolve via the config store like
        // the call lane does, distinguishing disabled (refuse) from sleeping
        // (direct the client to wake via call first).
        if let Ok(Some(cfg)) =
            crate::services::server_tool_config_service::get_config(&server, "tool", &orig).await
        {
            if !cfg.enabled {
                return Ok(text_response(json!({
                    "error": format!("Tool '{tool_name}' is disabled"),
                    "metadata": {"message": "The specified tool is disabled. Use smart_route_search to discover available tools."}
                })));
            }
            // list_tools_for succeeded with a NON-empty list → the server IS
            // connected; the tool is simply gone from the live list (renamed
            // or removed upstream while the config row survives). Directing
            // the client to "call to wake" would be a false diagnosis — the
            // call would fail with tool-not-found (round 10 review).
            if live_nonempty {
                return Ok(text_response(json!({
                    "error": format!("Tool '{tool_name}' was not found on server '{server}'"),
                    "metadata": {"message": "The tool may have been renamed or removed upstream. Use smart_route_search to discover available tools."}
                })));
            }
            return Ok(text_response(json!({
                "error": format!("Tool '{tool_name}' is on a server that is not currently connected"),
                "metadata": {"message": format!("Invoke smart_route_call with '{tool_name}' once to wake the server, then describe again for the full schema.")}
            })));
        }
    }
    Ok(text_response(json!({
        "error": format!("Tool '{tool_name}' not found or not available"),
        "metadata": {"message": "The specified tool was not found. Use smart_route_search to discover available tools."}
    })))
}

/// Handle `smart_route_call` (meta): resolve the target and execute through the
/// shared pool path (on-demand wake included). Returns the raw result JSON
/// (content/isError) or an Err string for JSON-RPC error wrapping.
pub async fn handle_call_tool(
    tool_name: &str,
    args: Value,
    allowed: Option<Vec<String>>,
    group_tools: Option<&GroupToolGate>,
    upstream_meta: Option<Value>,
    policy: Option<&crate::services::tool_policy::ToolPolicy>,
    aliases: &std::collections::HashMap<String, String>,
) -> Result<Value, String> {
    if tool_name.is_empty() {
        return Err("toolName parameter is required".to_string());
    }
    let Some((server, orig)) = resolve_tool_with_aliases(tool_name, allowed.as_deref(), aliases).await else {
        return Err(format!("Tool not available: {tool_name}"));
    };
    if !group_tool_allowed(group_tools, &server, &orig) {
        return Err(format!(
            "Tool '{orig}' is excluded by the group's tool filter"
        ));
    }
    // #1399: unified tool access policy — deny before any execution. The
    // `[tool-policy]` sentinel lets the REST face classify the denial as 403
    // and the MCP face surface it like the disabled gate.
    if let Some(p) = policy {
        if p.authorize(&server, Some(&orig)).decision == "deny" {
            return Err(format!("[tool-policy] Tool not available: {tool_name}"));
        }
    }
    // Enabled check (index may be stale after a post-index disable).
    // NOT fail-open: a filter-store read error must refuse the call, not
    // bypass the disable check (same semantics as the direct /mcp gate).
    match crate::mcp::pool::list_tools_for(&server).await {
        Ok(ts) => {
            match crate::services::server_tool_config_service::apply_tool_filters(&server, ts).await {
                Ok(filtered) => {
                    // Mirror the direct-lane disabled gate: a tool ABSENT from
                    // the filtered list (empty pool cache, e.g. an on-demand
                    // server that exposed nothing) must consult the config
                    // store directly — `any()` over an empty list silently
                    // bypassed the disable check (fail-open).
                    let disabled = match filtered.iter().find(|t| t.name == orig) {
                        Some(t) => !t.enabled,
                        None => {
                            match crate::services::server_tool_config_service::get_config(
                                &server, "tool", &orig,
                            )
                            .await
                            {
                                Ok(Some(cfg)) => !cfg.enabled,
                                Ok(None) => false,
                                Err(e) => {
                                    log::warn!(
                                        "[smart] tool-config read failed for '{}': {} — refusing call",
                                        orig, e
                                    );
                                    return Err(format!(
                                        "Tool '{}' unavailable (tool config check failed)",
                                        orig
                                    ));
                                }
                            }
                        }
                    };
                    if disabled {
                        return Err(format!("Tool '{}' is disabled", orig));
                    }
                }
                Err(e) => {
                    log::warn!("[smart] tool-filter check failed for '{}': {} — refusing call", orig, e);
                    return Err(format!(
                        "Tool '{}' unavailable (tool filter check failed)",
                        orig
                    ));
                }
            }
        }
        Err(e) => {
            log::warn!("[smart] tool list failed for '{}': {} — refusing call", server, e);
            return Err(format!("Tool '{}' unavailable (tool list failed)", orig));
        }
    }
    log::info!("[smart] meta smart_route_call '{}' -> {}:{}", tool_name, server, orig);
    // 600s dead-transport guard (mcp::time): all three smart_route_call
    // entrypoints (MCP $smart scope, REST /rest/smart/call, Tauri test dialog)
    // funnel through here — without this wrapper a hung upstream parks the
    // caller forever AND holds the pool's per-client mutex, deadlocking every
    // subsequent shared-path call for that server (M3 parity).
    // Thread request-level _meta (MRTR inputResponses retry, OTel) into the
    // upstream call — the direct raw-name lane forwards it; the meta lane
    // dropping it broke MRTR resume through smart_route_call.
    let result = crate::mcp::time::timeout_tool_call(crate::mcp::pool::call_tool_with_meta(
        &server, &orig, args, upstream_meta,
    ))
    .await
    .map_err(|e| e.to_string())?;
    let mut resp = json!({"content": result.content, "isError": result.is_error});
    if let Some(sc) = &result.structured_content {
        resp["structuredContent"] = sc.clone();
    }
    if let Some(meta) = &result.raw_meta {
        resp["_meta"] = meta.clone();
    }
    Ok(resp)
}

/// Public for the Tauri reindex command + boot restore logging.
pub async fn reindex_all_servers() -> anyhow::Result<usize> {
    index::reindex_all().await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scope_parsing_matrix() {
        assert!(is_smart_scope("$smart"));
        assert!(is_smart_scope("$smart/"));
        assert!(is_smart_scope("$smart/mygroup"));
        assert!(!is_smart_scope("mygroup"));
        assert!(!is_smart_scope("$smartx"));
        assert!(!is_smart_scope(""));
        assert_eq!(target_group("$smart"), None);
        assert_eq!(target_group("$smart/"), None, "empty group = global scope");
        assert_eq!(target_group("$smart/g1").as_deref(), Some("g1"));
    }

    #[test]
    fn trimmed_results_guideline_follows_tool_language() {
        let _lg = crate::services::tool_i18n::lang_test_lock();
        crate::services::tool_i18n::set_tool_language("zh");
        let zh = super::trimmed_results_guideline(0);
        crate::services::tool_i18n::set_tool_language("en");
        let en = super::trimmed_results_guideline(0);
        assert!(en.contains("do not include"), "{en}");
        assert!(zh.contains("结果不包含"), "{zh}");
        assert!(!zh.contains("do not include"), "guideline ignored tool language: {zh}");
    }

    #[test]
    fn meta_tools_shape_progressive_vs_flat() {
        // Asserts the English schema_note anchor on output built from the
        // global TOOL_LANG — hold the lang lock against the tool_i18n
        // mutators (same pattern as the decision identity tests).
        let _lg = crate::services::tool_i18n::lang_test_lock();
        let p = build_meta_tools("all servers", "a, b", true, None);
        assert_eq!(p.len(), 3, "progressive = search/describe/call");
        let names: Vec<&str> = p.iter().filter_map(|t| t.get("name").and_then(|n| n.as_str())).collect();
        assert_eq!(names, vec!["smart_route_search", "smart_route_describe", "smart_route_call"]);
        // Progressive search description should NOT inline the schemas hint.
        assert!(!p[0]["description"].as_str().unwrap_or_default().contains("full inputSchema"), "progressive search must not inline the schema hint");
        let f = build_meta_tools("all servers", "a, b", false, None);
        assert_eq!(f.len(), 2, "flat = search/call (no describe without fullSchemaTopN)");
        // fullSchemaTopN set → describe_tool is listed in standard mode too (#1234).
        let ft = build_meta_tools("all servers", "a, b", false, Some(3));
        assert_eq!(ft.len(), 3, "flat + fullSchemaTopN = search/describe/call");
        assert!(ft.iter().any(|t| t.get("name").and_then(|n| n.as_str()) == Some("smart_route_describe")));
        assert!(ft[0].get("description").and_then(|v| v.as_str()).unwrap().contains("first 3 results"),
            "schema note mentions the top N");
        // Only smart_route_search carries the scope + servers list (origin parity:
        // describe/call descriptions are scope-independent workflow text).
        for tools in [&f, &p] {
            let d = tools[0].get("description").and_then(|v| v.as_str()).unwrap();
            assert!(d.contains("all servers"), "scope description injected");
            assert!(d.contains("a, b"), "servers list injected");
            assert!(!tools[1].get("description").and_then(|v| v.as_str()).unwrap().contains("a, b"),
                "smart_route_describe must NOT embed the servers list");
        }
        // Schemas: required fields present.
        let search = &p[0];
        let req = search["inputSchema"]["required"].as_array().unwrap();
        assert_eq!(req.len(), 1);
        assert_eq!(req[0].as_str(), Some("query"));
    }
}

// ── Builtin "mcphub-desktop" server integration ─────────────────────────────

/// Names of the smart-routing meta tools as exposed by the builtin
/// "mcphub-desktop" server (Tauri smart_route_call path + tools/list).
pub const META_TOOL_NAMES: [&str; 3] = ["smart_route_search", "smart_route_describe", "smart_route_call"];

pub fn is_meta_tool(name: &str) -> bool {
    META_TOOL_NAMES.contains(&name)
}

/// Meta tools + Code Mode entry points: names that must never surface as
/// group pins / preserve-member tools (they are synthetic $smart surfaces).
pub fn is_reserved_smart_name(name: &str) -> bool {
    is_meta_tool(name) || crate::smart_routing::code_mode::is_code_mode_tool(name)
}

/// The meta tools as `Tool` entries for the builtin "mcphub-desktop" server.
/// Empty when Smart Routing is disabled — the builtin server then lists only
/// its RAG tools / prompts / resources. Static descriptions (global scope,
/// no per-request servers list): this listing drives UI display and schema
/// hints; the HTTP MCP `$smart` path keeps its dynamic descriptions.
pub async fn builtin_meta_tools() -> Vec<crate::models::server::Tool> {
    if !models::get_settings().await.enabled {
        return Vec::new();
    }
    let settings = models::get_settings().await;
    let scope_desc = "all MCP servers managed by MCPHub Desktop";
    let full_n = if settings.progressive_disclosure { None } else { settings.full_schema_top_n };
    let mut tools: Vec<crate::models::server::Tool> =
        build_meta_tools(scope_desc, "", settings.progressive_disclosure, full_n)
            .into_iter()
            .map(|v| crate::models::server::Tool {
                hidden_params: None,
            disable_result_compression: None,
                name: v.get("name").and_then(|n| n.as_str()).unwrap_or("").to_string(),
                description: v.get("description").and_then(|d| d.as_str()).map(String::from),
                input_schema: v.get("inputSchema").cloned().unwrap_or(json!({})),
                server_name: crate::rag::service::BUILTIN_SERVER_NAME.to_string(),
                enabled: true,
                annotations: None,
                output_schema: None,
                title: None,
                execution: None,
                icons: None,
                meta: None,
                description_overridden: false,
            })
            .collect();
    // Code Mode entry points ride the builtin server listing too (servers
    // panel visibility + UI test invocation) — empty when Code Mode is off.
    let cm = models::get_settings().await.code_mode.unwrap_or_default().normalized();
    for v in crate::smart_routing::code_mode::build_listing_tools(&cm) {
        tools.push(crate::models::server::Tool {
            hidden_params: None,
            disable_result_compression: None,
            name: v.get("name").and_then(|n| n.as_str()).unwrap_or("").to_string(),
            description: v.get("description").and_then(|d| d.as_str()).map(String::from),
            input_schema: v.get("inputSchema").cloned().unwrap_or(json!({})),
            server_name: crate::rag::service::BUILTIN_SERVER_NAME.to_string(),
            enabled: true,
            annotations: None,
            output_schema: None,
            title: None,
            execution: None,
            icons: None,
            meta: None,
            description_overridden: false,
        });
    }
    tools
}

/// Execute a meta tool from the builtin server (Tauri `smart_route_call` command /
/// tools panel test-invocation). Global scope (allowed=None, no group gate) —
/// same semantics as the unscoped `/mcp` path. Returns a text-content result;
/// `is_error` mirrors handler errors so the UI test dialog shows failure.
pub async fn call_meta_tool_builtin(
    tool_name: &str,
    args: &serde_json::Value,
    policy: Option<&crate::services::tool_policy::ToolPolicy>,
) -> anyhow::Result<crate::models::server::ToolCallResult> {
    use crate::models::server::ToolCallResult;
    if let Some(msg) = not_ready_message().await {
        return Ok(ToolCallResult {
            raw_meta: None,
            content: vec![json!({"type": "text", "text": msg})],
            is_error: true,
            structured_content: None,
        });
    }
    let result: Result<Value, String> = match tool_name {
        "smart_route_search" => {
            let q = args.get("query").and_then(|v| v.as_str()).unwrap_or("");
            let limit = args.get("limit").cloned().unwrap_or(json!(10));
            handle_search_tools(q, limit, None, None, None, policy, &std::collections::HashMap::new()).await
        }
        "smart_route_describe" => {
            let tn = args.get("toolName").and_then(|v| v.as_str()).unwrap_or("");
            handle_describe_tool(tn, None, None, None, policy, &std::collections::HashMap::new()).await
        }
        "smart_route_call" => {
            let tn = args.get("toolName").and_then(|v| v.as_str()).unwrap_or("");
            let a = args.get("arguments").cloned().unwrap_or(json!({}));
            handle_call_tool(tn, a, None, None, None, policy, &std::collections::HashMap::new()).await
        }
        _ => Err(format!("Unknown meta tool: {tool_name}")),
    };
    Ok(match result {
        Ok(payload) => ToolCallResult {
            raw_meta: None,
            content: vec![json!({"type": "text", "text": serde_json::to_string_pretty(&payload).unwrap_or_default()})],
            is_error: false,
            structured_content: None,
        },
        Err(e) => ToolCallResult {
            raw_meta: None,
            content: vec![json!({"type": "text", "text": e})],
            is_error: true,
            structured_content: None,
        },
    })
}

#[cfg(test)]
mod is_meta_tool_tests {
    use super::is_meta_tool;

    #[test]
    fn recognizes_all_meta_tool_names() {
        for n in ["smart_route_search", "smart_route_describe", "smart_route_call"] {
            assert!(is_meta_tool(n), "{n} must be recognized as a meta tool");
        }
    }

    #[test]
    fn rejects_non_meta_names() {
        for n in ["getPublicIp", "playwright-browser_close", "", "smart_route_search_extra",
                  "prefix-smart_route_call"] {
            assert!(!is_meta_tool(n), "{n} must NOT be a meta tool");
        }
    }

    #[test]
    fn rejects_case_variants() {
        assert!(!is_meta_tool("Smart_Route_Search"));
        assert!(!is_meta_tool("SMART_ROUTE_CALL"));
    }
}

#[cfg(test)]
mod reserved_name_tests {
    use super::is_reserved_smart_name;

    #[test]
    fn covers_meta_and_code_mode_names() {
        for n in [
            "smart_route_search",
            "smart_route_describe",
            "smart_route_call",
            "smart_code_execute",
            "smart_code_execute_read",
        ] {
            assert!(is_reserved_smart_name(n), "{n} must be reserved");
        }
    }

    #[test]
    fn ordinary_names_not_reserved() {
        for n in ["search", "smart_code_execute_extra", "my_smart_code_execute", ""] {
            assert!(!is_reserved_smart_name(n), "{n} must not be reserved");
        }
    }
}
