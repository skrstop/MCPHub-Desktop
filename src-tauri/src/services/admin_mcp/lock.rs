//! admin MCP 写路径串行锁（对齐上游 serverConfigLock.ts 双锁按名排序）。

use std::collections::HashMap;
use std::future::Future;
use std::sync::{Arc, OnceLock};

fn locks() -> &'static tokio::sync::Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>> {
    static LOCKS: OnceLock<tokio::sync::Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>> =
        OnceLock::new();
    LOCKS.get_or_init(|| tokio::sync::Mutex::new(HashMap::new()))
}

/// 同时锁 1~2 个服务器名（如 rename 的 old/new），按字典序加锁防死锁。
/// Tauri 命令与 admin 工具共用，杜绝 admin_update_server 与命令并发丢更新。
pub async fn with_server_config_lock<T, F, Fut>(names: &[&str], f: F) -> Result<T, String>
where
    F: FnOnce() -> Fut,
    Fut: Future<Output = Result<T, String>>,
{
    let mut unique: Vec<&str> = names.to_vec();
    unique.sort();
    unique.dedup();
    let mut map = locks().lock().await;
    let guards: Vec<Arc<tokio::sync::Mutex<()>>> = unique
        .iter()
        .map(|name| map.entry(name.to_string()).or_default().clone())
        .collect();
    drop(map);
    let mut acquired: Vec<tokio::sync::MutexGuard<'_, ()>> = Vec::with_capacity(guards.len());
    for lock in &guards {
        acquired.push(lock.lock().await);
    }
    f().await
}
