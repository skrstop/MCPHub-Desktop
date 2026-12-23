//! Indexing: toolset hash (origin-compatible scrypt), skip-check, and the
//! save/remove primitives the lifecycle hooks call.

use anyhow::{anyhow, Result};
use serde_json::{json, Value};

use super::models;
use super::store::{SmartRow, SmartToolStore};
use crate::models::server::Tool;

/// Same key as origin (`vectorSearchService.ts`) — hash inputs are computed
/// over the same normalized shape, so the constant identifies the cache
/// format, not the embedding backend.
const TOOLSET_HASH_KEY: &[u8] = b"mcphub:toolset-embedding-cache:v1";

/// stableHashSerialize (origin parity): deterministic JSON with object keys
/// sorted (locale-independent byte sort is close enough — origin uses
/// localeCompare, but its inputs are ASCII identifiers, where both agree).
pub fn stable_hash_serialize(value: &Value) -> String {
    match value {
        Value::Null => "null".to_string(),
        Value::Bool(b) => b.to_string(),
        Value::Number(n) => n.to_string(),
        Value::String(s) => serde_json::to_string(s).unwrap_or_default(),
        Value::Array(items) => {
            let inner: Vec<String> = items.iter().map(stable_hash_serialize).collect();
            format!("[{}]", inner.join(","))
        }
        Value::Object(map) => {
            let mut keys: Vec<&String> = map.keys().collect();
            keys.sort();
            let inner: Vec<String> = keys
                .iter()
                .map(|k| {
                    format!(
                        "{}:{}",
                        serde_json::to_string(k).unwrap_or_default(),
                        stable_hash_serialize(&map[*k])
                    )
                })
                .collect();
            format!("{{{}}}", inner.join(","))
        }
    }
}

/// toolSetHash (origin `buildToolSetHash` parity, #1198):
/// - tools sorted by name;
/// - normalized shape `{name, inputSchema, description}` — raw upstream
///   descriptions are EXCLUDED (dynamic content must not invalidate the
///   cache), but USER description overrides are INCLUDED (origin: "whose
///   change MUST invalidate the cache so the new text gets re-embedded") —
///   `description_overridden` is set by apply_tool_filters;
/// - scrypt(N=2048, r=8, p=1, 32 bytes) → hex.
/// toolSetHash 变体（#1720 L2）：归一化形状加 "tags"（工具级标签，排序后），
/// 工具标签变化 -> hash 变化 -> skip-check 失配 -> 重嵌。
/// "tags" 恒参与序列化（无标签 = []），hash 值较旧版一次性变化、无害
/// （历史行下次刷新自愈）。
pub fn build_toolset_hash_with_tags(
    tools: &[Tool],
    tool_tags: &std::collections::HashMap<String, Vec<String>>,
) -> String {
    let mut normalized: Vec<Value> = tools
        .iter()
        .map(|t| {
            let mut tags = tool_tags.get(&t.name).cloned().unwrap_or_default();
            tags.sort(); // 顺序稳定（标签无序存储，必须排序后再进 hash）
            json!({
                "name": t.name,
                "inputSchema": t.input_schema,
                "description": if t.description_overridden {
                    Value::String(t.description.clone().unwrap_or_default())
                } else {
                    Value::Null
                },
                "tags": tags, // 恒参与序列化（无标签 = []）
            })
        })
        .collect();
    normalized.sort_by(|a, b| {
        a.get("name")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_lowercase()
            .cmp(&b.get("name").and_then(|v| v.as_str()).unwrap_or("").to_lowercase())
    });
    scrypt_hex(&stable_hash_serialize(&Value::Array(normalized)))
}

/// 旧签名保留为委托（无标签语义），既有调用/测试不动。
pub fn build_toolset_hash(tools: &[Tool]) -> String {
    build_toolset_hash_with_tags(tools, &std::collections::HashMap::new())
}

fn scrypt_hex(input: &str) -> String {
    // N=2048 → log_n = 11. Params tuned down (~2ms) like origin: this runs on
    // every tool-set refresh only.
    // 0.12: Params::new 无 output_len 参；低层 scrypt() 按输出切片长度（32B）取长，
    // 与旧 `Params::new(11, 8, 1, 32)` 逐字节等价。
    let params = scrypt::Params::new(11, 8, 1).expect("static scrypt params are valid");
    let mut out = [0u8; 32];
    scrypt::scrypt(input.as_bytes(), TOOLSET_HASH_KEY, &params, &mut out)
        .expect("scrypt with valid params cannot fail");
    out.iter().map(|b| format!("{:02x}", b)).collect()
}

/// The text embedded for one tool (origin `searchableText` composition):
/// name + description + schema top-level keys (except type/properties) +
/// property names.
pub fn tool_searchable_text(tool: &Tool, tool_tags: &[String]) -> String {
    let mut parts: Vec<String> = vec![tool.name.clone()];
    if let Some(d) = &tool.description {
        if !d.trim().is_empty() {
            parts.push(d.clone());
        }
    }
    if let Some(obj) = tool.input_schema.as_object() {
        for key in obj.keys() {
            if key != "type" && key != "properties" {
                parts.push(key.clone());
            }
        }
        if let Some(props) = obj.get("properties").and_then(|p| p.as_object()) {
            for key in props.keys() {
                parts.push(key.clone());
            }
        }
    }
    // #1720 L2：工具级标签并入嵌入文本（改标签 → 文本漂移 → 重嵌）
    parts.extend(tool_tags.iter().cloned());
    parts.join(" ")
}

/// Server-level searchable text (origin `buildServerSearchableText`).
/// #1720：服务器标签并入 —— 改标签 → server_text 漂移 → skip-check `server_ok`
/// 失配 → 重嵌。
pub fn server_searchable_text(server_name: &str, description: Option<&str>, tags: &[String]) -> String {
    let mut parts: Vec<String> = vec![server_name.to_string()];
    if let Some(d) = description {
        if !d.trim().is_empty() {
            parts.push(d.to_string());
        }
    }
    parts.extend(tags.iter().filter(|t| !t.trim().is_empty()).cloned());
    parts.join(" ")
}

/// True when the Smart Routing consumer wants indexing (its own enable flag).
async fn smart_enabled() -> bool {
    models::get_settings().await.enabled
}

/// Per-server serialization for the fire-and-forget lifecycle hooks: two
/// hooks firing back-to-back for the same server (connect + update) would
/// otherwise run `replace_server` (delete-then-insert, non-atomic) concurrently
/// and interleave (delA / insA / insB → duplicate rows / mid-state reads).
/// Desktop-scale: one global mutex is plenty; embedding work happens inside
/// so hooks for the same server queue instead of racing.
static EMBED_WRITE_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// Lifecycle hook: a server connected (or its tool list changed). Indexes the
/// server's tools + server row in the background; errors are logged, never
/// propagated (indexing must not break server connectivity).
pub fn on_server_connected(server_name: String, tools: Vec<Tool>, description: Option<String>) {
    if tools.is_empty() {
        // origin: empty tool list removes any previous embeddings.
        // (Locking happens inside remove_server_embeddings.)
        tokio::spawn(async move {
            if let Err(e) = remove_server_embeddings(&server_name).await {
                log::warn!("[smart] remove embeddings for '{}': {}", server_name, e);
            }
        });
        return;
    }
    tokio::spawn(async move {
        // (Locking happens inside save_server_embeddings.)
        if let Err(e) = save_server_embeddings(&server_name, description.as_deref(), &tools, None).await {
            log::warn!("[smart] index server '{}': {}", server_name, e);
        }
    });
}

/// Lifecycle hook: server config updated. Re-runs the save — the skip check
/// makes it a no-op when the tool set / description / model are unchanged.
pub fn on_server_updated(server_name: String, tools: Vec<Tool>, description: Option<String>) {
    on_server_connected(server_name, tools, description);
}

/// Lifecycle hook: server deleted / renamed away / disabled — drop its rows.
pub async fn remove_server_embeddings(server_name: &str) -> Result<()> {
    // Lock INSIDE the function (not at hook call sites): every write path —
    // lifecycle hooks, reindex_all's direct callers (boot restore, manual
    // reindex, $smart_reindex meta tool), purge_stale_model_rows — serializes here,
    // closing the reindex_all-bypasses-the-lock race. Callers must NOT hold
    // EMBED_WRITE_LOCK themselves (tokio Mutex is not reentrant → deadlock).
    let _g = EMBED_WRITE_LOCK.lock().await;
    if !smart_enabled().await {
        return Ok(());
    }
    let embed_dim = crate::mv::embed_dim().unwrap_or(0);
    let store = open_store(embed_dim).await?;
    store.delete_server_rows(server_name).await
}

/// 上游 #1753 partial re-embedding：仅重嵌单个工具（标签/描述变更后调用）。
/// 维度锁死保护照抄上游：表需全量重建（模型维度变更）时丢弃 partial 同步
/// 并 warn，禁清空共享工具索引。调用方 fire-and-forget（spawn）。
pub async fn sync_tool_embedding(server_name: &str, tool_name: &str) -> Result<()> {
    let _g = EMBED_WRITE_LOCK.lock().await;
    if !smart_enabled().await {
        return Ok(());
    }
    if !crate::mv::is_running() {
        return Err(anyhow!("mv runtime not running (smart routing enabled but model not loaded)"));
    }
    let embed_dim = crate::mv::embed_dim().unwrap_or(0);
    let store = open_store(embed_dim).await?;
    if store.needs_full_reindex() {
        log::warn!(
            "[smart] [{}] discarding partial tool sync for '{}' on dimension change — next full sync rebuilds the index",
            server_name,
            tool_name
        );
        return Ok(());
    }
    // 该工具当前生效配置（enabled/描述覆盖/隐藏参数 + 标签）。
    let all = crate::mcp::pool::list_tools_for(server_name).await?;
    let Some(tool) = all.into_iter().find(|t| t.name == tool_name) else {
        // 工具已消失：partial 无目标，交由下次全量 save 收敛。
        return Ok(());
    };
    let filtered = crate::services::server_tool_config_service::apply_tool_filters(
        server_name,
        vec![tool],
    )
    .await?;
    let Some(tool) = filtered.into_iter().find(|t| t.enabled) else {
        return Ok(()); // disabled → 不索引
    };
    let tags_map = crate::services::server_tool_config_service::tool_tags_for_server(server_name)
        .await
        .unwrap_or_default();
    let tags = tags_map.get(tool_name).cloned().unwrap_or_default();
    let model = crate::mv::active_model()
        .await
        .ok_or_else(|| anyhow!("mv model not loaded"))?;
    let text = tool_searchable_text(&tool, &tags);
    let expected_hash = build_toolset_hash_with_tags(
        std::slice::from_ref(&tool),
        &tags_map,
    );
    let embedding = crate::mv::with_model({
        let text = text.clone();
        move |model| model.embed(&text)
    })
    .await
    .map_err(|e| anyhow!("embed tool '{}:{}': {}", server_name, tool_name, e))?;
    let metadata = json!({
        "serverName": server_name,
        "toolName": tool.name,
        "description": tool.description,
        "inputSchema": tool.input_schema,
    });
    let content_id = format!("{}:{}", server_name, tool.name);
    let row = SmartRow {
        content_type: "tool",
        content_id: &content_id,
        server_name,
        tool_name: &tool.name,
        text_content: &text,
        model: &model,
        tool_set_hash: &expected_hash,
        metadata: &metadata,
        embedding: &embedding,
    };
    store.upsert_rows(std::slice::from_ref(&row)).await
}

/// Index one server: skip-check → embed tools + server row → replace rows./// Called from background hooks only (embedding a big tool list takes
/// seconds; never on a request path). `progress` (done, total) fires after
/// each tool embed — used by reindex_all to stream per-tool progress to the
/// reload dialog; lifecycle hooks pass None.
pub async fn save_server_embeddings(
    server_name: &str,
    description: Option<&str>,
    tools: &[Tool],
    progress: Option<&(dyn Fn(usize, usize) + Send + Sync)>,
) -> Result<()> {
    // Lock INSIDE the function (see remove_server_embeddings comment).
    let _g = EMBED_WRITE_LOCK.lock().await;
    if !smart_enabled().await {
        return Ok(());
    }
    if !crate::mv::is_running() {
        return Err(anyhow!("mv runtime not running (smart routing enabled but model not loaded)"));
    }
    let settings = models::get_settings().await;
    let _ = settings; // weights only affect search, not the index

    // Apply the user's per-tool enable/description-override config first:
    // disabled tools are not indexed at all; overridden descriptions are what
    // gets embedded (and would matter for the hash if we hashed descriptions).
    let tools = crate::services::server_tool_config_service::apply_tool_filters(
        server_name,
        tools.to_vec(),
    )
    .await?;
    let tools = tools
        .into_iter()
        .filter(|t| t.enabled)
        .collect::<Vec<_>>();

    // #1720 L2：工具级标签一次取全（hash 与嵌入文本共用，禁二次查库）
    let tags_map = crate::services::server_tool_config_service::tool_tags_for_server(server_name)
        .await
        .unwrap_or_default();
    let expected_hash = build_toolset_hash_with_tags(&tools, &tags_map);
    // #1720：服务器标签并入索引文本（改标签 → server_text 漂移 → 重嵌）。
    let server_tags: Vec<String> = match crate::services::server_service::get_by_name(server_name).await {
        Ok(Some(cfg)) => match crate::models::server::normalize_tags(cfg.tags.as_deref().unwrap_or(&[])) {
            Ok(Some(v)) => v,
            Ok(None) => Vec::new(), // 未打标签
            Err(msg) => {
                // 单标签 >64 字符：记 warn 按无标签处理，不得让索引失败
                log::warn!("[smart] server '{server_name}' has invalid tags, indexing without tags: {msg}");
                Vec::new()
            }
        },
        Ok(None) => Vec::new(), // 虚拟服务器（如 builtin）无 DB 行
        Err(e) => {
            log::warn!("[smart] server '{server_name}' config lookup failed, indexing without tags: {e}");
            Vec::new()
        }
    };
    let server_text = server_searchable_text(server_name, description, &server_tags);
    let model = crate::mv::active_model()
        .await
        .ok_or_else(|| anyhow!("mv model not loaded"))?;
    let embed_dim = crate::mv::embed_dim().unwrap_or(0);

    let store = open_store(embed_dim).await?;
    if store.needs_full_reindex() {
        log::info!("[smart] table recreated (model dim change) — rebuilding index");
    }

    // ── Skip check (origin parity): count + exact content ids + hash + server row.
    let expected_ids: Vec<String> = tools
        .iter()
        .map(|t| format!("{}:{}", server_name, t.name))
        .collect();
    let mut skip = false;
    if !store.needs_full_reindex() {
        match store.identities(server_name, &model).await {
            Ok(existing) => {
                let count_ok = existing.len() == tools.len();
                let ids_ok = {
                    let mut a: Vec<String> = existing.iter().map(|(id, _)| id.clone()).collect();
                    a.sort();
                    let mut b = expected_ids.clone();
                    b.sort();
                    a == b
                };
                let hash_ok =
                    !existing.is_empty() && existing.iter().all(|(_, h)| *h == expected_hash);
                let server_ok = matches!(
                    store.server_row(server_name).await,
                    Ok(Some((m, t))) if m == model && t == server_text
                );
                skip = count_ok && ids_ok && hash_ok && server_ok;
            }
            Err(e) => {
                log::warn!(
                    "[smart] skip check failed for '{}', full sync: {}",
                    server_name,
                    e
                );
            }
        }
    }
    if skip {
        log::info!(
            "[smart] '{}' tool set up-to-date (model={}, hash={}…), skipping",
            server_name,
            model,
            &expected_hash[..12.min(expected_hash.len())]
        );
        return Ok(());
    }
    log::info!(
        "[smart] indexing '{}' ({} tools, model={}, hash={}…)",
        server_name,
        tools.len(),
        model,
        &expected_hash[..12.min(expected_hash.len())]
    );

    // ── Phase 1: embed everything under one mv lock hold (sync closure).
    let texts: Vec<String> = tools
        .iter()
        .map(|t| tool_searchable_text(t, tags_map.get(&t.name).map(Vec::as_slice).unwrap_or(&[])))
        .collect();
    let texts_for_embed = texts.clone();
    let tool_total = tools.len();
    let embeddings = crate::mv::with_model(move |model| -> Result<Vec<Vec<f32>>> {
        let mut out = Vec::with_capacity(texts_for_embed.len());
        for (i, text) in texts_for_embed.iter().enumerate() {
            out.push(model.embed(text)?);
            if let Some(p) = progress {
                p(i + 1, tool_total);
            }
        }
        Ok(out)
    })
    .await
    .map_err(|e| anyhow!("embed tools for '{}': {}", server_name, e))?;
    let server_text_for_embed = server_text.clone();
    let server_embedding = crate::mv::with_model(move |model| model.embed(&server_text_for_embed))
        .await
        .map_err(|e| anyhow!("embed server row for '{}': {}", server_name, e))?;

    // ── Phase 2: persist (delete + insert under the store's connection).
    let content_ids: Vec<String> = tools
        .iter()
        .map(|t| format!("{}:{}", server_name, t.name))
        .collect();
    let metadatas: Vec<Value> = tools
        .iter()
        .map(|t| {
            json!({
                "serverName": server_name,
                "toolName": t.name,
                "description": t.description,
                "inputSchema": t.input_schema,
            })
        })
        .collect();
    let server_meta = json!({ "serverName": server_name });
    let mut rows: Vec<SmartRow> = Vec::with_capacity(tools.len() + 1);
    for i in 0..tools.len() {
        rows.push(SmartRow {
            content_type: "tool",
            content_id: &content_ids[i],
            server_name,
            tool_name: &tools[i].name,
            text_content: &texts[i],
            model: &model,
            tool_set_hash: &expected_hash,
            metadata: &metadatas[i],
            embedding: &embeddings[i],
        });
    }
    // Borrow dance: content_id/text borrow `server_name`/`server_text`.
    let server_content_id = server_name.to_string();
    rows.push(SmartRow {
        content_type: "server",
        content_id: &server_content_id,
        server_name,
        tool_name: "",
        text_content: &server_text,
        model: &model,
        tool_set_hash: "",
        metadata: &server_meta,
        embedding: &server_embedding,
    });
    store.replace_server(server_name, &rows).await?;
    Ok(())
}

/// Re-index every connected server (boot restore when SR is on / model swap /
/// manual reindex). The per-server skip check makes repeated runs cheap.
/// Number of servers that will produce rows in a reindex run (enabled AND
/// connected-or-on-demand AND non-empty tools) + the builtin virtual server.
/// Read-only mirror of reindex_all's denominator — the model-swap dialog
/// shows "N 个服务器" in the confirm phase before any progress event exists.
/// (server_count, total_tool_count) a reindex run will cover — the
/// model-swap dialog's confirm-phase meta "N 个服务器 M 个工具" (both are
/// totals needing reload).
///
/// Source-of-truth parity with the servers page: counts come from the same
/// composition `commands::servers::list_servers` uses (pool tools +
/// apply_tool_filters + the builtin virtual server), so every real server's
/// number equals its card chip. The 3 Smart Routing meta tools are excluded
/// from the tool total (they are the search UI, not re-embedded rows) — the
/// builtin card shows them, so the dialog total is the page sum minus 3.
pub async fn reindex_participants() -> Result<(usize, usize)> {
    if !smart_enabled().await {
        return Ok((0, 0));
    }
    let configs = crate::services::server_service::list_all().await?;
    let mut n = 0usize;
    let mut tools_total = 0usize;
    for c in configs.iter() {
        if !c.enabled {
            continue;
        }
        let tools = match crate::mcp::pool::get_entry_info(&c.name).await {
            Some((st, tools)) if (st.connected || st.start_on_demand) && !tools.is_empty() => tools,
            _ => continue,
        };
        let tools = crate::services::server_tool_config_service::apply_tool_filters(&c.name, tools)
            .await
            .unwrap_or_else(|e| {
                log::warn!("[smart] participants apply_tool_filters({}): {}", c.name, e);
                Vec::new()
            });
        n += 1;
        tools_total += tools.iter().filter(|t| !crate::smart_routing::meta::is_meta_tool(&t.name)).count();
    }
    // Builtin virtual server — same source as the servers page card.
    if let Some(info) = crate::rag::service::builtin_server_info().await {
        if info.config.enabled {
            let cnt = info
                .tools
                .iter()
                .filter(|t| !crate::smart_routing::meta::is_meta_tool(&t.name))
                .count();
            if cnt > 0 {
                n += 1;
                tools_total += cnt;
            }
        }
    }
    Ok((n, tools_total))
}

/// Set for the duration of a full smart reindex so `select_model` cannot
/// switch models mid-loop (mixed embeddings + purge_stale_model_rows would
/// silently drop early servers' rows — review round 12; mirrors the rag
/// side's REINDEX_ALL_RUNNING).
static SMART_REINDEX_RUNNING: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

/// True while a full smart reindex is in progress (select_model consults
/// this alongside the rag-side flag).
pub fn reindex_running() -> bool {
    SMART_REINDEX_RUNNING.load(std::sync::atomic::Ordering::SeqCst)
}

pub async fn reindex_all() -> Result<usize> {
    if SMART_REINDEX_RUNNING.swap(true, std::sync::atomic::Ordering::SeqCst) {
        return Err(anyhow!("a smart reindex is already in progress"));
    }
    // Panic-safe: a panic mid-reindex must not latch the flag forever.
    struct Guard;
    impl Drop for Guard {
        fn drop(&mut self) {
            SMART_REINDEX_RUNNING.store(false, std::sync::atomic::Ordering::SeqCst);
        }
    }
    let _guard = Guard;
    if !smart_enabled().await {
        return Ok(0);
    }
    if !crate::mv::is_running() {
        return Err(anyhow!("mv runtime not running"));
    }
    let servers = crate::services::server_service::list_all().await?;
    let known_servers: std::collections::HashSet<String> = servers
        .iter()
        .map(|c| c.name.clone())
        .chain(std::iter::once(crate::rag::service::BUILTIN_SERVER_NAME.to_string()))
        .collect();
    // Progress denominator = servers that will actually produce rows (enabled
    // AND connected-or-on-demand AND non-empty) + the builtin virtual server.
    // Emitted on `smart://reindex-progress` so the model-swap dialog (v2) can
    // show a per-server bar alongside the RAG docs bar.
    let mut participating: Vec<&crate::models::server::ServerConfig> = Vec::new();
    for c in servers.iter() {
        if !c.enabled {
            continue;
        }
        let ok = matches!(
            crate::mcp::pool::get_entry_info(&c.name).await,
            Some((st, tools)) if (st.connected || st.start_on_demand) && !tools.is_empty()
        );
        if ok {
            participating.push(c);
        }
    }
    let total = participating.len() + 1; // + builtin
    let mut done: u32 = 0;
    let emit_prog = |cur: u32, tot: u32, name: &str, tools: usize, tool_done: usize| {
        if let Some(app) = crate::mcp::progress::get_app_handle() {
            use tauri::Emitter;
            let _ = app.emit(
                "smart://reindex-progress",
                serde_json::json!({ "current": cur, "total": tot, "name": name, "tools": tools, "toolDone": tool_done, "toolTotal": tools }),
            );
        }
    };
    emit_prog(0, total as u32, "", 0, 0);
    let mut indexed = 0usize;
    for cfg in servers {
        if !cfg.enabled {
            // Disabled servers contribute no rows; clean any stale ones.
            let _ = remove_server_embeddings(&cfg.name).await;
            continue;
        }
        let tools = match crate::mcp::pool::get_entry_info(&cfg.name).await {
            // Sleeping on-demand servers keep their cached tools discoverable
            // (parity with the non-smart tools/list: connected ||
            // start_on_demand) — a hit will cold-start them via call_tool.
            Some((status, tools)) if status.connected || status.start_on_demand => tools,
            _ => {
                // Disconnected (and not on-demand): the non-smart listing
                // surfaces nothing for this server — drop its stale rows so
                // $smart search doesn't return uncallable tools.
                let _ = remove_server_embeddings(&cfg.name).await;
                continue;
            }
        };
        if tools.is_empty() {
            let _ = remove_server_embeddings(&cfg.name).await;
            continue;
        }
        match save_server_embeddings(&cfg.name, cfg.description.as_deref(), &tools, Some(&|done: usize, total: usize| emit_prog(done as u32, total as u32, &cfg.name, total, done))).await {
            Ok(()) => {
                indexed += 1;
                done += 1;
                emit_prog(done, total as u32, &cfg.name, tools.len(), tools.len());
            }
            Err(e) => {
                log::warn!("[smart] reindex '{}': {}", cfg.name, e);
                crate::services::app_logger::log_to_db("warn", &format!("[smart] reindex '{}' failed: {e:#}", cfg.name));
                done += 1;
                emit_prog(done, total as u32, &cfg.name, tools.len(), tools.len());
            }
        }
    }
    // Builtin "mcphub-desktop" server: virtual (no pool entry / DB row) —
    // without indexing it here, smart_route_search can never discover its tools
    // and resolve_tool would fail for them. Source of truth =
    // rag::service::builtin_server_tools() — the SAME assembly every listing
    // uses — minus the smart meta tools themselves (they are the SEARCH UI,
    // not search targets; indexing them would let smart_route_search return
    // itself/siblings as results). New builtin tools added later are picked
    // up automatically — no per-tool list to maintain here.
    //
    // The read-decide-write runs under BUILTIN_INDEX_SYNC_LOCK (shared with
    // the RAG/decision toggle syncs): the embedding below can take minutes,
    // and a toggle landing mid-reindex must not be clobbered by this stale
    // pre-toggle write. The guard is dropped at the end of the builtin
    // section (not held across the rest of the reindex) so toggle syncs are
    // only deferred for the builtin embedding, not the whole pass.
    {
        let builtin_sync_guard = crate::rag::service::BUILTIN_INDEX_SYNC_LOCK.lock().await;
        let builtin_desc = Some(crate::rag::service::BUILTIN_SERVER_DESCRIPTION.to_string());
        let builtin_tools = crate::rag::service::builtin_server_tools()
            .await
            .into_iter()
            .filter(|t| !crate::smart_routing::meta::is_meta_tool(&t.name))
            .collect::<Vec<_>>();
        if !builtin_tools.is_empty() {
            match save_server_embeddings(crate::rag::service::BUILTIN_SERVER_NAME, builtin_desc.as_deref(), &builtin_tools, Some(&|done: usize, total: usize| emit_prog(done as u32, total as u32, crate::rag::service::BUILTIN_SERVER_NAME, total, done))).await {
                Ok(()) => {
                    indexed += 1;
                    done += 1;
                    emit_prog(done, total as u32, crate::rag::service::BUILTIN_SERVER_NAME, builtin_tools.len(), builtin_tools.len());
                    crate::services::app_logger::log_to_db("info", &format!("[smart] reindex builtin: {} tools", builtin_tools.len()));
                }
                Err(e) => {
                    log::warn!("[smart] reindex builtin: {}", e);
                    crate::services::app_logger::log_to_db("warn", &format!("[smart] reindex builtin failed: {e:#}"));
                    done += 1;
                    emit_prog(done, total as u32, crate::rag::service::BUILTIN_SERVER_NAME, builtin_tools.len(), builtin_tools.len());
                }
            }
        } else {
            let _ = remove_server_embeddings(crate::rag::service::BUILTIN_SERVER_NAME).await;
            crate::services::app_logger::log_to_db("warn", "[smart] reindex builtin: NO tools to index (rag disabled or filtered empty)");
        }
        drop(builtin_sync_guard);
    }
    // Ghost cleanup: servers whose DB row is GONE but whose embeddings remain
    // (their delete hook no-op'd while Smart Routing was disabled) would keep
    // surfacing in global $smart searches as unresolvable hits. Reconcile the
    // table against the known-server set (list_all + builtin). The set is
    // RE-FETCHED here: the embedding loop above can take minutes, and a server
    // added (+auto-connected → hook-indexed) in that window is absent from the
    // loop-start snapshot — reconciling against it would delete freshly
    // indexed rows for a live server.
    let known_now = match crate::services::server_service::list_all().await {
        Ok(servers) => servers
            .iter()
            .map(|c| c.name.clone())
            .chain(std::iter::once(crate::rag::service::BUILTIN_SERVER_NAME.to_string()))
            .collect::<std::collections::HashSet<String>>(),
        // Read failure: fall back to the loop-start snapshot (stale set is
        // still better than skipping reconciliation entirely).
        Err(_) => known_servers.clone(),
    };
    match super::store::store_index_summary().await {
        Ok(summary) => {
            for (server, count) in summary {
                if count > 0 && !known_now.contains(&server) {
                    log::info!("[smart] reindex: removing ghost rows for '{}' (config gone)", server);
                    let _ = remove_server_embeddings(&server).await;
                }
            }
        }
        Err(e) => log::warn!("[smart] reindex ghost reconciliation: {}", e),
    }
    Ok(indexed)
}

/// Model-reload hook: after mv loads a (possibly different) model, purge rows
/// embedded by ANY OTHER model (same-dim swaps don't recreate the table, so
/// stale rows would silently mix into searches). Purge ONLY — the caller
/// (model-swap dialog flow) re-indexes explicitly after the RAG re-embed so
/// the two progress rows run in order. Fire-and-forget; failures logged.
pub async fn purge_stale_model_rows(model: &str) {
    if !smart_enabled().await {
        return;
    }
    // Purge under the global write lock: a lifecycle hook spawned before the
    // reload may still be embedding with the OLD model inside replace_server —
    // purging without the lock would race and leave old-model rows behind.
    {
        let _g = EMBED_WRITE_LOCK.lock().await;
        let embed_dim = crate::mv::embed_dim().unwrap_or(0);
        let Ok(store) = open_store(embed_dim).await else {
            return;
        };
        // Drop rows from other models.
        let stale_filter = format!("model != '{}'", model.replace('\'', "''"));
        if let Err(e) = store.delete_where(&stale_filter).await {
            log::warn!("[smart] purge stale rows after model reload: {}", e);
        }
    }
}

async fn open_store(embed_dim: usize) -> Result<SmartToolStore> {
    let conn = crate::mv::connection_async().await?;
    SmartToolStore::open_with_conn(conn, embed_dim).await
}

#[cfg(test)]
mod server_text_tests {
    use super::*;

    /// #1720：服务器标签并入 searchable text（改标签 → server_text 漂移 → 重嵌）。
    #[test]
    fn server_searchable_text_includes_tags() {
        assert_eq!(server_searchable_text("db", None, &[]), "db");
        assert_eq!(server_searchable_text("db", Some("Postgres"), &[]), "db Postgres");
        assert_eq!(
            server_searchable_text("db", Some("Postgres"), &["sql".to_string(), "etl".to_string()]),
            "db Postgres sql etl"
        );
        // 空白标签被过滤
        assert_eq!(
            server_searchable_text("db", None, &["  ".to_string(), "sql".to_string()]),
            "db sql"
        );
        // tags 变化 → 文本漂移（skip-check 失配 → 重嵌）
        let a = server_searchable_text("db", Some("d"), &["sql".to_string()]);
        let b = server_searchable_text("db", Some("d"), &["sql".to_string(), "olap".to_string()]);
        assert_ne!(a, b);
    }
}
