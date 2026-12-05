//! Query embedding cache (origin #1619 parity, configurable).
//!
//! Caches QUERY-side embeddings only (document/index embeddings are one-shot
//! and must not bloat the cache). LRU + TTL + in-flight dedup: concurrent
//! identical queries share one model load instead of stampeding the mv lock.
//!
//! Config: `systemConfig.mv.queryEmbeddingCache = { enabled: bool, ttlSecs }`.
//! Default OFF; when enabled the TTL defaults to 300s (5 minutes), clamped to
//! [10, 3600].

use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tokio::sync::Mutex as AsyncMutex;

const DEFAULT_CAPACITY: usize = 256;
const DEFAULT_TTL_SECS: u64 = 300;
const MIN_TTL_SECS: u64 = 10;
const MAX_TTL_SECS: u64 = 3600;

struct Entry {
    vector: Arc<Vec<f32>>,
    expires_at: Instant,
}

struct Inner {
    entries: HashMap<String, Entry>,
    /// LRU order: front = least recently used.
    order: Vec<String>,
    in_flight: HashMap<String, Arc<AsyncMutex<()>>>,
}

static INNER: OnceLock<Mutex<Inner>> = OnceLock::new();

fn inner() -> &'static Mutex<Inner> {
    INNER.get_or_init(|| {
        Mutex::new(Inner {
            entries: HashMap::new(),
            order: Vec::new(),
            in_flight: HashMap::new(),
        })
    })
}

/// Cache settings from `systemConfig.mv.queryEmbeddingCache`.
/// Returns None when disabled (cache bypassed entirely).
pub async fn config() -> Option<u64> {
    let c = crate::services::config_service::get().await.ok()?;
    let qc = c.get("mv")?.get("queryEmbeddingCache")?;
    let enabled = qc.get("enabled").and_then(|v| v.as_bool()).unwrap_or(false);
    if !enabled {
        return None;
    }
    let ttl = qc
        .get("ttlSecs")
        .and_then(|v| v.as_u64())
        .unwrap_or(DEFAULT_TTL_SECS)
        .clamp(MIN_TTL_SECS, MAX_TTL_SECS);
    Some(ttl)
}

fn touch(inner: &mut Inner, key: &str) {
    inner.order.retain(|k| k != key);
    inner.order.push(key.to_string());
}

fn store(inner: &mut Inner, key: String, vector: Vec<f32>, ttl: Duration) {
    touch(inner, &key);
    inner.entries.insert(
        key.clone(),
        Entry { vector: Arc::new(vector), expires_at: Instant::now() + ttl },
    );
    // Evict expired, then LRU beyond capacity.
    let now = Instant::now();
    inner.entries.retain(|k, e| {
        if e.expires_at <= now {
            inner.order.retain(|ok| ok != k);
            false
        } else {
            true
        }
    });
    while inner.entries.len() > DEFAULT_CAPACITY {
        let Some(oldest) = inner.order.first().cloned() else { break };
        inner.order.remove(0);
        inner.entries.remove(&oldest);
    }
}

/// Embed `text` through the cache when enabled; direct model call otherwise.
/// `embed` is the raw model closure (mv lock taken inside it, as usual).
pub async fn embed_query_cached<F, Fut>(text: &str, embed: F) -> anyhow::Result<Vec<f32>>
where
    F: FnOnce(String) -> Fut,
    Fut: std::future::Future<Output = anyhow::Result<Vec<f32>>>,
{
    let Some(ttl_secs) = config().await else {
        return embed(text.to_string()).await;
    };
    let key = text.to_string();

    // Fast path: fresh cached vector (Arc clone — no copy).
    {
        let mut g = inner().lock().unwrap_or_else(|p| p.into_inner());
        if let Some(e) = g.entries.get(&key) {
            if e.expires_at > Instant::now() {
                let v = Arc::clone(&e.vector);
                touch(&mut g, &key);
                return Ok((*v).clone());
            }
        }
    }

    // In-flight dedup: concurrent identical queries serialize on a per-key
    // lock; the second caller finds the fresh entry after waiting.
    let flight = {
        let mut g = inner().lock().unwrap_or_else(|p| p.into_inner());
        g.in_flight
            .entry(key.clone())
            .or_insert_with(|| Arc::new(AsyncMutex::new(())))
            .clone()
    };
    let _guard = flight.lock().await;
    {
        let mut g = inner().lock().unwrap_or_else(|p| p.into_inner());
        if let Some(e) = g.entries.get(&key) {
            if e.expires_at > Instant::now() {
                let v = Arc::clone(&e.vector);
                touch(&mut g, &key);
                return Ok((*v).clone());
            }
        }
    }

    let vector = embed(key.clone()).await?;
    {
        let mut g = inner().lock().unwrap_or_else(|p| p.into_inner());
        store(&mut g, key.clone(), vector.clone(), Duration::from_secs(ttl_secs));
        g.in_flight.remove(&key);
    }
    Ok(vector)
}

/// Drop all cached entries (model switch / reindex / settings change).
pub fn clear() {
    let mut g = inner().lock().unwrap_or_else(|p| p.into_inner());
    g.entries.clear();
    g.order.clear();
    g.in_flight.clear();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn disabled_config_bypasses_cache() {
        crate::db::ensure_test_pool().await;
        // Default test config has no queryEmbeddingCache → disabled → the
        // closure runs every time.
        let mut calls = 0;
        for _ in 0..3 {
            let r = embed_query_cached("q", |_t| async {
                calls += 1;
                Ok(vec![1.0])
            })
            .await
            .unwrap();
            assert_eq!(r, vec![1.0]);
        }
        assert_eq!(calls, 3);
        clear();
    }

    #[tokio::test]
    async fn clear_drops_entries() {
        crate::db::ensure_test_pool().await;
        {
            let mut g = inner().lock().unwrap_or_else(|p| p.into_inner());
            store(&mut g, "k".into(), vec![2.0], Duration::from_secs(60));
        }
        clear();
        let g = inner().lock().unwrap_or_else(|p| p.into_inner());
        assert!(g.entries.is_empty());
    }
}
