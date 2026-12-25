//! Hybrid retrieval over the `smart_tool` index (desktop semantics, §4.2):
//! vector channel (cosine via lancedb) + keyword channel (LIKE) merged by
//! weighted score, threshold-filtered, truncated to max_results. This
//! replaces origin's dynamic thresholds / 0.8+0.2 server mixing.
//!
//! The merge is a pure function (`merge_hits`) so the weighting/threshold
//! behavior is unit-testable without a model or lancedb.

use anyhow::{anyhow, Result};
use serde::Serialize;
use std::collections::{HashMap, HashSet};

use super::models;
use super::store::SmartHit;

/// One merged, scored result handed to the meta-tool layer (P4).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SmartSearchResult {
    pub server_name: String,
    pub tool_name: String,
    pub content_id: String,
    pub content_type: String,
    pub text_content: String,
    pub metadata: Option<serde_json::Value>,
    /// Final weighted score: per-channel scores are in [0,1] but the user
    ///-configured weights are NOT normalized to sum to 1, so the combined
    /// score can reach up to 2.0 (e.g. both weights at 1.0).
    pub score: f32,
}

/// Weighted merge of the two channels (PURE — unit tested):
/// - key = (server_name, tool_name) (server rows have an empty tool_name);
/// - vec score = 1 - cosine distance, clamped [0,1];
/// - kw score  = matched DISTINCT query terms / total distinct terms;
/// - final = vw * vec + kw * kwScore, dropped below `threshold`, sorted desc,
///   truncated to `limit`.
pub fn merge_hits(
    vec_hits: &[SmartHit],
    kw_hits: &[SmartHit],
    query: &str,
    vector_weight: f32,
    keyword_weight: f32,
    threshold: f32,
    limit: usize,
) -> Vec<SmartSearchResult> {
    use std::collections::{HashMap, HashSet};

    let terms: Vec<String> = query
        .split_whitespace()
        .filter(|t| !t.is_empty())
        .map(|t| t.to_lowercase())
        .collect();

    // Collect per-channel scores FIRST, then merge — order-independent (a hit
    // in both channels contributes vw*vs + kw*ks regardless of which channel
    // created the entry).
    let mut vs: HashMap<(String, String), (f32, &SmartHit)> = HashMap::new();
    for h in vec_hits {
        vs.insert(
            (h.server_name.clone(), h.tool_name.clone()),
            ((1.0 - h.distance).clamp(0.0, 1.0), h),
        );
    }
    // Dedup terms before scoring: matched counts TERMS, so a repeated query
    // word ("deploy deploy") double-counts — a doc matching ONE distinct term
    // scored 1.0, identical to a full-match doc, bypassing score_threshold.
    let distinct: std::collections::BTreeSet<String> = terms.iter().cloned().collect();
    let distinct_count = distinct.len().max(1) as f32;
    let mut ks: HashMap<(String, String), f32> = HashMap::new();
    for h in kw_hits {
        let lower = h.text_content.to_lowercase();
        let matched = distinct.iter().filter(|t| lower.contains(t.as_str())).count();
        ks.insert(
            (h.server_name.clone(), h.tool_name.clone()),
            (matched as f32) / distinct_count,
        );
    }

    let mut out: Vec<SmartSearchResult> = Vec::with_capacity(vs.len().max(ks.len()));
    for (key, (score, h)) in vs.iter() {
        let mut r = to_result(h, score * vector_weight);
        if let Some(k) = ks.get(key) {
            r.score += k * keyword_weight;
        }
        out.push(r);
    }
    for (key, k) in ks.iter() {
        if vs.contains_key(key) {
            continue; // already merged above
        }
        if let Some(h) = kw_hits.iter().find(|h| {
            *key == (h.server_name.clone(), h.tool_name.clone())
        }) {
            let mut r = to_result(h, 0.0);
            r.score = k * keyword_weight;
            out.push(r);
        }
    }

    out.retain(|r| r.score >= threshold);
    // Deterministic total order: HashMap iteration order is random, so
    // score-tied entries would otherwise make the truncate(limit) cut
    // non-deterministic across calls. Byte-order (server, tool) tiebreak.
    out.sort_by(|a, b| {
        b.score
            .partial_cmp(&a.score)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.server_name.cmp(&b.server_name))
            .then_with(|| a.tool_name.cmp(&b.tool_name))
    });
    out.truncate(limit);
    out
}

fn to_result(h: &SmartHit, score: f32) -> SmartSearchResult {
    SmartSearchResult {
        server_name: h.server_name.clone(),
        tool_name: h.tool_name.clone(),
        content_id: h.content_id.clone(),
        content_type: h.content_type.clone(),
        text_content: h.text_content.clone(),
        metadata: h.metadata.clone(),
        score,
    }
}

/// Full hybrid search. `allowed_servers` = None → all servers (global `$smart`
/// scope); Some(list) → group/server scope filter. `limit_override` = the
/// meta-tool's `limit` argument (clamped to [1, 100], origin parity —
/// does NOT shrink with the server's max_results window).
pub async fn search(
    query: &str,
    limit_override: Option<u32>,
    allowed_servers: Option<Vec<String>>,
    merge_limit: Option<usize>,
    threshold_override: Option<f32>,
) -> Result<Vec<SmartSearchResult>> {
    let settings = models::get_settings().await;
    if !settings.enabled {
        return Err(anyhow!("smart routing is not enabled"));
    }
    if !crate::mv::is_running() {
        return Err(anyhow!("mv runtime not running"));
    }
    // The exploratory search dialog passes Some(0.0): a human browsing wants
    // to see below-threshold matches too (scored, so they can judge); the
    // $smart meta tool keeps the configured threshold (routing decisions
    // should stay conservative).
    let score_threshold = threshold_override.unwrap_or(settings.score_threshold);
    // 显式客户端 limit 钳 [1,100]（origin smartRoutingService.ts:975 parity，
    // 与 meta 层注释一致）：不随服务端 max_results 窗口收缩——此前无过滤
    // 路径被静默截到 max_results，与 filtered 分支（merge_limit=MAX +
    // take(limit_n)）行为不一致。None 仍用配置窗口。
    let limit = match limit_override {
        Some(n) => n.clamp(1, 100) as usize,
        None => settings.max_results as usize,
    };
    // Fetch more candidates than the limit so the Rust-side merge + threshold
    // filtering still yields enough hits after pruning (same rationale as RAG).
    let fetch = limit * 4;

    // Phase the locks like rag::search: mv (embed) first, released before the
    // store queries (each opens its own table handle off the shared connection).
    // #1619 parity: query embedding through the configurable cache (off by
    // default; systemConfig.mv.queryEmbeddingCache). The mv lock is taken
    // inside the closure, as before.
    let query_text = query.to_string();
    let qvec = crate::mv::query_cache::embed_query_cached(&query_text, |t| async move {
        crate::mv::with_model(|m| m.embed(&t))
            .await
            .map_err(|e| anyhow!("embed query: {}", e))
    })
    .await?;

    let embed_dim = crate::mv::embed_dim().unwrap_or(0);
    let conn = crate::mv::connection_async().await?;
    let store = super::store::SmartToolStore::open_with_conn(conn, embed_dim).await?;
    let allowed = allowed_servers.as_deref();

    let vec_hits = if settings.vector_weight > 0.0 {
        store
            .vector_search(&qvec, fetch, allowed)
            .await
            .unwrap_or_else(|e| {
                log::warn!("[smart] vector search failed: {}", e);
                Vec::new()
            })
    } else {
        Vec::new()
    };
    let kw_hits = if settings.keyword_weight > 0.0 {
        let kw_query = query.to_string();
        store
            .keyword_search(&kw_query, fetch, allowed)
            .await
            .unwrap_or_else(|e| {
                log::warn!("[smart] keyword search failed: {}", e);
                Vec::new()
            })
    } else {
        Vec::new()
    };

    // Server-level rows exist only for the performance panel; they must not
    // consume `limit` slots in the merge truncation (meta layer would filter
    // them out AFTER truncate, wasting result slots for real tools).
    let keep_tool = |h: &super::store::SmartHit| h.content_type == "tool";
    let vec_hits: Vec<_> = vec_hits.into_iter().filter(keep_tool).collect();
    let kw_hits: Vec<_> = kw_hits.into_iter().filter(keep_tool).collect();

    // Enabled-state drift filter: a tool disabled AFTER indexing must not be
    // served. One config read per distinct server (tiny table).
    // T21.3：禁用态过滤后再剔除索引陈旧行（工具已不存在于服务器当前列表）。
    let (vec_hits, kw_hits) = filter_disabled(vec_hits, kw_hits).await;
    let hits = filter_stale(vec_hits, kw_hits).await;

    // merge_limit lets the caller keep ALL fetched candidates through the
    // merge (instead of truncating to `limit`) when it intends to apply its
    // own post-merge filtering (group gate / pin parity) — truncating first
    // defeated the over-fetch and could hide valid gated hits below the cut.
    Ok(merge_hits(
        &hits.0,
        &hits.1,
        query,
        settings.vector_weight,
        settings.keyword_weight,
        score_threshold,
        merge_limit.unwrap_or(limit),
    ))
}

/// Split hits back into the two channels after removing rows whose tool is
/// now disabled via server_tool_config (server rows always pass).
async fn filter_disabled(
    vec_hits: Vec<super::store::SmartHit>,
    kw_hits: Vec<super::store::SmartHit>,
) -> (Vec<super::store::SmartHit>, Vec<super::store::SmartHit>) {
    let mut servers: Vec<String> = Vec::new();
    for h in vec_hits.iter().chain(kw_hits.iter()) {
        if h.content_type == "tool" && !servers.iter().any(|s| s == &h.server_name) {
            servers.push(h.server_name.clone());
        }
    }
    // Set of disabled (server, tool) pairs.
    let mut disabled: std::collections::HashSet<(String, String)> =
        std::collections::HashSet::new();
    for s in &servers {
        if let Ok(cfgs) =
            crate::services::server_tool_config_service::list_for_server(s, Some("tool")).await
        {
            for c in cfgs {
                if !c.enabled {
                    disabled.insert((s.clone(), c.item_name.clone()));
                }
            }
        }
    }
    if disabled.is_empty() {
        return (vec_hits, kw_hits);
    }
    let keep = |h: &super::store::SmartHit| {
        h.content_type != "tool" || !disabled.contains(&(h.server_name.clone(), h.tool_name.clone()))
    };
    (
        vec_hits.into_iter().filter(keep).collect(),
        kw_hits.into_iter().filter(keep).collect(),
    )
}

/// T21.3（origin #2016）：丢弃索引陈旧行——工具已从服务器消失但索引未
/// prune（per-user 同步从不删除旧行），describe_tool/call_tool 会拒绝这些
/// 名字，搜索结果必须同样剔除。服务器**无工具列表**（未连接/列表为空）时
/// 保留命中（对齐上游「keeps the stored hits while the server has no tool
/// list」——离线服务器的历史结果仍有导航价值）。每服务器至多一次缓存读
/// （list_tools_for 读池缓存，不发网络）。
async fn filter_stale(
    vec_hits: Vec<super::store::SmartHit>,
    kw_hits: Vec<super::store::SmartHit>,
) -> (Vec<super::store::SmartHit>, Vec<super::store::SmartHit>) {
    let mut servers: Vec<String> = Vec::new();
    for h in vec_hits.iter().chain(kw_hits.iter()) {
        if h.content_type == "tool" && !servers.iter().any(|s| s == &h.server_name) {
            servers.push(h.server_name.clone());
        }
    }
    // (server, 现役工具名集合)；None = 服务器无列表（保留全部命中）。
    let mut live: HashMap<String, Option<HashSet<String>>> = HashMap::new();
    for s in &servers {
        let names = match crate::mcp::pool::list_tools_for(s).await {
            Ok(tools) if !tools.is_empty() => {
                Some(tools.into_iter().map(|t| t.name).collect::<HashSet<_>>())
            }
            _ => None,
        };
        live.insert(s.clone(), names);
    }
    if live.values().all(|v| v.is_none()) {
        return (vec_hits, kw_hits);
    }
    let keep = |h: &super::store::SmartHit| {
        if h.content_type != "tool" {
            return true;
        }
        match live.get(&h.server_name) {
            Some(Some(names)) => names.contains(&h.tool_name),
            _ => true,
        }
    };
    (
        vec_hits.into_iter().filter(keep).collect(),
        kw_hits.into_iter().filter(keep).collect(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::server::Tool;

    fn hit(server: &str, tool: &str, text: &str, distance: f32) -> SmartHit {
        SmartHit {
            content_type: if tool.is_empty() { "server" } else { "tool" }.to_string(),
            content_id: format!("{}:{}", server, tool),
            server_name: server.to_string(),
            tool_name: tool.to_string(),
            text_content: text.to_string(),
            metadata: None,
            distance,
        }
    }

    #[test]
    fn merge_weights_and_threshold() {
        let vec_hits = vec![hit("s1", "alpha", "alpha text", 0.2), hit("s1", "beta", "beta text", 0.9)];
        let kw_hits = vec![hit("s1", "alpha", "alpha text", 0.0)];
        // alpha: vec 0.8, kw 1.0 (single term matched) → 0.5*0.8 + 0.5*1.0 = 0.9
        // beta:  vec 0.1, kw 0.0 → 0.05
        let out = merge_hits(&vec_hits, &kw_hits, "alpha", 0.5, 0.5, 0.4, 50);
        assert_eq!(out.len(), 1, "beta (0.05) must be dropped by threshold 0.4");
        assert_eq!(out[0].tool_name, "alpha");
        assert!((out[0].score - 0.9).abs() < 1e-4);
    }

    #[test]
    fn merge_order_independent() {
        // A hit present in BOTH channels gets vw*vs + kw*ks; a kw-only hit is
        // still emitted. Combined case exercises both merge paths in one call.
        let v = vec![hit("s1", "alpha", "alpha text", 0.2)]; // vs=0.8
        let k = vec![
            hit("s1", "alpha", "alpha text", 0.0),   // ks=1.0 → 0.5*0.8+0.5*1.0=0.9
            hit("s1", "gamma", "alpha gamma", 0.0),  // kw-only, ks=1.0 → 0.5
        ];
        let out = merge_hits(&v, &k, "alpha", 0.5, 0.5, 0.4, 50);
        assert_eq!(out.len(), 2);
        assert_eq!(out[0].tool_name, "alpha");
        assert!((out[0].score - 0.9).abs() < 1e-4);
        assert_eq!(out[1].tool_name, "gamma");
        assert!((out[1].score - 0.5).abs() < 1e-4);
        // A kw-only hit whose text matches nothing scores 0 → dropped at
        // threshold 0.4 (0 >= 0 would pass, so use a no-match text).
        let k2 = vec![hit("s1", "delta", "unrelated words", 0.0)];
        let out2 = merge_hits(&v, &k2, "alpha", 0.5, 0.5, 0.0, 50);
        assert_eq!(out2.len(), 2, "delta scores 0 but threshold 0 keeps it");
        assert_eq!(out2[1].tool_name, "delta");
    }

    #[test]
    fn merge_keyword_only_and_ordering() {
        let kw_hits = vec![
            hit("s1", "a", "deploy stuff", 0.0),
            hit("s1", "b", "deploy deploy things", 0.0),
        ];
        // Two-term query: b matches both (1.0), a matches one (0.5) — b first.
        let out = merge_hits(&[], &kw_hits, "deploy things", 0.0, 1.0, 0.0, 50);
        assert_eq!(out.len(), 2);
        assert_eq!(out[0].tool_name, "b");
        assert!((out[0].score - 1.0).abs() < 1e-4);
        assert!((out[1].score - 0.5).abs() < 1e-4);
    }

    #[test]
    fn merge_respects_limit() {
        let kw_hits: Vec<SmartHit> = (0..10)
            .map(|i| hit("s", &format!("t{}", i), "deploy", 0.0))
            .collect();
        let out = merge_hits(&[], &kw_hits, "deploy", 0.0, 1.0, 0.0, 3);
        assert_eq!(out.len(), 3);
    }

    #[test]
    fn merge_limit_usize_max_no_truncate_no_overflow() {
        // merge_limit=usize::MAX must keep every hit and must not overflow /
        // panic in the truncate path (regression guard for unbounded limits).
        let kw_hits: Vec<SmartHit> = (0..25)
            .map(|i| hit("s", &format!("t{:02}", i), "deploy", 0.0))
            .collect();
        let vec_hits: Vec<SmartHit> = (0..7)
            .map(|i| hit("v", &format!("u{:02}", i), "deploy", 0.1))
            .collect();
        let out = merge_hits(&vec_hits, &kw_hits, "deploy", 0.5, 0.5, 0.0, usize::MAX);
        assert_eq!(out.len(), 32, "no truncation at usize::MAX");
        assert!(out.iter().all(|r| r.score.is_finite()));
    }

    #[test]
    fn merge_dedup_sums_scores_across_channels() {
        // The same (server, tool) present in BOTH channels is deduped into a
        // single result whose score is the SUM vw*vs + kw*ks — not two rows.
        let v = vec![hit("s1", "alpha", "alpha text", 0.2)]; // vs = 0.8
        let k = vec![hit("s1", "alpha", "alpha text", 0.0)]; // ks = 1.0
        let out = merge_hits(&v, &k, "alpha", 0.5, 0.5, 0.0, 50);
        assert_eq!(out.len(), 1, "dual-channel hit must dedup to one row");
        assert!((out[0].score - (0.5 * 0.8 + 0.5 * 1.0)).abs() < 1e-4);
        assert_eq!(out[0].tool_name, "alpha");
    }

    #[test]
    fn merge_empty_inputs_return_empty() {
        let out = merge_hits(&[], &[], "anything", 0.5, 0.5, 0.0, usize::MAX);
        assert!(out.is_empty(), "no panic on empty input, empty output");
        // Empty with a threshold too.
        let out2 = merge_hits(&[], &[], "", 1.0, 1.0, 0.5, 10);
        assert!(out2.is_empty());
    }

    #[test]
    fn merge_server_rows_participate() {
        // Server rows (empty tool_name) get scored like tools; the meta layer
        // decides what to do with them.
        let vec_hits = vec![hit("s1", "", "server s1 description", 0.1)];
        let out = merge_hits(&vec_hits, &[], "server", 1.0, 0.0, 0.0, 50);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].content_type, "server");
        assert!((out[0].score - 0.9).abs() < 1e-4);
    }

    // ── hash tests ──────────────────────────────────────────────────────────

    fn tool(name: &str, schema: serde_json::Value) -> Tool {
        Tool {
            hidden_params: None,
            disable_result_compression: None,
            name: name.to_string(),
            description: Some("upstream desc".to_string()),
            input_schema: schema,
            server_name: "s".to_string(),
            enabled: true,
            annotations: None,
            output_schema: None,
            title: None,
            execution: None,
            icons: None,
            meta: None,
            description_overridden: false,
        }
    }

    #[test]
    fn toolset_hash_stable_and_change_sensitive() {
        let a = tool("t1", serde_json::json!({"type":"object","properties":{"x":{"type":"string"}}}));
        let b = tool("t2", serde_json::json!({"type":"object"}));
        let h1 = super::super::index::build_toolset_hash(&[a.clone(), b.clone()]);
        let h2 = super::super::index::build_toolset_hash(&[b, a.clone()]); // order-insensitive
        assert_eq!(h1, h2, "tool order must not change the hash");
        // Different description (upstream churn) must NOT change the hash.
        let mut a2 = a.clone();
        a2.description = Some("totally different dynamic content".into());
        let h3 = super::super::index::build_toolset_hash(&[a2, tool("t2", serde_json::json!({"type":"object"}))]);
        assert_eq!(h1, h3, "upstream description churn must not invalidate the cache");
        // A USER description override MUST change the hash (origin #1198:
        // override edits trigger a re-embed).
        let mut a3 = a.clone();
        a3.description = Some("user override text".into());
        a3.description_overridden = true;
        let h5 = super::super::index::build_toolset_hash(&[a3, tool("t2", serde_json::json!({"type":"object"}))]);
        assert_ne!(h1, h5, "description override edit must invalidate the cache");
        // A schema change MUST change the hash.
        let h4 = super::super::index::build_toolset_hash(&[
            a,
            tool("t2", serde_json::json!({"type":"object","properties":{"y":{"type":"number"}}})),
        ]);
        assert_ne!(h1, h4);
        // Determinism across calls (scrypt is keyed + deterministic).
        assert_eq!(h3, super::super::index::build_toolset_hash(&[
            tool("t1", serde_json::json!({"type":"object","properties":{"x":{"type":"string"}}})),
            tool("t2", serde_json::json!({"type":"object"})),
        ]));
        // #1720 L2：同工具集但工具标签变化 → hash 变化（重嵌触发）。
        let mut tags_map = std::collections::HashMap::new();
        tags_map.insert("t1".to_string(), vec!["sql".to_string()]);
        let h_tags = super::super::index::build_toolset_hash_with_tags(
            &[tool("t1", serde_json::json!({"type":"object"})), tool("t2", serde_json::json!({"type":"object"}))],
            &tags_map,
        );
        assert_ne!(
            h_tags,
            super::super::index::build_toolset_hash_with_tags(
                &[tool("t1", serde_json::json!({"type":"object"})), tool("t2", serde_json::json!({"type":"object"}))],
                &std::collections::HashMap::new(),
            ),
            "tool tag change must invalidate the cache"
        );
        // 空 map 与「两工具都空标签」map hash 相等。
        let mut empty_tags = std::collections::HashMap::new();
        empty_tags.insert("t1".to_string(), Vec::<String>::new());
        empty_tags.insert("t2".to_string(), Vec::<String>::new());
        assert_eq!(
            super::super::index::build_toolset_hash_with_tags(
                &[tool("t1", serde_json::json!({"type":"object"})), tool("t2", serde_json::json!({"type":"object"}))],
                &empty_tags,
            ),
            super::super::index::build_toolset_hash_with_tags(
                &[tool("t1", serde_json::json!({"type":"object"})), tool("t2", serde_json::json!({"type":"object"}))],
                &std::collections::HashMap::new(),
            ),
        );
    }

    #[test]
    fn build_toolset_hash_with_tags_change_detection() {
        let tools = [tool("t1", serde_json::json!({"type":"object"}))];
        let base = super::super::index::build_toolset_hash_with_tags(&tools, &std::collections::HashMap::new());
        let mut with_tag = std::collections::HashMap::new();
        with_tag.insert("t1".to_string(), vec!["perf".to_string()]);
        assert_ne!(base, super::super::index::build_toolset_hash_with_tags(&tools, &with_tag));
        // 顺序稳定：标签乱序给入 hash 不变
        let mut reordered = std::collections::HashMap::new();
        reordered.insert("t1".to_string(), vec!["z".to_string(), "a".to_string()]);
        let mut sorted = std::collections::HashMap::new();
        sorted.insert("t1".to_string(), vec!["a".to_string(), "z".to_string()]);
        assert_eq!(
            super::super::index::build_toolset_hash_with_tags(&tools, &reordered),
            super::super::index::build_toolset_hash_with_tags(&tools, &sorted),
        );
    }

    #[test]
    fn stable_hash_serialize_sorts_keys() {
        let v = serde_json::json!({"b": 1, "a": [2, {"z": 1, "y": 2}]});
        assert_eq!(
            super::super::index::stable_hash_serialize(&v),
            r#"{"a":[2,{"y":2,"z":1}],"b":1}"#
        );
    }

    #[test]
    fn tool_searchable_text_composition() {
        let t = tool(
            "get_user",
            serde_json::json!({
                "type": "object",
                "required": ["id"],
                "properties": {"id": {"type": "string"}, "name": {"type": "string"}}
            }),
        );
        t_desc_and_keys(&t);
    }

    fn t_desc_and_keys(t: &Tool) {
        let text = super::super::index::tool_searchable_text(t, &[]);
        assert!(text.contains("get_user"), "name must be included: {text}");
        assert!(text.contains("upstream desc"), "description must be included");
        assert!(text.contains("required"), "top-level schema keys except type/properties");
        assert!(!text.split(' ').any(|p| p == "object"), "'type' key value excluded");
        assert!(text.contains("id") && text.contains("name"), "property names included");
    }
}

#[cfg(test)]
mod edge_tests {
    use super::tests::*;
    use super::*;

    #[test]
    fn empty_query_yields_kw_zero_but_vec_only() {
        // No terms → kw score 0 for every hit; only vector signal survives
        // (above threshold).
        let vec_hits = vec![hit("s", "a", "text", 0.1)];
        let out = merge_hits(&vec_hits, &[], "", 0.5, 0.5, 0.3, 10);
        assert_eq!(out.len(), 1);
        assert!((out[0].score - 0.45).abs() < 1e-4, "0.5*0.9=0.45");
    }

    #[test]
    fn zero_weights_yield_zero_scores_dropped_by_threshold() {
        let vec_hits = vec![hit("s", "a", "text", 0.1)];
        let kw_hits = vec![hit("s", "a", "text", 0.0)];
        let out = merge_hits(&vec_hits, &kw_hits, "text", 0.0, 0.0, 0.01, 10);
        assert!(out.is_empty(), "0+0 < 0.01 threshold");
        // threshold 0 keeps everything.
        let out2 = merge_hits(&vec_hits, &kw_hits, "text", 0.0, 0.0, 0.0, 10);
        assert_eq!(out2.len(), 1);
    }

    #[test]
    fn limit_truncates_sorted_desc() {
        let vec_hits: Vec<SmartHit> = (0..10)
            .map(|i| hit("s", &format!("t{i}"), "text", 0.5 - i as f32 * 0.05))
            .collect();
        let out = merge_hits(&vec_hits, &[], "text", 1.0, 0.0, 0.0, 3);
        assert_eq!(out.len(), 3);
        assert!(out[0].score >= out[1].score && out[1].score >= out[2].score);
    }

    #[test]
    fn negative_distance_clamped_not_negative_score() {
        // distance slightly > 1 (bad upstream) → vec score clamps to 0, never
        // negative (would invert the sort).
        let vec_hits = vec![hit("s", "a", "text", 1.5)];
        let out = merge_hits(&vec_hits, &[], "x", 1.0, 0.0, 0.0, 10);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].score, 0.0);
    }

    // Re-export helper visibility shim: tests module items are accessible via
    // super::tests::* only if pub; keep a local duplicate instead.
    fn hit(server: &str, tool: &str, text: &str, distance: f32) -> SmartHit {
        SmartHit {
            content_type: if tool.is_empty() { "server" } else { "tool" }.to_string(),
            content_id: format!("{}:{}", server, tool),
            server_name: server.to_string(),
            tool_name: tool.to_string(),
            text_content: text.to_string(),
            metadata: None,
            distance,
        }
    }
    use hit as _hit_unused; // silence unused warning when tests::hit is importable

    #[test]
    fn merge_dedup_both_channels_sums_scores() {
        // Same (server, tool) in BOTH channels merges: vw*vs + kw*ks — the
        // entry is emitted once, not duplicated per channel.
        let v = vec![hit("s1", "alpha", "alpha text", 0.0)]; // vs = 1.0
        let k = vec![hit("s1", "alpha", "alpha text", 0.0)]; // ks = 1.0
        let out = merge_hits(&v, &k, "alpha", 0.6, 0.4, 0.0, 50);
        assert_eq!(out.len(), 1, "deduped to one result per (server, tool)");
        assert!((out[0].score - (0.6 * 1.0 + 0.4 * 1.0)).abs() < 1e-4);
    }

    #[test]
    fn merge_tiebreak_is_byte_order_deterministic() {
        // Equal scores → deterministic byte-order tiebreak on (server, tool);
        // HashMap iteration order must never leak into the output.
        let kw_hits = vec![
            hit("beta", "x", "deploy", 0.0),
            hit("alpha", "z", "deploy", 0.0),
            hit("alpha", "a", "deploy", 0.0),
        ];
        let out = merge_hits(&[], &kw_hits, "deploy", 0.0, 1.0, 0.0, 50);
        let keys: Vec<(String, String)> =
            out.iter().map(|r| (r.server_name.clone(), r.tool_name.clone())).collect();
        assert_eq!(
            keys,
            vec![
                ("alpha".to_string(), "a".to_string()),
                ("alpha".to_string(), "z".to_string()),
                ("beta".to_string(), "x".to_string()),
            ]
        );
    }

    #[test]
    fn merge_threshold_boundary_is_inclusive() {
        // score == threshold must be KEPT (retain uses >=).
        // kw 0.5 * weight 1.0 = 0.5; threshold 0.5.
        let kw_hits = vec![hit("s1", "half", "deploy", 0.0)];
        let out = merge_hits(&[], &kw_hits, "deploy other", 0.0, 1.0, 0.5, 50);
        assert_eq!(out.len(), 1, "boundary score exactly at threshold is kept");
        // Just below the threshold is dropped.
        let out2 = merge_hits(&[], &kw_hits, "deploy other third", 0.0, 1.0, 0.5, 50);
        assert!(out2.is_empty(), "score 0.333 < 0.5 dropped");
    }

    #[test]
    fn merge_limit_truncates_highest_scores() {
        // limit truncation must keep the TOP scores, not a random subset.
        let kw_hits = vec![
            hit("s", "low", "deploy", 0.0),              // matches 1/2 terms → 0.5
            hit("s", "high", "deploy full", 0.0),        // 1.0
            hit("s", "mid", "deploy things", 0.0),       // 1.0 (2 distinct terms)
        ];
        let out = merge_hits(&[], &kw_hits, "deploy things", 0.0, 1.0, 0.0, 2);
        assert_eq!(out.len(), 2);
        assert_eq!(out[0].tool_name, "mid"); // 1.0 (matches both terms)
        assert_eq!(out[1].tool_name, "high"); // 0.5, byte-order tiebreak over "low"
    }
}

/// T21.3（origin #2016）：索引陈旧行过滤。
#[cfg(test)]
mod t21_stale_tests {
    use super::filter_stale;
    use crate::smart_routing::store::SmartHit;

    fn hit(server: &str, tool: &str) -> SmartHit {
        SmartHit {
            content_type: "tool".to_string(),
            content_id: format!("{server}:{tool}"),
            server_name: server.to_string(),
            tool_name: tool.to_string(),
            text_content: "t".to_string(),
            metadata: None,
            distance: 0.2,
        }
    }

    /// 服务器无工具列表（未连接）→ 命中全保留（对齐上游 keep-while-no-list）。
    #[tokio::test]
    async fn keeps_hits_when_server_has_no_tool_list() {
        let hits = vec![hit("t21-no-such-srv", "old_tool"), hit("t21-no-such-srv", "kept")];
        let (v, _k) = filter_stale(hits, Vec::new()).await;
        assert_eq!(v.len(), 2, "no tool list must keep all stored hits");
    }
}
