//! T20.10（origin #1965）：上游资源订阅转发。
//!
//! 桌面在 #1965 之前只有下游订阅面（rmcp_bridge legacy registry +
//! subscription_hub 的 subscriptions/listen），`notify_resource_updated` 的
//! 唯一来源是内建资源 CRUD——上游 MCP server 的 `resources/subscribe` 从未
//! 被转发、上游 `notifications/resources/updated` 从未被接收。本模块补上游腿：
//!
//! - **引用计数共享订阅**：N 个下游订阅者共享一次上游
//!   `resources/subscribe`（对齐上游 legacy UpstreamGroup 语义）；
//! - **通知接收**：`BridgeClientHandler::on_resource_updated`（http/stdio
//!   两个 transport）收到上游通知后调
//!   `subscription_hub::notify_resource_updated`，复用既有下游扇出
//!   （legacy registry + subscriptions/listen 自动送达）；
//! - **重连重订阅**：pool 连接成功后 `resubscribe_server` 重发该服务器
//!   全部活跃订阅（对齐上游 reconnect re-subscribe）。
//!
//! 未移植（记录于 impl_runbook_pending_20261225.md T20.10）：modern 逐流
//! SSE 订阅集成（1024 上限 + keep-alive）、personal lease、on-demand hold。

use std::collections::HashMap;
use std::sync::OnceLock;

/// (server_name, uri) → 下游订阅者引用数。引用数归零即向上游发
/// resources/unsubscribe 并移除条目。
static UPSTREAM_SUBS: OnceLock<tokio::sync::RwLock<HashMap<(String, String), u32>>> =
    OnceLock::new();

fn subs() -> &'static tokio::sync::RwLock<HashMap<(String, String), u32>> {
    UPSTREAM_SUBS.get_or_init(|| tokio::sync::RwLock::new(HashMap::new()))
}

/// 上游通知入口（BridgeClientHandler 调用）：把上游 uri 直接喂给 hub，
/// 复用既有下游扇出。上游 uri 与下游订阅 uri 同名（桌面不做 uri 改写——
/// 资源按原 uri 透传，与 read 路径一致）。
pub async fn handle_upstream_resource_updated(server_name: &str, uri: &str) {
    log::debug!(
        "[resource-sub] upstream '{}' resource updated: {uri}",
        server_name
    );
    crate::services::subscription_hub::notify_resource_updated(uri).await;
}

/// 向上游订阅 `uri`（引用计数；首个订阅者发真实请求）。返回是否成功——
/// 失败不计数，调用方（legacy subscribe 处理器）可探测下一个候选服务器。
pub async fn upstream_subscribe(server_name: &str, uri: &str) -> anyhow::Result<()> {
    // 先占计数再发请求：并发订阅者只发一次（in-flight 重复由计数挡住；
    // 请求失败时回滚计数）。
    let need_request = {
        let mut map = subs().write().await;
        let count = map
            .entry((server_name.to_string(), uri.to_string()))
            .or_insert(0);
        *count += 1;
        *count == 1
    };
    if !need_request {
        return Ok(());
    }
    if let Err(e) = send_upstream(server_name, "resources/subscribe", uri).await {
        let mut map = subs().write().await;
        if let Some(count) = map.get_mut(&(server_name.to_string(), uri.to_string())) {
            *count = count.saturating_sub(1);
            if *count == 0 {
                map.remove(&(server_name.to_string(), uri.to_string()));
            }
        }
        return Err(e);
    }
    log::info!("[resource-sub] upstream '{server_name}' subscribed: {uri}");
    Ok(())
}

/// 向上游退订（引用计数归零才发真实请求）。
pub async fn upstream_unsubscribe(server_name: &str, uri: &str) {
    let need_request = {
        let mut map = subs().write().await;
        if let Some(count) = map.get_mut(&(server_name.to_string(), uri.to_string())) {
            *count = count.saturating_sub(1);
            if *count == 0 {
                map.remove(&(server_name.to_string(), uri.to_string()));
                true
            } else {
                false
            }
        } else {
            false
        }
    };
    if need_request {
        if let Err(e) = send_upstream(server_name, "resources/unsubscribe", uri).await {
            log::warn!("[resource-sub] upstream '{server_name}' unsubscribe '{uri}' failed: {e}");
        } else {
            log::info!("[resource-sub] upstream '{server_name}' unsubscribed: {uri}");
        }
    }
}

/// 下游退订（不知道服务器名）：找到持有该 uri 的 (server, uri) 条目递减。
pub async fn upstream_unsubscribe_any(uri: &str) {
    let server = {
        let map = subs().read().await;
        map.keys()
            .find(|(_, u)| u == uri)
            .map(|(s, _)| s.clone())
    };
    if let Some(server) = server {
        upstream_unsubscribe(&server, uri).await;
    }
}

/// pool 重连成功后重发该服务器的全部活跃订阅（对齐上游 reconnect
/// re-subscribe）。fire-and-forget：单条失败仅告警，不中断其余。
pub async fn resubscribe_server(server_name: &str) {
    let uris: Vec<String> = {
        let map = subs().read().await;
        map.keys()
            .filter(|(s, _)| s == server_name)
            .map(|(_, u)| u.clone())
            .collect()
    };
    for uri in &uris {
        if let Err(e) = send_upstream(server_name, "resources/subscribe", uri).await {
            log::warn!("[resource-sub] resubscribe '{server_name}' '{uri}' failed: {e}");
        }
    }
    if !uris.is_empty() {
        log::info!(
            "[resource-sub] resubscribed {} uri(s) on reconnected '{server_name}'",
            uris.len()
        );
    }
}

/// T20.10（on-demand hold）：该服务器是否存在活跃的资源订阅（引用数 > 0）。
/// on_demand 的 idle 关停据此跳过拆除——上游订阅随进程存活，闲置关停会把
/// 健康的订阅静默杀掉。订阅全部退订后，下一次 idle 触发自然回收。
pub async fn has_active_subscriptions(server_name: &str) -> bool {
    subs()
        .read()
        .await
        .keys()
        .any(|(s, _)| s == server_name)
}

/// 断连/驱逐时清空该服务器的计数（上游订阅随连接消失；重连后由
/// resubscribe_server 恢复——调用方须在清空后重连成功时调用它）。
pub async fn clear_server(server_name: &str) {
    subs().write().await.retain(|(s, _), _| s != server_name);
}

async fn send_upstream(server_name: &str, method: &str, uri: &str) -> anyhow::Result<()> {
    let client_arc = crate::mcp::pool::pooled_client_arc(server_name)
        .await
        .ok_or_else(|| anyhow::anyhow!("Server '{server_name}' not connected"))?;
    let client = client_arc.lock().await;
    let params = serde_json::json!({ "uri": uri });
    client
        .custom_request(method, params)
        .await
        .map_err(|e| anyhow::anyhow!("upstream {method} for '{server_name}': {e}"))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn refcount_shares_one_upstream_subscription() {
        // 纯计数语义（不发网络——服务器未连接时首个订阅会失败并回滚）。
        let key = (format!("rs-test-srv"), "/tmp/x".to_string());
        subs().write().await.clear();

        // 手动模拟计数路径：首订阅需要请求、后续共享。
        {
            let mut map = subs().write().await;
            *map.entry(key.clone()).or_insert(0) += 1;
            assert_eq!(map.get(&key), Some(&1));
            *map.entry(key.clone()).or_insert(0) += 1;
            assert_eq!(map.get(&key), Some(&2));
        }
        // 退订一次 → 仍存活；再退订 → 移除。
        upstream_unsubscribe(&key.0, &key.1).await;
        assert!(subs().read().await.contains_key(&key));
        upstream_unsubscribe(&key.0, &key.1).await;
        assert!(!subs().read().await.contains_key(&key));
    }

    #[tokio::test]
    async fn failed_first_subscribe_rolls_back_count() {
        subs().write().await.clear();
        // 未连接的服务器 → send_upspawn 失败 → 计数回滚、条目移除。
        let err = upstream_subscribe("rs-no-such-srv", "file:///a").await;
        assert!(err.is_err());
        assert!(
            !subs()
                .read()
                .await
                .contains_key(&("rs-no-such-srv".to_string(), "file:///a".to_string()))
        );
    }
}

#[cfg(test)]
mod hold_tests {
    use super::*;

    /// T20.10 on-demand hold：has_active_subscriptions 随引用计数升降。
    #[tokio::test]
    async fn hold_tracks_refcount() {
        subs().write().await.clear();
        assert!(!has_active_subscriptions("od-hold-srv").await);

        // 手动置一个计数（不触网络）——hold 生效。
        subs().write().await.insert(
            ("od-hold-srv".to_string(), "file:///hold".to_string()),
            1,
        );
        assert!(has_active_subscriptions("od-hold-srv").await);
        assert!(!has_active_subscriptions("od-hold-other").await);

        // 清空（显式生命周期拆除路径）→ hold 解除。
        clear_server("od-hold-srv").await;
        assert!(!has_active_subscriptions("od-hold-srv").await);
    }
}
