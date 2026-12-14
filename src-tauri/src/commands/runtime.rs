/// Runtime version management commands.
///
/// Allows the frontend to list, install, uninstall, and switch between
/// different Node.js and Python runtime versions, all isolated within
/// the app's data directory (no impact on the user's system).
use tauri::State;

use crate::commands::auth::SessionState;

use crate::services::{config_service, runtime_env};
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex, OnceLock};
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::sync::Mutex as AsyncMutex;
#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RuntimeVersion {
    pub version: String,
    /// Whether this version is installed (always true for "system")
    pub installed: bool,
    /// Whether this version is currently selected
    pub active: bool,
    /// 已安装版本的健康状态。未安装或 system 默认为 true（无意义）。
    /// 安装目录残缺、可执行文件无法运行、版本号不匹配等情况会标记为 false。
    #[serde(default = "default_true")]
    pub healthy: bool,
    /// When `version == "system"`, holds the detected system version (e.g. "22.14.0").
    /// Null if system runtime is not found or version is not "system".
    #[serde(skip_serializing_if = "Option::is_none")]
    pub system_version: Option<String>,
    /// Whether this version is bundled with the app (read-only, shipped in resources).
    /// Bundled versions cannot be reinstalled or uninstalled.
    #[serde(default)]
    pub bundled: bool,
}

fn default_true() -> bool {
    true
}

/// 安装/重装过程中向前端推送的进度事件
#[derive(Debug, Clone, Serialize)]
pub struct RuntimeProgress {
    /// "node" | "python"
    pub runtime: String,
    pub version: String,
    /// "started" | "downloading" | "extracting" | "verifying" | "running" | "done" | "error"
    pub phase: String,
    /// 0..100；不可知时为 None（前端走 indeterminate 进度条）
    pub progress: Option<u8>,
    /// 一行人类可读消息（日志/错误等）
    pub message: Option<String>,
}

/// 事件名常量；前端 listen 同名
const RUNTIME_PROGRESS_EVENT: &str = "runtime://progress";

fn emit_progress(app: &AppHandle, payload: RuntimeProgress) {
    if let Err(e) = app.emit(RUNTIME_PROGRESS_EVENT, &payload) {
        log::warn!("[runtime] 推送进度事件失败: {e}");
    }
}

// 进程内缓存：避免每次刷新列表都发起远程请求
static NODE_VERSIONS_CACHE: OnceLock<AsyncMutex<Option<Vec<String>>>> = OnceLock::new();
static PYTHON_VERSIONS_CACHE: OnceLock<AsyncMutex<Option<Vec<String>>>> = OnceLock::new();
// Per-runtime install mutexes: two concurrent installs of the same version
// (double-click / retry) both remove_dir_all + extract into the same dest and
// corrupt each other. Serializes the whole install/uninstall flow per side.
static NODE_INSTALL_LOCK: OnceLock<AsyncMutex<()>> = OnceLock::new();
static PYTHON_INSTALL_LOCK: OnceLock<AsyncMutex<()>> = OnceLock::new();

/// 获取 Node.js LTS 版本列表（带缓存）
async fn get_node_versions() -> Vec<String> {
    let cache = NODE_VERSIONS_CACHE.get_or_init(|| AsyncMutex::new(None));
    let mut guard = cache.lock().await;
    if let Some(v) = guard.as_ref() {
        return v.clone();
    }
    // Cache only REAL fetches: the fallback list (offline / parse failure)
    // must not be cached — OnceLock lives for the whole process, so caching it
    // would pin the shipped list until restart even after connectivity
    // returns. None = fallback path, leave cache empty to retry next call.
    match fetch_node_lts_versions().await {
        Some(v) => {
            *guard = Some(v.clone());
            v
        }
        None => fallback_node_versions(),
    }
}

/// 获取 Python 版本列表（带缓存）
async fn get_python_versions() -> Vec<String> {
    let cache = PYTHON_VERSIONS_CACHE.get_or_init(|| AsyncMutex::new(None));
    let mut guard = cache.lock().await;
    if let Some(v) = guard.as_ref() {
        return v.clone();
    }
    // Same as Node: never cache the offline fallback.
    match fetch_python_versions().await {
        Some(v) => {
            *guard = Some(v.clone());
            v
        }
        None => fallback_python_versions(),
    }
}

/// 从 nodejs.org 拉取所有发布信息，按主版本聚合，取最近 10 个 LTS 主版本的最新 patch。
async fn fetch_node_lts_versions() -> Option<Vec<String>> {
    #[derive(Deserialize)]
    struct NodeRelease {
        version: String, // 形如 "v22.14.0"
        #[serde(default)]
        lts: serde_json::Value, // false 或 "Jod" 等字符串
    }

    let url = "https://nodejs.org/dist/index.json";
    let releases: Vec<NodeRelease> = match http_client().get(url).send().await {
        Ok(resp) => match resp.json().await {
            Ok(v) => v,
            Err(e) => {
                log::warn!("[runtime] 解析 Node.js 版本列表失败，回退到内置列表: {e}");
                return None;
            }
        },
        Err(e) => {
            log::warn!("[runtime] 拉取 Node.js 版本列表失败，回退到内置列表: {e}");
            return None;
        }
    };

    use std::collections::BTreeMap;
    // major -> (min, patch, version_string) ，仅保留每个 major 的最新 patch
    let mut latest_per_major: BTreeMap<u32, (u32, u32, String)> = BTreeMap::new();
    for r in releases {
        // 仅保留 LTS（lts 字段为字符串）
        if !r.lts.is_string() {
            continue;
        }
        let v = r.version.trim_start_matches('v');
        let parts: Vec<&str> = v.split('.').collect();
        if parts.len() != 3 {
            continue;
        }
        let (Ok(maj), Ok(min), Ok(pat)) = (
            parts[0].parse::<u32>(),
            parts[1].parse::<u32>(),
            parts[2].parse::<u32>(),
        ) else {
            continue;
        };
        match latest_per_major.get(&maj) {
            Some(&(emin, epat, _)) if (emin, epat) >= (min, pat) => {}
            _ => {
                latest_per_major.insert(maj, (min, pat, v.to_string()));
            }
        }
    }

    // 按主版本号倒序，取最近 10 个
    let mut entries: Vec<(u32, String)> = latest_per_major
        .into_iter()
        .map(|(maj, (_, _, ver))| (maj, ver))
        .collect();
    entries.sort_by(|a, b| b.0.cmp(&a.0));
    let result: Vec<String> = entries.into_iter().take(10).map(|(_, v)| v).collect();
    if result.is_empty() {
        return None;
    }
    Some(result)
}

/// 从 endoflife.date 拉取 Python 各 minor 版本的最新 patch，3.x 与 2.x 各取最多 10 个。
async fn fetch_python_versions() -> Option<Vec<String>> {
    #[derive(Deserialize)]
    struct PyCycle {
        cycle: String, // 形如 "3.13" / "2.7"
        #[serde(default)]
        latest: Option<String>, // 形如 "3.13.1"
    }

    let url = "https://endoflife.date/api/python.json";
    // Explicit timeouts: endoflife.date stalling the response otherwise
    // hangs list_python_versions forever (same rationale as http_client()
    // below; node fetch already routes through it).
    let client = match reqwest::Client::builder()
        .user_agent("mcphub-desktop")
        .connect_timeout(std::time::Duration::from_secs(15))
        .read_timeout(std::time::Duration::from_secs(120))
        .build()
    {
        Ok(c) => c,
        Err(e) => {
            log::warn!("[runtime] 创建 HTTP client 失败: {e}");
            return None;
        }
    };

    let cycles: Vec<PyCycle> = match client.get(url).send().await {
        Ok(resp) => match resp.json().await {
            Ok(v) => v,
            Err(e) => {
                log::warn!("[runtime] 解析 Python 版本列表失败，回退到内置列表: {e}");
                return None;
            }
        },
        Err(e) => {
            log::warn!("[runtime] 拉取 Python 版本列表失败，回退到内置列表: {e}");
            return None;
        }
    };

    let mut v3: Vec<(u32, String)> = vec![];
    let mut v2: Vec<(u32, String)> = vec![];
    for c in cycles {
        let Some(latest) = c.latest else {
            continue;
        };
        let parts: Vec<&str> = c.cycle.split('.').collect();
        if parts.len() < 2 {
            continue;
        }
        let (Ok(maj), Ok(min)) = (parts[0].parse::<u32>(), parts[1].parse::<u32>()) else {
            continue;
        };
        match maj {
            3 => v3.push((min, latest)),
            2 => v2.push((min, latest)),
            _ => {}
        }
    }
    v3.sort_by(|a, b| b.0.cmp(&a.0));
    v2.sort_by(|a, b| b.0.cmp(&a.0));

    let mut result: Vec<String> = v3.into_iter().take(10).map(|(_, v)| v).collect();
    result.extend(v2.into_iter().take(10).map(|(_, v)| v));
    if result.is_empty() {
        return None;
    }
    Some(result)
}

/// 网络异常时使用的内置 Node.js LTS 版本列表（保底；按 LTS 主版本降序，
/// 与 nodejs.org/dist/index.json 的当前 LTS 线对齐——2026-11 校准）。
fn fallback_node_versions() -> Vec<String> {
    vec![
        "26.13.0".to_string(),
        "24.22.2".to_string(),
        "22.23.4".to_string(),
        "20.20.2".to_string(),
        "18.20.8".to_string(),
        "16.20.2".to_string(),
        "14.21.3".to_string(),
        "12.22.12".to_string(),
        "10.24.1".to_string(),
        "8.17.0".to_string(),
    ]
}

/// 网络异常时使用的内置 Python 版本列表（保底；稳定 minor 降序——2026-11 校准）。
fn fallback_python_versions() -> Vec<String> {
    vec![
        "3.15.2".to_string(),
        "3.14.10".to_string(),
        "3.13.18".to_string(),
        "3.12.16".to_string(),
        "3.11.18".to_string(),
        "3.10.22".to_string(),
        "3.9.25".to_string(),
        "3.8.20".to_string(),
        "3.7.17".to_string(),
        "3.6.15".to_string(),
    ]
}

// ────────────────────────────────────────────────────────────────────────────
// List commands
// ────────────────────────────────────────────────────────────────────────────

#[tauri::command]
pub async fn list_node_versions() -> Result<Vec<RuntimeVersion>, String> {
    let active = runtime_env::get_active_node();
    // Detect runs synchronous subprocesses (and may shell-probe PATH); keep
    // them off the async worker (review round 8, 2026-10-04).
    let system_ver = tauri::async_runtime::spawn_blocking(detect_system_node_version)
        .await
        .unwrap_or(None);
    let bundled_ver = detect_bundled_node_version();
    let mut result: Vec<RuntimeVersion> = Vec::new();

    // Only include "system" if the system actually has Node.js installed
    if let Some(ref ver) = system_ver {
        result.push(RuntimeVersion {
            version: "system".to_string(),
            installed: true,
            active: active == "system",
            healthy: true,
            system_version: Some(ver.clone()),
            bundled: false,
        });
    }

    let mut versions = get_node_versions().await;

    // Ensure bundled version is in the list (insert at correct sorted position)
    if let Some(ref bv) = bundled_ver {
        if !versions.iter().any(|v| v == bv) {
            insert_version_sorted(&mut versions, bv);
        }
    }

    for ver in versions {
        // Bundled-binary probe is a sync subprocess — keep it off the async
        // worker like every other subprocess call in this file.
        let installed = {
            let ver = ver.clone();
            tokio::task::spawn_blocking(move || node_version_installed(&ver))
                .await
                .unwrap_or(false)
        };
        let healthy = if installed { verify_node_version(&ver).await } else { true };
        let is_bundled = bundled_ver.as_deref() == Some(&ver);
        // If system has no runtime and user has "system" selected, activate the first installed (bundled) version
        let is_active = if active == "system" && system_ver.is_none() {
            installed && !result.iter().any(|r| r.active)
        } else {
            active == ver
        };
        result.push(RuntimeVersion {
            active: is_active,
            installed,
            healthy,
            version: ver,
            system_version: None,
            bundled: is_bundled,
        });
    }
    Ok(result)
}

#[tauri::command]
pub async fn list_python_versions() -> Result<Vec<RuntimeVersion>, String> {
    let active = runtime_env::get_active_python();
    let installed_entries = get_installed_python_versions().await;
    let system_ver = tauri::async_runtime::spawn_blocking(detect_system_python_version)
        .await
        .unwrap_or(None);

    let mut result: Vec<RuntimeVersion> = Vec::new();

    // Only include "system" if the system actually has Python installed
    if let Some(ref ver) = system_ver {
        result.push(RuntimeVersion {
            version: "system".to_string(),
            installed: true,
            active: active == "system",
            healthy: true,
            system_version: Some(ver.clone()),
            bundled: false,
        });
    }

    let mut versions = get_python_versions().await;

    // Ensure bundled Python versions (from installed_entries) are in the list
    for (mm, _, _) in &installed_entries {
        if !versions.iter().any(|v| {
            v.splitn(3, '.').take(2).collect::<Vec<_>>().join(".") == *mm
        }) {
            // Construct a representative version string, e.g. "3.12" → "3.12.0"
            insert_version_sorted(&mut versions, &format!("{mm}.0"));
        }
    }

    for ver in versions {
        let major_minor = ver
            .splitn(3, '.')
            .take(2)
            .collect::<Vec<_>>()
            .join(".");
        let installed_entry = installed_entries
            .iter()
            .find(|(mm, _, _)| mm == &major_minor)
            .cloned();
        let is_installed = installed_entry.is_some();
        let is_bundled = installed_entry.as_ref().map(|(_, _, b)| *b).unwrap_or(false);
        let healthy = match installed_entry {
            Some((_, exec, _)) => verify_python_executable(&exec).await,
            None => true,
        };
        // If system has no runtime and user has "system" selected, activate the first installed version
        let is_active = if active == "system" && system_ver.is_none() {
            is_installed && !result.iter().any(|r| r.active)
        } else {
            active == ver
        };
        result.push(RuntimeVersion {
            active: is_active,
            installed: is_installed,
            healthy,
            version: ver,
            system_version: None,
            bundled: is_bundled,
        });
    }
    Ok(result)
}

// ────────────────────────────────────────────────────────────────────────────
// Install commands
// ────────────────────────────────────────────────────────────────────────────


/// Shared HTTP client for runtime downloads/registry queries: without an
/// explicit timeout a hung nodejs.org connection would block the command
/// (and the progress UI) forever.
fn http_client() -> reqwest::Client {
    reqwest::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(15))
        .read_timeout(std::time::Duration::from_secs(120))
        .build()
        .unwrap_or_default()
}

/// Defensive whitelist for user-supplied version identifiers: they end up in
/// `base.join(&version)` (uninstall/remove_dir_all), archive URLs, and cache
/// dir names. Reject path separators, `..`, and control chars; allow the
/// shapes used in practice (`22.14.0`, `3.14`, `cpython-3.14.1`).
fn validate_version_arg(version: &str) -> Result<(), String> {
    let ok = !version.is_empty()
        && version.len() <= 64
        && !version.contains("..")
        && !version.contains('/')
        && !version.contains('\\')
        // A bare "." (or any digit-less name) would resolve base.join(".")
        // to the node-versions base dir itself — uninstall/install would
        // then remove_dir_all() every installed version.
        && version.contains(|c: char| c.is_ascii_digit())
        && version
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | '+'));
    if ok {
        Ok(())
    } else {
        Err(format!("Invalid version identifier: {version:?}"))
    }
}

#[tauri::command]
pub async fn install_node_version(
    session: State<'_, SessionState>,
    app: AppHandle,
    version: String,
    force: Option<bool>,
) -> Result<(), String> {
    // Installs runtimes (downloads + extracts) — admin-gated in multi-user mode.
    crate::commands::config::require_admin(&session).await?;
    validate_version_arg(&version)?;
    // Serialize concurrent installs of this runtime (see NODE_INSTALL_LOCK).
    let _install_guard = NODE_INSTALL_LOCK
        .get_or_init(|| AsyncMutex::new(()))
        .lock()
        .await;
    let force = force.unwrap_or(false);
    let base = runtime_env::node_versions_base()
        .ok_or_else(|| "Cannot determine app data directory".to_string())?;
    let dest = base.join(&version);

    emit_progress(
        &app,
        RuntimeProgress {
            runtime: "node".into(),
            version: version.clone(),
            phase: "started".into(),
            progress: Some(0),
            message: Some(format!("准备安装 Node.js v{version}")),
        },
    );

    // 强制重装：先把整个版本目录清掉，确保走完整下载/解压流程
    if force && dest.exists() {
        log::warn!("[runtime] 强制重装 Node.js {version}，清理目录: {dest:?}");
        // Large directory deletion (~80MB runtimes) can take seconds — keep
        // it off the async worker (review round 8, 2026-10-04).
        let d2 = dest.clone();
        if let Err(e) =
            tauri::async_runtime::spawn_blocking(move || std::fs::remove_dir_all(&d2)).await
        {
            log::warn!("[runtime] Node.js {version} 目录清理失败（继续流程）: {e}");
        }
    }

    // 兜底：若已存在残留目录但缺少可执行文件，先清理；正常已安装的直接复用
    if dest.exists() && !node_bin_in(&dest).exists() {
        log::warn!("[runtime] 清理 Node.js {version} 残留目录: {dest:?}");
        // Large directory deletion (~80MB runtimes) can take seconds — keep
        // it off the async worker (review round 8, 2026-10-04).
        let d2 = dest.clone();
        if let Err(e) =
            tauri::async_runtime::spawn_blocking(move || std::fs::remove_dir_all(&d2)).await
        {
            log::warn!("[runtime] Node.js {version} 目录清理失败（继续流程）: {e}");
        }
    }
    if !force && node_bin_in(&dest).exists() {
        emit_progress(
            &app,
            RuntimeProgress {
                runtime: "node".into(),
                version: version.clone(),
                phase: "done".into(),
                progress: Some(100),
                message: Some(format!("Node.js v{version} 已安装，跳过下载")),
            },
        );
        return Ok(()); // already installed
    }

    let url = node_download_url(&version);
    log::info!("[runtime] Downloading Node.js {version} from {url}");
    emit_progress(
        &app,
        RuntimeProgress {
            runtime: "node".into(),
            version: version.clone(),
            phase: "downloading".into(),
            progress: Some(0),
            message: Some(format!("开始下载 {url}")),
        },
    );

    let response = http_client()
        .get(&url)
        .send()
        .await
        .map_err(|e| {
            let msg = format!("下载失败: {e}");
            emit_error(&app, "node", &version, &msg);
            msg
        })?;
    if !response.status().is_success() {
        let msg = format!("下载失败 HTTP {}", response.status());
        emit_error(&app, "node", &version, &msg);
        return Err(msg);
    }

    let total = response.content_length();
    // Cap the pre-allocation: a spoofed/broken Content-Length must not trigger
    // a giant upfront allocation before a single body byte arrives (the real
    // Node tarballs are ~25-50MB; 200MB is a generous ceiling).
    let prealloc = total.unwrap_or(0).clamp(0, 200 * 1024 * 1024) as usize;
    let mut buf: Vec<u8> = Vec::with_capacity(prealloc);
    let mut downloaded: u64 = 0;
    let mut last_pct: i32 = -1;
    // 即便没有 Content-Length，也每累计这么多字节推送一次心跳，避免前端假死
    const HEARTBEAT_BYTES: u64 = 512 * 1024;
    let mut last_heartbeat: u64 = 0;
    let mut stream = response.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| {
            let msg = format!("下载读取失败: {e}");
            emit_error(&app, "node", &version, &msg);
            msg
        })?;
        downloaded += chunk.len() as u64;
        // Hard cumulative cap: a compromised source / hijacked proxy streaming
        // an endless body must not grow `buf` unbounded (OOM).
        const MAX_DOWNLOAD_BYTES: u64 = 300 * 1024 * 1024;
        if downloaded > MAX_DOWNLOAD_BYTES {
            let msg = format!("下载超过 {} 上限，已中止", human_bytes(MAX_DOWNLOAD_BYTES));
            emit_error(&app, "node", &version, &msg);
            return Err(msg);
        }
        buf.extend_from_slice(&chunk);

        match total {
            Some(t) => {
                let pct = ((downloaded.saturating_mul(100)) / t.max(1)) as i32;
                // 节流：百分比变化才推送
                if pct != last_pct {
                    last_pct = pct;
                    emit_progress(
                        &app,
                        RuntimeProgress {
                            runtime: "node".into(),
                            version: version.clone(),
                            phase: "downloading".into(),
                            progress: Some(pct.clamp(0, 100) as u8),
                            message: Some(format!(
                                "已下载 {} / {}",
                                human_bytes(downloaded),
                                human_bytes(t)
                            )),
                        },
                    );
                }
            }
            None => {
                // 总大小未知 → 走 indeterminate，每 512KB 推一次心跳
                if downloaded - last_heartbeat >= HEARTBEAT_BYTES {
                    last_heartbeat = downloaded;
                    emit_progress(
                        &app,
                        RuntimeProgress {
                            runtime: "node".into(),
                            version: version.clone(),
                            phase: "downloading".into(),
                            progress: None,
                            message: Some(format!(
                                "已下载 {}（总大小未知）",
                                human_bytes(downloaded)
                            )),
                        },
                    );
                }
            }
        }
    }

    // Integrity: verify SHA-256 against nodejs.org's SHASUMS256.txt for the
    // exact archive name. The archive yields the `node` binary that later
    // executes arbitrary MCP server code — TLS alone is not enough against a
    // CDN compromise / intercepting proxy. Unreachable SHASUMS → loud warn
    // and continue (install must not brick on network variance); digest
    // mismatch → hard fail.
    {
        let archive_name = url.rsplit('/').next().unwrap_or("").to_string();
        let shasums_url = format!("https://nodejs.org/dist/v{version}/SHASUMS256.txt");
        match http_client().get(&shasums_url).send().await {
            Ok(resp) if resp.status().is_success() => {
                let body = resp.text().await.unwrap_or_default();
                let expected = body
                    .lines()
                    .find_map(|l| {
                        let (hash, name) = l.split_once("  ")?;
                        (name.trim() == archive_name).then(|| hash.trim().to_lowercase())
                    })
                    .filter(|h| h.len() == 64);
                match expected {
                    Some(expected) => {
                        use sha2::{Digest, Sha256};
                        let digest = hex::encode(Sha256::digest(&buf));
                        if digest != expected {
                            let msg = format!(
                                "Node.js {version} 下载校验失败（SHA-256 不匹配），已中止安装"
                            );
                            log::error!("[runtime] {msg}: expected={expected} got={digest}");
                            crate::services::app_logger::log_to_db("error", &msg);
                            emit_error(&app, "node", &version, &msg);
                            return Err(msg);
                        }
                        log::info!("[runtime] Node.js {version} SHA-256 校验通过");
                    }
                    None => {
                        log::warn!("[runtime] SHASUMS256.txt 中未找到 {archive_name}，跳过校验");
                    }
                }
            }
            Ok(resp) => {
                log::warn!("[runtime] SHASUMS256.txt 获取失败 HTTP {}，跳过校验", resp.status());
            }
            Err(e) => {
                log::warn!("[runtime] SHASUMS256.txt 获取失败: {e}，跳过校验");
            }
        }
    }

    emit_progress(
        &app,
        RuntimeProgress {
            runtime: "node".into(),
            version: version.clone(),
            phase: "extracting".into(),
            progress: None,
            message: Some(format!("正在解压到 {dest:?}")),
        },
    );

    std::fs::create_dir_all(&dest).map_err(|e| e.to_string())?;
    // Extraction of a ~30-80MB tarball is CPU/IO-bound — run off the async
    // worker like the removal path below (review round 2026-10-05).
    let dest_for_extract = dest.clone();
    let buf_for_extract = buf;
    if let Err(e) = tokio::task::spawn_blocking(move || {
        extract_node_archive(&buf_for_extract, &dest_for_extract)
    })
    .await
    .map_err(|e| e.to_string())?
    {
        // 解压失败 → 清理残留，避免下次被错误识别为「已安装」
        log::warn!("[runtime] Node.js {version} 解压失败，清理目录 {dest:?}");
        // Large directory deletion (~80MB runtimes) can take seconds — keep
        // it off the async worker (review round 8, 2026-10-04).
        let d2 = dest.clone();
        if let Err(e) =
            tauri::async_runtime::spawn_blocking(move || std::fs::remove_dir_all(&d2)).await
        {
            log::warn!("[runtime] Node.js {version} 目录清理失败（继续流程）: {e}");
        }
        emit_error(&app, "node", &version, &e);
        return Err(e);
    }

    // Ensure node binary is executable on Unix
    #[cfg(unix)]
    set_executable(&node_bin_in(&dest));

    // 二次校验：解压完仍无可执行文件 → 视为失败并清理
    if !node_bin_in(&dest).exists() {
        // Large directory deletion (~80MB runtimes) can take seconds — keep
        // it off the async worker (review round 8, 2026-10-04).
        let d2 = dest.clone();
        if let Err(e) =
            tauri::async_runtime::spawn_blocking(move || std::fs::remove_dir_all(&d2)).await
        {
            log::warn!("[runtime] Node.js {version} 目录清理失败（继续流程）: {e}");
        }
        let msg = format!("Node.js {version} 安装失败：解压完成但未找到可执行文件");
        emit_error(&app, "node", &version, &msg);
        return Err(msg);
    }

    emit_progress(
        &app,
        RuntimeProgress {
            runtime: "node".into(),
            version: version.clone(),
            phase: "verifying".into(),
            progress: None,
            message: Some("校验可执行文件...".into()),
        },
    );
    let healthy = verify_node_version(&version).await;
    if !healthy {
        // Clean up like the other failure paths — otherwise the reuse path
        // (`node_bin_in(&dest).exists()` without a health check) permanently
        // reports a broken/partial install as "already installed".
        // Large directory deletion (~80MB runtimes) can take seconds — keep
        // it off the async worker (review round 8, 2026-10-04).
        let d2 = dest.clone();
        if let Err(e) =
            tauri::async_runtime::spawn_blocking(move || std::fs::remove_dir_all(&d2)).await
        {
            log::warn!("[runtime] Node.js {version} 目录清理失败（继续流程）: {e}");
        }
        let msg = format!("Node.js {version} 校验失败：版本号或可执行文件异常");
        emit_error(&app, "node", &version, &msg);
        return Err(msg);
    }

    log::info!("[runtime] Node.js {version} installed to {dest:?}");
    emit_progress(
        &app,
        RuntimeProgress {
            runtime: "node".into(),
            version: version.clone(),
            phase: "done".into(),
            progress: Some(100),
            message: Some(format!("Node.js v{version} 安装完成")),
        },
    );
    Ok(())
}

#[tauri::command]
pub async fn install_python_version(
    session: State<'_, SessionState>,
    app: AppHandle,
    version: String,
    #[allow(unused_variables)] force: Option<bool>,
) -> Result<(), String> {
    // Installs runtimes (downloads + extracts) — admin-gated in multi-user mode.
    crate::commands::config::require_admin(&session).await?;
    validate_version_arg(&version)?;
    // Serialize concurrent installs of this runtime (see PYTHON_INSTALL_LOCK).
    let _install_guard = PYTHON_INSTALL_LOCK
        .get_or_init(|| AsyncMutex::new(()))
        .lock()
        .await;
    let uv = runtime_env::get_uv_path()
        .ok_or_else(|| "Bundled uv not found. Run the download-runtimes script first.".to_string())?;
    let python_dir = runtime_env::uv_python_install_dir()
        .ok_or_else(|| "Cannot determine Python install directory".to_string())?;

    emit_progress(
        &app,
        RuntimeProgress {
            runtime: "python".into(),
            version: version.clone(),
            phase: "started".into(),
            progress: Some(0),
            message: Some(format!("准备安装 Python {version}")),
        },
    );

    // 预清理：移除阻塞 uv 创建 minor 软链的残留真实目录
    // 注意 uv 装新 patch 时会重建「所有已安装 minor 系列」的软链，
    // 不仅仅是当前 version 对应那个；因此必须全量扫描清理。
    // spawn_blocking: 残留目录可达 ~100MB，同步删除会阻塞 async worker。
    let _ = tokio::task::spawn_blocking({
        let python_dir = python_dir.clone();
        move || cleanup_all_uv_python_minor_links(&python_dir)
    })
    .await;

    log::info!("[runtime] Installing Python {version} via uv...");

    let mut child = {
        let mut c = tokio::process::Command::new(&uv);
        c.args([
            "python",
            "install",
            "--reinstall",
            &format!("cpython-{version}"),
        ])
        .env("UV_PYTHON_INSTALL_DIR", &python_dir)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
        #[cfg(windows)]
        { c.creation_flags(0x0800_0000); } // CREATE_NO_WINDOW
        c.spawn()
    }
        .map_err(|e| {
            let msg = format!("启动 uv 失败: {e}");
            emit_error(&app, "python", &version, &msg);
            msg
        })?;

    // 同步消费 stdout / stderr，按行向前端推送；同时缓存最近若干行用于失败时拼错误消息
    let recent_logs: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::with_capacity(64)));
    const MAX_RECENT: usize = 30;

    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let app_out = app.clone();
    let ver_out = version.clone();
    let logs_out = recent_logs.clone();
    let stdout_task = tokio::spawn(async move {
        if let Some(s) = stdout {
            let mut lines = BufReader::new(s).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                push_recent(&logs_out, &line, MAX_RECENT);
                emit_progress(
                    &app_out,
                    RuntimeProgress {
                        runtime: "python".into(),
                        version: ver_out.clone(),
                        phase: "running".into(),
                        progress: None,
                        message: Some(line),
                    },
                );
            }
        }
    });
    let app_err = app.clone();
    let ver_err = version.clone();
    let logs_err = recent_logs.clone();
    let stderr_task = tokio::spawn(async move {
        if let Some(s) = stderr {
            let mut lines = BufReader::new(s).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                push_recent(&logs_err, &line, MAX_RECENT);
                emit_progress(
                    &app_err,
                    RuntimeProgress {
                        runtime: "python".into(),
                        version: ver_err.clone(),
                        phase: "running".into(),
                        progress: None,
                        message: Some(line),
                    },
                );
            }
        }
    });

    // Overall timeout: a hung uv process (half-open network, wedged
    // downloader) must not hold PYTHON_INSTALL_LOCK forever — that would
    // deadlock every subsequent python install/uninstall until app restart.
    // 30 min covers slow downloads of large CPython archives on bad links;
    // on timeout kill the process tree and surface the recent log tail.
    const UV_INSTALL_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(30 * 60);
    let wait_result = tokio::time::timeout(UV_INSTALL_TIMEOUT, child.wait()).await;
    let status = match wait_result {
        Ok(r) => r.map_err(|e| {
            let msg = format!("等待 uv 进程失败: {e}");
            emit_error(&app, "python", &version, &msg);
            msg
        })?,
        Err(_) => {
            let _ = child.start_kill();
            let tail = recent_logs
                .lock()
                .map(|v| {
                    let start = v.len().saturating_sub(MAX_RECENT);
                    v[start..].join("\n")
                })
                .unwrap_or_default();
            let msg = format!(
                "uv 安装超时（{:.0} 分钟）— 进程已终止。最近日志：\n{}",
                UV_INSTALL_TIMEOUT.as_secs_f64() / 60.0,
                tail
            );
            emit_error(&app, "python", &version, &msg);
            log::error!("[runtime] uv python install timed out for {version}");
            return Err(msg.into());
        }
    };
    let _ = stdout_task.await;
    let _ = stderr_task.await;

    if !status.success() {
        // 把最近若干行日志拼到错误消息里，让前端能看到真正原因
        let tail = recent_logs
            .lock()
            .map(|v| v.join("\n"))
            .unwrap_or_default();
        let exit_str = status
            .code()
            .map(|c| c.to_string())
            .unwrap_or_else(|| "signal".to_string());
        let msg = if tail.is_empty() {
            format!("uv python install 失败 (exit {exit_str})，无日志输出")
        } else {
            format!("uv python install 失败 (exit {exit_str}):\n{tail}")
        };
        emit_error(&app, "python", &version, &msg);
        return Err(msg);
    }

    // R44: post-install health check (parity with the node path) — uv can
    // exit 0 with an incomplete product (disk-full truncation, interrupted
    // unpack); without this the version is marked installed while the
    // interpreter is unusable, and nothing self-heals on reuse.
    let py_bin = runtime_env::find_user_python(&version);
    let healthy = match py_bin {
        Some(bin) => {
            let mut c = tokio::process::Command::new(&bin);
            c.arg("--version");
            #[cfg(windows)]
            { c.creation_flags(0x0800_0000); } // CREATE_NO_WINDOW
            matches!(c.output().await, Ok(o) if o.status.success())
        }
        None => false,
    };
    if !healthy {
        let msg = format!("Python {version} 安装后校验失败（解释器不可用），已清理重试");
        emit_error(&app, "python", &version, &msg);
        if let Some(base) = runtime_env::uv_python_install_dir() {
            for entry in std::fs::read_dir(&base)
                .into_iter()
                .flatten()
                .flatten()
            {
                let n = entry.file_name().to_string_lossy().into_owned();
                // 精确匹配目录名前缀段：`cpython-3` 不得命中 `cpython-3.9-*`
                // 等其他已装版本（前缀 starts_with 会把同 major 全部清空）。
                // uv 目录形如 `cpython-3.12.1-macos-aarch64-none`，取
                // `cpython-<rest>` 后 rest 必须以 `<version>.` 或恰为
                // `<version>` 开头（`-` 边界）。
                if let Some(rest) = n.strip_prefix(&format!("cpython-{version}")) {
                    if rest.is_empty() || rest.starts_with('.') || rest.starts_with('-') {
                        let _ = std::fs::remove_dir_all(entry.path());
                    }
                }
            }
        }
        return Err(msg);
    }

    emit_progress(
        &app,
        RuntimeProgress {
            runtime: "python".into(),
            version: version.clone(),
            phase: "done".into(),
            progress: Some(100),
            message: Some(format!("Python {version} 安装完成")),
        },
    );
    log::info!("[runtime] Python {version} installed successfully");
    Ok(())
}


/// 全量扫描 python_dir，清理所有作为「假 minor link」存在的真实目录。
/// 形如 `cpython-X.Y-<platform>-<arch>-none`（注意只匹配两段 major.minor，不带 patch）。
/// uv 安装新 patch 时会尝试重建所有已安装 minor 的软链，任何残留真实目录都会触发 EISDIR。
fn cleanup_all_uv_python_minor_links(python_dir: &Path) {
    let Ok(entries) = std::fs::read_dir(python_dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        if !is_uv_minor_link_name(name) {
            continue;
        }
        let Ok(meta) = std::fs::symlink_metadata(&path) else {
            continue;
        };
        let ft = meta.file_type();
        if ft.is_symlink() {
            continue; // 正常软链，跳过
        }
        if ft.is_dir() {
            log::warn!("[runtime] 全量清理阻塞 uv minor link 的残留目录: {path:?}");
            if let Err(e) = std::fs::remove_dir_all(&path) {
                log::warn!("[runtime] 清理 {path:?} 失败: {e}");
            }
        } else if let Err(e) = std::fs::remove_file(&path) {
            log::warn!("[runtime] 清理 {path:?} 失败: {e}");
        }
    }
}

/// 判断目录名是否符合 uv minor link 的命名规范：`cpython-<MAJOR>.<MINOR>-<platform>-<arch>-none`
/// 注意：只接受两段版本号（不含 patch），patch 版本目录不应被视作 link。
fn is_uv_minor_link_name(name: &str) -> bool {
    let Some(rest) = name.strip_prefix("cpython-") else {
        return false;
    };
    if !name.ends_with("-none") {
        return false;
    }
    // 形如 "3.12-macos-aarch64-none" 或 "2.7-linux-x86_64-none"
    let mut parts = rest.splitn(2, '-');
    let Some(ver) = parts.next() else { return false };
    let dot_count = ver.chars().filter(|c| *c == '.').count();
    if dot_count != 1 {
        return false; // 必须是 X.Y 而不是 X.Y.Z
    }
    ver.split('.').all(|p| !p.is_empty() && p.chars().all(|c| c.is_ascii_digit()))
}

// ────────────────────────────────────────────────────────────────────────────
// Uninstall commands
// ────────────────────────────────────────────────────────────────────────────

#[tauri::command]
pub async fn uninstall_node_version(
    session: State<'_, SessionState>,
    version: String,
) -> Result<(), String> {
    // Downloads/removes runtimes — admin-gated in multi-user mode.
    crate::commands::config::require_admin(&session).await?;
    validate_version_arg(&version)?;
    // Uninstall racing an install of the same version corrupts the dir; take
    // the same install mutex.
    let _install_guard = NODE_INSTALL_LOCK
        .get_or_init(|| AsyncMutex::new(()))
        .lock()
        .await;
    let base = runtime_env::node_versions_base()
        .ok_or_else(|| "Cannot determine app data directory".to_string())?;
    let dir = base.join(&version);
    if dir.exists() {
        // Off the async worker (review round 8, 2026-10-04).
        let d2 = dir.clone();
        tauri::async_runtime::spawn_blocking(move || std::fs::remove_dir_all(&d2))
            .await
            .map_err(|e| e.to_string())?
            .map_err(|e| e.to_string())?;
    }
    // Reset to system if this was the active version
    if runtime_env::get_active_node() == version {
        runtime_env::set_active_node("system".to_string());
        if let Err(e) = save_version_to_db("nodeVersion", "system").await {
            // 吞掉会让重启后 UI 把已卸载版本显示为活跃（resolve 有 bundled
            // 回退，不产生坏 spawn，但状态不可见地漂移）。
            log::warn!("[runtime] persist nodeVersion=system after uninstall failed: {e}");
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn uninstall_python_version(
    session: State<'_, SessionState>,
    version: String,
) -> Result<(), String> {
    // Downloads/removes runtimes — admin-gated in multi-user mode.
    crate::commands::config::require_admin(&session).await?;
    validate_version_arg(&version).map_err(|e| format!("invalid version: {e}"))?;
    let _install_guard = PYTHON_INSTALL_LOCK
        .get_or_init(|| AsyncMutex::new(()))
        .lock()
        .await;
    let uv = runtime_env::get_uv_path()
        .ok_or_else(|| "Bundled uv not available".to_string())?;
    let python_dir = runtime_env::uv_python_install_dir()
        .ok_or_else(|| "Cannot determine Python install directory".to_string())?;

    let output = {
        let mut c = tokio::process::Command::new(&uv);
        c.args(["python", "uninstall", &format!("cpython-{version}")])
        .env("UV_PYTHON_INSTALL_DIR", &python_dir);
        #[cfg(windows)]
        { c.creation_flags(0x0800_0000); } // CREATE_NO_WINDOW
        c.output().await
    }
        .map_err(|e| format!("Failed to run uv: {e}"))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("uv python uninstall failed: {stderr}"));
    }

    // Reset to system if this was the active version
    if runtime_env::get_active_python() == version {
        runtime_env::set_active_python("system".to_string());
        if let Err(e) = save_version_to_db("pythonVersion", "system").await {
            log::warn!("[runtime] persist pythonVersion=system after uninstall failed: {e}");
        }
    }
    Ok(())
}

// ────────────────────────────────────────────────────────────────────────────
// Active version get / set
// ────────────────────────────────────────────────────────────────────────────

#[tauri::command]
pub async fn get_active_node_version() -> Result<String, String> {
    Ok(runtime_env::get_active_node())
}

#[tauri::command]
pub async fn get_active_python_version() -> Result<String, String> {
    Ok(runtime_env::get_active_python())
}

#[tauri::command]
pub async fn set_active_node_version(
    session: State<'_, SessionState>,
    version: String,
) -> Result<(), String> {
    // Switches the global runtime for every stdio server — admin-gated.
    crate::commands::config::require_admin(&session).await?;
    // Same shape guard as install/uninstall: the version is joined into
    // node-versions/{version} paths by resolve_command/env_overrides — a
    // `../`-bearing value would resolve outside the runtimes dir.
    if version != "system" {
        validate_version_arg(&version).map_err(|e| format!("invalid version: {e}"))?;
    }
    runtime_env::set_active_node(version.clone());
    save_version_to_db("nodeVersion", &version).await
}

#[tauri::command]
pub async fn set_active_python_version(
    session: State<'_, SessionState>,
    version: String,
) -> Result<(), String> {
    crate::commands::config::require_admin(&session).await?;
    if version != "system" {
        validate_version_arg(&version).map_err(|e| format!("invalid version: {e}"))?;
    }
    runtime_env::set_active_python(version.clone());
    save_version_to_db("pythonVersion", &version).await
}

// ────────────────────────────────────────────────────────────────────────────
// Internal helpers
// ────────────────────────────────────────────────────────────────────────────

/// Parse a version string like "22.14.0" into (major, minor, patch) for comparison.
fn parse_version(v: &str) -> (u64, u64, u64) {
    let parts: Vec<u64> = v.split('.').filter_map(|s| s.parse().ok()).collect();
    (
        parts.first().copied().unwrap_or(0),
        parts.get(1).copied().unwrap_or(0),
        parts.get(2).copied().unwrap_or(0),
    )
}

/// Insert a version string into a sorted (newest→oldest) list at the correct position.
fn insert_version_sorted(list: &mut Vec<String>, version: &str) {
    let parsed = parse_version(version);
    let pos = list
        .iter()
        .position(|v| parse_version(v) < parsed)
        .unwrap_or(list.len());
    list.insert(pos, version.to_string());
}

/// Detect the system's Node.js version by running `node -v`.
/// Returns the version string (e.g. "22.14.0") or None if not found.
fn detect_system_node_version() -> Option<String> {
    let mut c = std::process::Command::new("node");
    c.arg("-v")
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        // Never block_on from inside a (possibly async-worker) caller —
        // panics on a tokio runtime worker. Prefer the warm cache filled by
        // runtime_env::init at startup; fall back to the raw PATH env.
        .env("PATH", runtime_env::cached_enhanced_path_or_env());
    #[cfg(windows)]
    { c.creation_flags(0x0800_0000); } // CREATE_NO_WINDOW
    let output = c.output().ok()?;
    if !output.status.success() {
        return None;
    }
    let ver = String::from_utf8_lossy(&output.stdout)
        .trim()
        .trim_start_matches('v')
        .to_string();
    if ver.is_empty() { None } else { Some(ver) }
}

/// Detect the bundled Node.js version by running the bundled `node -v`.
/// Returns the version string (e.g. "22.14.0") or None if not available.
fn detect_bundled_node_version() -> Option<String> {
    let bundled = runtime_env::get_bundled_node_path()?;
    let mut c = std::process::Command::new(&bundled);
    c.arg("-v")
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null());
    #[cfg(windows)]
    { c.creation_flags(0x0800_0000); } // CREATE_NO_WINDOW
    let output = c.output().ok()?;
    if !output.status.success() {
        return None;
    }
    let ver = String::from_utf8_lossy(&output.stdout)
        .trim()
        .trim_start_matches('v')
        .to_string();
    if ver.is_empty() { None } else { Some(ver) }
}

/// Detect the system's Python version by running `python3 --version` (then `python`).
/// Returns the version string (e.g. "3.12.8") or None if not found.
fn detect_system_python_version() -> Option<String> {
    let enhanced_path = runtime_env::cached_enhanced_path_or_env();
    for cmd in &["python3", "python"] {
        let mut c = std::process::Command::new(cmd);
        c.arg("--version")
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::null())
            .env("PATH", &enhanced_path);
        #[cfg(windows)]
        { c.creation_flags(0x0800_0000); } // CREATE_NO_WINDOW
        if let Ok(output) = c.output()
        {
            if output.status.success() {
                let raw = String::from_utf8_lossy(&output.stdout);
                // Output like "Python 3.12.8"
                let ver = raw.trim().strip_prefix("Python ").unwrap_or(raw.trim());
                let ver = ver.trim();
                if !ver.is_empty() {
                    return Some(ver.to_string());
                }
            }
        }
    }
    None
}

fn node_version_installed(version: &str) -> bool {
    // Check user-managed node-versions directory
    let in_user_dir = runtime_env::node_versions_base()
        .map(|b| node_bin_in(&b.join(version)).exists())
        .unwrap_or(false);
    if in_user_dir {
        return true;
    }
    // Check bundled node: run `node --version` and compare
    if let Some(bundled) = runtime_env::get_bundled_node_path() {
        let mut c = std::process::Command::new(&bundled);
        c.arg("-v");
        #[cfg(windows)]
        { c.creation_flags(0x0800_0000); } // CREATE_NO_WINDOW
        if let Ok(output) = c.output() {
            if output.status.success() {
                let reported = String::from_utf8_lossy(&output.stdout)
                    .trim()
                    .trim_start_matches('v')
                    .to_string();
                return reported == version;
            }
        }
    }
    false
}

fn node_download_url(version: &str) -> String {
    let platform = if cfg!(target_os = "macos") {
        "darwin"
    } else if cfg!(target_os = "windows") {
        "win"
    } else {
        "linux"
    };
    let arch = if cfg!(target_arch = "aarch64") { "arm64" } else { "x64" };

    if cfg!(target_os = "windows") {
        format!("https://nodejs.org/dist/v{version}/node-v{version}-{platform}-{arch}.zip")
    } else {
        format!("https://nodejs.org/dist/v{version}/node-v{version}-{platform}-{arch}.tar.gz")
    }
}

fn node_bin_in(dir: &Path) -> PathBuf {
    #[cfg(target_os = "windows")]
    return dir.join("node.exe");
    #[cfg(not(target_os = "windows"))]
    dir.join("bin").join("node")
}

#[cfg(not(target_os = "windows"))]
fn extract_node_archive(bytes: &[u8], dest: &Path) -> Result<(), String> {
    use flate2::read::GzDecoder;
    use std::io::Cursor;
    use tar::Archive;

    let cursor = Cursor::new(bytes);
    let gz = GzDecoder::new(cursor);
    let mut archive = Archive::new(gz);

    for entry in archive.entries().map_err(|e| e.to_string())? {
        let mut entry = entry.map_err(|e| e.to_string())?;
        let path = entry.path().map_err(|e| e.to_string())?;
        // Strip the top-level directory (e.g. node-v22.14.0-darwin-arm64/)
        let stripped: PathBuf = path.components().skip(1).collect();
        if stripped.as_os_str().is_empty() {
            continue;
        }
        let out = dest.join(&stripped);
        // Zip-slip guard (mirrors Windows zip's mangled_name): reject entries
        // that escape `dest` via parent components or absolute/root paths.
        // ALSO guard symlink/hardlink entries: `Entry::unpack` follows link
        // targets without validation, so a crafted tarball could place a
        // symlink inside `dest` pointing anywhere and then write through it.
        // Source is trusted (nodejs.org over TLS), but the guard is cheap.
        if path
            .components()
            .any(|c| matches!(c, std::path::Component::ParentDir | std::path::Component::RootDir | std::path::Component::Prefix(_)))
        {
            return Err(format!("archive entry has unsafe path: {}", path.display()));
        }
        match entry.header().entry_type() {
            tar::EntryType::Symlink | tar::EntryType::Link => {
                let target = entry
                    .link_name()
                    .map_err(|e| e.to_string())?
                    .unwrap_or_default();
                let target = if target.is_absolute() {
                    target.into_owned()
                } else {
                    out.parent().unwrap_or(dest).join(target)
                };
                // A dangling target bypasses canonicalize — check its raw
                // components instead: a relative target containing `..` can
                // sit outside `dest` until a LATER archive entry writes a
                // regular file through it (two-step escape).
                if target
                    .components()
                    .any(|c| matches!(c, std::path::Component::ParentDir | std::path::Component::RootDir | std::path::Component::Prefix(_)))
                {
                    return Err(format!(
                        "archive link target escapes destination: {} -> {}",
                        path.display(),
                        target.display()
                    ));
                }
                let Ok(canon) = target.canonicalize() else {
                    // Dangling link target with safe (Normal-only) components:
                    // creating the link is still safe (nothing writes through
                    // it during this archive).
                    let _ = std::fs::remove_file(&out);
                    entry.unpack(&out).map_err(|e| e.to_string())?;
                    continue;
                };
                if !canon.starts_with(dest) {
                    return Err(format!(
                        "archive link target escapes destination: {} -> {}",
                        path.display(),
                        target.display()
                    ));
                }
            }
            _ => {}
        }
        if let Some(parent) = out.parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        entry.unpack(&out).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg(target_os = "windows")]
fn extract_node_archive(bytes: &[u8], dest: &Path) -> Result<(), String> {
    use std::io::Cursor;
    use zip::read::ZipArchive;

    let cursor = Cursor::new(bytes);
    let mut archive = ZipArchive::new(cursor).map_err(|e| e.to_string())?;

    for i in 0..archive.len() {
        let mut file = archive.by_index(i).map_err(|e| e.to_string())?;
        let raw_path = file.mangled_name();
        let stripped: PathBuf = raw_path.components().skip(1).collect();
        if stripped.as_os_str().is_empty() {
            continue;
        }
        let out = dest.join(&stripped);
        if file.is_dir() {
            std::fs::create_dir_all(&out).map_err(|e| e.to_string())?;
        } else {
            if let Some(parent) = out.parent() {
                std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
            }
            let mut outfile = std::fs::File::create(&out).map_err(|e| e.to_string())?;
            std::io::copy(&mut file, &mut outfile).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

#[cfg(unix)]
fn set_executable(path: &Path) {
    use std::os::unix::fs::PermissionsExt;
    if let Ok(meta) = std::fs::metadata(path) {
        let mut perms = meta.permissions();
        perms.set_mode(0o755);
        let _ = std::fs::set_permissions(path, perms);
    }
}

/// Returns (major_minor, exec_path, is_bundled)
async fn get_installed_python_versions() -> Vec<(String, PathBuf, bool)> {
    let mut result: Vec<(String, PathBuf, bool)> = Vec::new();

    // ── 1. Scan bundled Python directory (read-only, in resource dir) ──
    if let Some(bundled_dir) = runtime_env::get_bundled_python_dir() {
        let mut found_cpython = false;
        if let Ok(entries) = std::fs::read_dir(&bundled_dir) {
            for entry in entries.flatten() {
                let name = entry.file_name().to_string_lossy().to_string();
                // Directory names look like: cpython-3.12.13-macos-aarch64-none
                if !name.starts_with("cpython-") {
                    continue;
                }
                found_cpython = true;
                let ver = name.strip_prefix("cpython-").unwrap_or(&name);
                let major_minor = ver.splitn(3, '.').take(2).collect::<Vec<_>>().join(".");
                if major_minor.is_empty() {
                    continue;
                }
                // Find the python3 binary
                #[cfg(target_os = "windows")]
                let exec = entry.path().join("python.exe");
                #[cfg(not(target_os = "windows"))]
                let exec = entry.path().join("bin").join("python3");
                if exec.exists() {
                    result.push((major_minor, exec, true));
                }
            }
        }
        // Fallback: cross-compiled Python has files directly in python/ (no cpython-* subdir)
        if !found_cpython {
            #[cfg(target_os = "windows")]
            let exec = bundled_dir.join("python.exe");
            #[cfg(not(target_os = "windows"))]
            let exec = bundled_dir.join("bin").join("python3");
            if exec.exists() {
                // Try to get version from the directory name or use a default
                let dir_name = bundled_dir.file_name().unwrap_or_default().to_string_lossy();
                let major_minor = if dir_name.contains("3.14") {
                    "3.14".to_string()
                } else if dir_name.contains("3.13") {
                    "3.13".to_string()
                } else if dir_name.contains("3.12") {
                    "3.12".to_string()
                } else {
                    // Fallback: try to run python --version (may fail for cross-compiled binaries)
                    "3.14".to_string()
                };
                result.push((major_minor, exec, true));
            }
        }
    }

    // ── 2. Scan user-installed Python directory (writable, via uv) ──
    if let Some(uv) = runtime_env::get_uv_path() {
        if let Some(python_dir) = runtime_env::uv_python_install_dir() {
            let mut c = tokio::process::Command::new(&uv);
            c.args(["python", "list", "--only-installed"])
                .env("UV_PYTHON_INSTALL_DIR", &python_dir);
            #[cfg(windows)]
            { c.creation_flags(0x0800_0000); } // CREATE_NO_WINDOW
            if let Ok(output) = c.output().await
            {
                if output.status.success() {
                    for line in String::from_utf8_lossy(&output.stdout).lines() {
                        let trimmed = line.trim();
                        let mut iter = trimmed.splitn(2, char::is_whitespace);
                        let ver_part = match iter.next() {
                            Some(v) => v,
                            None => continue,
                        };
                        let exec_path = iter.next().unwrap_or("").trim();
                        if exec_path.is_empty() {
                            continue;
                        }
                        let ver = ver_part.strip_prefix("cpython-").unwrap_or(ver_part);
                        let major_minor = ver.splitn(3, '.').take(2).collect::<Vec<_>>().join(".");
                        if !major_minor.is_empty() {
                            // Verify the executable actually exists before reporting as installed
                            let exec = PathBuf::from(exec_path);
                            if exec.exists() && !result.iter().any(|(mm, _, _)| mm == &major_minor) {
                                result.push((major_minor, exec, false));
                            }
                        }
                    }
                }
            }
        }
    }

    result
}

/// 校验 Node.js 指定版本是否可用：执行 `node -v` 并验证版本号匹配
async fn verify_node_version(version: &str) -> bool {
    // Check user-managed node-versions directory
    if let Some(base) = runtime_env::node_versions_base() {
        let bin = node_bin_in(&base.join(version));
        if bin.exists() {
            let mut c = tokio::process::Command::new(&bin);
            c.arg("-v");
            #[cfg(windows)]
            { c.creation_flags(0x0800_0000); } // CREATE_NO_WINDOW
            if let Ok(output) = c.output().await
            {
                if output.status.success() {
                    let reported = String::from_utf8_lossy(&output.stdout)
                        .trim()
                        .trim_start_matches('v')
                        .to_string();
                    return reported == version;
                }
            }
        }
    }
    // Check bundled node
    if let Some(bundled) = runtime_env::get_bundled_node_path() {
        let mut c = tokio::process::Command::new(&bundled);
        c.arg("-v");
        #[cfg(windows)]
        { c.creation_flags(0x0800_0000); } // CREATE_NO_WINDOW
        if let Ok(output) = c.output().await
        {
            if output.status.success() {
                let reported = String::from_utf8_lossy(&output.stdout)
                    .trim()
                    .trim_start_matches('v')
                    .to_string();
                return reported == version;
            }
        }
    }
    false
}

/// 校验 Python 解释器是否可用：执行 `python --version`
async fn verify_python_executable(exec: &Path) -> bool {
    if !exec.exists() {
        return false;
    }
    let mut c = tokio::process::Command::new(exec);
    c.arg("--version");
    #[cfg(windows)]
    { c.creation_flags(0x0800_0000); } // CREATE_NO_WINDOW
    let Ok(output) = c.output().await
    else {
        return false;
    };
    output.status.success()
}

async fn save_version_to_db(key: &str, value: &str) -> Result<(), String> {
    let patch = serde_json::json!({ "install": { key: value } });
    config_service::update(&patch)
        .await
        .map(|_| ())
        .map_err(|e| e.to_string())
}

/// 推送 phase=error 终态事件
fn emit_error(app: &AppHandle, runtime: &str, version: &str, msg: &str) {
    emit_progress(
        app,
        RuntimeProgress {
            runtime: runtime.to_string(),
            version: version.to_string(),
            phase: "error".into(),
            progress: None,
            message: Some(msg.to_string()),
        },
    );
}

/// 字节数转人类可读字符串
fn human_bytes(bytes: u64) -> String {
    const KB: f64 = 1024.0;
    const MB: f64 = KB * 1024.0;
    const GB: f64 = MB * 1024.0;
    let b = bytes as f64;
    if b >= GB {
        format!("{:.2} GB", b / GB)
    } else if b >= MB {
        format!("{:.2} MB", b / MB)
    } else if b >= KB {
        format!("{:.2} KB", b / KB)
    } else {
        format!("{bytes} B")
    }
}

/// 把一行追加到环形缓冲，超过容量时丢最早的
fn push_recent(buf: &Arc<Mutex<Vec<String>>>, line: &str, max: usize) {
    if let Ok(mut v) = buf.lock() {
        v.push(line.to_string());
        let len = v.len();
        if len > max {
            v.drain(0..(len - max));
        }
    }
}

/// Get the user's full PATH by executing their login shell.
/// GUI apps don't inherit the user's shell PATH on macOS/Linux, so we need to
/// source their shell profile to get the complete PATH with tools like
/// asdf, nvm, pyenv, volta, homebrew, etc.
fn get_enhanced_path() -> String {
    // Prefer the PATH cached at runtime_env::init (single 5s shell probe per
    // process); only probe again if init hasn't populated it yet.
    if let Some(cached) = crate::services::runtime_env::cached_enhanced_path() {
        return cached;
    }
    log::info!("[runtime] Getting enhanced PATH from user's login shell");
    crate::services::app_logger::log_to_db("info", "[runtime] Getting enhanced PATH from user's login shell");

    let path = {
        #[cfg(target_os = "windows")]
        { get_windows_path() }

        #[cfg(not(target_os = "windows"))]
        { get_unix_path() }
    };

    // Log the result (truncated for readability)
    let display_path = if path.len() > 300 {
        // Byte-safe truncation: take the largest BYTE offset whose char starts
        // at or before 300 bytes, so the slice never lands mid-UTF-8.
        let cut = path.char_indices().map(|(i, _)| i).take_while(|&i| i <= 300).last().unwrap_or(0);
        format!("{}...", &path[..cut])
    } else {
        path.clone()
    };
    log::info!("[runtime] Enhanced PATH: {}", display_path);
    crate::services::app_logger::log_to_db("info", &format!("[runtime] Enhanced PATH: {}", display_path));

    path
}

/// Public wrapper for get_enhanced_path, used at startup for logging.
pub fn get_enhanced_path_for_logging() -> String {
    get_enhanced_path()
}

/// Get PATH from user's login shell on Unix (macOS/Linux)
/// Uses the shell's natural startup sequence to load all profile files,
/// without manually sourcing any files.
#[cfg(not(target_os = "windows"))]
fn get_unix_path() -> String {
    // Try to get PATH from user's login shell
    if let Some(shell_path) = get_user_shell() {
        log::info!("[runtime] Detected user shell: {:?}", shell_path);
        crate::services::app_logger::log_to_db("info", &format!("[runtime] Detected user shell: {:?}", shell_path));

        // Execute shell with -l (login) and -i (interactive) flags
        // -l: loads .bash_profile/.zprofile (login scripts)
        // -i: loads .bashrc/.zshrc (interactive scripts where tools like asdf are configured)
        // This mimics what happens when user opens a terminal
        log::info!("[runtime] Executing shell with -l -i flags to get PATH");
        crate::services::app_logger::log_to_db("info", "[runtime] Executing shell with -l -i flags to get PATH");

        if let Some(output) = crate::services::runtime_env::run_with_timeout(
            {
                let mut c = std::process::Command::new(&shell_path);
                c.arg("-l")      // login shell
                    .arg("-i")      // interactive shell - loads .bashrc/.zshrc
                    .arg("-c")      // execute command
                    .arg("echo $PATH"); // just output PATH
                c
            },
            std::time::Duration::from_secs(5),
        ) {
            if output.status.success() {
                let raw = String::from_utf8_lossy(&output.stdout);
                // User rc files often echo extra lines (nvm hints, banners).
                // A PATH value must contain ':' separators — take the last
                // line that looks like a PATH instead of trusting all stdout.
                // Guards: >= 2 separators (minimal legitimate PATH has 2),
                // contains '/', no '=' (env assignments like FOO=bar/baz:...
                // are not PATH output). Whitespace is NOT a rejection signal:
                // macOS PATH entries legitimately contain spaces
                // (`/Applications/VMware Fusion.app/...`); banner lines are
                // filtered by the separator+slash guards instead.
                let path = raw
                    .lines()
                    .filter(|l| l.matches(':').count() >= 2 && l.contains('/') && !l.contains('='))
                    .last()
                    .map(|l| l.trim().to_string())
                    .unwrap_or_default();
                if !path.is_empty() {
                    log::info!("[runtime] Successfully got PATH from shell (length: {})", path.len());
                    crate::services::app_logger::log_to_db("info", &format!("[runtime] Successfully got PATH from shell (length: {})", path.len()));
                    return path;
                } else {
                    log::warn!("[runtime] Shell returned empty PATH");
                    crate::services::app_logger::log_to_db("warn", "[runtime] Shell returned empty PATH");
                }
            } else {
                let stderr = String::from_utf8_lossy(&output.stderr);
                log::warn!("[runtime] Shell command failed: {}", stderr);
                crate::services::app_logger::log_to_db("warn", &format!("[runtime] Shell command failed: {}", stderr));
            }
        } else {
            let msg = "[runtime] Shell PATH probe timed out after 5s, using fallback";
            log::warn!("{}", msg);
            crate::services::app_logger::log_to_db("warn", msg);
        }
    } else {
        log::warn!("[runtime] No user shell detected, using fallback PATH");
        crate::services::app_logger::log_to_db("warn", "[runtime] No user shell detected, using fallback PATH");
    }

    // Fallback: return current PATH
    let fallback_path = std::env::var("PATH").unwrap_or_default();
    log::info!("[runtime] Using fallback PATH (length: {})", fallback_path.len());
    crate::services::app_logger::log_to_db("info", &format!("[runtime] Using fallback PATH (length: {})", fallback_path.len()));
    fallback_path
}

/// Get the user's default shell from SHELL env var or common locations
#[cfg(not(target_os = "windows"))]
fn get_user_shell() -> Option<std::path::PathBuf> {
    log::info!("[runtime] Detecting user shell");
    crate::services::app_logger::log_to_db("info", "[runtime] Detecting user shell");

    // Try SHELL environment variable first
    if let Ok(shell) = std::env::var("SHELL") {
        log::info!("[runtime] SHELL env var: {}", shell);
        crate::services::app_logger::log_to_db("info", &format!("[runtime] SHELL env var: {}", shell));
        let path = std::path::PathBuf::from(&shell);
        if path.exists() {
            log::info!("[runtime] Using shell from SHELL env: {:?}", path);
            crate::services::app_logger::log_to_db("info", &format!("[runtime] Using shell from SHELL env: {:?}", path));
            return Some(path);
        } else {
            log::warn!("[runtime] SHELL env var points to non-existent path: {}", shell);
            crate::services::app_logger::log_to_db("warn", &format!("[runtime] SHELL env var points to non-existent path: {}", shell));
        }
    } else {
        log::info!("[runtime] SHELL env var not set");
        crate::services::app_logger::log_to_db("info", "[runtime] SHELL env var not set");
    }

    // Fallback: common shell locations
    #[cfg(target_os = "macos")]
    let shells = ["/bin/zsh", "/bin/bash", "/usr/local/bin/fish"];

    #[cfg(target_os = "linux")]
    let shells = ["/bin/bash", "/bin/sh", "/usr/bin/zsh", "/usr/bin/fish"];

    log::info!("[runtime] Trying fallback shells: {:?}", shells);
    crate::services::app_logger::log_to_db("info", &format!("[runtime] Trying fallback shells: {:?}", shells));
    for shell in &shells {
        let path = std::path::PathBuf::from(shell);
        if path.exists() {
            log::info!("[runtime] Found fallback shell: {:?}", path);
            crate::services::app_logger::log_to_db("info", &format!("[runtime] Found fallback shell: {:?}", path));
            return Some(path);
        }
    }

    log::warn!("[runtime] No shell found");
    crate::services::app_logger::log_to_db("warn", "[runtime] No shell found");
    None
}

/// Get PATH on Windows by reading the registry directly (fast, no PowerShell).
#[cfg(target_os = "windows")]
fn get_windows_path() -> String {
    use winreg::enums::*;
    use winreg::RegKey;

    log::info!("[runtime] Getting PATH on Windows from registry");
    crate::services::app_logger::log_to_db("info", "[runtime] Getting PATH on Windows from registry");

    // Read User PATH from registry — instant, no subprocess needed.
    let user_path = RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey("Environment")
        .and_then(|k| k.get_value::<String, _>("Path"))
        .unwrap_or_default();

    let machine_path = RegKey::predef(HKEY_LOCAL_MACHINE)
        .open_subkey(r"SYSTEM\CurrentControlSet\Control\Session Manager\Environment")
        .and_then(|k| k.get_value::<String, _>("Path"))
        .unwrap_or_default();

    let current_path = std::env::var("PATH").unwrap_or_default();

    // Merge: user PATH + machine PATH + process PATH
    let mut parts: Vec<&str> = Vec::new();
    if !user_path.is_empty() {
        parts.push(&user_path);
    }
    if !machine_path.is_empty() {
        parts.push(&machine_path);
    }
    if !current_path.is_empty() {
        parts.push(&current_path);
    }
    let combined = parts.join(";");

    // Expand %VAR% references using process environment.
    // Registry stores paths like %USERPROFILE%\AppData\Local\... which need expansion.
    let expanded = expand_env_vars(&combined);

    log::info!("[runtime] Combined PATH length: {}", expanded.len());
    crate::services::app_logger::log_to_db("info", &format!("[runtime] Combined PATH length: {}", expanded.len()));
    expanded
}

/// Expand %VAR% references in a string using the current process environment.
#[cfg(target_os = "windows")]
fn expand_env_vars(input: &str) -> String {
    let mut result = input.to_string();
    for (key, value) in std::env::vars() {
        let pattern = format!("%{}%", key);
        if result.contains(&pattern) {
            result = result.replace(&pattern, &value);
        }
    }
    result
}

