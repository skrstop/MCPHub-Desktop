// objc 0.2 宏在新版 Rust 下会产生 unexpected_cfgs 警告，全局抑制
#![allow(unexpected_cfgs)]

pub mod auth;
pub mod commands;
pub mod db;
pub mod mcp;
pub mod models;
pub mod mv;
pub mod nlu;
pub mod rag;
pub mod services;
pub mod smart_routing;
pub mod tray;

use std::path::PathBuf;
use std::sync::OnceLock;
use tauri::{Manager, WindowEvent};

// ── crash logging ────────────────────────────────────────────────────────────
// A panic hook + fatal-error writer so a startup crash - notably the Windows
// "launched-by-installer first-run flash-exit" - leaves a trace in
// `<app_data_dir>/crash.log` instead of dying silently with no window. The hook
// is installed early in `run()` (stderr-only until the app data dir is known)
// and `CRASH_DIR` is populated at the top of `setup()` once the real dir is
// resolved, so panics/errors in the DB-init path (the most common silent-crash
// source: `app_data_dir()` failing when launched elevated by the installer) are
// captured to the file. Combined with NSIS `installMode: "currentUser"` (no
// elevated auto-launch), this both fixes the common cause and makes any
// residual crash diagnosable.

static CRASH_DIR: OnceLock<PathBuf> = OnceLock::new();

/// Write a crash/fatal line to stderr and, if the app data dir is known, append
/// it to `<app_data_dir>/crash.log`. Best-effort: any IO failure is swallowed
/// (stderr already has the line) so this never masks the original error.
fn write_crash_log(prefix: &str, msg: &str) {
    let stamp = chrono::Local::now().format("%Y-%m-%d %H:%M:%S");
    let line = format!("[{}] [{}] {}\n", stamp, prefix, msg);
    eprint!("{}", line);
    if let Some(dir) = CRASH_DIR.get() {
        let _ = std::fs::create_dir_all(dir);
        let path = dir.join("crash.log");
        if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&path) {
            let _ = std::io::Write::write_all(&mut f, line.as_bytes());
        }
    }
}

/// Install the global panic hook. `force_capture` yields a backtrace even
/// without `RUST_BACKTRACE=1`. Must run before any code that can panic.
fn install_crash_hook() {
    std::panic::set_hook(Box::new(|info| {
        let bt = std::backtrace::Backtrace::force_capture();
        write_crash_log("panic", &format!("{}\n{}", info, bt));
    }));
}

// ── Windows de-elevation ─────────────────────────────────────────────────────
// A desktop app shouldn't run elevated. When the NSIS installer's "launch on
// finish" auto-starts the app after a per-machine (elevated) install, the
// process runs with a high-integrity token - and that elevated first-launch is
// exactly what crashes on Windows (the non-elevated manual relaunch works).
// `relaunch_if_elevated` detects the elevated token and re-launches this exe
// non-elevated via explorer.exe (the existing non-elevated shell opens the
// target at medium integrity), then exits. The relaunched child is
// non-elevated, so the check returns false there - no loop. This lets us keep
// `installMode: "both"` (per-machine option) WITHOUT the first-launch crash.
// cfg(windows)-gated; on mac/linux this module is absent (cargo check there
// never compiles it - verify via the Windows CI build).
#[cfg(windows)]
mod win_deelevate {
    use std::process::Command;
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::Security::{
        GetTokenInformation, TokenElevation, TOKEN_ELEVATION, TOKEN_QUERY,
    };
    use windows::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

    /// True iff the current process runs with an elevated (high-integrity) token.
    fn is_elevated() -> bool {
        unsafe {
            let mut token = windows::Win32::Foundation::HANDLE::default();
            if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token).is_err() {
                return false;
            }
            let mut elev = TOKEN_ELEVATION::default();
            let mut ret_len = 0u32;
            let ok = GetTokenInformation(
                token,
                TokenElevation,
                Some(&mut elev as *mut _ as *mut std::ffi::c_void),
                std::mem::size_of::<TOKEN_ELEVATION>() as u32,
                &mut ret_len,
            );
            let _ = CloseHandle(token);
            ok.is_ok() && elev.TokenIsElevated != 0
        }
    }

    /// If running elevated, relaunch this exe non-elevated via explorer.exe and
    /// exit. No-op when not elevated. If the explorer relaunch somehow fails we
    /// fall through and run elevated (better than not starting at all); the
    /// crash hook + crash.log still catch any subsequent panic.
    pub fn relaunch_if_elevated() {
        if !is_elevated() {
            return;
        }
        let exe = match std::env::current_exe() {
            Ok(p) => p,
            Err(_) => return,
        };
        if Command::new("explorer.exe")
            .arg(exe.as_os_str())
            .spawn()
            .is_ok()
        {
            std::process::exit(0);
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Windows symlink-helper mode: when relaunched with --symlink-helper, create
    // the symlinks from the manifest and exit — never start Tauri UI. Used by
    // skill_service::create_symlinks_elevated for on-demand elevation (one UAC
    // per batch). See doc/agent_20260724.md §3.8.5.
    #[cfg(windows)]
    {
        let args: Vec<String> = std::env::args().collect();
        if args.iter().any(|a| a == "--symlink-helper") {
            services::skill_service::run_helper_mode();
        }
        // De-elevate: if launched elevated (NSIS installer's "launch on finish"
        // after a per-machine install runs the app with a high-integrity token),
        // relaunch ourselves non-elevated via explorer.exe (the existing
        // non-elevated shell opens the target at medium integrity) and exit.
        // This is what fixes the Windows "first launch from installer crashes,
        // manual relaunch works" symptom - the elevated auto-launch is exactly
        // the crashing path; the non-elevated relaunch is the working one.
        // Must run BEFORE the heavy init (db/runtimes/webview). The relaunched
        // process is non-elevated, so the check returns false there - no loop.
        // Skipped for --symlink-helper (that mode is intentionally elevated).
        win_deelevate::relaunch_if_elevated();
    }

    // On macOS dev mode, set the process display name so the Dock shows "MCPHub Desktop"
    #[cfg(target_os = "macos")]
    unsafe {
        use objc::{class, msg_send, sel, sel_impl};
        use objc::runtime::Object;
        let info: *mut Object = msg_send![class!(NSProcessInfo), processInfo];
        let ns_str: *mut Object = msg_send![class!(NSString),
            stringWithUTF8String: b"MCPHub Desktop\0".as_ptr() as *const std::ffi::c_char];
        let _: () = msg_send![info, setProcessName: ns_str];
    }

    // Initialize env_logger for stderr output with local time format.
    // Database logging is handled separately by app_logger.
    env_logger::Builder::from_env(env_logger::Env::default().default_filter_or("info"))
        .format(|buf, record| {
            use chrono::Local;
            use std::io::Write;
            let now = Local::now();
            writeln!(
                buf,
                "{} [{:<5}] {}",
                now.format("%Y-%m-%d %H:%M:%S"),
                record.level(),
                record.args()
            )
        })
        .init();
    // Install the crash hook BEFORE the builder so panics during plugin init /
    // setup (e.g. DB creation on Windows first launch) are captured to
    // crash.log. stderr-only until `setup()` resolves the app data dir.
    install_crash_hook();
    tauri::Builder::default()
        // NOTE: tauri-plugin-shell is intentionally NOT registered. Its injected
        // init script auto-invokes `plugin:shell|open` for every target=_blank
        // link, and that command spawns via pre_exec (double fork) which forces
        // std's fork() path - the atfork child handler then walks mimalloc's
        // malloc zone (the `override` feature) and segfaults on macOS 26
        // (_malloc_fork_child -> pc=0). External links go through the
        // `open_external_url` command (posix_spawn, no fork) + a frontend
        // click interceptor instead.
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        // Autostart: default off — the plugin only registers/unregisters the
        // OS login item on enable()/disable(); no entry is created until the
        // user toggles it on from the tray menu.
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        .plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
            log::info!("Single instance triggered with args: {:?}, cwd: {:?}", argv, cwd);

            // 当第二个实例尝试启动时，聚焦到已有窗口
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        .setup(|app| {
            // T5.2：admin_get_system_status 的 uptimeSeconds 起点。
            let _ = crate::services::admin_mcp::dispatch::app_start();
            // Resolve the app data dir FIRST so the crash hook can write to
            // <app_data_dir>/crash.log during the heavy first-run init below
            // (DB creation, runtime init, MCP start). This is the path that
            // matters for the Windows "first launch from installer" crash.
            if let Ok(dir) = app.path().app_data_dir() {
                let _ = CRASH_DIR.set(dir);
            }

            // Register session state
            app.manage(commands::auth::SessionState(tokio::sync::Mutex::new(None)));

            // NLU 调度器（GraphRAG M2）：启动恢复 running→queued + 并发消费循环。
            crate::nlu::scheduler::start(app.handle().clone());

            // Initialize bundled Node.js / Python runtimes.
            // In production, they live in the app's resource directory.
            // In development (cargo tauri dev), fall back to src-tauri/runtimes/.
            {
                let resource_runtimes = app
                    .path()
                    .resource_dir()
                    .ok()
                    .map(|d| d.join("runtimes"))
                    .filter(|p| p.exists());

                let dev_runtimes = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("runtimes");

                let runtimes = resource_runtimes.unwrap_or(dev_runtimes);
                services::runtime_env::init(runtimes);
            }

            // Stash the AppHandle so transports/pool can emit server progress
            // events (download progress, update-available) without threading it
            // through every call site. Must be set before any server connects.
            mcp::progress::set_app_handle(app.handle().clone());

            // Initialize the database: spawn async task, block current thread via channel
            let (tx, rx) = std::sync::mpsc::channel::<Result<(), String>>();
            let app_handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                let result = db::initialize(&app_handle).await
                    .map_err(|e| format!("{:#}", e));
                tx.send(result).ok();
            });
            // `recv().unwrap()` used to panic (silent flash-exit) if the spawned
            // task panicked (e.g. `app_data_dir()` failing under the elevated
            // installer launch) - the sender would drop and recv() return None.
            // Handle both the Err case and the task-panic case explicitly so the
            // reason lands in crash.log instead of vanishing.
            // A timeout guard turns a hung init (file lock held by AV scan /
            // network disk) into a diagnosable crash-log exit instead of a
            // window that never appears with no trace at all.
            const DB_INIT_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(120);
            let recv_res = rx.recv_timeout(DB_INIT_TIMEOUT);
            match recv_res {
                Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                    write_crash_log(
                        "fatal",
                        "Database initialization timed out after 120s (file lock held by another process / slow disk?).",
                    );
                    std::process::exit(1);
                }
                Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
                    // The db::initialize task panicked; the panic hook already
                    // wrote the backtrace to crash.log.
                    write_crash_log("fatal", "Database initialization task panicked (see panic entry above).");
                    std::process::exit(1);
                }
                Ok(Ok(())) => {}
                Ok(Err(e)) => {
                    write_crash_log("fatal", &format!("Database initialization failed: {e}"));
                    std::process::exit(1);
                }
            }
            // Initialize database log writer (+ file mirror under <app_data_dir>/logs/)
            services::app_logger::init(app.path().app_data_dir().ok());
            services::app_logger::log_to_db("info", "Application started, database initialized");
            // #1777：一等用户组幂等回填（每次启动执行；失败仅告警不阻断启动）
            {
                let app_handle_backfill = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    if let Err(e) = services::user_group_service::ensure_user_groups_backfilled().await {
                        services::app_logger::log_to_db("warn", &format!("[user_groups] backfill failed: {e}"));
                    }
                    let _ = app_handle_backfill;
                });
            }

            // Decision-support enable flag + builtin tool description
            // language: sync from persisted config once the DB is up (the
            // builtin tool listing reads both in-memory values).
            {
                let app_handle_decision = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    services::decision_service::sync_enabled_flag().await;
                    // Load the selected decision model's custom MCP tool
                    // description (deploy.json `toolDescriptions`), if any.
                    services::decision_service::refresh_tool_description(&app_handle_decision).await;
                    // Consume the change report: if the resolved language
                    // differs from the cache default (e.g. user saved "zh"
                    // while the app was closed), the builtin rows indexed at
                    // the previous language must be rebuilt too.
                    if services::tool_i18n::refresh_from_config_and_report_change().await {
                        crate::rag::service::sync_builtin_index().await;
                    }
                    let _ = &app_handle_decision;
                });
            }

            // Reconcile FTS5 full-text tables (§4.2: rebuild 5 entity tables;
            // drift self-healing). Fire-and-forget — a slow first build must not
            // block startup, and failures fall back to LIKE search (§4.4).
            {
                let app_handle_fts = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    let _ = &app_handle_fts; // handle reserved for future progress events
                    services::fts_service::rebuild_all().await;
                    // app_log 存量回填（升级后首次启动 fts_app_log 为空时一次性回填）
                    services::fts_service::backfill_app_log_if_empty().await;
                });
            }

            // Log the enhanced PATH at startup (after DB is ready so it's persisted)
            {
                let path = commands::runtime::get_enhanced_path_for_logging();
                log::info!("[startup] Enhanced PATH: {}", path);
                services::app_logger::log_to_db("info", &format!("[startup] Enhanced PATH: {}", path));
            }

            // Start MCP servers and HTTP server in background after DB is ready
            let app_handle2 = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                // Periodic log cleanup: run every 6 hours, first run after 5
                // minutes. Spawned FIRST in this startup chain — before the
                // possibly-slow MCP startup awaits — so a hang/starvation
                // there can never delay or preclude the cleanup schedule
                // (the previous placement starved the schedule whenever the
                // chain above stalled). Each run executes in a child task so
                // a panicking cleanup is contained and the loop survives.
                tokio::spawn(async {
                    // Wait 5 minutes before first cleanup to avoid startup contention
                    tokio::time::sleep(std::time::Duration::from_secs(5 * 60)).await;
                    loop {
                        let run = tokio::spawn(async {
                            // run_cleanup_with_summary already logs to both stderr and database
                            let summary = services::log_service::run_cleanup_with_summary().await;
                            // OAuth provider: drop expired codes/tokens opportunistically.
                            services::oauth_provider::cleanup_expired().await;
                            // Decision-support request history: retention days
                            // configurable via dataCleanup.decisionHistoryRetentionDays
                            // (Data Cleanup settings; default 15). A failure must be
                            // visible — a silently dropped prune means rows pile
                            // up forever with no signal.
                            let decision_days = crate::services::config_service::get()
                                .await
                                .ok()
                                .and_then(|c| {
                                    c.get("dataCleanup")
                                        .and_then(|d| d.get("decisionHistoryRetentionDays"))
                                        .and_then(|v| v.as_i64())
                                })
                                .map(|d| d.clamp(1, 3650))
                                .unwrap_or(15);
                            if let Err(e) = services::decision_service::cleanup_history(decision_days).await {
                                services::app_logger::log_to_db(
                                    "warn",
                                    &format!("decision history cleanup failed: {e}"),
                                );
                            }
                            services::log_service::record_cleanup_run("periodic", &summary).await;
                        });
                        if let Err(e) = run.await {
                            // Contained: record honestly and keep looping.
                            let msg = format!("periodic cleanup task panicked: {e}");
                            log::warn!("[log_cleanup] {}", msg);
                            services::app_logger::log_to_db("warn", &format!("[log_cleanup] {}", msg));
                        }
                        // Cleanup interval is also configurable
                        // (dataCleanup.cleanupIntervalHours, Data Cleanup
                        // settings; default 6h). Re-read each cycle so a
                        // changed value applies on the next sleep without
                        // restarting the app; clamped to [1h, 7d].
                        let interval_hours = crate::services::config_service::get()
                            .await
                            .ok()
                            .and_then(|c| {
                                c.get("dataCleanup")
                                    .and_then(|d| d.get("cleanupIntervalHours"))
                                    .and_then(|v| v.as_i64())
                            })
                            .map(|h| h.clamp(1, 168))
                            .unwrap_or(6);
                        tokio::time::sleep(std::time::Duration::from_secs(
                            (interval_hours as u64) * 60 * 60,
                        ))
                        .await;
                    }
                });

                // Ensure default admin user exists
                if let Err(e) = services::user_service::ensure_default_admin().await {
                    log::error!("Failed to create default admin user: {}", e);
                }

                // #1399: startup diagnostics — warn for tool-policy rules that
                // reference missing server/key/group ids (origin parity).
                services::tool_policy::warn_missing_tool_policy_references().await;

                // Load persisted active runtime versions from DB and apply them
                if let Ok(cfg) = services::config_service::get().await {
                    if let Some(node_ver) = cfg
                        .get("install")
                        .and_then(|i| i.get("nodeVersion"))
                        .and_then(|v| v.as_str())
                    {
                        services::runtime_env::set_active_node(node_ver.to_string());
                    }
                    if let Some(py_ver) = cfg
                        .get("install")
                        .and_then(|i| i.get("pythonVersion"))
                        .and_then(|v| v.as_str())
                    {
                        services::runtime_env::set_active_python(py_ver.to_string());
                    }
                }
                // Reconcile skills: clean up any pending imports/exports left by
                // a crash so the next start doesn't treat them as installed.
                if let Err(e) = services::skill_service::reconcile_pending(&app_handle2).await {
                    log::warn!("[skills] reconcile_pending failed: {}", e);
                }
                // 启动即刷新交付缓存：OnceLock 默认 false，若库非空而不刷新，
                // get_info 在用户做第一次技能操作前永不宣告 skills 扩展。
                services::skill_mcp_tools::refresh_delivery_cache();
                if let Err(e) = services::mcp_manager::start_all(&app_handle2).await {
                    log::error!("Failed to start MCP servers: {}", e);
                }
                services::http_server::maybe_start().await;

                // Git data source: sweep crash leftovers of the persistent
                // clone swap ({hash}.old / {hash}.new dirs). Cheap one-dir
                // read; safe regardless of RAG enable state.
                rag::git::sweep_stale_dirs(&app_handle2);

                // Auto-restore the shared mv runtime if either consumer was
                // enabled before restart: `rag.enabled` (RAG full runtime:
                // model + rag_chunk table + MCP tools) or `smartRouting.enabled`
                // (mv model preload only — the Smart Routing indexing/search
                // features arrive in Phase 3, but the model must be up so the
                // 【模型和向量】status shows running immediately after boot).
                let rag_was = rag::service::config_enabled().await;
                let sr_was = mv::smart_routing_config_enabled().await;
                if rag_was || sr_was {
                    let app_for_rag = app_handle2.clone();
                    tokio::spawn(async move {
                        if rag_was {
                            if let Err(e) = rag::service::start(&app_for_rag).await {
                                log::error!("[RAG] auto-start on boot failed: {:#}", e);
                            }
                            // start() re-arms the auto doc-update timer itself on
                            // success; on failure arm it anyway so it retries via
                            // the next manual enable (its ticks no-op while RAG is
                            // off, so this is cheap).
                            rag::service::restart_auto_update_timer(&app_for_rag);
                        } else if let Err(e) = mv::ensure_started("smart", &app_for_rag).await {
                            log::error!("[mv] smart-only auto-start on boot failed: {:#}", e);
                        }
                        // Smart Routing index restore (Phase 3): cheap when the
                        // tool sets are unchanged (hash skip-check), full rebuild
                        // after a model swap (table dim check).
                        //
                        // WAIT for the mv model before reindexing: the RAG
                        // branch above loads the model as a spawned task chain
                        // — reindex_all's `mv::is_running()` gate returns
                        // false while the model is still loading, the boot
                        // reindex silently no-ops ("mv runtime not running",
                        // previously only log::warn! — invisible in the log
                        // page), and the builtin server's rows never land.
                        // Poll up to 3 minutes; skip quietly if SR got
                        // disabled meanwhile.
                        if sr_was {
                            let mut waited = 0u32;
                            while !crate::mv::is_running() && waited < 180 {
                                tokio::time::sleep(std::time::Duration::from_secs(1)).await;
                                waited += 1;
                            }
                            if crate::mv::is_running() {
                                match smart_routing::index::reindex_all().await {
                                    Ok(n) => {
                                        log::info!("[smart] boot reindex done: {n} servers indexed");
                                        let _ = crate::services::app_logger::log_to_db("info", &format!("[smart] boot reindex done: {n} servers indexed"));
                                    }
                                    Err(e) => {
                                        log::warn!("[smart] boot reindex failed: {}", e);
                                        let _ = crate::services::app_logger::log_to_db("warn", &format!("[smart] boot reindex failed: {e:#}"));
                                    }
                                }
                            }
                        }
                    });
                }
            });

            // Set up the system tray icon + native app menu (localized,
            // includes check-update and the autostart toggle). See tray.rs.
            tray::rebuild_menus(app.handle())?;

            Ok(())
        })
        .on_window_event(|window, event| {
            // Minimize to tray on close instead of quitting
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                // A RAG import in progress must NOT keep grinding in the
                // hidden webview (the frontend upload loop survives a window
                // hide): ask it to stop at the next file boundary. Only the
                // files that actually finished importing stay in the doc
                // list; the rest are left un-imported for the user to retry.
                if rag::service::import_session_active() {
                    rag::service::request_import_cancel(window.app_handle());
                }
                let _ = window.hide();
            }
        })
        .invoke_handler(tauri::generate_handler![
            // NLU (GraphRAG 信息抽取) — M1 模型基建
            commands::nlu::nlu_list_models,
            commands::nlu::nlu_download_model,
            commands::nlu::nlu_download_status,
            commands::nlu::nlu_self_test,
            commands::nlu::nlu_queue_status,
            commands::nlu::nlu_get_config,
            commands::nlu::nlu_set_config,
            commands::nlu::nlu_requeue_all,
            commands::nlu::nlu_retry_all,
            commands::nlu::nlu_fail_all,
            commands::nlu::nlu_retry_one,
            commands::nlu::nlu_doc_graph,
            commands::nlu::nlu_doc_detail,
            // Tray/app-menu language switching
            tray::set_menu_language,
            // Open an external URL in the default browser (used by About dialog links)
            tray::open_external_url,
            // App update (cancelable install)
            commands::updater::install_update_cancelable,
            commands::updater::cancel_update_install,
            // Auth commands
            commands::auth::login,
            commands::auth::register,
            commands::auth::logout,
            commands::auth::get_current_user,
            commands::auth::change_password,
            // Server commands
            commands::servers::list_servers,
            commands::servers::list_server_prompts,
            commands::servers::search_servers,
            commands::servers::get_server,
            commands::servers::reveal_server_value,
            commands::servers::add_server,
            commands::servers::update_server,
            commands::servers::delete_server,
            commands::servers::toggle_server,
            commands::servers::reload_server,
            commands::servers::recheck_route_server,
            commands::servers::reinstall_server,
            commands::servers::check_stdio_updates,
            commands::servers::check_server_update,
            commands::servers::list_update_states,
            commands::servers::dismiss_update_states,
            commands::servers::clear_cache,
            // OAuth upstream commands (v1.1.1004)
            commands::oauth::oauth_connect,
            commands::oauth::oauth_disconnect,
            commands::oauth::get_server_oauth_status,
            commands::oauth::personal_oauth_connect,
            commands::oauth::get_personal_oauth_status,
            commands::oauth::personal_oauth_disconnect,
            commands::oauth::list_oauth_clients,
            commands::oauth::revoke_oauth_client,
            commands::oauth::revoke_oauth_consent,
            commands::user_prefs::get_user_config,
            commands::user_prefs::set_user_config,
            commands::user_prefs::list_user_credentials,
            commands::user_prefs::set_user_credential,
            commands::user_prefs::delete_user_credential,
            commands::user_prefs::copy_user_credentials,
            commands::user_prefs::reveal_user_credential,
            // MCPB bundle upload & install
            commands::mcpb::upload_mcpb,
            // Group commands
            commands::groups::list_groups,
            commands::groups::update_group_skills,
            commands::groups::group_tools,
            commands::groups::search_groups,
            commands::groups::add_group,
            commands::groups::update_group,
            commands::groups::delete_group,
            commands::git_marketplace::git_marketplace_read,
            commands::git_marketplace::git_marketplace_save,
            commands::git_marketplace::git_marketplace_delete,
            commands::git_marketplace::git_marketplace_publish,
            commands::git_marketplace::git_marketplace_export,
            commands::git_marketplace::git_marketplace_export_to_file,
            // Tool commands
            commands::tools::list_tools,
            commands::tools::call_tool,
            // User commands
            commands::users::list_users,
            commands::users::add_user,
            commands::users::update_user,
            commands::users::delete_user,
            commands::users::set_user_suspended,
            commands::user_groups::list_user_groups,
            commands::user_groups::get_user_group,
            commands::user_groups::create_user_group,
            commands::user_groups::update_user_group,
            commands::user_groups::delete_user_group,
            commands::user_groups::get_user_group_members,
            commands::user_groups::set_user_group_members,
            commands::server_tool_config::get_server_tool_tags,
            commands::server_tool_config::update_server_tool_tags,
            commands::branding::upload_branding_asset,
            commands::branding::delete_branding_asset,
            commands::branding::get_branding_assets,
            commands::branding::get_branding_asset_data,
            // Config commands
            commands::config::get_system_config,
            commands::config::update_system_config,
            commands::config::get_settings,
            commands::config::get_public_config,
            commands::smart_routing::smart_routing_status,
            commands::smart_routing::smart_routing_reindex,
            commands::smart_routing::smart_routing_reindex_participants,
            commands::smart_routing::smart_routing_performance,
            commands::smart_routing::smart_routing_search,
            commands::config::import_settings,
            commands::config::export_settings,
            commands::config::save_settings_json,
            commands::config::get_server_config_for_copy,
            // Log commands
            commands::logs::get_logs,
            commands::logs::clear_logs,
            commands::logs::log_event,
            commands::logs::get_activity_available,
            commands::logs::get_activity_filters,
            commands::logs::get_activity_filter_options,
            commands::logs::get_activity_stats,
            commands::logs::get_tool_activities,
            commands::logs::clear_tool_activities,
            commands::logs::cleanup_old_logs,
            commands::logs::get_last_cleanup_time,
            commands::logs::cleanup_activity_logs,
            // Bearer key commands
            commands::bearer_keys::list_bearer_keys,
            commands::bearer_keys::create_bearer_key,
            commands::bearer_keys::update_bearer_key,
            commands::bearer_keys::delete_bearer_key,
            // Builtin prompt commands
            commands::prompts::list_builtin_prompts,
            commands::prompts::search_builtin_prompts,
            commands::prompts::get_builtin_prompt,
            commands::prompts::create_builtin_prompt,
            commands::prompts::update_builtin_prompt,
            commands::prompts::delete_builtin_prompt,
            commands::prompts::call_builtin_prompt,
            // Builtin resource commands
            commands::resources::list_builtin_resources,
            commands::resources::search_builtin_resources,
            commands::resources::get_builtin_resource,
            commands::resources::create_builtin_resource,
            commands::resources::update_builtin_resource,
            commands::resources::delete_builtin_resource,
            // Market commands
            commands::market::list_market_servers,
            commands::market::get_market_server,
            commands::market::get_market_categories,
            commands::market::get_market_tags,
            // Registry proxy commands
            commands::registry::list_registry_servers,
            commands::registry::get_registry_server_versions,
            commands::registry::get_registry_server_version,
            commands::registry::get_hosted_market_catalog,
            commands::registry::get_hosted_market_categories,
            commands::registry::get_hosted_market_featured,
            commands::registry::get_hosted_market_detail,
            // Per-server tool/prompt/resource config
            commands::server_tool_config::toggle_server_item,
            commands::server_tool_config::update_server_item_description,
            commands::server_tool_config::reset_server_item_description,
            commands::server_tool_config::set_server_tool_pinned,
            commands::server_tool_config::update_server_tool_hidden_params,
            commands::server_tool_config::set_tool_result_compression,
            commands::server_tool_config::list_server_tool_pins,
            commands::server_tool_config::list_server_item_configs,
            // HTTP server management
            commands::http_server::start_http_server,
            commands::http_server::stop_http_server,
            commands::http_server::get_http_server_status,
            commands::http_server::detect_port_occupier,
            commands::http_server::kill_port_occupier,
            // Runtime version management
            commands::runtime::list_node_versions,
            commands::runtime::list_python_versions,
            commands::runtime::install_node_version,
            commands::runtime::install_python_version,
            commands::runtime::uninstall_node_version,
            commands::runtime::uninstall_python_version,
            commands::runtime::get_active_node_version,
            commands::runtime::get_active_python_version,
            commands::runtime::set_active_node_version,
            commands::runtime::set_active_python_version,
            // Context footprint / cost calculation
            commands::cost::get_server_costs,
            commands::cost::get_group_costs,
            // Skills (技能) — 2.2 agent config; 2.3 scan/list/get/import; 2.4 export; 2.5 uninstall/delete; 2.6 open/pick
            commands::skills::list_skill_agents,
            commands::skills::save_skill_agents,
            commands::skills::create_skill_agent,
            commands::skills::delete_skill_agent,
            commands::skills::scan_skills_for_import,
            commands::skills::list_skills,
            commands::skills::search_skills,
            commands::skills::get_skill,
            commands::skills::import_skills,
            commands::skills::import_skill_archive,
            commands::skills::pick_skill_archive,
            commands::skills::scan_folder_for_skills,
            commands::skills::update_skill_sharing,
            commands::skills::get_skill_share_candidates,
            commands::skills::list_skill_files,
            commands::skills::list_skill_revisions,
            commands::skills::read_skill_revision_file,
            commands::skills::restore_skill_revision,
            commands::skills::delete_skill_revision,
            commands::skills::list_skill_file_digests,
            commands::skills::open_skill_revision_dir,
            commands::skills::discover_skills,
            commands::skills::skill_detail,
            commands::skills::install_remote_skill,
            commands::skills::cleanup_remote_skill,
            commands::skills::export_skills_to_agents,
            commands::skills::uninstall_skill,
            commands::skills::delete_skill,
            commands::skills::open_path_in_explorer,
            commands::skills::pick_directory,
            commands::skills::open_skill_library_dir,
            // RAG — toggle/status/list/get/pick+upload/delete/search/tags/settings/open-location
            commands::rag::rag_toggle,
            commands::model_master::mv_master_status,
            commands::model_master::mv_set_vector_master,
            commands::model_master::mv_set_decision_master,
            commands::system::system_resource_usage,
            commands::rag::rag_status,
            commands::rag::get_ocr_status,
            commands::rag::list_rag_docs,
            commands::rag::get_rag_doc,
            commands::rag::get_rag_doc_paged,
            commands::rag::get_rag_chunks,
            commands::rag::get_rag_chunks_paged,
            commands::rag::pick_rag_files,
            commands::rag::pick_rag_folder,
            commands::rag::pick_rag_git_repo,
            commands::rag::cancel_rag_git_pick,
            commands::rag::upload_rag_doc,
            commands::rag::begin_rag_import_session,
            commands::rag::end_rag_import_session,
            commands::rag::update_rag_doc,
            commands::rag::delete_rag_doc,
            commands::rag::rag_search_command,
            commands::rag::rag_tag_search,
            commands::rag::rag_tag_search_paged,
            commands::rag::rag_doc_search_paged,
            commands::rag::get_rag_settings,
            commands::rag::save_rag_settings,
            commands::rag::list_rag_doc_history,
            commands::rag::get_rag_doc_history,
            commands::rag::delete_rag_doc_history,
            commands::rag::diff_rag_doc_history,
            commands::rag::restore_rag_doc_history,
            commands::rag::rag_model_limits,
            commands::admin_mcp::admin_tools_docs,
            commands::rag::rag_tools,
            commands::rag::set_rag_tags,
            commands::rag::list_rag_excluded_paths,
            commands::rag::set_rag_excluded_paths,
            commands::rag::get_rag_git_clone_dir,
            commands::rag::set_rag_source_alias,
            commands::rag::open_rag_file_location,
            commands::rag::open_rag_doc_source_file,
            commands::rag::open_rag_doc_history_source,
            commands::rag::open_rag_doc_history_location,
            commands::rag::rag_reindex_all,
            commands::rag::rag_list_models,
            commands::rag::rag_current_model,
            commands::decision::decision_status,
            commands::decision::decision_tools,
            commands::decision::decision_set_enabled,
            commands::decision::decision_list_models,
            commands::decision::decision_select_model,
            commands::decision::decision_download_model,
            commands::decision::decision_download_status,
            commands::decision::decision_download_cancel,
            commands::decision::decision_decide,
            commands::decision::decision_history_list,
            commands::decision::decision_history_get,
            commands::decision::decision_history_clear,
            commands::decision::decision_history_count,
            commands::rag::rag_select_model,
            commands::rag::rag_download_model,
            commands::rag::rag_model_download_status,
            commands::rag::rag_model_download_cancel,
            commands::rag::rag_open_model_dir,
            commands::rag::check_rag_update,
            commands::rag::preview_batch_update,
            commands::rag::get_git_source_errors,
            commands::rag::batch_update_rag_docs,
            commands::rag::refresh_rag_source,
            commands::rag::preview_rag_source_update,
        ])
        .build(tauri::generate_context!())
        .expect("error while building MCPHub application")
        .run(|_app, event| {
            // R40: cleanup MCP child processes on EVERY exit path — the tray
            // quit handler only covers its own menu event; macOS Dock quit /
            // relaunch() after an update / OS logout all bypass it and would
            // orphan npx/uvx grandchildren (kill_on_drop only kills the
            // direct child). RunEvent::Exit fires exactly once when the loop
            // actually ends (ExitRequested can still be prevented).
            if matches!(event, tauri::RunEvent::Exit) {
                tauri::async_runtime::block_on(async {
                    crate::mcp::pool::disconnect_all().await;
                });
            }
        });
}

