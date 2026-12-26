/// Database schema version management.
///
/// Tracks the current schema version in a dedicated `schema_version` table
/// and applies pending migrations sequentially at startup.
///
/// Each migration is an async function that takes a `&SqlitePool` and
/// performs the DDL/DML needed to upgrade from version N to N+1.
use anyhow::{anyhow, Result};
use sqlx::{Row, SqlitePool};

/// Current target schema version — bump this when adding new migrations.
pub const TARGET_VERSION: i64 = 70;

/// Check whether any migration is pending (schema version below target).
/// Used by the pre-migration backup step in `db::initialize`.
pub async fn has_pending(pool: &SqlitePool) -> Result<bool> {
    let current = get_current_version(pool).await?;
    Ok(current < TARGET_VERSION)
}

/// Backup the database before applying pending migrations (requirement: keep a
/// pre-migration copy for manual rollback). Only backs up when migrations are
/// actually pending, so routine startups neither create nor overwrite the file.
///
/// Uses `VACUUM INTO` for a consistent snapshot (works under WAL without
/// checkpointing; takes a read transaction, never blocks writers beyond
/// busy_timeout). Note SQLite requires the target file NOT to exist — a stale
/// backup is removed first. The path is passed as a bound parameter so that
/// user names containing quotes (Windows %APPDATA%) cannot break the SQL.
pub async fn backup_before_migration(pool: &SqlitePool, db_path: &std::path::Path) -> Result<()> {
    if !has_pending(pool).await? {
        return Ok(());
    }
    let bak_path = db_path.with_extension("db.bak"); // mcphub.db -> mcphub.db.bak
    // Write to a temp path first and rename on success: deleting the old
    // backup up front and failing mid-VACUUM (disk full/permissions) would
    // destroy the ONLY rollback copy.
    let tmp_path = db_path.with_extension("db.bak.tmp");
    let _ = std::fs::remove_file(&tmp_path);
    let start = std::time::Instant::now();
    sqlx::query("VACUUM INTO ?1")
        .bind(tmp_path.to_string_lossy().as_ref())
        .execute(pool)
        .await?;
    // Atomic swap: rename replaces an existing target on both Unix and
    // Windows (MoveFileExW + MOVEFILE_REPLACE_EXISTING) — no pre-delete, so a
    // crash between delete and rename can never leave the rollback copy
    // missing (the stale .bak is replaced in place, never absent).
    std::fs::rename(&tmp_path, &bak_path)?;
    log::info!(
        "[db] pre-migration backup: {} ({}ms)",
        bak_path.display(),
        start.elapsed().as_millis()
    );
    Ok(())
}

/// Initialize the schema_version table (create if not exists, read current version).
/// Handles migration from old `sqlx::migrate!` system (which used `_sqlx_migrations` table).
async fn get_current_version(pool: &SqlitePool) -> Result<i64> {
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS schema_version (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            version INTEGER NOT NULL DEFAULT 0,
            updated_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
        )",
    )
    .execute(pool)
    .await?;

    let version: i64 = sqlx::query_scalar("SELECT version FROM schema_version WHERE id = 1")
        .fetch_optional(pool)
        .await?
        .unwrap_or(0);

    if version > 0 {
        return Ok(version);
    }

    // Check if old sqlx::migrate! system was used — detect by _sqlx_migrations table
    let has_old_migrations: bool = sqlx::query_scalar::<_, i64>(
        "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='_sqlx_migrations'",
    )
    .fetch_one(pool)
    .await
    .map(|n| n > 0)
    .unwrap_or(false);

    if has_old_migrations {
        // Count how many old migrations were applied
        let old_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM _sqlx_migrations")
            .fetch_one(pool)
            .await
            .unwrap_or(0);
        log::info!(
            "[db] migrating from sqlx::migrate! system ({} old migrations found)",
            old_count
        );
        // Map old migration count to new schema version
        // Old migrations: 0001_initial, 0002_schema_fix, 0003_config_json, 0004_default_admin, 0005_default_skip_auth
        // New system: v1=initial, v2=schema_fix, v3=config_json, v4=default_admin, v5=skip_auth
        // Legacy numbering DIVERGES after 5 (0007/0008 are partial/inert vs
        // inline v9/v10/v11 structural repairs) — a row_count > 5 must NOT
        // skip the inline repairs. Cap the mapping at 5 so v6..v29 (all
        // add_column_if_missing / guarded, idempotent) re-run on top.
        let new_version = std::cmp::min(old_count, 5);
        if new_version > 0 {
            set_version(pool, new_version).await?;
            log::info!("[db] initialized schema_version to v{} (from old system)", new_version);
            return Ok(new_version);
        }
    }

    Ok(0)
}

async fn set_version(pool: &SqlitePool, version: i64) -> Result<()> {
    sqlx::query(
        "INSERT INTO schema_version (id, version, updated_at)
         VALUES (1, ?, datetime('now', 'localtime'))
         ON CONFLICT(id) DO UPDATE SET version = excluded.version, updated_at = excluded.updated_at",
    )
    .bind(version)
    .execute(pool)
    .await?;
    Ok(())
}

/// Unconditional (non-version-gated) schema repairs for databases stamped
/// at TARGET_VERSION by an intermediate build whose DDL was later amended.
/// Runs on every startup; every statement is idempotent.
pub async fn repair_schema(pool: &SqlitePool) -> Result<()> {
    // 索引维护（幂等，每次启动执行）：
    // ① v40 复合索引 (created_at DESC, id DESC) 取代了 v39 单列
    //    idx_decision_history_created，但旧索引未随迁移删除——它是复合索引
    //    的严格前缀，查询计划永不选中，只余高频写入表的写放大。
    // ② activity_log 过滤+排序复合索引：单列索引下深分页为 O(N) 临时排序。
    //    DROP+CREATE（同名 IF NOT EXISTS 是静默 no-op，必须先 DROP）。
    {
        // activity_log 三个单列索引是下方复合索引的严格前缀（查询计划
        // 永不选中，只余高频写入表的写放大），与 decision_history 同标准清理。
        for legacy in [
            "idx_activity_log_server",
            "idx_activity_log_group_name",
            "idx_activity_log_key_name",
        ] {
            if let Err(e) = sqlx::query(sqlx::AssertSqlSafe(format!(
                "DROP INDEX IF EXISTS {legacy}"
            )))
                .execute(pool)
                .await
            {
                log::warn!("[db] repair_schema: drop {legacy} failed: {e}");
            }
        }
        if let Err(e) = sqlx::query("DROP INDEX IF EXISTS idx_decision_history_created")
            .execute(pool)
            .await
        {
            log::warn!("[db] repair_schema: drop idx_decision_history_created failed: {e}");
        }
        for stmt in [
            "CREATE INDEX IF NOT EXISTS idx_activity_log_server_created ON activity_log(server, created_at DESC)",
            "CREATE INDEX IF NOT EXISTS idx_activity_log_group_created ON activity_log(group_name, created_at DESC)",
            "CREATE INDEX IF NOT EXISTS idx_activity_log_key_created ON activity_log(key_name, created_at DESC)",
        ] {
            if let Err(e) = sqlx::query(stmt).execute(pool).await {
                log::warn!("[db] repair_schema: index maintenance failed: {e}");
            }
        }
    }

    // Bearer-key hash-era residue cleanup (reverted 2026-10-28 mirror): an
    // intermediate build migrated bearer keys to SHA-256 hash storage and
    // emptied `token` to `hashed:{id}` sentinels. Detected by the residue
    // signature itself (token_hash/token_prefix columns), NOT the version
    // stamp — TARGET_VERSION is legitimately 38 again (#1413 exclude scope),
    // so a stamp of 38 alone proves nothing and must not trigger a rewind.
    // On genuine residue: drop the unusable rows (the original plaintext is
    // unrecoverable), remove the hash columns, and rewind the stamp so
    // run_pending() re-migrates with the current v38. Idempotent: a DB
    // without the signature (including one with no bearer_keys table at all)
    // skips the whole block.
    let hash_col_count: i64 = match sqlx::query_scalar(
        "SELECT COUNT(*) FROM pragma_table_info('bearer_keys') \
         WHERE name IN ('token_hash', 'token_prefix')",
    )
    .fetch_one(pool)
    .await
    {
        Ok(n) => n,
        // Detection failure must not be silent: skipping the residue cleanup
        // leaves permanently-unauthenticatable rows behind (review round 8).
        Err(e) => {
            log::warn!("[db] repair_schema: bearer_keys residue probe failed: {e}; skipping hash-era cleanup");
            0
        }
    };
    if hash_col_count > 0 {
        let removed = sqlx::query(
            "DELETE FROM bearer_keys WHERE token = '' OR token LIKE 'hashed:%'",
        )
        .execute(pool)
        .await?
        .rows_affected();
        for col in ["token_hash", "token_prefix"] {
            let exists: bool = sqlx::query(
                "SELECT COUNT(*) FROM pragma_table_info('bearer_keys') WHERE name = ?",
            )
            .bind(col)
            .fetch_one(pool)
            .await?
            .try_get::<i64, _>(0)?
            != 0;
            if exists {
                sqlx::query(sqlx::AssertSqlSafe(format!(
                    "ALTER TABLE bearer_keys DROP COLUMN {col}"
                )))
                    .execute(pool)
                    .await?;
            }
        }
        set_version(pool, 37).await?;
        // Re-apply v38 in-session: db::initialize runs run_pending() BEFORE
        // repair_schema(), so a rewound stamp would otherwise leave this
        // session without the excluded_groups/excluded_servers columns while
        // every bearer-key query already selects them ("no such column" until
        // the next restart). migrate_v38 is idempotent
        // (add_column_if_missing), so unconditionally re-running is safe.
        migrate_v38(pool).await?;
        log::info!(
            "[db] repair_schema: rolled back bearer-key hash residue (removed {removed} unusable row(s), version rewound to 37 and v38 re-applied in-session)"
        );
    }
    // v37 amendment: an intermediate build created capability_snapshots
    // without the fingerprint column and stamped schema_version=37 — the
    // version-gated migrate_v37 never re-enters on those DBs. Also cover the
    // "table missing entirely" case (hand-edited version stamp / partial
    // backup restore): without this, add_column_if_missing would fail with
    // "no such table" and abort startup on an otherwise repairable DB.
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS capability_snapshots (
            server_name TEXT PRIMARY KEY,
            tools_json  TEXT NOT NULL,
            fingerprint TEXT NOT NULL DEFAULT '',
            updated_at  TEXT NOT NULL DEFAULT ''
        )",
    )
    .execute(pool)
    .await?;
    add_column_if_missing(
        pool,
        "capability_snapshots",
        "fingerprint",
        "TEXT NOT NULL DEFAULT ''",
    )
    .await?;
    // v48 amendment: an intermediate build ran migrate_v48 BEFORE
    // `users.user_groups` was appended to its DDL and stamped past v48 —
    // the version-gated migration never re-enters on those DBs, and every
    // user query fails with "no such column: user_groups". Idempotent re-add.
    // Table-missing tolerant (partial backup restore / hand-edited stamps):
    // add_column_if_missing aborts on "no such table" — only probe when the
    // table exists.
    let users_table_exists: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='users'",
    )
    .fetch_one(pool)
    .await
    .unwrap_or(0);
    if users_table_exists > 0 {
        add_column_if_missing(pool, "users", "user_groups", "TEXT NOT NULL DEFAULT '[]'")
            .await?;
    }
    // v60 amendment: 两新表纳入自愈清单（部分备份恢复/手工版本戳场景表可能
    // 缺失）。与 migrate_v60 共用 USER_GROUP_DDL，幂等。
    for stmt in USER_GROUP_DDL {
        // sqlx 0.9：同 migrate_v60，`*stmt` 解引用（否则 E0277 SqlSafeStr 未实现）
        if let Err(e) = sqlx::query(*stmt).execute(pool).await {
            log::warn!("[db] repair_schema: user group DDL failed: {e}");
        }
    }
    // v61: server_tool_config.tags（版本戳已超 v61 的旧库自愈；探针防无表报错）
    let has_stc = sqlx::query_scalar::<_, i64>(
        "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='server_tool_config'",
    )
    .fetch_one(pool)
    .await?
        > 0;
    if has_stc {
        add_column_if_missing(pool, "server_tool_config", "tags", "TEXT").await?;
    }
    Ok(())
}

/// Run all pending migrations to bring the database to `TARGET_VERSION`.
pub async fn run_pending(pool: &SqlitePool) -> Result<()> {
    let current = get_current_version(pool).await?;
    log::info!("[db] schema version: current={}, target={}", current, TARGET_VERSION);

    if current >= TARGET_VERSION {
        log::info!("[db] schema is up to date");
        return Ok(());
    }

    // Apply each migration in order
    for version in (current + 1)..=TARGET_VERSION {
        log::info!("[db] applying migration v{} → v{}...", version - 1, version);
        apply_migration(pool, version).await?;
        set_version(pool, version).await?;
        log::info!("[db] migration v{} applied successfully", version);
    }

    log::info!("[db] all migrations applied, schema is now at v{}", TARGET_VERSION);
    Ok(())
}

/// Apply a single migration by version number.
async fn apply_migration(pool: &SqlitePool, version: i64) -> Result<()> {
    match version {
        1 => migrate_v1(pool).await,
        2 => migrate_v2(pool).await,
        3 => migrate_v3(pool).await,
        4 => migrate_v4(pool).await,
        5 => migrate_v5(pool).await,
        6 => migrate_v6(pool).await,
        7 => migrate_v7(pool).await,
        8 => migrate_v8(pool).await,
        9 => migrate_v9(pool).await,
        10 => migrate_v10(pool).await,
        11 => migrate_v11(pool).await,
        12 => migrate_v12(pool).await,
        13 => migrate_v13(pool).await,
        14 => migrate_v14(pool).await,
        15 => migrate_v15(pool).await,
        16 => migrate_v16(pool).await,
        17 => migrate_v17(pool).await,
        18 => migrate_v18(pool).await,
        19 => migrate_v19(pool).await,
        20 => migrate_v20(pool).await,
        21 => migrate_v21(pool).await,
        22 => migrate_v22(pool).await,
        23 => migrate_v23(pool).await,
        24 => migrate_v24(pool).await,
        25 => migrate_v25(pool).await,
        26 => migrate_v26(pool).await,
        27 => migrate_v27(pool).await,
        28 => migrate_v28(pool).await,
        29 => migrate_v29(pool).await,
        30 => migrate_v30(pool).await,
        31 => migrate_v31(pool).await,
        32 => migrate_v32(pool).await,
        33 => migrate_v33(pool).await,
        34 => migrate_v34(pool).await,
        35 => migrate_v35(pool).await,
        36 => migrate_v36(pool).await,
        37 => migrate_v37(pool).await,
        38 => migrate_v38(pool).await,
        39 => migrate_v39(pool).await,
        40 => migrate_v40(pool).await,
        41 => migrate_v41(pool).await,
        42 => migrate_v42(pool).await,
        43 => migrate_v43(pool).await,
        44 => migrate_v44(pool).await,
        45 => migrate_v45(pool).await,
        46 => migrate_v46(pool).await,
        47 => migrate_v47(pool).await,
        48 => migrate_v48(pool).await,
        49 => migrate_v49(pool).await,
        50 => migrate_v50(pool).await,
        51 => migrate_v51(pool).await,
        52 => migrate_v52(pool).await,
        53 => migrate_v53(pool).await,
        54 => migrate_v54(pool).await,
        55 => migrate_v55(pool).await,
        56 => migrate_v56(pool).await,
        57 => migrate_v57(pool).await,
        58 => migrate_v58(pool).await,
        59 => migrate_v59(pool).await,
        60 => migrate_v60(pool).await,
        61 => migrate_v61(pool).await,
        62 => migrate_v62(pool).await,
        63 => migrate_v63(pool).await,
        64 => migrate_v64(pool).await,
        65 => migrate_v65(pool).await,
        66 => migrate_v66(pool).await,
        67 => migrate_v67(pool).await,
        68 => migrate_v68(pool).await,
        69 => migrate_v69(pool).await,
        70 => migrate_v70(pool).await,
        _ => Err(anyhow!("Unknown migration version: {}", version)),
    }
}

// ---------------------------------------------------------------------------
// Migration definitions
// ---------------------------------------------------------------------------

/// v25 -> v26: sse/streamable-http keep-alive + passthrough headers columns
/// (frontend round-trip persistence; the rmcp transport manages its own
/// connection health today, so these are stored-but-not-yet-consumed).
async fn migrate_v26(pool: &SqlitePool) -> Result<()> {
    add_column_if_missing(pool, "servers", "enable_keep_alive", "INTEGER").await?;
    add_column_if_missing(pool, "servers", "keep_alive_interval", "INTEGER").await?;
    add_column_if_missing(pool, "servers", "passthrough_headers", "TEXT").await?;
    log::info!("[db] migration v26: added keep-alive / passthrough headers columns to servers");
    Ok(())
}

/// v26 → v27: UNIQUE indexes on builtin prompt/resource names + resource URIs.
/// The re-name rejection in prompt/resource services is a transactional
/// COUNT-then-INSERT over tables with no UNIQUE constraint — two concurrent
/// creates could both pass the COUNT and insert duplicates, exactly the
/// "stolen FTS row / ambiguous get" the check exists to prevent (review
/// round 8, 2026-10-04). Dedup first (keep the lowest rowid), then index.
async fn migrate_v27(pool: &SqlitePool) -> Result<()> {
    sqlx::query(
        "DELETE FROM builtin_prompts WHERE rowid NOT IN (
             SELECT MIN(rowid) FROM builtin_prompts GROUP BY name)",
    )
    .execute(pool)
    .await?;
    sqlx::query(
        "DELETE FROM builtin_resources WHERE rowid NOT IN (
             SELECT MIN(rowid) FROM builtin_resources GROUP BY name)",
    )
    .execute(pool)
    .await?;
    sqlx::query("CREATE UNIQUE INDEX IF NOT EXISTS idx_builtin_prompts_name ON builtin_prompts(name)")
        .execute(pool)
        .await?;
    sqlx::query("CREATE UNIQUE INDEX IF NOT EXISTS idx_builtin_resources_name ON builtin_resources(name)")
        .execute(pool)
        .await?;
    // NOTE: deliberately NOT re-adding a uri index — v23 dropped it as an
    // explicit product decision ("resource 定位用 name 即可，uri 不再单独
    // 索引"); duplicate URIs are not an enforced invariant.
    log::info!("[db] migration v27: unique indexes on builtin prompts/resources names");
    Ok(())
}

/// v27 → v28: per-item pin flag on server_tool_config. Server-level pinned
/// tools feed the $smart endpoints (root $smart lists them across all servers;
/// $smart/{group} unions them with per-member group pins).
async fn migrate_v28(pool: &SqlitePool) -> Result<()> {
    // Idempotent: the version-rewind test re-runs v23..v28 on a schema that
    // already has the column.
    let has_pinned: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM pragma_table_info('server_tool_config') WHERE name='pinned'",
    )
    .fetch_one(pool)
    .await?;
    if has_pinned == 0 {
        sqlx::query("ALTER TABLE server_tool_config ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0")
            .execute(pool)
            .await?;
    }
    log::info!("[db] migration v28: server_tool_config.pinned column");
    Ok(())
}

/// v28 → v29: Repair the `bearer_keys` schema on fresh installs.
///
/// `migrate_v1` historically created a legacy shape (`key_hash`/`user_id`/
/// `expires_at`) that predates the token-based model; the correct columns
/// (`token`/`enabled`/`access_type`/`allowed_groups`/`allowed_servers`) only
/// existed in the retired sqlx::migrate! path. Dev DBs got fixed by that old
/// runtime migration; a truly fresh install upgrading straight to v29 never
/// did — every bearer CRUD (and the cascade rename/delete selects) failed
/// with "no such column: token". Rebuild the table when the `token` column
/// is missing.
async fn migrate_v29(pool: &SqlitePool) -> Result<()> {
    let has_token: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM pragma_table_info('bearer_keys') WHERE name='token'",
    )
    .fetch_one(pool)
    .await?;
    if has_token == 0 {
        // Legacy table (or empty). Its rows are unusable under the token
        // model (key_hash is never consumed), so drop and recreate.
        sqlx::query("DROP TABLE IF EXISTS bearer_keys")
            .execute(pool)
            .await?;
        sqlx::query(
            "CREATE TABLE bearer_keys (
                id              TEXT PRIMARY KEY,
                name            TEXT NOT NULL,
                token           TEXT NOT NULL,
                enabled         INTEGER NOT NULL DEFAULT 1,
                access_type     TEXT NOT NULL DEFAULT '',
                allowed_groups  TEXT NOT NULL DEFAULT '[]',
                allowed_servers TEXT NOT NULL DEFAULT '[]',
                created_at      TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
            )",
        )
        .execute(pool)
        .await?;
        // Recreate the query indexes earlier migrations built against the
        // legacy table — the DROP above removed them (v23's created_at index
        // and, under its column guard, nothing for user_id since the token
        // shape has no such column).
        sqlx::query("CREATE INDEX IF NOT EXISTS idx_bearer_keys_created_at ON bearer_keys(created_at DESC)")
            .execute(pool)
            .await?;
        log::warn!("[db] migration v29: rebuilt bearer_keys with token schema (fresh-install repair)");
    }
    Ok(())
}

/// v29 → v30: OAuth upstream support.
/// 1) `servers.oauth` column — stores the `ServerOauthConfig` JSON (client
///    credentials, endpoints, scopes, static tokens) so the previously
///    UI-only oauth block finally persists on the Rust side.
/// 2) `oauth_upstream_tokens` — one row per server holding the rmcp
///    `AuthorizationManager` state (credentials + pending authorization
///    round) as JSON blobs, so token refreshes never rewrite the server row.
async fn migrate_v30(pool: &SqlitePool) -> Result<()> {
    let has_oauth: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM pragma_table_info('servers') WHERE name='oauth'",
    )
    .fetch_one(pool)
    .await?;
    if has_oauth == 0 {
        sqlx::query("ALTER TABLE servers ADD COLUMN oauth TEXT")
            .execute(pool)
            .await?;
    }
    // Repair guard: dev DBs that predate this migration can hold the table in
    // an older shape (issuer/client_id/access_token columns); `IF NOT EXISTS`
    // would silently keep it and every rmcp credentials/pending write would
    // fail with "no column named credentials_json". The table is transient
    // OAuth flow state (worst case: the user reconnects), so rebuilding is safe.
    let has_credentials_json: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='oauth_upstream_tokens'",
    )
    .fetch_one(pool)
    .await?;
    if has_credentials_json > 0 {
        let shape_ok: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM pragma_table_info('oauth_upstream_tokens') WHERE name='credentials_json'",
        )
        .fetch_one(pool)
        .await?;
        if shape_ok == 0 {
            sqlx::query("DROP TABLE oauth_upstream_tokens").execute(pool).await?;
        }
    }
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS oauth_upstream_tokens (
            server_name        TEXT PRIMARY KEY,
            credentials_json   TEXT NOT NULL DEFAULT '',
            pending_json       TEXT NOT NULL DEFAULT '',
            status             TEXT NOT NULL DEFAULT 'disabled',
            error_message      TEXT NOT NULL DEFAULT '',
            updated_at         INTEGER NOT NULL DEFAULT 0
        )",
    )
    .execute(pool)
    .await?;
    Ok(())
}

/// v31 → v32: repair legacy-shaped `oauth_upstream_tokens` tables. Dev DBs
/// that predate v30 can hold the table with issuer/client_id columns; the
/// rmcp state store writes credentials_json/pending_json and every such write
/// fails with "no column named credentials_json". Transient flow state —
/// rebuilding is safe (worst case the user reconnects the server).
async fn migrate_v32(pool: &SqlitePool) -> Result<()> {
    let exists: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='oauth_upstream_tokens'",
    )
    .fetch_one(pool)
    .await?;
    // No early return: a crash between v32's DROP and CREATE (statements are
    // individually autocommitted, version only advances after apply_migration
    // returns) leaves the table absent on retry — IF NOT EXISTS here is the
    // self-healing path (v30 already ran, nothing else recreates it).
    let shape_ok: i64 = if exists == 0 {
        0
    } else {
        sqlx::query_scalar(
            "SELECT COUNT(*) FROM pragma_table_info('oauth_upstream_tokens') WHERE name='credentials_json'",
        )
        .fetch_one(pool)
        .await?
    };
    if shape_ok == 0 {
        if exists > 0 {
            sqlx::query("DROP TABLE oauth_upstream_tokens").execute(pool).await?;
        }
        sqlx::query(
            "CREATE TABLE IF NOT EXISTS oauth_upstream_tokens (
                server_name        TEXT PRIMARY KEY,
                credentials_json   TEXT NOT NULL DEFAULT '',
                pending_json       TEXT NOT NULL DEFAULT '',
                status             TEXT NOT NULL DEFAULT 'disabled',
                error_message      TEXT NOT NULL DEFAULT '',
                updated_at         INTEGER NOT NULL DEFAULT 0
            )",
        )
        .execute(pool)
        .await?;
    }
    Ok(())
}

/// v32 → v33: mark dynamically registered clients so the clientTtl reaper
/// only reaps dynamic registrations — pre-registered clients (seeded or
/// created out-of-band) must never be silently deregistered.
async fn migrate_v33(pool: &SqlitePool) -> Result<()> {
    add_column_if_missing(pool, "oauth_clients", "dynamic", "INTEGER NOT NULL DEFAULT 0").await
}

/// v33 → v34: group-level instructions (#1340 parity) — optional text sent to
/// MCP clients on initialize when they connect through the group's route.
async fn migrate_v34(pool: &SqlitePool) -> Result<()> {
    add_column_if_missing(pool, "groups", "instructions", "TEXT").await
}

/// v34 → v35 (#1343 parity): per-tool hidden input-schema parameters.
/// JSON array string on `server_tool_config.hidden_params`; NULL = unset.
async fn migrate_v35(pool: &SqlitePool) -> Result<()> {
    add_column_if_missing(pool, "server_tool_config", "hidden_params", "TEXT").await
}

/// v37 → v38 (#1413 parity): bearer-key "all-except" exclusion scope.
/// `excluded_groups` / `excluded_servers` hold JSON string arrays (same shape
/// as `allowed_groups` / `allowed_servers`); `[]` = nothing excluded. Only
/// meaningful when `access_type = 'exclude'`.
async fn migrate_v38(pool: &SqlitePool) -> Result<()> {
    add_column_if_missing(
        pool,
        "bearer_keys",
        "excluded_groups",
        "TEXT NOT NULL DEFAULT '[]'",
    )
    .await?;
    add_column_if_missing(
        pool,
        "bearer_keys",
        "excluded_servers",
        "TEXT NOT NULL DEFAULT '[]'",
    )
    .await?;
    Ok(())
}

/// v38 → v39: decision-support request history (决策支持 page). One row per
/// structured decision request; JSON columns keep the exact request/response
/// payloads so the detail dialog can render them verbatim.
async fn migrate_v39(pool: &SqlitePool) -> Result<()> {
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS decision_history (id TEXT PRIMARY KEY, created_at TEXT NOT NULL, decision_type TEXT NOT NULL, state TEXT, question TEXT NOT NULL, options_json TEXT NOT NULL, scores_json TEXT NOT NULL, probabilities_json TEXT NOT NULL, selected_index INTEGER NOT NULL, selected_option TEXT NOT NULL, duration_ms INTEGER, source TEXT)",
    )
    .execute(pool)
    .await?;
    sqlx::query(
        "CREATE INDEX IF NOT EXISTS idx_decision_history_created ON decision_history(created_at DESC)",
    )
    .execute(pool)
    .await?;
    log::info!("[db] migration v39: created decision_history table");
    Ok(())
}

/// v39 → v40: composite index for the decision-history ordering key.
/// The v39 single-column index can't satisfy `ORDER BY created_at DESC,
/// id DESC` (the id tiebreak forces a temp B-tree sort over the whole table
/// on every page fetch and row-cap prune). The composite index turns both
/// queries into index-range walks.
async fn migrate_v40(pool: &SqlitePool) -> Result<()> {
    sqlx::query(
        "CREATE INDEX IF NOT EXISTS idx_decision_history_created_id ON decision_history(created_at DESC, id DESC)",
    )
    .execute(pool)
    .await?;
    log::info!("[db] migration v40: created decision_history composite ordering index");
    Ok(())
}

/// v40 → v41: record which decision model produced each history row. The
/// selection key ("<family>/<size>", e.g. "statim/multilingual") is stored
/// verbatim so a replay/detail view can show exactly what ran; rows written
/// before this migration have NULL (unknown).
async fn migrate_v41(pool: &SqlitePool) -> Result<()> {
    // Idempotent: a rewound schema_version (test harness / partial-apply
    // recovery) re-runs this step against a table that already has the
    // column — ALTER TABLE ADD COLUMN has no IF NOT EXISTS in SQLite.
    let has_model: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM pragma_table_info('decision_history') WHERE name = 'model'",
    )
    .fetch_one(pool)
    .await?;
    if has_model == 0 {
        sqlx::query("ALTER TABLE decision_history ADD COLUMN model TEXT")
            .execute(pool)
            .await?;
        log::info!("[db] migration v41: added decision_history.model column");
    } else {
        log::info!("[db] migration v41: decision_history.model already present, skipped");
    }
    Ok(())
}

/// v41 → v42 (origin #1507 parity): server tags. JSON string array on the
/// servers row; NULL/absent = untagged. Mirrors origin's `servers.tags` text
/// column (docs/migrations/0009-server-tags.sql).
async fn migrate_v42(pool: &SqlitePool) -> Result<()> {
    let has_tags: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM pragma_table_info('servers') WHERE name = 'tags'",
    )
    .fetch_one(pool)
    .await?;
    if has_tags == 0 {
        sqlx::query("ALTER TABLE servers ADD COLUMN tags TEXT").execute(pool).await?;
        log::info!("[db] migration v42: added servers.tags column");
    } else {
        log::info!("[db] migration v42: servers.tags already present, skipped");
    }
    Ok(())
}

/// v42 → v43: last data-cleanup run timestamps, shown next to the
///「数据清理」section title in settings. One row per trigger kind:
/// 'periodic' (lib.rs 6h loop) / 'manual' (cleanup_old_logs command).
async fn migrate_v43(pool: &SqlitePool) -> Result<()> {
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS cleanup_runs (
            kind         TEXT PRIMARY KEY,
            finished_at  TEXT NOT NULL,
            summary      TEXT NOT NULL DEFAULT ''
        )",
    )
    .execute(pool)
    .await?;
    log::info!("[db] migration v43: created cleanup_runs table");
    Ok(())
}

/// v43 → v44 (origin #1495/#1520 parity): optional per-server repository and
/// documentation links. Absolute http(s) URLs, validated on write; NULL =
/// unset. Purely informational — never connection-relevant.
async fn migrate_v44(pool: &SqlitePool) -> Result<()> {
    add_column_if_missing(pool, "servers", "repositoryUrl", "TEXT").await?;
    add_column_if_missing(pool, "servers", "documentationUrl", "TEXT").await?;
    log::info!("[db] migration v44: added servers.repositoryUrl/documentationUrl columns");
    Ok(())
}

/// v44 → v45 (origin #1580 parity): bearer key expiry + isolated last-used
/// tracking. `bearer_keys.expires_at` is an ISO-8601 UTC string (NULL =
/// never expires). `bearer_key_usage` keeps the last-used timestamp out of
/// `bearer_keys` so usage writes never race key edits/resets.
async fn migrate_v45(pool: &SqlitePool) -> Result<()> {
    add_column_if_missing(pool, "bearer_keys", "expires_at", "TEXT").await?;
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS bearer_key_usage (
            key_id       TEXT PRIMARY KEY,
            last_used_at TEXT NOT NULL
        )",
    )
    .execute(pool)
    .await?;
    log::info!("[db] migration v45: added bearer_keys.expires_at + bearer_key_usage table");
    Ok(())
}

/// v45 → v46 (origin #1588 parity): reversible user suspension.
/// 0 = active, 1 = suspended (login rejected, session tokens stop verifying).
async fn migrate_v46(pool: &SqlitePool) -> Result<()> {
    add_column_if_missing(pool, "users", "suspended", "INTEGER NOT NULL DEFAULT 0").await?;
    log::info!("[db] migration v46: added users.suspended column");
    Ok(())
}

/// v46 → v47: fine-grained per-domain user permissions.
/// JSON object mapping domain → "r" (read-only) | "rw" (read-write); absent
/// domain = no access. Admins bypass entirely (implicit full rw).
async fn migrate_v47(pool: &SqlitePool) -> Result<()> {
    add_column_if_missing(pool, "users", "permissions", "TEXT").await?;
    log::info!("[db] migration v47: added users.permissions column");
    Ok(())
}

/// v47 → v48 (multi-user data ownership, origin #817/#1037/#1429 parity):
/// servers gain owner + visibility + sharing; groups gain owner.
/// Existing rows: owner='admin', visibility='public' — preserves current
/// visibility for single-admin deployments (admin can tighten later).
/// New rows default to the creator as owner and 'private' visibility
/// (upstream parity, enforced in the service layer, not the schema).
async fn migrate_v48(pool: &SqlitePool) -> Result<()> {
    add_column_if_missing(pool, "servers", "owner", "TEXT").await?;
    add_column_if_missing(pool, "servers", "visibility", "TEXT NOT NULL DEFAULT 'private'").await?;
    add_column_if_missing(pool, "servers", "shared_with_users", "TEXT NOT NULL DEFAULT '[]'").await?;
    add_column_if_missing(pool, "servers", "shared_with_user_groups", "TEXT NOT NULL DEFAULT '[]'").await?;
    add_column_if_missing(pool, "groups", "owner", "TEXT").await?;
    add_column_if_missing(pool, "groups", "visibility", "TEXT NOT NULL DEFAULT 'private'").await?;
    add_column_if_missing(pool, "groups", "shared_with_users", "TEXT NOT NULL DEFAULT '[]'").await?;
    add_column_if_missing(pool, "groups", "shared_with_user_groups", "TEXT NOT NULL DEFAULT '[]'").await?;
    // 用户组：User 上的字符串数组（上游 parity，非独立实体），分享与
    // key scopes 引用组名。
    add_column_if_missing(pool, "users", "user_groups", "TEXT NOT NULL DEFAULT '[]'").await?;
    // Backfill existing rows: admin-owned, publicly visible (compat with
    // pre-multi-user behavior where every server/group was globally visible).
    sqlx::query("UPDATE servers SET owner = 'admin' WHERE owner IS NULL OR owner = ''")
        .execute(pool)
        .await?;
    sqlx::query("UPDATE servers SET visibility = 'public' WHERE visibility IS NULL OR visibility = ''")
        .execute(pool)
        .await?;
    sqlx::query("UPDATE groups SET owner = 'admin' WHERE owner IS NULL OR owner = ''")
        .execute(pool)
        .await?;
    sqlx::query("UPDATE groups SET visibility = 'public' WHERE visibility IS NULL OR visibility = ''")
        .execute(pool)
        .await?;
    log::info!("[db] migration v48: added servers/groups owner+visibility+shared_* (backfilled admin/public)");
    Ok(())
}

/// v48 → v49 (user-level bearer keys, origin #874 parity): keys gain kind
/// ('system' | 'user') + owner. Existing rows are admin-managed system keys
/// (owner='admin'). Personal-key auth gating (multiUser off → reject) lives
/// in the auth path, not the schema.
async fn migrate_v49(pool: &SqlitePool) -> Result<()> {
    add_column_if_missing(pool, "bearer_keys", "kind", "TEXT NOT NULL DEFAULT 'system'").await?;
    add_column_if_missing(pool, "bearer_keys", "owner", "TEXT NOT NULL DEFAULT 'admin'").await?;
    // 活动日志操作者（D1）：免登录/无归属信息时记 admin。
    add_column_if_missing(pool, "activity_log", "username", "TEXT NOT NULL DEFAULT 'admin'").await?;
    sqlx::query("CREATE INDEX IF NOT EXISTS idx_activity_log_username ON activity_log(username)")
        .execute(pool)
        .await?;
    log::info!("[db] migration v49: added bearer_keys.kind/owner + activity_log.username");
    Ok(())
}

/// v49 → v50 (P3 账户与生态)：
/// - users.suspended_until：封禁截止时间（可空；到点自动解封，suspended 增强）
/// - oauth_clients.owner：client 归属（存量回填 admin）
/// - user_configs：用户偏好（username 唯一，JSON）
/// - credential_bindings：用户凭据（按 username 隔离，value 加密存储）
async fn migrate_v50(pool: &SqlitePool) -> Result<()> {
    add_column_if_missing(pool, "users", "suspended_until", "TEXT").await?;
    add_column_if_missing(pool, "oauth_clients", "owner", "TEXT NOT NULL DEFAULT 'admin'").await?;
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS user_configs (
            username    TEXT PRIMARY KEY,
            config_json TEXT NOT NULL DEFAULT '{}',
            updated_at  TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
        )",
    )
    .execute(pool)
    .await?;
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS oauth_approvals (
            client_id  TEXT NOT NULL,
            scope      TEXT NOT NULL,
            created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
            PRIMARY KEY (client_id, scope)
        )",
    )
    .execute(pool)
    .await?;
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS credential_bindings (
            id          TEXT PRIMARY KEY,
            username    TEXT NOT NULL,
            server_name TEXT NOT NULL,
            cred_name   TEXT NOT NULL,
            cred_value  TEXT NOT NULL,
            created_at  TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
            updated_at  TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
            UNIQUE(username, server_name, cred_name)
        )",
    )
    .execute(pool)
    .await?;
    log::info!("[db] migration v50: users.suspended_until + oauth_clients.owner + user_configs + credential_bindings + oauth_approvals");
    Ok(())
}

/// v50 → v51 (P3-6 personal upstream OAuth): `oauth_upstream_tokens` gains a
/// `username` dimension — per-user upstream OAuth grants. Existing rows (the
/// pre-personal global grant) are re-owned to 'admin' (skipAuth/admin share
/// the system grant). PK moves from server_name to (server_name, username);
/// SQLite cannot alter a PK, so the table is rebuilt in a transaction.
async fn migrate_v51(pool: &SqlitePool) -> Result<()> {
    let has_username: i32 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM pragma_table_info('oauth_upstream_tokens') WHERE name='username'",
    )
    .fetch_one(pool)
    .await
    .unwrap_or(0);
    let has_username = has_username > 0;
    if !has_username {
        let mut tx = pool.begin().await?;
        sqlx::query(
            "CREATE TABLE oauth_upstream_tokens_v51 (
                server_name      TEXT NOT NULL,
                username         TEXT NOT NULL DEFAULT 'admin',
                credentials_json TEXT NOT NULL DEFAULT '',
                pending_json     TEXT NOT NULL DEFAULT '',
                status           TEXT NOT NULL DEFAULT 'disabled',
                error_message    TEXT NOT NULL DEFAULT '',
                updated_at       INTEGER NOT NULL DEFAULT 0,
                PRIMARY KEY (server_name, username)
            )",
        )
        .execute(&mut *tx)
        .await?;
        sqlx::query(
            "INSERT OR IGNORE INTO oauth_upstream_tokens_v51
                (server_name, username, credentials_json, pending_json, status, error_message, updated_at)
             SELECT server_name, 'admin', credentials_json, pending_json, status, error_message, updated_at
             FROM oauth_upstream_tokens",
        )
        .execute(&mut *tx)
        .await?;
        sqlx::query("DROP TABLE oauth_upstream_tokens")
            .execute(&mut *tx)
            .await?;
        sqlx::query("ALTER TABLE oauth_upstream_tokens_v51 RENAME TO oauth_upstream_tokens")
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
    }
    log::info!("[db] migration v51: oauth_upstream_tokens.username (personal upstream OAuth)");
    Ok(())
}

/// v51 → v52 (P6, origin #1608 parity): skills gain the P1 data-ownership
/// model (owner/visibility/shared_* — same shape as servers/groups); users
/// gain `allow_user_skill_import` (non-admin import gate, default false).
/// Existing rows re-owned to 'admin' (the pre-personal global owner).
async fn migrate_v52(pool: &SqlitePool) -> Result<()> {
    let skill_cols: Vec<String> = sqlx::query_scalar(
        "SELECT name FROM pragma_table_info('skills')",
    )
    .fetch_all(pool)
    .await?
    .into_iter()
    .map(|v: String| v)
    .collect();
    let has = |c: &str| skill_cols.iter().any(|x| x == c);
    if !has("owner") {
        sqlx::query("ALTER TABLE skills ADD COLUMN owner TEXT NOT NULL DEFAULT 'admin'")
            .execute(pool)
            .await?;
    }
    if !has("visibility") {
        sqlx::query("ALTER TABLE skills ADD COLUMN visibility TEXT NOT NULL DEFAULT 'public'")
            .execute(pool)
            .await?;
    }
    if !has("shared_with_users") {
        sqlx::query("ALTER TABLE skills ADD COLUMN shared_with_users TEXT NOT NULL DEFAULT '[]'")
            .execute(pool)
            .await?;
    }
    if !has("shared_with_user_groups") {
        sqlx::query("ALTER TABLE skills ADD COLUMN shared_with_user_groups TEXT NOT NULL DEFAULT '[]'")
            .execute(pool)
            .await?;
    }
    let user_cols: Vec<String> = sqlx::query_scalar("SELECT name FROM pragma_table_info('users')")
        .fetch_all(pool)
        .await?
        .into_iter()
        .map(|v: String| v)
        .collect();
    if !user_cols.iter().any(|x| x == "allow_user_skill_import") {
        sqlx::query(
            "ALTER TABLE users ADD COLUMN allow_user_skill_import INTEGER NOT NULL DEFAULT 0",
        )
        .execute(pool)
        .await?;
    }
    log::info!("[db] migration v52: skills owner/visibility/shared_* + users.allow_user_skill_import");
    Ok(())
}

/// v52 → v53 (origin #1627 parity): per-tool result-compression opt-out.
/// `server_tool_config.disable_result_compression` (INTEGER NULL): NULL =
/// inherit the global `systemConfig.toolResultCompression` setting; 1 = skip
/// compression for this tool; 0 = explicitly re-enable.
async fn migrate_v53(pool: &SqlitePool) -> Result<()> {
    let cols: Vec<String> = sqlx::query_scalar(
        "SELECT name FROM pragma_table_info('server_tool_config')",
    )
    .fetch_all(pool)
    .await?
    .into_iter()
    .map(|v: String| v)
    .collect();
    if !cols.iter().any(|x| x == "disable_result_compression") {
        sqlx::query("ALTER TABLE server_tool_config ADD COLUMN disable_result_compression INTEGER")
            .execute(pool)
            .await?;
    }
    log::info!("[db] migration v53: server_tool_config.disable_result_compression");
    Ok(())
}

/// v53 → v54 (origin #1628 parity): per-user stdio install permission.
/// `users.allow_stdio_install` (default false) grants a non-admin the right
/// to create/edit/import their own stdio servers; `servers.requires_stdio_
/// owner_grant` is set by the hub when a non-admin saves a stdio config —
/// the server stays startable only while its owner holds the grant (or is
/// admin). Admin-saved configs keep 0 (runtime eligibility retained).
async fn migrate_v54(pool: &SqlitePool) -> Result<()> {
    let user_cols: Vec<String> = sqlx::query_scalar("SELECT name FROM pragma_table_info('users')")
        .fetch_all(pool)
        .await?
        .into_iter()
        .map(|v: String| v)
        .collect();
    if !user_cols.iter().any(|x| x == "allow_stdio_install") {
        sqlx::query("ALTER TABLE users ADD COLUMN allow_stdio_install INTEGER NOT NULL DEFAULT 0")
            .execute(pool)
            .await?;
    }
    let server_cols: Vec<String> =
        sqlx::query_scalar("SELECT name FROM pragma_table_info('servers')")
            .fetch_all(pool)
            .await?
            .into_iter()
            .map(|v: String| v)
            .collect();
    if !server_cols.iter().any(|x| x == "requires_stdio_owner_grant") {
        sqlx::query(
            "ALTER TABLE servers ADD COLUMN requires_stdio_owner_grant INTEGER NOT NULL DEFAULT 0",
        )
        .execute(pool)
        .await?;
    }
    log::info!("[db] migration v54: users.allow_stdio_install + servers.requires_stdio_owner_grant");
    Ok(())
}

/// v54 → v55 (origin #1646): per-server env/header value visibility —
/// JSON-encoded `ServerValueKeys` (env/headers key lists allowed to be
/// echoed verbatim on command egress). NULL = legacy all-visible.
async fn migrate_v55(pool: &SqlitePool) -> Result<()> {
    let server_cols: Vec<String> =
        sqlx::query_scalar("SELECT name FROM pragma_table_info('servers')")
            .fetch_all(pool)
            .await?
            .into_iter()
            .map(|v: String| v)
            .collect();
    if !server_cols.iter().any(|x| x == "visible_values") {
        sqlx::query("ALTER TABLE servers ADD COLUMN visible_values TEXT")
            .execute(pool)
            .await?;
    }
    log::info!("[db] migration v55: servers.visible_values");
    Ok(())
}

/// v55 → v56 (origin #1587): group skills delivery — `groups.skills_delivery`
/// (NULL/'native' | 'tools' | 'both' | 'off') and `skills.group_ids`
/// (JSON array of group ids the skill is published to; NULL = none).
async fn migrate_v56(pool: &SqlitePool) -> Result<()> {
    let group_cols: Vec<String> =
        sqlx::query_scalar("SELECT name FROM pragma_table_info('groups')")
            .fetch_all(pool)
            .await?
            .into_iter()
            .map(|v: String| v)
            .collect();
    if !group_cols.iter().any(|x| x == "skills_delivery") {
        sqlx::query("ALTER TABLE groups ADD COLUMN skills_delivery TEXT")
            .execute(pool)
            .await?;
    }
    let skill_cols: Vec<String> =
        sqlx::query_scalar("SELECT name FROM pragma_table_info('skills')")
            .fetch_all(pool)
            .await?
            .into_iter()
            .map(|v: String| v)
            .collect();
    if !skill_cols.iter().any(|x| x == "group_ids") {
        sqlx::query("ALTER TABLE skills ADD COLUMN group_ids TEXT")
            .execute(pool)
            .await?;
    }
    log::info!("[db] migration v56: groups.skills_delivery + skills.group_ids");
    Ok(())
}

/// v36 → v37 (#1384 parity): last-known tool snapshots for on-demand servers.
/// One row per server name; `tools_json` is a serialized `Vec<Tool>` captured
/// when the server last woke. Sleeping placeholders load it at startup so the
/// server still advertises its previous tools until the first cold start.
async fn migrate_v37(pool: &SqlitePool) -> Result<()> {
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS capability_snapshots (
            server_name TEXT PRIMARY KEY,
            tools_json  TEXT NOT NULL,
            fingerprint TEXT NOT NULL DEFAULT '',
            updated_at  TEXT NOT NULL DEFAULT ''
        )",
    )
    .execute(pool)
    .await?;
    // Repair path: an intermediate build created the table WITHOUT the
    // fingerprint column (CREATE TABLE IF NOT EXISTS is a no-op there) —
    // every snapshot save/load would fail silently. Idempotent.
    add_column_if_missing(
        pool,
        "capability_snapshots",
        "fingerprint",
        "TEXT NOT NULL DEFAULT ''",
    )
    .await?;
    Ok(())
}

/// v35 → v36 (#1382 parity): per-server upstream protocol negotiation mode
/// ('auto' | 'legacy'); NULL = auto for streamable-http, legacy otherwise.
async fn migrate_v36(pool: &SqlitePool) -> Result<()> {
    add_column_if_missing(pool, "servers", "protocol_negotiation", "TEXT").await
}

/// v30 → v31: OAuth Provider (MCPHub as authorization server).
/// Three tables backing the /oauth/* endpoint family:
/// - `oauth_clients` — RFC 7591 dynamic / pre-registered clients.
/// - `oauth_tokens`  — issued access/refresh tokens (SHA-256 hashes only —
///   unlike bearer keys the token never lands in the DB in plaintext).
/// - `oauth_codes`   — single-use authorization codes (60s TTL, PKCE bound).
async fn migrate_v31(pool: &SqlitePool) -> Result<()> {
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS oauth_clients (
            client_id          TEXT PRIMARY KEY,
            client_secret_hash TEXT,
            name               TEXT NOT NULL DEFAULT '',
            redirect_uris      TEXT NOT NULL DEFAULT '[]',
            scopes             TEXT NOT NULL DEFAULT '',
            created_at         INTEGER NOT NULL DEFAULT 0,
            revoked            INTEGER NOT NULL DEFAULT 0
        )",
    )
    .execute(pool)
    .await?;
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS oauth_tokens (
            token_hash          TEXT PRIMARY KEY,
            kind                TEXT NOT NULL DEFAULT 'access',
            client_id           TEXT NOT NULL,
            scope               TEXT NOT NULL DEFAULT '',
            resource            TEXT NOT NULL DEFAULT '',
            expires_at          INTEGER NOT NULL DEFAULT 0,
            refresh_expires_at  INTEGER NOT NULL DEFAULT 0
        )",
    )
    .execute(pool)
    .await?;
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS oauth_codes (
            code_hash        TEXT PRIMARY KEY,
            client_id        TEXT NOT NULL,
            challenge        TEXT NOT NULL DEFAULT '',
            challenge_method TEXT NOT NULL DEFAULT 'S256',
            scope            TEXT NOT NULL DEFAULT '',
            resource         TEXT NOT NULL DEFAULT '',
            redirect_uri     TEXT NOT NULL DEFAULT '',
            expires_at       INTEGER NOT NULL DEFAULT 0
        )",
    )
    .execute(pool)
    .await?;
    sqlx::query("CREATE INDEX IF NOT EXISTS idx_oauth_tokens_client ON oauth_tokens(client_id)")
        .execute(pool)
        .await?;
    Ok(())
}

/// v0 → v1: Initial schema
async fn migrate_v1(pool: &SqlitePool) -> Result<()> {
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS users (
            id          TEXT PRIMARY KEY,
            username    TEXT NOT NULL UNIQUE,
            password_hash TEXT NOT NULL,
            role        TEXT NOT NULL DEFAULT 'user',
            created_at  TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
            updated_at  TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
        )",
    )
    .execute(pool)
    .await?;

    sqlx::query(
        "CREATE TABLE IF NOT EXISTS servers (
            id          TEXT PRIMARY KEY,
            name        TEXT NOT NULL UNIQUE,
            server_type TEXT NOT NULL DEFAULT 'stdio',
            description TEXT,
            command     TEXT,
            args        TEXT,
            env         TEXT,
            url         TEXT,
            headers     TEXT,
            options     TEXT,
            enabled     INTEGER NOT NULL DEFAULT 1,
            created_at  TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
            updated_at  TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
        )",
    )
    .execute(pool)
    .await?;

    sqlx::query(
        "CREATE TABLE IF NOT EXISTS groups (
            id          TEXT PRIMARY KEY,
            name        TEXT NOT NULL UNIQUE,
            description TEXT,
            servers     TEXT NOT NULL DEFAULT '[]',
            created_at  TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
        )",
    )
    .execute(pool)
    .await?;

    sqlx::query(
        "CREATE TABLE IF NOT EXISTS system_config (
            id          INTEGER PRIMARY KEY DEFAULT 1,
            proxy       TEXT,
            registry    TEXT,
            log_level   TEXT DEFAULT 'info',
            expose_http INTEGER DEFAULT 0,
            http_port   INTEGER DEFAULT 23333,
            updated_at  TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
        )",
    )
    .execute(pool)
    .await?;

    sqlx::query("INSERT OR IGNORE INTO system_config (id) VALUES (1)")
        .execute(pool)
        .await?;

    sqlx::query(
        "CREATE TABLE IF NOT EXISTS bearer_keys (
            id          TEXT PRIMARY KEY,
            name        TEXT NOT NULL,
            key_hash    TEXT NOT NULL,
            user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            expires_at  TEXT,
            created_at  TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
        )",
    )
    .execute(pool)
    .await?;

    sqlx::query(
        "CREATE TABLE IF NOT EXISTS activity_log (
            id          TEXT PRIMARY KEY,
            user_id     TEXT,
            action      TEXT NOT NULL,
            resource    TEXT NOT NULL,
            detail      TEXT,
            created_at  TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
        )",
    )
    .execute(pool)
    .await?;

    sqlx::query(
        "CREATE TABLE IF NOT EXISTS app_log (
            id          TEXT PRIMARY KEY,
            level       TEXT NOT NULL,
            message     TEXT NOT NULL,
            server_name TEXT,
            created_at  TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
        )",
    )
    .execute(pool)
    .await?;

    sqlx::query(
        "CREATE TABLE IF NOT EXISTS builtin_prompts (
            id          TEXT PRIMARY KEY,
            server_name TEXT NOT NULL,
            name        TEXT NOT NULL,
            description TEXT,
            arguments   TEXT,
            enabled     INTEGER NOT NULL DEFAULT 1,
            created_at  TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
        )",
    )
    .execute(pool)
    .await?;

    sqlx::query(
        "CREATE TABLE IF NOT EXISTS builtin_resources (
            id          TEXT PRIMARY KEY,
            server_name TEXT NOT NULL,
            uri         TEXT NOT NULL,
            name        TEXT NOT NULL,
            description TEXT,
            mime_type   TEXT,
            enabled     INTEGER NOT NULL DEFAULT 1,
            created_at  TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
        )",
    )
    .execute(pool)
    .await?;

    Ok(())
}

/// v1 → v2: Schema fixes
async fn migrate_v2(pool: &SqlitePool) -> Result<()> {
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS activity_log (
            id          TEXT PRIMARY KEY,
            user_id     TEXT,
            action      TEXT NOT NULL,
            resource    TEXT NOT NULL,
            detail      TEXT,
            created_at  TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
        )",
    )
    .execute(pool)
    .await?;

    add_column_if_missing(pool, "system_config", "mcprouter_api_key", "TEXT").await?;
    add_column_if_missing(pool, "system_config", "mcprouter_base_url", "TEXT").await?;

    sqlx::query(
        "CREATE TABLE IF NOT EXISTS templates (
            id          TEXT PRIMARY KEY,
            name        TEXT NOT NULL UNIQUE,
            description TEXT,
            content     TEXT NOT NULL,
            created_at  TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
            updated_at  TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
        )",
    )
    .execute(pool)
    .await?;

    sqlx::query(
        "CREATE TABLE IF NOT EXISTS server_tool_config (
            id          TEXT PRIMARY KEY,
            server_name TEXT NOT NULL,
            item_type   TEXT NOT NULL DEFAULT 'tool',
            item_name   TEXT NOT NULL,
            enabled     INTEGER NOT NULL DEFAULT 1,
            description TEXT,
            created_at  TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
            updated_at  TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
            UNIQUE(server_name, item_type, item_name)
        )",
    )
    .execute(pool)
    .await?;

    Ok(())
}

/// v2 → v3: Config JSON consolidation
async fn migrate_v3(pool: &SqlitePool) -> Result<()> {
    // Add config_json column to system_config if not exists
    add_column_if_missing(pool, "system_config", "config_json", "TEXT").await?;

    // Migrate existing individual columns into config_json
    let row = sqlx::query("SELECT * FROM system_config WHERE id = 1")
        .fetch_optional(pool)
        .await?;

    if let Some(row) = row {
        let mut config = serde_json::Map::new();

        if let Ok(Some(v)) = row.try_get::<Option<String>, _>("proxy") {
            config.insert("proxy".to_string(), serde_json::Value::String(v));
        }
        if let Ok(Some(v)) = row.try_get::<Option<String>, _>("registry") {
            config.insert("registry".to_string(), serde_json::Value::String(v));
        }
        if let Ok(Some(v)) = row.try_get::<Option<String>, _>("log_level") {
            config.insert("logLevel".to_string(), serde_json::Value::String(v));
        }
        if let Ok(v) = row.try_get::<i64, _>("expose_http") {
            config.insert("exposeHttp".to_string(), serde_json::Value::Bool(v != 0));
        }
        if let Ok(v) = row.try_get::<i64, _>("http_port") {
            config.insert("httpPort".to_string(), serde_json::Value::Number(v.into()));
        }
        if let Ok(Some(v)) = row.try_get::<Option<String>, _>("mcprouter_api_key") {
            config.insert("mcprouterApiKey".to_string(), serde_json::Value::String(v));
        }
        if let Ok(Some(v)) = row.try_get::<Option<String>, _>("mcprouter_base_url") {
            config.insert("mcprouterBaseUrl".to_string(), serde_json::Value::String(v));
        }

        if !config.is_empty() {
            let json = serde_json::to_string(&config)?;
            sqlx::query("UPDATE system_config SET config_json = ? WHERE id = 1")
                .bind(&json)
                .execute(pool)
                .await?;
        }
    }

    Ok(())
}

/// v3 → v4: Default admin user
async fn migrate_v4(pool: &SqlitePool) -> Result<()> {
    let admin_hash = "$2b$10$68DpNRgEB4V88lMXDK46J.ahxYKObFIUnuff5x2oxkhtaWt2dMUO6";
    sqlx::query(
        "INSERT OR IGNORE INTO users (id, username, password_hash, role, created_at, updated_at)
         SELECT 'admin-default', 'admin', ?, 'admin', datetime('now', 'localtime'), datetime('now', 'localtime')
         WHERE NOT EXISTS (SELECT 1 FROM users WHERE username = 'admin')",
    )
    .bind(admin_hash)
    .execute(pool)
    .await?;
    Ok(())
}

/// v4 → v5: Default skip_auth setting
async fn migrate_v5(pool: &SqlitePool) -> Result<()> {
    add_column_if_missing(pool, "system_config", "skip_auth", "INTEGER DEFAULT 0").await?;
    Ok(())
}

/// v5 → v6: Add openapi column to servers table
async fn migrate_v6(pool: &SqlitePool) -> Result<()> {
    add_column_if_missing(pool, "servers", "openapi", "TEXT").await?;
    Ok(())
}

/// v6 → v7: Add source_ip column to activity_log
async fn migrate_v7(pool: &SqlitePool) -> Result<()> {
    add_column_if_missing(pool, "activity_log", "source_ip", "TEXT").await?;
    Ok(())
}

/// v7 → v8: Fix timezone — convert all UTC timestamps to local time
async fn migrate_v8(pool: &SqlitePool) -> Result<()> {
    // Update app_log: shift created_at from UTC to local time
    sqlx::query(
        "UPDATE app_log SET created_at = datetime(created_at, 'localtime') WHERE created_at IS NOT NULL"
    )
    .execute(pool)
    .await?;

    // Update other tables with created_at/updated_at columns
    for table in &["users", "servers", "groups", "bearer_keys", "templates", "server_tool_config", "builtin_prompts", "builtin_resources"] {
        let sql = format!(
            "UPDATE {} SET created_at = datetime(created_at, 'localtime') WHERE created_at IS NOT NULL",
            table
        );
        sqlx::query(sqlx::AssertSqlSafe(&*sql)).execute(pool).await?;
    }
    for table in &["users", "servers", "templates", "server_tool_config"] {
        let sql = format!(
            "UPDATE {} SET updated_at = datetime(updated_at, 'localtime') WHERE updated_at IS NOT NULL",
            table
        );
        sqlx::query(sqlx::AssertSqlSafe(&*sql)).execute(pool).await?;
    }

    log::info!("[db] migration v8: converted existing timestamps to local time");
    Ok(())
}

/// v8 → v9: Recreate activity_log with correct schema.
///
/// The old activity_log table (created in v1/v2) had columns:
///   id, user_id, action, resource, detail, created_at
///
/// The code expects columns:
///   id, created_at, server, tool, duration_ms, status,
///   input, output, error_message, group_name, key_id, key_name, source_ip
///
/// Since the schemas are incompatible, we drop and recreate the table.
async fn migrate_v9(pool: &SqlitePool) -> Result<()> {
    // Drop the old table with wrong schema
    sqlx::query("DROP TABLE IF EXISTS activity_log")
        .execute(pool)
        .await?;

    // Create with the correct schema matching log_service.rs
    sqlx::query(
        "CREATE TABLE activity_log (
            id            TEXT PRIMARY KEY,
            created_at    TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
            server        TEXT NOT NULL DEFAULT '',
            tool          TEXT NOT NULL DEFAULT '',
            duration_ms   INTEGER,
            status        TEXT NOT NULL DEFAULT '',
            input         TEXT,
            output        TEXT,
            error_message TEXT,
            group_name    TEXT,
            key_id        TEXT,
            key_name      TEXT,
            source_ip     TEXT
        )",
    )
    .execute(pool)
    .await?;

    log::info!("[db] migration v9: recreated activity_log with correct schema");
    Ok(())
}

/// v9 → v10: Add per_session_client column to servers table
///
/// Mirrors origin `d74d1be` (#985): a server config flag that gives each
/// downstream HTTP MCP session its own dedicated upstream client/connection
/// instead of sharing the pool's single client (for stateful servers like
/// Playwright). Stored as INTEGER (0/1); default 0 (shared pool, original
/// behavior).
async fn migrate_v10(pool: &SqlitePool) -> Result<()> {
    // 用 add_column_if_missing 幂等加列(见该 helper 的注释:不能用 .ok() 吞错误)。
    add_column_if_missing(pool, "servers", "per_session_client", "INTEGER NOT NULL DEFAULT 0").await?;
    Ok(())
}

/// v10 → v11: Drop dead `server_name` NOT NULL column from builtin_prompts / builtin_resources.
///
/// v1 created both with `server_name TEXT NOT NULL` for a speculative per-server
/// design that was never wired up — the app treats prompts/resources as global
/// (matches the origin entity, which has no server_name). The INSERTs in
/// prompt_service / resource_service never bind server_name, so every create
/// failed with `NOT NULL constraint failed: builtin_prompts.server_name`.
/// Drop the column; ensure title/template (prompts) and content (resources)
/// exist for DBs that pre-date their ADD COLUMN.
async fn migrate_v11(pool: &SqlitePool) -> Result<()> {
    for table in &["builtin_prompts", "builtin_resources"] {
        // Guard by pragma instead of .ok(): bare .ok() also swallows REAL
        // failures (old SQLite without DROP COLUMN support, I/O errors) — the
        // version would advance with server_name NOT NULL still present and
        // every later INSERT would fail. Same pattern as add_column_if_missing.
        let has_col = sqlx::query_scalar::<_, i64>(sqlx::AssertSqlSafe(format!(
            "SELECT COUNT(*) FROM pragma_table_info('{}') WHERE name = 'server_name'",
            table
        )))
        .fetch_one(pool)
        .await?
        > 0;
        if has_col {
            let sql = format!("ALTER TABLE {} DROP COLUMN server_name", table);
            sqlx::query(sqlx::AssertSqlSafe(&*sql)).execute(pool).await?;
        }
    }
    add_column_if_missing(pool, "builtin_prompts", "title", "TEXT").await?;
    add_column_if_missing(pool, "builtin_prompts", "template", "TEXT NOT NULL DEFAULT ''").await?;
    add_column_if_missing(pool, "builtin_resources", "content", "TEXT NOT NULL DEFAULT ''").await?;
    Ok(())
}

/// v11 → v12: Add per-group builtin prompt/resource selection columns.
///
/// Built-in prompts/resources are global (no server_name). Until now they were
/// exposed in full to every group's `/mcp/{group}` route. v12 lets a group
/// record which builtin prompts/resources it exposes: NULL = expose all
/// (back-compat), `[]` = none, `["x","y"]` = only those. Stored as JSON text
/// arrays (prompt names / resource URIs). Columns are nullable with no default
/// so existing rows stay NULL = all.
async fn migrate_v12(pool: &SqlitePool) -> Result<()> {
    add_column_if_missing(pool, "groups", "builtin_prompts", "TEXT").await?;
    add_column_if_missing(pool, "groups", "builtin_resources", "TEXT").await?;
    Ok(())
}

/// v12 → v13: Skills tables.
///
/// `skills`: app-managed skill library (one row per imported skill dir).
/// `skill_exports`: per (skill, agent) install record with method + status.
/// Both carry a `status` column ('pending'|'ok') so a crash mid-import/export
/// leaves `pending` — only `ok` is treated as successful; `reconcile_pending`
/// (startup) cleans partial dirs + pending rows.
/// Also seeds `config_json.skills.agents` with known defaults if absent.
async fn migrate_v13(pool: &SqlitePool) -> Result<()> {
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS skills (
            id           TEXT PRIMARY KEY,
            dir_name     TEXT NOT NULL UNIQUE,
            name         TEXT,
            description  TEXT,
            source_agent TEXT,
            source_path  TEXT,
            status       TEXT NOT NULL DEFAULT 'pending',
            created_at   TEXT NOT NULL DEFAULT (datetime('now','localtime'))
        )",
    )
    .execute(pool)
    .await?;

    sqlx::query(
        "CREATE TABLE IF NOT EXISTS skill_exports (
            id         TEXT PRIMARY KEY,
            skill_id   TEXT NOT NULL REFERENCES skills(id) ON DELETE CASCADE,
            agent_id   TEXT NOT NULL,
            method     TEXT NOT NULL,
            status     TEXT NOT NULL DEFAULT 'pending',
            created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
            UNIQUE(skill_id, agent_id)
        )",
    )
    .execute(pool)
    .await?;

    // Seed default known agents into config_json.skills.agents if the key is
    // absent. Paths use ~ (resolved at scan/export time by resolve_agent_path).
    let row = sqlx::query("SELECT config_json FROM system_config WHERE id=1")
        .fetch_optional(pool)
        .await?;
    let needs_seed = match row.as_ref().and_then(|r| {
        let s: Option<String> = r.try_get("config_json").ok()?;
        s.and_then(|v| serde_json::from_str::<serde_json::Value>(&v).ok())
    }) {
        Some(v) => !v.get("skills").and_then(|s| s.get("agents")).is_some(),
        None => true,
    };
    if needs_seed {
        let mut config: serde_json::Value = row
            .as_ref()
            .and_then(|r| {
                let s: Option<String> = r.try_get("config_json").ok()?;
                s.and_then(|v| serde_json::from_str(&v).ok())
            })
            .unwrap_or_else(|| serde_json::json!({}));
        if !config.is_object() {
            config = serde_json::json!({});
        }
        // Type-check, not just is_none(): a non-object `skills` (string/array
        // — reachable via config deep-merge) makes the IndexMut below PANIC,
        // and a panic before set_version re-runs this migration every startup
        // (permanent crash loop). Overwrite non-objects with an empty object.
        if !config.get("skills").map_or(false, |s| s.is_object()) {
            config["skills"] = serde_json::json!({});
        }
        // Single source of truth: skill_service::default_agents() (12 known).
        config["skills"]["agents"] = serde_json::to_value(crate::services::skill_service::default_agents())?;
        let json_str = serde_json::to_string(&config)?;
        sqlx::query(
            "UPDATE system_config SET config_json=?, updated_at=datetime('now','localtime') WHERE id=1",
        )
        .bind(&json_str)
        .execute(pool)
        .await?;
    }

    log::info!("[db] migration v13: created skills/skill_exports tables, seeded default agents");
    Ok(())
}

/// v13 → v14: Switch the known-agents source to the bundled `install.json`
/// catalog (56 agents) — replaces the old hardcoded 4-agent v13 seed.
///
/// Behavior:
/// - No `skills.agents` at all → seed the full catalog.
/// - Current agent ids are EXACTLY the legacy v13 set {claude-code, cursor,
///   windsurf, cline} (untouched defaults) → REPLACE with the full catalog
///   (so the user moves from 4 → 56 cleanly).
/// - Otherwise (user has added/edited agents) → backfill missing catalog ids,
///   leaving user additions/edits intact.
async fn migrate_v14(pool: &SqlitePool) -> Result<()> {
    /// The ids v13 originally seeded — used to detect an untouched config.
    const LEGACY_V13_IDS: &[&str] = &["claude-code", "cursor", "windsurf", "cline"];
    let legacy: std::collections::HashSet<String> =
        LEGACY_V13_IDS.iter().map(|s| s.to_string()).collect();

    let row = sqlx::query("SELECT config_json FROM system_config WHERE id=1")
        .fetch_optional(pool)
        .await?;
    let Some(row) = row else { return Ok(()); };
    let s: Option<String> = row.try_get("config_json")?;
    let mut config: serde_json::Value = match s.and_then(|v| serde_json::from_str::<serde_json::Value>(&v).ok()) {
        Some(v) if v.is_object() => v,
        _ => serde_json::json!({}),
    };

    // Type-check, not just is_none(): non-object `skills` panics the IndexMut
    // below (crash loop before set_version). Overwrite non-objects.
    if !config.get("skills").map_or(false, |s| s.is_object()) {
        config["skills"] = serde_json::json!({});
    }

    let defaults = crate::services::skill_service::default_agents();
    let arr = config["skills"].get("agents").and_then(|a| a.as_array()).cloned();
    match arr {
        None => {
            config["skills"]["agents"] = serde_json::to_value(&defaults)?;
        }
        Some(agents) if agents.is_empty() => {
            config["skills"]["agents"] = serde_json::to_value(&defaults)?;
        }
        Some(agents) => {
            // Owned ids so `agents` can move into `merged` below.
            let current: std::collections::HashSet<String> = agents
                .iter()
                .filter_map(|a| a.get("id").and_then(|i| i.as_str()).map(|s| s.to_string()))
                .collect();
            if current == legacy {
                // Untouched v13 defaults → replace with the full catalog.
                config["skills"]["agents"] = serde_json::to_value(&defaults)?;
            } else {
                // User has customized → only backfill missing catalog ids.
                let mut merged = agents;
                for def in &defaults {
                    if !current.contains(def.id.as_str()) {
                        merged.push(serde_json::to_value(def)?);
                    }
                }
                config["skills"]["agents"] = serde_json::Value::Array(merged);
            }
        }
    }

    let json_str = serde_json::to_string(&config)?;
    sqlx::query("UPDATE system_config SET config_json=?, updated_at=datetime('now','localtime') WHERE id=1")
        .bind(&json_str)
        .execute(pool)
        .await?;
    log::info!("[db] migration v14: known-agents catalog applied ({} agents)", defaults.len());
    Ok(())
}

/// v14 → v15: Seed RAG defaults into `config_json.rag` if absent.
///
/// RAG config lives in the same `config_json` blob as skills (vector DB files
/// are separate, under app_data_dir/rag/lancedb). Defaults:
///   { enabled: false, vectorWeight: 0.9, keywordWeight: 0.1, maxResults: 20 }
/// These MUST match `RagSettings::default()` in `models/rag.rs` — `get_settings`
/// only falls back to the struct defaults for *missing* keys, so a value seeded
/// here shadows the struct default forever. Only seeds when the `rag` key is
/// missing — never overwrites user edits. (Pre-existing installs seeded with
/// the old 0.5/0.5 split are corrected by `migrate_v18`.)
async fn migrate_v15(pool: &SqlitePool) -> Result<()> {
    let row = sqlx::query("SELECT config_json FROM system_config WHERE id=1")
        .fetch_optional(pool)
        .await?;
    let Some(row) = row else { return Ok(()); };
    let s: Option<String> = row.try_get("config_json")?;
    let mut config: serde_json::Value = match s.and_then(|v| serde_json::from_str::<serde_json::Value>(&v).ok()) {
        Some(v) if v.is_object() => v,
        _ => serde_json::json!({}),
    };

    if config.get("rag").is_none() {
        config["rag"] = serde_json::json!({
            "enabled": false,
            "vectorWeight": 0.9,
            "keywordWeight": 0.1,
            "maxResults": 20
        });
        let json_str = serde_json::to_string(&config)?;
        sqlx::query("UPDATE system_config SET config_json=?, updated_at=datetime('now','localtime') WHERE id=1")
            .bind(&json_str)
            .execute(pool)
            .await?;
        log::info!("[db] migration v15: seeded rag config defaults");
    } else {
        log::info!("[db] migration v15: rag config already present, skipped");
    }
    Ok(())
}

/// v15 → v16: RAG tag statistics table.
///
/// `rag_tag_stats` keeps one row per distinct tag with the count of documents
/// that carry it. Recomputed by the rag service on every tag-changing op
/// (upload / set_doc_tags / delete / batch). A tag whose count drops to 0 is
/// simply not (re)inserted — i.e. dropped — which is the desired "delete when
/// fileCount=0" behavior.
async fn migrate_v16(pool: &SqlitePool) -> Result<()> {
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS rag_tag_stats (
            tag         TEXT PRIMARY KEY,
            file_count INTEGER NOT NULL DEFAULT 0
        )",
    )
    .execute(pool)
    .await?;
    log::info!("[db] migration v16: created rag_tag_stats table");
    Ok(())
}

/// v16 → v17: Add `start_on_demand` / `idle_timeout_ms` columns to `servers`
/// for on-demand stdio server spawning (origin PR #1012).
async fn migrate_v17(pool: &SqlitePool) -> Result<()> {
    // ⚠️ 不能用 .ok() 吞错误:若 ALTER 失败而版本号仍被推进,会导致
    // schema_version 与实际 schema 不一致,后续启动不重跑该迁移,SELECT
    // 永久报 "no such column"。改用 add_column_if_missing 幂等加列。
    add_column_if_missing(pool, "servers", "start_on_demand", "INTEGER NOT NULL DEFAULT 0").await?;
    add_column_if_missing(pool, "servers", "idle_timeout_ms", "INTEGER NOT NULL DEFAULT 0").await?;
    log::info!("[db] migration v17: added start_on_demand / idle_timeout_ms columns to servers");
    Ok(())
}

/// v17 → v18: Correct stale RAG search-weight seed (0.5/0.5 → 0.9/0.1).
///
/// `migrate_v15` originally seeded `vectorWeight: 0.5, keywordWeight: 0.5`,
/// which shadowed the `RagSettings::default()` split (0.9/0.1) because
/// `get_settings` only falls back to the struct default for *missing* keys.
/// The struct default was always 0.9/0.1 (vector dominates; keyword is a
/// recall backstop), so the seeded 0.5/0.5 was simply a bug.
///
/// This migration rewrites the stored weights to 0.9/0.1, but ONLY when they
/// still equal the old seeded 0.5/0.5 — i.e. when the user never touched the
/// search settings dialog (any save through `save_settings` would have stored
/// a different pair). A user who deliberately set 0.5/0.5 is indistinguishable
/// from the stale seed, so we accept that edge case to fix the far more common
/// "untouched install shows the wrong default" path. Idempotent.
async fn migrate_v18(pool: &SqlitePool) -> Result<()> {
    let row = sqlx::query("SELECT config_json FROM system_config WHERE id=1")
        .fetch_optional(pool)
        .await?;
    let Some(row) = row else { return Ok(()); };
    let s: Option<String> = row.try_get("config_json")?;
    let mut config: serde_json::Value = match s.and_then(|v| serde_json::from_str::<serde_json::Value>(&v).ok()) {
        Some(v) if v.is_object() => v,
        _ => return Ok(()),
    };

    let Some(rag) = config.get_mut("rag") else {
        // No rag config yet — v15 (now corrected) will seed 0.9/0.1 on a later
        // fresh path, or the user simply hasn't enabled RAG. Nothing to do.
        return Ok(());
    };
    let Some(obj) = rag.as_object_mut() else { return Ok(()); };

    // 0.5/0.5 are exactly representable in f64, so an exact compare is safe;
    // a tiny epsilon guards against any future rounding on save.
    let is_old_seed = |key: &str| -> bool {
        obj.get(key)
            .and_then(|v| v.as_f64())
            .map(|v| (v - 0.5).abs() < 1e-9)
            .unwrap_or(false)
    };
    if is_old_seed("vectorWeight") && is_old_seed("keywordWeight") {
        obj["vectorWeight"] = serde_json::json!(0.9);
        obj["keywordWeight"] = serde_json::json!(0.1);
        let json_str = serde_json::to_string(&config)?;
        sqlx::query("UPDATE system_config SET config_json=?, updated_at=datetime('now','localtime') WHERE id=1")
            .bind(&json_str)
            .execute(pool)
            .await?;
        log::info!("[db] migration v18: corrected stale RAG weight seed 0.5/0.5 → 0.9/0.1");
    } else {
        log::info!("[db] migration v18: RAG weights already customized, left untouched");
    }
    Ok(())
}

/// v18 → v19: Correct stale HTTP port seed (3000 → 23333).
///
/// The v1 schema seeded `system_config.http_port DEFAULT 3000`, and `migrate_v3`
/// copied that column into `config_json.httpPort`. That shadowed the runtime
/// default in `http_server::maybe_start` (`unwrap_or(23333)` only fires when the
/// key is absent), so every install that ran v3 ended up bound to 3000 — the
/// "changed default to 23333" only updated the dead fallback. The v1 column
/// default is now 23333, so fresh installs are correct; this migration fixes
/// existing installs.
///
/// Rewrites `config_json.httpPort` 3000 → 23333 ONLY when it still equals the
/// old seeded 3000 — i.e. the user never customized the port. A user who
/// deliberately set 3000 is indistinguishable from the stale seed, so we accept
/// that edge case to fix the far more common "untouched install on the wrong
/// port" path. Idempotent. Runs before `http_server::maybe_start`, so the very
/// first launch after upgrade binds 23333 without a restart.
async fn migrate_v19(pool: &SqlitePool) -> Result<()> {
    let row = sqlx::query("SELECT config_json FROM system_config WHERE id=1")
        .fetch_optional(pool)
        .await?;
    let Some(row) = row else { return Ok(()); };
    let s: Option<String> = row.try_get("config_json")?;
    let mut config: serde_json::Value = match s.and_then(|v| serde_json::from_str::<serde_json::Value>(&v).ok()) {
        Some(v) if v.is_object() => v,
        _ => return Ok(()),
    };

    let is_old_seed = config
        .get("httpPort")
        .and_then(|v| v.as_f64())
        .map(|v| (v - 3000.0).abs() < 1e-9)
        .unwrap_or(false);
    if is_old_seed {
        if let Some(obj) = config.as_object_mut() {
            obj["httpPort"] = serde_json::json!(23333);
        }
        let json_str = serde_json::to_string(&config)?;
        sqlx::query("UPDATE system_config SET config_json=?, updated_at=datetime('now','localtime') WHERE id=1")
            .bind(&json_str)
            .execute(pool)
            .await?;
        log::info!("[db] migration v19: corrected stale HTTP port seed 3000 → 23333");
    } else {
        log::info!("[db] migration v19: httpPort already customized or absent, left untouched");
    }
    Ok(())
}

/// SQLite 不支持 `ALTER TABLE ... ADD COLUMN IF NOT EXISTS`,用
/// `pragma_table_info` 检查列是否存在,不存在才 ADD。
///
/// 关键:ADD 失败时返回 `Err`(而非 `.ok()` 吞掉),这样迁移失败会让
/// `set_version` 不执行,下次启动会重试该迁移。若用 `.ok()` 吞错误,版本号
/// 会被推进到 N+1 但列实际没加上,数据库进入"版本号=N+1、schema 实际=N"的
/// 不一致状态,后续启动看到 current>=target 不再重跑,导致依赖新列的
/// SELECT 永久失败(曾导致服务器列表读不出、用户以为数据丢失)。
async fn add_column_if_missing(
    pool: &SqlitePool,
    table: &str,
    column: &str,
    definition: &str,
) -> Result<()> {
    let exists: i64 = sqlx::query_scalar(sqlx::AssertSqlSafe(&*format!(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info('{}') WHERE name = '{}')",
        table, column
    )))
    .fetch_one(pool)
    .await
    .map_err(|e| anyhow!("check column {}.{} existence failed: {}", table, column, e))?;
    if exists == 0 {
        sqlx::query(sqlx::AssertSqlSafe(&*format!(
            "ALTER TABLE {} ADD COLUMN {} {}",
            table, column, definition
        )))
        .execute(pool)
        .await
        .map_err(|e| anyhow!("add column {}.{} failed: {}", table, column, e))?;
        log::info!("[db] added column {}.{} ({})", table, column, definition);
    } else {
        log::debug!("[db] column {}.{} already exists, skip", table, column);
    }
    Ok(())
}

/// v19 → v20: servers 表添加 proxy 列（Proxychains4 配置 JSON）。
///
/// 上游 #1055 引入 proxy 配置的 round-trip（前端编辑服务器时原样带回，
/// 避免无表单编辑器的字段被静默丢弃并触发无谓重连）。桌面端跟随：模型
/// 加 `proxy` 字段、DB 持久化该 JSON。
async fn migrate_v20(pool: &SqlitePool) -> Result<()> {
    add_column_if_missing(pool, "servers", "proxy", "TEXT").await?;
    log::info!("[db] migration v20: added proxy column to servers");
    Ok(())
}

/// v20 -> v21: RAG 标签/文档 SQL 化 + 全库查询索引。
///
/// 三张新 RAG 表（`.meta` 文件仍是唯一事实源，这些表是随 CRUD 增量维护的
/// 查询镜像，启动时由 RAG 服务对账重建）：
///   - `rag_tags(tag PK, file_count)`：独立标签表，file_count 是该标签关联的
///     文档数（随关联表 CRUD 增减，减到 0 由服务层删除该行）。取代 v16 的
///     `rag_tag_stats`（数据平移后 DROP）。
///   - `rag_doc_tags(doc_id, tag)`：标签-文档关联表。
///   - `rag_docs`：文档元数据镜像（供文件名/标签过滤的 SQL 分页搜索）。
///
/// 现有表补显式索引（此前全库除 UNIQUE/PK 自动索引外没有任何索引）：
/// activity_log（ORDER BY created_at DESC + server/status 等值 + tool LIKE）、
/// app_log（created_at DESC）、builtin_prompts/builtin_resources（name/uri，
/// 供搜索的 ORDER BY/前缀）、skills（status+dir_name 列表查询）、
/// bearer_keys（created_at DESC 列表排序）。
///
/// 注意：`rag_doc_tags` / `rag_docs` 的数据回填不在这里做（迁移拿不到
/// AppHandle/files_dir），由 RAG 服务启动时的全量对账完成。
async fn migrate_v21(pool: &SqlitePool) -> Result<()> {
    // ---- RAG 标签表：rag_tag_stats -> rag_tags（数据平移） ----
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS rag_tags (
            tag         TEXT PRIMARY KEY,
            file_count  INTEGER NOT NULL DEFAULT 0
        )",
    )
    .execute(pool)
    .await?;
    // 幂等：只在旧表还有数据而新表为空时平移（防重跑重复插入）
    // Count → INSERT → DROP must be one serialized unit: a crash between
    // INSERT and DROP used to leave a partial copy, and the rerun (version
    // still v20) then skipped the copy and DROPPED the un-copied rows. A
    // count error previously fell back to 0 and the DROP still ran —
    // destroying the source data the migration was supposed to carry.
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
    let old_rows: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM rag_tag_stats")
        .fetch_one(&mut *tx)
        .await?;
    let new_rows: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM rag_tags")
        .fetch_one(&mut *tx)
        .await?;
    // Copy only into an EMPTY destination. A pre-existing partial state
    // (old non-empty AND new non-empty, from a pre-fix buggy build) must NOT
    // be dropped — the un-copied source rows would be destroyed.
    if old_rows > 0 && new_rows == 0 {
        sqlx::query("INSERT INTO rag_tags (tag, file_count) SELECT tag, file_count FROM rag_tag_stats")
            .execute(&mut *tx)
            .await?;
        sqlx::query("DELETE FROM rag_tag_stats").execute(&mut *tx).await?;
    }
    // Drop only when the source table holds nothing (never ran, or copy
    // completed and drained). A partial state keeps its rows intact.
    let remaining: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM rag_tag_stats")
        .fetch_one(&mut *tx)
        .await?;
    if remaining == 0 {
        sqlx::query("DROP TABLE IF EXISTS rag_tag_stats")
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    sqlx::query("CREATE INDEX IF NOT EXISTS idx_rag_tags_file_count ON rag_tags(file_count DESC, tag)")
        .execute(pool)
        .await?;

    // ---- RAG 标签-文档关联表 ----
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS rag_doc_tags (
            doc_id  TEXT NOT NULL,
            tag     TEXT NOT NULL,
            PRIMARY KEY (doc_id, tag)
        )",
    )
    .execute(pool)
    .await?;
    sqlx::query("CREATE INDEX IF NOT EXISTS idx_rag_doc_tags_tag ON rag_doc_tags(tag)")
        .execute(pool)
        .await?;

    // ---- RAG 文档元数据镜像表 ----
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS rag_docs (
            id            TEXT PRIMARY KEY,
            name          TEXT NOT NULL,
            size          INTEGER NOT NULL DEFAULT 0,
            uploaded_at   TEXT NOT NULL DEFAULT (datetime('now','localtime')),
            file_type     TEXT,
            method        TEXT,
            original_path TEXT,
            md5           TEXT,
            version       INTEGER NOT NULL DEFAULT 1,
            chunk_count   INTEGER NOT NULL DEFAULT 0
        )",
    )
    .execute(pool)
    .await?;
    sqlx::query("CREATE INDEX IF NOT EXISTS idx_rag_docs_name ON rag_docs(name)")
        .execute(pool)
        .await?;
    sqlx::query("CREATE INDEX IF NOT EXISTS idx_rag_docs_uploaded_at ON rag_docs(uploaded_at DESC)")
        .execute(pool)
        .await?;

    // ---- 现有表查询索引（全部幂等） ----
    let index_statements: &[&str] = &[
        "CREATE INDEX IF NOT EXISTS idx_activity_log_created_at ON activity_log(created_at DESC)",
        "CREATE INDEX IF NOT EXISTS idx_activity_log_server ON activity_log(server)",
        "CREATE INDEX IF NOT EXISTS idx_activity_log_tool ON activity_log(tool)",
        "CREATE INDEX IF NOT EXISTS idx_activity_log_status ON activity_log(status)",
        "CREATE INDEX IF NOT EXISTS idx_activity_log_group_name ON activity_log(group_name)",
        "CREATE INDEX IF NOT EXISTS idx_activity_log_key_name ON activity_log(key_name)",
        "CREATE INDEX IF NOT EXISTS idx_app_log_created_at ON app_log(created_at DESC)",
        "CREATE INDEX IF NOT EXISTS idx_builtin_prompts_name ON builtin_prompts(name)",
        "CREATE INDEX IF NOT EXISTS idx_builtin_resources_name ON builtin_resources(name)",
        "CREATE INDEX IF NOT EXISTS idx_builtin_resources_uri ON builtin_resources(uri)",
        "CREATE INDEX IF NOT EXISTS idx_skills_status_dir_name ON skills(status, dir_name)",
        "CREATE INDEX IF NOT EXISTS idx_bearer_keys_created_at ON bearer_keys(created_at DESC)",
    ];
    for stmt in index_statements {
        sqlx::query(sqlx::AssertSqlSafe(*stmt))
            .execute(pool)
            .await
            .map_err(|e| anyhow!("create index failed: {} ({})", stmt, e))?;
    }

    log::info!("[db] migration v21: created rag_tags/rag_doc_tags/rag_docs + lookup indexes");
    Ok(())
}

/// v21 -> v22: RAG 标签表补 created_at + 排序索引 + 日志级别/业务表时间索引。
///
/// 1. `rag_tags` 增加 `created_at`（标签首次创建时间，毫秒时间戳 TEXT）——
///    标签下拉排序要求「关联文件数倒序 + 创建时间倒序」，需要记录标签的
///    创建时间。存量行回填为 0（排序时退化为 file_count DESC, tag ASC 的旧
///    语义，启动对账 `rebuild_rag_sql_index` 会用当前时间重写）。
/// 2. 排序索引：`rag_tags(file_count DESC, created_at DESC, tag)`。
/// 3. 补齐日志级别 + 各业务表 created_at 查询索引（v21 已给 activity_log /
///    app_log / bearer_keys 等加了部分索引；本迁移补 `app_log(level)` 和
///    servers/groups/builtin_prompts/builtin_resources/skills 等的
///    `created_at DESC`）。
///
/// 全部 `IF NOT EXISTS` 幂等；DDL 失败返回 Err（不吞错，版本号不脱节）。
async fn migrate_v22(pool: &SqlitePool) -> Result<()> {
    // ---- rag_tags 增加 created_at 列（SQLite 无 ADD COLUMN IF NOT EXISTS） ----
    add_column_if_missing(
        pool,
        "rag_tags",
        "created_at",
        "TEXT NOT NULL DEFAULT ''",
    )
    .await?;

    // v21 already created idx_rag_tags_file_count with a different column list;
    // CREATE INDEX IF NOT EXISTS with an existing same-name index is a SILENT
    // NO-OP regardless of columns — drop and recreate so the created_at sort
    // key actually lands.
    sqlx::query("DROP INDEX IF EXISTS idx_rag_tags_file_count")
        .execute(pool)
        .await?;
    let index_statements: &[&str] = &[
        // 标签下拉排序：file_count DESC, created_at DESC（tag 兜底 tie-break）
        "CREATE INDEX IF NOT EXISTS idx_rag_tags_file_count ON rag_tags(file_count DESC, created_at DESC, tag)",
        // app_log：级别筛选（info/warn/error/debug）
        "CREATE INDEX IF NOT EXISTS idx_app_log_level ON app_log(level)",
        // 业务表 created_at（倒序列表排序）
        "CREATE INDEX IF NOT EXISTS idx_servers_created_at ON servers(created_at DESC)",
        "CREATE INDEX IF NOT EXISTS idx_groups_created_at ON groups(created_at DESC)",
        "CREATE INDEX IF NOT EXISTS idx_builtin_prompts_created_at ON builtin_prompts(created_at DESC)",
        "CREATE INDEX IF NOT EXISTS idx_builtin_resources_created_at ON builtin_resources(created_at DESC)",
        "CREATE INDEX IF NOT EXISTS idx_skills_created_at ON skills(created_at DESC)",
        "CREATE INDEX IF NOT EXISTS idx_skill_exports_created_at ON skill_exports(created_at DESC)",
        "CREATE INDEX IF NOT EXISTS idx_templates_created_at ON templates(created_at DESC)",
        "CREATE INDEX IF NOT EXISTS idx_server_tool_config_created_at ON server_tool_config(created_at DESC)",
    ];
    for stmt in index_statements {
        sqlx::query(sqlx::AssertSqlSafe(*stmt))
            .execute(pool)
            .await
            .map_err(|e| anyhow!("create index failed: {} ({})", stmt, e))?;
    }
    log::info!("[db] migration v22: rag_tags.created_at + level/created_at indexes");
    Ok(())
}

/// v22 -> v23: 索引补全/清理。
///
/// 1. 描述字段索引：servers/groups/builtin_prompts/builtin_resources/skills
///    的 `description`（LIKE 搜索/排序用）。此前这些表只有 name/created_at 等索引，
///    描述字段搜索走全表扫。
/// 2. 删除 `builtin_resources` 的 uri 索引（`idx_builtin_resources_uri`）——
///    resource 的定位用 name 即可，uri 不再单独索引（用户反馈不需要）。
/// 3. 遗漏点补全：
///    - `bearer_keys.user_id`（外键 ON DELETE CASCADE，删用户时要按 user_id 查 key）
///    - `activity_log.key_id` / `activity_log.source_ip`（按 key/IP 审计统计）
///
/// 注意 #3 中的索引用 `create_index_if_column_exists` 列存在性守卫，而非无条件
/// `CREATE INDEX`。历史路径里 `bearer_keys` 经历过两版 schema：v1 的 `CREATE
/// TABLE` 带 `user_id`，但旧 sqlx 迁移 `0002_schema_fix.sql` `DROP TABLE` 后
/// 重建为不带 `user_id` 的 `token`-中心表（见 `bearer_key_service`，所有 SELECT
/// /INSERT 都不碰 user_id）。`get_current_version` 把旧迁移数映射成版本号后，这些
/// 库的 bearer_keys 实际没有 user_id 列；无条件 `CREATE INDEX ON bearer_keys
/// (user_id)` 会以 `no such column: user_id` 失败，让整个迁移 Err → DB 初始化
/// fatal。列守卫让缺失列的单个索引跳过（并 log），其余索引照建，迁移正常完成。
async fn migrate_v23(pool: &SqlitePool) -> Result<()> {
    // 删除 uri 索引（幂等：不存在则 no-op）
    sqlx::query("DROP INDEX IF EXISTS idx_builtin_resources_uri")
        .execute(pool)
        .await?;

    // description 索引（各业务表描述字段搜索）——这些表自 v1 起就带 description
    // 列，无需守卫。
    let index_statements: &[&str] = &[
        "CREATE INDEX IF NOT EXISTS idx_servers_description ON servers(description)",
        "CREATE INDEX IF NOT EXISTS idx_groups_description ON groups(description)",
        "CREATE INDEX IF NOT EXISTS idx_builtin_prompts_description ON builtin_prompts(description)",
        "CREATE INDEX IF NOT EXISTS idx_builtin_resources_description ON builtin_resources(description)",
        "CREATE INDEX IF NOT EXISTS idx_skills_description ON skills(description)",
    ];
    for stmt in index_statements {
        sqlx::query(sqlx::AssertSqlSafe(*stmt))
            .execute(pool)
            .await
            .map_err(|e| anyhow!("create index failed: {} ({})", stmt, e))?;
    }

    // 遗漏点：外键 + 审计字段索引。这些列在不同历史 schema 路径下可能不存在
    // （bearer_keys.user_id 见上注释；activity_log 在 v9 之前是旧 user_id/action
    // 版本，没有 key_id/source_ip），用列守卫逐个建，缺失列的跳过。
    create_index_if_column_exists(pool, "idx_bearer_keys_user_id", "bearer_keys", "user_id").await?;
    create_index_if_column_exists(pool, "idx_activity_log_key_id", "activity_log", "key_id").await?;
    create_index_if_column_exists(pool, "idx_activity_log_source_ip", "activity_log", "source_ip").await?;

    log::info!("[db] migration v23: description indexes + bearer_keys.user_id + activity_log key/source_ip; dropped uri index");
    Ok(())
}

/// v23 → v24: FTS5 full-text index tables (Chinese/English/pinyin tokenization).
///
/// Creates one FTS5 table per searchable entity (7 tables: 5 entity mirrors +
/// rag_docs + app_log). Migration only creates the (empty) tables — data
/// backfill is done by `fts_service::rebuild_all()` (5 entity tables) and the
/// RAG service's `rebuild_rag_sql_index()` (fts_rag_docs) at startup, because
/// migration cannot run the charabia tokenizer. Mirrors the v21 rag_docs
/// pattern (agent.md §3.5.5 / doc/sqlite_fts_pinyin_plan_20260905.md §4.1).
///
/// Columns:
///   ref_id: source-table locator (UNINDEXED):
///           servers→name, groups→id, rag_docs→id, skills→dir_name,
///           prompts/resources→name, app_log→id
///   zh:  tokenized word sequence (charabia lemma, space separated)
///   py:  per-CJK-word full-pinyin token (数据库→shujuku; latin words kept)
///   ini: per-CJK-word initials token (数据库→sjk)
async fn migrate_v24(pool: &SqlitePool) -> Result<()> {
    // Smoke assertion: bundled SQLite must be built with FTS5 (fail-fast so we
    // never silently leave a half-migrated state).
    let fts5: i64 = sqlx::query_scalar("SELECT sqlite_compileoption_used('ENABLE_FTS5')")
        .fetch_one(pool)
        .await?;
    if fts5 == 0 {
        return Err(anyhow!(
            "FTS5 not available in bundled SQLite (SQLITE_ENABLE_FTS5 missing from compile options)"
        ));
    }

    // Table names are compile-time constants — build the 7 static statements
    // up front instead of format!.leak() (a leak here is bounded but sets a
    // bad precedent per the §3.4.4 SQL-caching rule; review round 8).
    let stmts: [&str; 7] = [
        "CREATE VIRTUAL TABLE IF NOT EXISTS fts_servers USING fts5(ref_id UNINDEXED, zh, py, ini)",
        "CREATE VIRTUAL TABLE IF NOT EXISTS fts_groups USING fts5(ref_id UNINDEXED, zh, py, ini)",
        "CREATE VIRTUAL TABLE IF NOT EXISTS fts_rag_docs USING fts5(ref_id UNINDEXED, zh, py, ini)",
        "CREATE VIRTUAL TABLE IF NOT EXISTS fts_skills USING fts5(ref_id UNINDEXED, zh, py, ini)",
        "CREATE VIRTUAL TABLE IF NOT EXISTS fts_prompts USING fts5(ref_id UNINDEXED, zh, py, ini)",
        "CREATE VIRTUAL TABLE IF NOT EXISTS fts_resources USING fts5(ref_id UNINDEXED, zh, py, ini)",
        "CREATE VIRTUAL TABLE IF NOT EXISTS fts_app_log USING fts5(ref_id UNINDEXED, zh, py, ini)",
    ];
    for sql in stmts {
        sqlx::query(sqlx::AssertSqlSafe(sql))
            .execute(pool)
            .await
            .map_err(|e| anyhow!("create FTS5 table failed: {}", e))?;
    }

    log::info!("[db] migration v24: FTS5 full-text tables created ({} tables)", stmts.len());
    Ok(())
}

/// v24 → v25: Backfill newly added known-agent catalog entries into the
/// existing `config_json.skills.agents` list.
///
/// The catalog (`runtimes/skill/install.json`) gained the generic agent
/// entries (incl. "Common Agent": `.agents/skills`); `list_agents` only falls
/// back to the bundled catalog when the user has never configured agents, so
/// existing installs would never see the new entries without this backfill.
/// Behavior mirrors the "user customized" branch of v14: append missing
/// catalog ids, leave user additions/edits (and their order) intact.
/// Idempotent — missing ids only.
async fn migrate_v25(pool: &SqlitePool) -> Result<()> {
    let row = sqlx::query("SELECT config_json FROM system_config WHERE id=1")
        .fetch_optional(pool)
        .await?;
    let Some(row) = row else { return Ok(()); };
    let s: Option<String> = row.try_get("config_json")?;
    let mut config: serde_json::Value = match s.and_then(|v| serde_json::from_str::<serde_json::Value>(&v).ok()) {
        Some(v) if v.is_object() => v,
        _ => serde_json::json!({}),
    };

    // Type-check, not just is_none(): non-object `skills` panics the IndexMut
    // below (crash loop before set_version). Overwrite non-objects.
    if !config.get("skills").map_or(false, |s| s.is_object()) {
        config["skills"] = serde_json::json!({});
    }

    let defaults = crate::services::skill_service::default_agents();
    let arr = config["skills"].get("agents").and_then(|a| a.as_array()).cloned();
    match arr {
        None => {
            config["skills"]["agents"] = serde_json::to_value(&defaults)?;
        }
        Some(agents) if agents.is_empty() => {
            config["skills"]["agents"] = serde_json::to_value(&defaults)?;
        }
        Some(agents) => {
            let current: std::collections::HashSet<String> = agents
                .iter()
                .filter_map(|a| a.get("id").and_then(|i| i.as_str()).map(|s| s.to_string()))
                .collect();
            let mut merged = agents;
            for def in &defaults {
                if !current.contains(def.id.as_str()) {
                    merged.push(serde_json::to_value(def)?);
                }
            }
            config["skills"]["agents"] = serde_json::Value::Array(merged);
        }
    }

    let json_str = serde_json::to_string(&config)?;
    sqlx::query("UPDATE system_config SET config_json=?, updated_at=datetime('now','localtime') WHERE id=1")
        .bind(&json_str)
        .execute(pool)
        .await?;
    log::info!("[db] migration v25: known-agents catalog backfilled ({} agents total)", defaults.len());
    Ok(())
}

/// 幂等建索引，且目标列不存在时跳过（不报错）。
///
/// 与无条件 `CREATE INDEX` 的区别：历史上有过多个 schema 路径（旧 sqlx 迁移
/// `0001/0002` + 现行 `migrate_v1..v23`），同一张表在不同库上可能落在不同
/// 版本的列集合上。若某索引依赖的列在该库不存在，无条件建索引会让整个迁移
/// `Err`、DB 初始化 fatal。这里先查 `pragma_table_info`，列缺失则跳过并 log。
async fn create_index_if_column_exists(
    pool: &SqlitePool,
    index_name: &str,
    table: &str,
    column: &str,
) -> Result<()> {
    let exists: i64 = sqlx::query_scalar(sqlx::AssertSqlSafe(&*format!(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info('{}') WHERE name = '{}')",
        table, column
    )))
    .fetch_one(pool)
    .await
    .map_err(|e| anyhow!("check column {}.{} existence failed: {}", table, column, e))?;
    if exists == 0 {
        log::warn!(
            "[db] skip index {}: column {}.{} does not exist in this DB (legacy schema path)",
            index_name, table, column
        );
        return Ok(());
    }
    let stmt = format!(
        "CREATE INDEX IF NOT EXISTS {} ON {}({})",
        index_name, table, column
    );
    sqlx::query(sqlx::AssertSqlSafe(&*stmt))
        .execute(pool)
        .await
        .map_err(|e| anyhow!("create index failed: {} ({})", stmt, e))?;
    Ok(())
}


/// v56 -> v57 (上游 credentialTemplate parity): servers.credential_template —
/// 个人凭据槽位声明（JSON array of {target,name,label,allowed}）。
async fn migrate_v57(pool: &SqlitePool) -> Result<()> {
    let cols = sqlx::query("PRAGMA table_info(servers)").fetch_all(pool).await?;
    let names: Vec<String> = cols
        .iter()
        .filter_map(|r| r.try_get::<String, _>("name").ok())
        .collect();
    if !names.iter().any(|x| x == "credential_template") {
        sqlx::query("ALTER TABLE servers ADD COLUMN credential_template TEXT")
            .execute(pool)
            .await?;
    }
    log::info!("[db] migration v57: servers.credential_template");
    Ok(())
}

/// v58 → v59（上游 #1667 / D2③）：oauth_approvals 加 resource 维度
/// （PK (client_id, scope) → (client_id, scope, resource)；存量行回填 ''）。
/// oauth_tokens / oauth_codes 的 resource 列 v31 已有，不动（#1725 等价物天然覆盖）。
/// 原子性：apply_migration 直传 &SqlitePool（无事务），故本函数自开事务——
/// CREATE/INSERT/DROP/RENAME 四步同生共死，中途失败回滚到 v58 原表。
async fn migrate_v59(pool: &SqlitePool) -> Result<()> {
    // 兼容存量库缺表的情况（早期 v50 未建 oauth_approvals）：缺表则直接按新
    // schema 建表，否则走重建回填。
    let has_table: bool =
        sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='oauth_approvals'")
            .fetch_one(pool)
            .await?
            > 0;
    if !has_table {
        sqlx::query("CREATE TABLE oauth_approvals (
            client_id  TEXT NOT NULL,
            scope      TEXT NOT NULL,
            resource   TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
            PRIMARY KEY (client_id, scope, resource)
        )")
        .execute(pool)
        .await?;
        log::info!("[db] migration v59: oauth_approvals missing, created with resource dimension");
        return Ok(());
    }
    let mut tx = pool.begin().await?;
    sqlx::query("CREATE TABLE oauth_approvals_v59 (
        client_id  TEXT NOT NULL,
        scope      TEXT NOT NULL,
        resource   TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
        PRIMARY KEY (client_id, scope, resource)
    )").execute(&mut *tx).await?;
    sqlx::query("INSERT INTO oauth_approvals_v59 (client_id, scope, resource, created_at)
        SELECT client_id, scope, '', created_at FROM oauth_approvals").execute(&mut *tx).await?;
    sqlx::query("DROP TABLE oauth_approvals").execute(&mut *tx).await?;
    sqlx::query("ALTER TABLE oauth_approvals_v59 RENAME TO oauth_approvals").execute(&mut *tx).await?;
    tx.commit().await?;
    log::info!("[db] migration v59: oauth_approvals.resource audience dimension");
    Ok(())
}

/// 一等用户组两表 DDL（#1777，SQLite）。migrate_v60 与 repair_schema 共用。
/// 名字主键：user_groups.name 即业务主键；不声明外键（桌面未开
/// PRAGMA foreign_keys），级联由 user_group_service 显式 SQL 完成。
pub const USER_GROUP_DDL: &[&str] = &[
    "CREATE TABLE IF NOT EXISTS user_groups (
        name        TEXT PRIMARY KEY NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        created_at  TEXT NOT NULL DEFAULT (datetime('now','localtime')),
        updated_at  TEXT NOT NULL DEFAULT (datetime('now','localtime')),
        CHECK (length(name) BETWEEN 1 AND 120),
        CHECK (length(description) <= 500)
    )",
    "CREATE TABLE IF NOT EXISTS user_group_memberships (
        user_id    TEXT NOT NULL,
        group_name TEXT NOT NULL,
        source     TEXT NOT NULL DEFAULT 'manual',
        granted_by TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
        PRIMARY KEY (user_id, group_name, source)
    )",
    "CREATE INDEX IF NOT EXISTS idx_user_group_memberships_group
        ON user_group_memberships (group_name)",
];

/// v59 -> v60: 一等用户组两表（#1777）。数据回填不进迁移——回填是可
/// 重复执行的数据整理，由 user_group_service::ensure_user_groups_backfilled
/// 每次启动幂等执行（迁移只做 DDL，分层不跨界）。
async fn migrate_v60(pool: &SqlitePool) -> Result<()> {
    for stmt in USER_GROUP_DDL {
        // sqlx 0.9：`stmt` 是 `&&'static str`，不实现 SqlSafeStr —— 必须 `*stmt` 解引用
        sqlx::query(*stmt).execute(pool).await?;
    }
    log::info!("[db] migration v60: user_groups + user_group_memberships");
    Ok(())
}

/// v60 -> v61 (上游 #1720 L2 / D5): server_tool_config 增列 tags —— 工具级标签
/// （JSON 数组文本，NULL = 无标签）。仅 add_column，无数据回填。
async fn migrate_v61(pool: &SqlitePool) -> Result<()> {
    add_column_if_missing(pool, "server_tool_config", "tags", "TEXT").await?;
    log::info!("[db] migration v61: server_tool_config.tags");
    Ok(())
}

/// v61 -> v62: GraphQL 服务器类型（上游 #1663）—— servers.graphql JSON 列
async fn migrate_v62(pool: &SqlitePool) -> Result<()> {
    add_column_if_missing(pool, "servers", "graphql", "TEXT").await?;
    log::info!("[db] migration v62: added graphql column to servers");
    Ok(())
}

/// v62 -> v63: 上游 #1787 proxySkills —— servers.proxy_skills 可空布尔列
/// （NULL = 未设置 = streamable-http 默认启用；非 streamable-http 由服务层
/// 归一化为 NULL）。
async fn migrate_v63(pool: &SqlitePool) -> Result<()> {
    add_column_if_missing(pool, "servers", "proxy_skills", "INTEGER").await?;
    log::info!("[db] migration v63: added servers.proxy_skills column");
    Ok(())
}

/// v63 -> v64: 上游 #1840 品牌自定义 —— branding_assets 表（kind 主键，
/// 字节落库，禁文件系统散文件）。
async fn migrate_v64(pool: &SqlitePool) -> Result<()> {
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS branding_assets (
            kind TEXT PRIMARY KEY,
            mime_type TEXT NOT NULL,
            sha256 TEXT NOT NULL,
            size_bytes INTEGER NOT NULL,
            width INTEGER,
            height INTEGER,
            data BLOB NOT NULL,
            updated_at TEXT NOT NULL
        )",
    )
    .execute(pool)
    .await?;
    log::info!("[db] migration v64: created branding_assets table");
    Ok(())
}

/// v64 -> v65: 上游 #1876 日志工具归属 —— app_log 加 tool_name 列
/// （工具调用期间日志带 tool_name；照 v56 先查后加风格）。
async fn migrate_v65(pool: &SqlitePool) -> Result<()> {
    let cols: Vec<String> =
        sqlx::query_scalar("SELECT name FROM pragma_table_info('app_log')")
            .fetch_all(pool)
            .await?
            .into_iter()
            .map(|v: String| v)
            .collect();
    if !cols.iter().any(|x| x == "tool_name") {
        sqlx::query("ALTER TABLE app_log ADD COLUMN tool_name TEXT")
            .execute(pool)
            .await?;
    }
    log::info!("[db] migration v65: added app_log.tool_name column");
    Ok(())
}

/// T16.3（上游 #1883 / migration 0021）：groups +plugin_name 列（TEXT
/// nullable）——Git 插件市场发布名；NULL = 派生自分组名。
/// v67 — NLU 解析队列（GraphRAG M2，§10.10/§10.11）：持久化队列，
/// 状态变更即写盘；启动恢复时 running 一律重置为 queued（先清后建，幂等）。
async fn migrate_v67(pool: &SqlitePool) -> Result<()> {
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS nlu_queue (
            doc_id TEXT PRIMARY KEY,
            doc_name TEXT NOT NULL DEFAULT '',
            state TEXT NOT NULL DEFAULT 'queued',
            error TEXT,
            attempts INTEGER NOT NULL DEFAULT 0,
            enqueued_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
            updated_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
        )",
    )
    .execute(pool)
    .await?;
    sqlx::query("CREATE INDEX IF NOT EXISTS idx_nlu_queue_state ON nlu_queue (state, enqueued_at)")
        .execute(pool)
        .await?;
    log::info!("[db] migration v67: created nlu_queue table");
    Ok(())
}

/// v67 → v68: NLU 图数据三张表 + 文档关系物化边（GraphRAG M3，§3.5）。
/// - nlu_entity/nlu_relation/nlu_coref：抽取结果按文档落库（norm 用于跨文档合并）
/// - nlu_doc_edge：两篇文档共享 ≥1 个 norm 实体即成边，边权 = 共享实体数；
///   每次抽取完成后增量重算该文档相关边（先删后建，幂等）
async fn migrate_v68(pool: &SqlitePool) -> Result<()> {
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS nlu_entity (
            id INTEGER PRIMARY KEY,
            doc_id TEXT NOT NULL,
            type TEXT NOT NULL,
            surface TEXT NOT NULL,
            norm TEXT NOT NULL,
            confidence REAL
        )",
    )
    .execute(pool)
    .await?;
    sqlx::query("CREATE INDEX IF NOT EXISTS idx_nlu_entity_doc ON nlu_entity (doc_id)")
        .execute(pool)
        .await?;
    sqlx::query("CREATE INDEX IF NOT EXISTS idx_nlu_entity_norm ON nlu_entity (norm)")
        .execute(pool)
        .await?;
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS nlu_relation (
            id INTEGER PRIMARY KEY,
            doc_id TEXT NOT NULL,
            head_norm TEXT NOT NULL,
            head_surface TEXT NOT NULL,
            rel TEXT NOT NULL,
            tail_norm TEXT NOT NULL,
            tail_surface TEXT NOT NULL,
            confidence REAL
        )",
    )
    .execute(pool)
    .await?;
    sqlx::query("CREATE INDEX IF NOT EXISTS idx_nlu_relation_doc ON nlu_relation (doc_id)")
        .execute(pool)
        .await?;
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS nlu_coref (
            id INTEGER PRIMARY KEY,
            doc_id TEXT NOT NULL,
            pronoun TEXT NOT NULL,
            antecedent_norm TEXT NOT NULL,
            confidence REAL
        )",
    )
    .execute(pool)
    .await?;
    sqlx::query("CREATE INDEX IF NOT EXISTS idx_nlu_coref_doc ON nlu_coref (doc_id)")
        .execute(pool)
        .await?;
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS nlu_doc_edge (
            doc_a TEXT NOT NULL,
            doc_b TEXT NOT NULL,
            weight INTEGER NOT NULL DEFAULT 0,
            shared_norms TEXT NOT NULL DEFAULT '[]',
            PRIMARY KEY (doc_a, doc_b)
        )",
    )
    .execute(pool)
    .await?;
    log::info!("[db] migration v68: created nlu_entity/nlu_relation/nlu_coref/nlu_doc_edge tables");
    Ok(())
}

/// v68 → v69: route 服务器类型（上游 #1961/#2014）—— servers.route JSON 列。
async fn migrate_v69(pool: &SqlitePool) -> Result<()> {
    add_column_if_missing(pool, "servers", "route", "TEXT").await?;
    log::info!("[db] migration v69: added servers.route column");
    Ok(())
}

/// v69 → v70: OAuth 授权码重放撤销（上游 #2037）——oauth_codes.consumed_at
/// 标记列（消费过的 code 保留至过期供重放检测）+ oauth_tokens.consumed_at
/// （refresh 轮换时刻，供 30s 复用宽限期判定）。
async fn migrate_v70(pool: &SqlitePool) -> Result<()> {
    add_column_if_missing(pool, "oauth_codes", "consumed_at", "INTEGER").await?;
    add_column_if_missing(pool, "oauth_tokens", "consumed_at", "INTEGER").await?;
    log::info!("[db] migration v70: added oauth_codes.consumed_at + oauth_tokens.consumed_at");
    Ok(())
}

async fn migrate_v66(pool: &SqlitePool) -> Result<()> {
    let cols: Vec<String> =
        sqlx::query_scalar("SELECT name FROM pragma_table_info('groups')")
            .fetch_all(pool)
            .await?
            .into_iter()
            .map(|v: String| v)
            .collect();
    if !cols.iter().any(|x| x == "plugin_name") {
        sqlx::query("ALTER TABLE groups ADD COLUMN plugin_name TEXT")
            .execute(pool)
            .await?;
    }
    log::info!("[db] migration v66: added groups.plugin_name column");
    Ok(())
}

async fn migrate_v58(pool: &SqlitePool) -> Result<()> {
    // 上游 SkillPublication 同步：enabled（暂停/恢复发布）+ global（发布到
    // 全局端点，仅 admin 可改）。
    let cols = sqlx::query("PRAGMA table_info(skills)").fetch_all(pool).await?;
    let names: Vec<String> = cols
        .iter()
        .filter_map(|r| r.try_get::<String, _>("name").ok())
        .collect();
    if !names.iter().any(|x| x == "publication_enabled") {
        sqlx::query("ALTER TABLE skills ADD COLUMN publication_enabled INTEGER NOT NULL DEFAULT 1")
            .execute(pool)
            .await?;
    }
    if !names.iter().any(|x| x == "global_publish") {
        sqlx::query("ALTER TABLE skills ADD COLUMN global_publish INTEGER NOT NULL DEFAULT 0")
            .execute(pool)
            .await?;
    }
    log::info!("[db] migration v58: skills.publication_enabled + skills.global_publish");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 回归（2026-12-11 线上事故）：v48 的 DDL 在已打过 v48+ 版本戳的库上
    /// 永远不会重入，users.user_groups 缺失 → 所有用户查询报
    /// "no such column: user_groups"。repair_schema 必须每次启动自愈。
    #[tokio::test]
    async fn repair_schema_restores_missing_user_groups_column() {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .connect("sqlite::memory:")
            .await
            .expect("connect in-memory sqlite");
        run_pending(&pool).await.expect("run migrations");
        // 模拟「版本戳已超 v48 但列缺失」的库
        sqlx::query("ALTER TABLE users DROP COLUMN user_groups")
            .execute(&pool)
            .await
            .expect("drop column");
        repair_schema(&pool).await.expect("repair");
        let n: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM pragma_table_info('users') WHERE name = 'user_groups'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(n, 1, "repair_schema must re-add users.user_groups");
    }

    /// v60: 一等用户组两表 + 索引存在，列名正确。
    #[tokio::test]
    async fn migrate_v60_creates_user_group_tables() {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .connect("sqlite::memory:")
            .await
            .expect("connect in-memory sqlite");
        run_pending(&pool).await.expect("run migrations");

        for table in ["user_groups", "user_group_memberships"] {
            let n: i64 = sqlx::query_scalar(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name = ?",
            )
            .bind(table)
            .fetch_one(&pool)
            .await
            .unwrap();
            assert_eq!(n, 1, "table {table} must exist");
        }
        let idx: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND name='idx_user_group_memberships_group'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(idx, 1, "membership group index must exist");

        let group_cols: Vec<String> =
            sqlx::query("SELECT name FROM pragma_table_info('user_groups')")
                .fetch_all(&pool)
                .await
                .unwrap()
                .into_iter()
                .map(|r| r.get::<String, _>("name"))
                .collect();
        for c in ["name", "description", "created_at", "updated_at"] {
            assert!(group_cols.iter().any(|x| x == c), "user_groups missing {c}");
        }
        let member_cols: Vec<String> =
            sqlx::query("SELECT name FROM pragma_table_info('user_group_memberships')")
                .fetch_all(&pool)
                .await
                .unwrap()
                .into_iter()
                .map(|r| r.get::<String, _>("name"))
                .collect();
        for c in ["user_id", "group_name", "source", "granted_by", "created_at", "updated_at"] {
            assert!(member_cols.iter().any(|x| x == c), "memberships missing {c}");
        }
    }

    /// v61: server_tool_config.tags 列存在；删列后 repair_schema 自愈回来。
    #[tokio::test]
    async fn migrate_v61_adds_server_tool_config_tags() {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .connect("sqlite::memory:")
            .await
            .expect("connect in-memory sqlite");
        run_pending(&pool).await.expect("run migrations");
        let has: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM pragma_table_info('server_tool_config') WHERE name='tags'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(has, 1, "v61 must add server_tool_config.tags");
        sqlx::query("ALTER TABLE server_tool_config DROP COLUMN tags")
            .execute(&pool)
            .await
            .unwrap();
        repair_schema(&pool).await.expect("repair");
        let has: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM pragma_table_info('server_tool_config') WHERE name='tags'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(has, 1, "repair_schema must restore tags column");
    }

    /// v62: servers.graphql 列存在（上游 #1663 GraphQL 服务器类型）。
    #[tokio::test]
    async fn migrate_v62_adds_servers_graphql() {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .connect("sqlite::memory:")
            .await
            .expect("connect in-memory sqlite");
        run_pending(&pool).await.expect("run migrations");
        let has: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM pragma_table_info('servers') WHERE name='graphql'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(has, 1, "v62 must add servers.graphql");
    }

    /// v63: servers.proxy_skills 列存在（上游 #1787 proxySkills）。
    #[tokio::test]
    async fn migrate_v63_adds_servers_proxy_skills() {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .connect("sqlite::memory:")
            .await
            .expect("connect in-memory sqlite");
        run_pending(&pool).await.expect("run migrations");
        let has: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM pragma_table_info('servers') WHERE name='proxy_skills'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(has, 1, "v63 must add servers.proxy_skills");
    }

    /// v65：app_log 加 tool_name 列（#1876 工具归属）。
    #[tokio::test]
    async fn migrate_v65_adds_app_log_tool_name() {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .connect("sqlite::memory:")
            .await
            .expect("connect in-memory sqlite");
        run_pending(&pool).await.expect("run migrations");
        let has: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM pragma_table_info('app_log') WHERE name='tool_name'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(has, 1, "v65 must add app_log.tool_name");
    }

    /// repair_schema 自愈：两新表被删后必须重建（与 migrate_v60 共用 USER_GROUP_DDL）。
    #[tokio::test]
    async fn repair_schema_restores_missing_user_group_tables() {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .connect("sqlite::memory:")
            .await
            .expect("connect in-memory sqlite");
        run_pending(&pool).await.expect("run migrations");
        sqlx::query("DROP TABLE user_group_memberships").execute(&pool).await.unwrap();
        sqlx::query("DROP TABLE user_groups").execute(&pool).await.unwrap();
        repair_schema(&pool).await.expect("repair");
        for table in ["user_groups", "user_group_memberships"] {
            let n: i64 = sqlx::query_scalar(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name = ?",
            )
            .bind(table)
            .fetch_one(&pool)
            .await
            .unwrap();
            assert_eq!(n, 1, "repair_schema must restore {table}");
        }
    }

    /// v39: decision_history 表 + created_at 索引存在，且 run_pending 幂等。
    #[tokio::test]
    async fn migrate_v39_creates_decision_history_table_and_index() {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .connect("sqlite::memory:")
            .await
            .expect("connect in-memory sqlite");
        run_pending(&pool).await.expect("run migrations");
        assert_eq!(get_current_version(&pool).await.unwrap(), TARGET_VERSION);

        let cols: Vec<String> =
            sqlx::query("SELECT name FROM pragma_table_info('decision_history')")
                .fetch_all(&pool)
                .await
                .unwrap()
                .into_iter()
                .map(|r| r.get::<String, _>("name"))
                .collect();
        for c in [
            "id",
            "created_at",
            "decision_type",
            "state",
            "question",
            "options_json",
            "scores_json",
            "probabilities_json",
            "selected_index",
            "selected_option",
            "duration_ms",
            "source",
        ] {
            assert!(cols.iter().any(|x| x == c), "column {c} missing in {:?}", cols);
        }
        let idx: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND name='idx_decision_history_created'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(idx, 1, "created_at index missing");
        sqlx::query("INSERT INTO decision_history (id, created_at, decision_type, question, options_json, scores_json, probabilities_json, selected_index, selected_option) VALUES ('x','2026-01-01 00:00:00','choice','q','[]','[]','[]',0,'a')")
            .execute(&pool)
            .await
            .unwrap();
        let _: Vec<(String,)> = sqlx::query_as(
            "SELECT id FROM decision_history ORDER BY created_at DESC, id DESC LIMIT 1 OFFSET 0",
        )
        .fetch_all(&pool)
        .await
        .unwrap();
        run_pending(&pool).await.expect("re-run migrations idempotent");
    }

    /// v40: decision_history 复合排序索引 (created_at DESC, id DESC) 存在，
    /// 使历史分页与行数 prune 走索引范围扫描而非全表 temp B-tree 排序。
    #[tokio::test]
    async fn migrate_v40_creates_decision_history_composite_index() {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .connect("sqlite::memory:")
            .await
            .expect("connect in-memory sqlite");
        run_pending(&pool).await.expect("run migrations");
        let sql: String = sqlx::query_scalar(
            "SELECT sql FROM sqlite_master WHERE type='index' AND name='idx_decision_history_created_id'",
        )
        .fetch_one(&pool)
        .await
        .expect("composite index missing");
        assert!(sql.contains("created_at"), "index sql missing created_at: {sql}");
        assert!(sql.contains("id"), "index sql missing id tiebreak: {sql}");
        // Idempotent re-run.
        run_pending(&pool).await.expect("re-run migrations idempotent");
    }

    /// v29（全新安装修复）：fresh DB 直升 TARGET_VERSION 后 bearer_keys 必须是
    /// token 形态，且 bearer CRUD 端到端可用（round 11 发现的盲区——存量开发机
    /// 走遗留 sqlx 路径所以全绿，全新库此前必失败）。
    #[tokio::test]
    async fn fresh_db_bearer_keys_token_schema() {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .connect("sqlite::memory:")
            .await
            .expect("connect in-memory sqlite");

        run_pending(&pool).await.expect("run migrations");

        let cols: Vec<String> = sqlx::query("SELECT name FROM pragma_table_info('bearer_keys')")
            .fetch_all(&pool)
            .await
            .unwrap()
            .into_iter()
            .map(|r| r.get::<String, _>("name"))
            .collect();
        for c in ["token", "enabled", "access_type", "allowed_groups", "allowed_servers"] {
            assert!(cols.iter().any(|x| x == c), "missing col {} in {:?}", c, cols);
        }

        // bearer_key_service::create/find route through db::pool() (global,
        // requires the AppHandle-backed initialize) — exercise the same SQL
        // shape directly instead.
        sqlx::query(
            "INSERT INTO bearer_keys (id, name, token, enabled, access_type, allowed_groups, allowed_servers) \
             VALUES ('id1', 't', 'mcphub_test', 1, '', '[]', '[]')",
        )
        .execute(&pool)
        .await
        .expect("bearer_keys token-shape insert must succeed");
        let hit: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM bearer_keys WHERE token = 'mcphub_test'")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(hit, 1);
    }

    /// v30 迁移在全新库上应为 servers 表加 oauth 列、建出 oauth_upstream_tokens
    /// 表（可直插直查），并推进到 TARGET_VERSION；重跑幂等。
    #[tokio::test]
    async fn v30_oauth_upstream_schema() {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .connect("sqlite::memory:")
            .await
            .expect("connect in-memory sqlite");

        run_pending(&pool).await.expect("run migrations");

        let cols: Vec<String> = sqlx::query("SELECT name FROM pragma_table_info('servers')")
            .fetch_all(&pool)
            .await
            .unwrap()
            .into_iter()
            .map(|r| r.get::<String, _>("name"))
            .collect();
        assert!(cols.iter().any(|x| x == "oauth"), "servers.oauth missing in {:?}", cols);

        sqlx::query(
            "INSERT INTO oauth_upstream_tokens (server_name, status, updated_at) \
             VALUES ('srv', 'connected', 123)",
        )
        .execute(&pool)
        .await
        .expect("oauth_upstream_tokens insert must succeed");
        let status: String = sqlx::query_scalar(
            "SELECT status FROM oauth_upstream_tokens WHERE server_name = 'srv'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(status, "connected");

        // Idempotent: second run is a no-op.
        run_pending(&pool).await.expect("re-run migrations");
    }

    /// v30 修复自证：存量库若持有旧形态 oauth_upstream_tokens（无
    /// credentials_json 列），迁移必须重建出正确形状（否则 rmcp 凭据写入
    /// 全部 no such column）。
    #[tokio::test]
    async fn v30_repairs_legacy_oauth_upstream_tokens_shape() {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .connect("sqlite::memory:")
            .await
            .expect("connect in-memory sqlite");

        // Seed the legacy shape manually, then run migrations.
        sqlx::query(
            "CREATE TABLE oauth_upstream_tokens (\
                server_name TEXT PRIMARY KEY, issuer TEXT NOT NULL DEFAULT '', \
                status TEXT NOT NULL DEFAULT 'disabled')",
        )
        .execute(&pool)
        .await
        .expect("seed legacy table");
        run_pending(&pool).await.expect("run migrations");

        let cols: Vec<String> = sqlx::query("SELECT name FROM pragma_table_info('oauth_upstream_tokens')")
            .fetch_all(&pool)
            .await
            .unwrap()
            .into_iter()
            .map(|r| r.get::<String, _>("name"))
            .collect();
        for c in ["credentials_json", "pending_json", "error_message", "updated_at"] {
            assert!(cols.iter().any(|x| x == c), "missing col {} in {:?}", c, cols);
        }
        assert!(!cols.iter().any(|x| x == "issuer"), "legacy col issuer survived: {:?}", cols);

        // The rebuilt table accepts the rmcp-shaped write.
        sqlx::query(
            "INSERT INTO oauth_upstream_tokens (server_name, credentials_json, pending_json, status, updated_at) \
             VALUES ('srv', '{}', '{}', 'pending', 1)",
        )
        .execute(&pool)
        .await
        .expect("credentials_json write must succeed");
    }

    /// v32 修复迁移：存量库（已推进到 v31）持旧形态 oauth_upstream_tokens 时，
    /// run_pending 到 v32 必须重建出 credentials_json 形状。
    #[tokio::test]
    async fn v32_repairs_existing_db_legacy_shape() {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .connect("sqlite::memory:")
            .await
            .expect("connect in-memory sqlite");

        // Run to v31 only, then corrupt the table into the legacy shape.
        let _ = get_current_version(&pool).await.expect("init schema_version");
        for version in 1..=31 {
            apply_migration(&pool, version).await.expect("apply to v31");
            set_version(&pool, version).await.expect("set version");
        }
        sqlx::query("DROP TABLE oauth_upstream_tokens").execute(&pool).await.unwrap();
        sqlx::query(
            "CREATE TABLE oauth_upstream_tokens (server_name TEXT PRIMARY KEY, issuer TEXT NOT NULL DEFAULT '')",
        )
        .execute(&pool)
        .await
        .unwrap();

        run_pending(&pool).await.expect("run to v32");
        let cols: Vec<String> = sqlx::query("SELECT name FROM pragma_table_info('oauth_upstream_tokens')")
            .fetch_all(&pool)
            .await
            .unwrap()
            .into_iter()
            .map(|r| r.get::<String, _>("name"))
            .collect();
        assert!(cols.iter().any(|x| x == "credentials_json"), "cols {:?}", cols);
        assert!(!cols.iter().any(|x| x == "issuer"), "legacy issuer survived: {:?}", cols);
    }

    /// v31 迁移在全新库上应建出 OAuth Provider 三表（可直插直查），推进到
    /// TARGET_VERSION，且重跑幂等。
    #[tokio::test]
    async fn v31_oauth_provider_schema() {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .connect("sqlite::memory:")
            .await
            .expect("connect in-memory sqlite");

        run_pending(&pool).await.expect("run migrations");

        sqlx::query(
            "INSERT INTO oauth_clients (client_id, name, redirect_uris, created_at) \
             VALUES ('cid', 'Claude', '[\"http://127.0.0.1/cb\"]', 1)",
        )
        .execute(&pool)
        .await
        .expect("oauth_clients insert");
        sqlx::query(
            "INSERT INTO oauth_tokens (token_hash, client_id, expires_at) \
             VALUES ('h1', 'cid', 99)",
        )
        .execute(&pool)
        .await
        .expect("oauth_tokens insert");
        sqlx::query(
            "INSERT INTO oauth_codes (code_hash, client_id, expires_at) \
             VALUES ('c1', 'cid', 60)",
        )
        .execute(&pool)
        .await
        .expect("oauth_codes insert");

        let name: String =
            sqlx::query_scalar("SELECT name FROM oauth_clients WHERE client_id = 'cid'")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(name, "Claude");
        let cnt: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM oauth_tokens WHERE client_id='cid'")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(cnt, 1);

        // Idempotent: second run is a no-op.
        run_pending(&pool).await.expect("re-run migrations");
    }

    /// v21 迁移在全新库上应建出三张 RAG 表 + 全部查询索引，且版本号推进到
    /// TARGET_VERSION；重跑（run_pending 二次调用）应为幂等 no-op。
    #[tokio::test]
    async fn v21_creates_rag_tables_and_indexes() {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .connect("sqlite::memory:")
            .await
            .expect("connect in-memory sqlite");

        run_pending(&pool).await.expect("run migrations");

        let version: i64 =
            sqlx::query_scalar("SELECT version FROM schema_version WHERE id = 1")
                .fetch_one(&pool)
                .await
                .expect("read version");
        assert_eq!(version, TARGET_VERSION);

        // 表存在性
        for table in ["rag_tags", "rag_doc_tags", "rag_docs"] {
            let n: i64 = sqlx::query_scalar(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name=?",
            )
            .bind(table)
            .fetch_one(&pool)
            .await
            .unwrap();
            assert_eq!(n, 1, "table {} should exist", table);
        }
        // 旧表应已删除
        let old: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='rag_tag_stats'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(old, 0, "rag_tag_stats should be dropped");

        // 索引存在性（v21 新增 + 现有表补的查询索引）
        for idx in [
            "idx_rag_tags_file_count",
            "idx_rag_doc_tags_tag",
            "idx_rag_docs_name",
            "idx_rag_docs_uploaded_at",
            "idx_activity_log_created_at",
            "idx_activity_log_server",
            "idx_activity_log_tool",
            "idx_activity_log_status",
            "idx_app_log_created_at",
            "idx_builtin_prompts_name",
            "idx_builtin_resources_name",
            "idx_skills_status_dir_name",
            "idx_bearer_keys_created_at",
            // v22：app_log 级别 + 各业务表 created_at
            "idx_app_log_level",
            "idx_servers_created_at",
            "idx_groups_created_at",
            "idx_builtin_prompts_created_at",
            "idx_builtin_resources_created_at",
            "idx_skills_created_at",
            "idx_skill_exports_created_at",
            "idx_templates_created_at",
            "idx_server_tool_config_created_at",
            // v23：description 索引 + 遗漏点（uri 索引已删，见下方断言）。
            // 注意：在全新库上 bearer_keys.user_id / activity_log.key_id /
            // source_ip 列都存在（migrate_v1 建 bearer_keys 带 user_id，v9 重建
            // activity_log 带 key_id/source_ip），所以这三个索引应建出。
            "idx_servers_description",
            "idx_groups_description",
            "idx_builtin_prompts_description",
            "idx_builtin_resources_description",
            "idx_skills_description",
            "idx_bearer_keys_created_at",
            "idx_activity_log_key_id",
            "idx_activity_log_source_ip",
        ] {
            let n: i64 = sqlx::query_scalar(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND name=?",
            )
            .bind(idx)
            .fetch_one(&pool)
            .await
            .unwrap();
            assert_eq!(n, 1, "index {} should exist", idx);
        }
        // bearer_keys 在 v29 起为 token 形态（无 user_id 列），该索引只在
        // 列存在（legacy 形态）时才应有。
        let has_uid: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM pragma_table_info('bearer_keys') WHERE name='user_id'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        if has_uid > 0 {
            let n: i64 = sqlx::query_scalar(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND name='idx_bearer_keys_user_id'",
            )
            .fetch_one(&pool)
            .await
            .unwrap();
            assert_eq!(n, 1, "idx_bearer_keys_user_id should exist when user_id column exists");
        }

        // v23：uri 索引应已删除（v21 建过，v23 DROP）
        let uri_idx: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND name='idx_builtin_resources_uri'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(uri_idx, 0, "idx_builtin_resources_uri should be dropped in v23");

        // 幂等：再跑一次不报错也不改版本
        run_pending(&pool).await.expect("re-run migrations (idempotent)");

        // v22：rag_tags.created_at 列存在且可写入
        sqlx::query("INSERT INTO rag_tags (tag, file_count, created_at) VALUES ('probe', 1, '123')")
            .execute(&pool)
            .await
            .expect("insert rag_tags with created_at");
        let created: String = sqlx::query_scalar("SELECT created_at FROM rag_tags WHERE tag='probe'")
            .fetch_one(&pool)
            .await
            .expect("read created_at");
        assert_eq!(created, "123");
    }

    /// v23 的列守卫回归：模拟旧 sqlx 迁移 0002 重建的 `bearer_keys`（带 token、
    /// 不带 user_id）+ 旧版 `activity_log`（无 key_id/source_ip），重跑 v23 应
    /// 跳过缺失列的索引、其余索引照建、迁移整体成功（不 fatal）。
    ///
    /// 复现原 bug：无条件 `CREATE INDEX ON bearer_keys(user_id)` 在没有 user_id
    /// 列时返回 `no such column: user_id`，让 `migrate_v23` Err → DB 初始化
    /// fatal。列守卫后应只 warn 跳过。
    #[tokio::test]
    async fn v23_skips_indexes_on_missing_columns() {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .connect("sqlite::memory:")
            .await
            .expect("connect in-memory sqlite");
        run_pending(&pool).await.expect("run migrations to v23");

        // 重建成旧 schema：bearer_keys 无 user_id（0002_schema_fix 的形状），
        // activity_log 无 key_id/source_ip（v9 之前的旧 user_id/action 形状）。
        sqlx::query("DROP TABLE bearer_keys").execute(&pool).await.unwrap();
        sqlx::query(
            "CREATE TABLE bearer_keys (
                id TEXT PRIMARY KEY, name TEXT NOT NULL, token TEXT NOT NULL UNIQUE,
                enabled INTEGER NOT NULL DEFAULT 1, access_type TEXT NOT NULL DEFAULT 'all',
                allowed_groups TEXT NOT NULL DEFAULT '[]', allowed_servers TEXT NOT NULL DEFAULT '[]',
                created_at TEXT NOT NULL DEFAULT (datetime('now'))
            )",
        )
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query("DROP TABLE activity_log").execute(&pool).await.unwrap();
        sqlx::query(
            "CREATE TABLE activity_log (
                id TEXT PRIMARY KEY, user_id TEXT, action TEXT NOT NULL, resource TEXT NOT NULL,
                detail TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now'))
            )",
        )
        .execute(&pool)
        .await
        .unwrap();

        // 删除 v23 可能已建的这三个索引，模拟"列刚被丢掉、索引待重跑"。
        for idx in [
            "idx_bearer_keys_user_id",
            "idx_activity_log_key_id",
            "idx_activity_log_source_ip",
        ] {
            sqlx::query(sqlx::AssertSqlSafe(&*format!("DROP INDEX IF EXISTS {}", idx)))
                .execute(&pool)
                .await
                .unwrap();
        }

        // 回退版本号到 v22，重跑 pending（=重跑 v23）。
        sqlx::query("UPDATE schema_version SET version = 22 WHERE id = 1")
            .execute(&pool)
            .await
            .unwrap();
        run_pending(&pool).await.expect("v23 must not fatal on missing columns");

        // 缺失列的索引应被跳过（不存在）。
        for idx in [
            "idx_bearer_keys_user_id",
            "idx_activity_log_key_id",
            "idx_activity_log_source_ip",
        ] {
            let n: i64 = sqlx::query_scalar(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND name=?",
            )
            .bind(idx)
            .fetch_one(&pool)
            .await
            .unwrap();
            assert_eq!(n, 0, "{} should be skipped (column absent)", idx);
        }
        // 其余 v23 索引（description）仍应正常建出。
        let n: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND name='idx_servers_description'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(n, 1, "idx_servers_description should still be created");
        // 版本号应推进到 v23。
        let v: i64 = sqlx::query_scalar("SELECT version FROM schema_version WHERE id=1")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(v, TARGET_VERSION);
    }

    /// 标签计数语义冒烟：直接驱动 rag_tags/rag_doc_tags 模拟 upsert/remove
    /// 的 SQL 形状 —— 计数随关联行增减，减到 0 的标签行删除。
    /// （upsert_doc_sql/remove_doc_sql 走全局 DB_POOL 无法单测，这里覆盖
    /// 它们执行的 SQL 语义本身。）
    #[tokio::test]
    async fn tag_count_semantics_decrement_to_zero_deletes() {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .connect("sqlite::memory:")
            .await
            .expect("connect in-memory sqlite");
        run_pending(&pool).await.expect("run migrations");

        // 模拟两个文档带上同一标签 a + 一个文档带标签 b
        for (doc, tags) in [("d1", vec!["a"]), ("d2", vec!["a", "b"])] {
            for t in tags {
                sqlx::query("INSERT INTO rag_doc_tags (doc_id, tag) VALUES (?, ?)")
                    .bind(doc)
                    .bind(t)
                    .execute(&pool)
                    .await
                    .unwrap();
                sqlx::query(
                    "INSERT INTO rag_tags (tag, file_count) VALUES (?, 1) \
                     ON CONFLICT(tag) DO UPDATE SET file_count = file_count + 1",
                )
                .bind(t)
                .execute(&pool)
                .await
                .unwrap();
            }
        }
        let count: i64 = sqlx::query_scalar("SELECT file_count FROM rag_tags WHERE tag='a'")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(count, 2);

        // 删除 d1：a 计数 -1（还剩 1，行保留）；再删 d2：a、b 都归零 -> 行删除
        for doc in ["d1", "d2"] {
            let old_tags: Vec<String> =
                sqlx::query_scalar("SELECT tag FROM rag_doc_tags WHERE doc_id = ?")
                    .bind(doc)
                    .fetch_all(&pool)
                    .await
                    .unwrap();
            for t in old_tags {
                sqlx::query("UPDATE rag_tags SET file_count = file_count - 1 WHERE tag = ?")
                    .bind(&t)
                    .execute(&pool)
                    .await
                    .unwrap();
                sqlx::query("DELETE FROM rag_tags WHERE tag = ? AND file_count <= 0")
                    .bind(&t)
                    .execute(&pool)
                    .await
                    .unwrap();
            }
            sqlx::query("DELETE FROM rag_doc_tags WHERE doc_id = ?")
                .bind(doc)
                .execute(&pool)
                .await
                .unwrap();
        }
        let remaining: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM rag_tags")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(remaining, 0, "zero-count tags must be deleted");
    }

    /// v24：FTS5 表应建出（7 张），重跑 run_pending 幂等；backup_before_migration
    /// 在有待迁移时产出 .bak、升级完成后不再生成（不覆盖既有备份）。
    /// VACUUM INTO 无法对 :memory: 库外的句柄语义做覆盖——这里用临时文件库。
    #[tokio::test]
    async fn v24_creates_fts_tables_and_backup_semantics() {
        let dir = std::env::temp_dir().join(format!("mcphub_v24_test_{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let db_path = dir.join("mcphub.db");
        let bak_path = db_path.with_extension("db.bak");
        let _ = std::fs::remove_file(&db_path);
        let _ = std::fs::remove_file(&bak_path);

        let db_url = format!("sqlite://{}?mode=rwc", db_path.display());
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .connect(&db_url)
            .await
            .expect("connect file sqlite");

        // 有待迁移 → 备份生成（文件型快照）
        assert!(has_pending(&pool).await.unwrap(), "fresh db must have pending migrations");
        backup_before_migration(&pool, &db_path).await.expect("pre-migration backup");
        assert!(bak_path.exists(), "backup file should exist when migrations pending");

        run_pending(&pool).await.expect("run migrations to v24");

        // v24 FTS5 表存在性（7 张）
        for table in [
            "fts_servers",
            "fts_groups",
            "fts_rag_docs",
            "fts_skills",
            "fts_prompts",
            "fts_resources",
            "fts_app_log",
        ] {
            let n: i64 = sqlx::query_scalar(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name=?",
            )
            .bind(table)
            .fetch_one(&pool)
            .await
            .unwrap();
            assert_eq!(n, 1, "FTS table {} should exist", table);
        }

        let version: i64 = sqlx::query_scalar("SELECT version FROM schema_version WHERE id = 1")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(version, TARGET_VERSION);

        // 无待迁移 → 备份 no-op（删除 bak 后不应重新生成）
        assert!(!has_pending(&pool).await.unwrap(), "no pending after v24");
        std::fs::remove_file(&bak_path).unwrap();
        backup_before_migration(&pool, &db_path).await.expect("no-op when up to date");
        assert!(!bak_path.exists(), "backup must NOT be recreated when up to date");

        // 幂等：重跑 run_pending 不报错、版本不变
        run_pending(&pool).await.expect("re-run migrations (idempotent)");
        let version2: i64 = sqlx::query_scalar("SELECT version FROM schema_version WHERE id = 1")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(version2, TARGET_VERSION);

        // MATCH 冒烟：FTS5 表可插入并查询（词元由 fts_service 生成，此处直插）
        sqlx::query("INSERT INTO fts_servers (ref_id, zh, py, ini) VALUES ('demo', '数据库', 'shujuku', 'sjk')")
            .execute(&pool)
            .await
            .unwrap();
        let hit: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM fts_servers WHERE fts_servers MATCH ?",
        )
        .bind("py:shu*")
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(hit, 1, "prefix query on py column should match");
        // 按行删除（FTS5 无 UPDATE，同步语义依赖 rowid 删除）
        let rowid: i64 = sqlx::query_scalar("SELECT rowid FROM fts_servers WHERE ref_id='demo'")
            .fetch_one(&pool)
            .await
            .unwrap();
        sqlx::query("DELETE FROM fts_servers WHERE rowid = ?")
            .bind(rowid)
            .execute(&pool)
            .await
            .unwrap();
        let left: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM fts_servers")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(left, 0, "row delete via rowid should work");

        pool.close().await;
        let _ = std::fs::remove_file(&db_path);
        let _ = std::fs::remove_file(&bak_path);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// v34（#1340 分组指令）：fresh DB 直升 TARGET_VERSION 后 groups 表必须
    /// 带 instructions 列，且可直插直查；重跑幂等。
    #[tokio::test]
    async fn v34_group_instructions_column() {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .connect("sqlite::memory:")
            .await
            .expect("connect in-memory sqlite");

        run_pending(&pool).await.expect("run migrations");

        let cols: Vec<String> = sqlx::query("SELECT name FROM pragma_table_info('groups')")
            .fetch_all(&pool)
            .await
            .unwrap()
            .into_iter()
            .map(|r| r.get::<String, _>("name"))
            .collect();
        assert!(cols.iter().any(|x| x == "instructions"), "groups.instructions missing in {:?}", cols);

        sqlx::query(
            "INSERT INTO groups (id, name, description, instructions, servers) \
             VALUES ('g1', 'grp', 'd', 'be nice', '[]')",
        )
        .execute(&pool)
        .await
        .expect("groups insert with instructions must succeed");
        let instr: Option<String> = sqlx::query_scalar(
            "SELECT instructions FROM groups WHERE id = 'g1'")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(instr.as_deref(), Some("be nice"));

        // Idempotent: re-running pending migrations must not fail.
        run_pending(&pool).await.expect("re-run migrations idempotent");
    }

    /// v35（#1343 工具隐藏参数）：fresh DB 直升 TARGET_VERSION 后
    /// server_tool_config 必须带 hidden_params 列，且可直插直查；重跑幂等。
    #[tokio::test]
    async fn v35_tool_hidden_params_column() {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .connect("sqlite::memory:")
            .await
            .expect("connect in-memory sqlite");

        run_pending(&pool).await.expect("run migrations");

        let cols: Vec<String> = sqlx::query("SELECT name FROM pragma_table_info('server_tool_config')")
            .fetch_all(&pool)
            .await
            .unwrap()
            .into_iter()
            .map(|r| r.get::<String, _>("name"))
            .collect();
        assert!(cols.iter().any(|x| x == "hidden_params"), "hidden_params missing in {:?}", cols);

        sqlx::query(
            "INSERT INTO server_tool_config (id, server_name, item_type, item_name, enabled, hidden_params) \
             VALUES ('c1', 'srv', 'tool', 't1', 1, '[\"a\"]')",
        )
        .execute(&pool)
        .await
        .expect("insert with hidden_params must succeed");
        let hp: Option<String> = sqlx::query_scalar(
            "SELECT hidden_params FROM server_tool_config WHERE id = 'c1'")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(hp.as_deref(), Some("[\"a\"]"));

        // Idempotent: re-running pending migrations must not fail.
        run_pending(&pool).await.expect("re-run migrations idempotent");
    }

    /// v37（#1384 on-demand 工具快照）：fresh DB 直升 TARGET_VERSION 后
    /// capability_snapshots 表必须存在且可直插直查；重跑幂等。
    #[tokio::test]
    async fn v37_capability_snapshots_table() {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .connect("sqlite::memory:")
            .await
            .expect("connect in-memory sqlite");

        run_pending(&pool).await.expect("run migrations");

        sqlx::query(
            "INSERT INTO capability_snapshots (server_name, tools_json, updated_at) \
             VALUES ('od', '[{\"name\":\"t1\"}]', '2026-10-26T00:00:00Z')",
        )
        .execute(&pool)
        .await
        .expect("capability_snapshots insert must succeed");
        let tools: String = sqlx::query_scalar(
            "SELECT tools_json FROM capability_snapshots WHERE server_name = 'od'")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(tools, "[{\"name\":\"t1\"}]");

        // Idempotent: re-running pending migrations must not fail.
        run_pending(&pool).await.expect("re-run migrations idempotent");
    }

    /// v38（#1413 bearer exclude scope）：fresh DB 直升 TARGET_VERSION 后
    /// bearer_keys 必须带 excluded_groups / excluded_servers 两列（默认 '[]'），
    /// 可直插直查；重跑幂等。
    #[tokio::test]
    async fn v38_bearer_keys_exclude_columns() {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .connect("sqlite::memory:")
            .await
            .expect("connect in-memory sqlite");

        run_pending(&pool).await.expect("run migrations");

        sqlx::query(
            "INSERT INTO bearer_keys (id, name, token, enabled, access_type, allowed_groups, allowed_servers, excluded_groups, excluded_servers) \
             VALUES ('ex1', 'exclude-key', 'mcphub_x', 1, 'exclude', '[]', '[]', '[\"g1\"]', '[\"srv-a\"]')",
        )
        .execute(&pool)
        .await
        .expect("insert with exclusions must succeed");
        // Default-path insert: omitted exclusion columns fall back to '[]'.
        sqlx::query(
            "INSERT INTO bearer_keys (id, name, token, enabled, access_type, allowed_groups, allowed_servers) \
             VALUES ('ex2', 'plain-key', 'mcphub_y', 1, 'all', '[]', '[]')",
        )
        .execute(&pool)
        .await
        .expect("insert without exclusion columns must succeed");

        let (eg, es): (String, String) = sqlx::query_as(
            "SELECT excluded_groups, excluded_servers FROM bearer_keys WHERE id = 'ex1'")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(eg, "[\"g1\"]");
        assert_eq!(es, "[\"srv-a\"]");

        let (eg2, es2): (String, String) = sqlx::query_as(
            "SELECT excluded_groups, excluded_servers FROM bearer_keys WHERE id = 'ex2'")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(eg2, "[]", "column default must be '[]'");
        assert_eq!(es2, "[]", "column default must be '[]'");

        // Idempotent: re-running pending migrations must not fail.
        run_pending(&pool).await.expect("re-run migrations idempotent");
    }

    /// repair_schema 的目标场景：DB 已盖 37 戳但 capability_snapshots 缺
    /// fingerprint 列（中间构建）——repair 必须补列且可写入；表整体缺失时
    /// 也必须自愈建表而非启动失败。
    /// repair_schema 的目标场景：DB 已盖 37 戳但 capability_snapshots 缺
    /// fingerprint 列（中间构建）——repair 必须补列且可写入；表整体缺失时
    /// 也必须自愈建表而非启动失败。
    #[tokio::test]
    async fn repair_schema_rolls_back_v38_bearer_hash_residue() {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .connect("sqlite::memory:")
            .await
            .expect("connect in-memory sqlite");
        run_pending(&pool).await.expect("run migrations");

        // Simulate the reverted v38 state: hash columns + sentinel rows.
        sqlx::query("ALTER TABLE bearer_keys ADD COLUMN token_hash TEXT").execute(&pool).await.unwrap();
        sqlx::query("ALTER TABLE bearer_keys ADD COLUMN token_prefix TEXT").execute(&pool).await.unwrap();
        sqlx::query(
            "INSERT INTO bearer_keys (id, name, token, token_hash, token_prefix, enabled, access_type, allowed_groups, allowed_servers) \
             VALUES ('h1', 'hashed', 'hashed:h1', 'deadbeef', 'mcph', 1, 'all', '[]', '[]')",
        ).execute(&pool).await.unwrap();
        sqlx::query(
            "INSERT INTO bearer_keys (id, name, token, enabled, access_type, allowed_groups, allowed_servers) \
             VALUES ('ok1', 'plain', 'mcphub_plain', 1, 'all', '[]', '[]')",
        ).execute(&pool).await.unwrap();
        set_version(&pool, 38).await.unwrap();

        repair_schema(&pool).await.expect("repair must succeed");

        let v: i64 = sqlx::query_scalar("SELECT version FROM schema_version WHERE id = 1")
            .fetch_one(&pool).await.unwrap();
        assert_eq!(v, 37, "version rewound to 37");
        let cols: Vec<String> = sqlx::query("SELECT name FROM pragma_table_info('bearer_keys')")
            .fetch_all(&pool).await.unwrap()
            .into_iter().map(|r| r.get::<String, _>("name")).collect();
        assert!(!cols.iter().any(|c| c == "token_hash" || c == "token_prefix"));
        let remaining: Vec<String> = sqlx::query("SELECT id FROM bearer_keys")
            .fetch_all(&pool).await.unwrap()
            .into_iter().map(|r| r.get::<String, _>("id")).collect();
        assert_eq!(remaining, vec!["ok1".to_string()], "only usable plaintext rows survive");

        // Idempotent: re-run at 37 must be a no-op.
        repair_schema(&pool).await.expect("re-repair idempotent");
        assert_eq!(
            sqlx::query_scalar::<_, i64>("SELECT version FROM schema_version WHERE id = 1")
                .fetch_one(&pool).await.unwrap(),
            37
        );
    }

    /// Real residue shape (regression for the in-session re-apply fix): a DB
    /// stamped 38 by the reverted hash build has hash columns but NO
    /// excluded_* columns (v38 of that era was the hash migration, not the
    /// exclude-scope migration). db::initialize runs run_pending() (38>=38,
    /// no-op) BEFORE repair_schema(), so repair must re-apply v38 itself —
    /// otherwise every bearer-key query fails with "no such column" for the
    /// whole session.
    #[tokio::test]
    async fn repair_schema_reapplies_v38_on_hash_residue_without_exclude_columns() {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .connect("sqlite::memory:")
            .await
            .expect("connect in-memory sqlite");
        run_pending(&pool).await.expect("run migrations");

        // Reshape to the genuine residue form: drop the exclude columns the
        // current v38 added, add the hash-era columns, stamp 38.
        sqlx::query("ALTER TABLE bearer_keys DROP COLUMN excluded_groups").execute(&pool).await.unwrap();
        sqlx::query("ALTER TABLE bearer_keys DROP COLUMN excluded_servers").execute(&pool).await.unwrap();
        sqlx::query("ALTER TABLE bearer_keys ADD COLUMN token_hash TEXT").execute(&pool).await.unwrap();
        sqlx::query("ALTER TABLE bearer_keys ADD COLUMN token_prefix TEXT").execute(&pool).await.unwrap();
        sqlx::query(
            "INSERT INTO bearer_keys (id, name, token, token_hash, token_prefix, enabled, access_type, allowed_groups, allowed_servers) \
             VALUES ('h1', 'hashed', 'hashed:h1', 'deadbeef', 'mcph', 1, 'all', '[]', '[]')",
        ).execute(&pool).await.unwrap();
        sqlx::query(
            "INSERT INTO bearer_keys (id, name, token, enabled, access_type, allowed_groups, allowed_servers) \
             VALUES ('ok1', 'plain', 'mcphub_plain', 1, 'all', '[]', '[]')",
        ).execute(&pool).await.unwrap();
        set_version(&pool, 38).await.unwrap();

        repair_schema(&pool).await.expect("repair must succeed");

        // The exclude columns must exist IN THIS SESSION (re-applied by repair).
        let cols: Vec<String> = sqlx::query("SELECT name FROM pragma_table_info('bearer_keys')")
            .fetch_all(&pool).await.unwrap()
            .into_iter().map(|r| r.get::<String, _>("name")).collect();
        assert!(cols.iter().any(|c| c == "excluded_groups"), "excluded_groups re-applied in-session");
        assert!(cols.iter().any(|c| c == "excluded_servers"), "excluded_servers re-applied in-session");
        assert!(!cols.iter().any(|c| c == "token_hash" || c == "token_prefix"));
        // A full column-list SELECT (the shape bearer_key_service uses) works,
        // and the usable plaintext row survived the residue cleanup.
        let row: (String, String, String) = sqlx::query_as(
            "SELECT id, excluded_groups, excluded_servers FROM bearer_keys WHERE id = 'ok1'",
        )
        .fetch_one(&pool).await.unwrap();
        assert_eq!(row.0, "ok1");
        assert_eq!(
            sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM bearer_keys")
                .fetch_one(&pool).await.unwrap(),
            1,
            "hashed sentinel row removed, plaintext row survives"
        );
    }

    #[tokio::test]
    async fn repair_schema_fixes_stamped_v37_without_fingerprint() {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .connect("sqlite::memory:")
            .await
            .expect("connect in-memory sqlite");

        // Simulate the intermediate build: table WITHOUT fingerprint column,
        // version stamp already at TARGET_VERSION (no pending migrations).
        sqlx::query(
            "CREATE TABLE IF NOT EXISTS schema_version (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                version INTEGER NOT NULL DEFAULT 0,
                updated_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
            )",
        )
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            "CREATE TABLE capability_snapshots (
                server_name TEXT PRIMARY KEY,
                tools_json  TEXT NOT NULL,
                updated_at  TEXT NOT NULL DEFAULT ''
            )",
        )
        .execute(&pool)
        .await
        .unwrap();
        set_version(&pool, TARGET_VERSION).await.unwrap();
        assert_eq!(get_current_version(&pool).await.unwrap(), TARGET_VERSION);

        repair_schema(&pool).await.expect("repair must succeed");

        let has_fp: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM pragma_table_info('capability_snapshots') WHERE name = 'fingerprint'")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(has_fp, 1, "fingerprint column must be added by repair");
        sqlx::query(
            "INSERT INTO capability_snapshots (server_name, tools_json, fingerprint, updated_at) \
             VALUES ('od', '[]', 'v1:ab:cd', '2026-10-26T00:00:00Z')",
        )
        .execute(&pool)
        .await
        .expect("snapshot save must work after repair");

        // Idempotent: repair on a healthy DB is a no-op.
        repair_schema(&pool).await.expect("re-repair idempotent");
    }

    #[tokio::test]
    async fn repair_schema_creates_missing_table() {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .connect("sqlite::memory:")
            .await
            .expect("connect in-memory sqlite");
        run_pending(&pool).await.expect("run migrations");
        sqlx::query("DROP TABLE capability_snapshots").execute(&pool).await.unwrap();
        set_version(&pool, TARGET_VERSION).await.unwrap();

        repair_schema(&pool).await.expect("repair must recreate the table");

        sqlx::query(
            "INSERT INTO capability_snapshots (server_name, tools_json, fingerprint, updated_at) \
             VALUES ('od', '[]', '', '2026-10-26T00:00:00Z')",
        )
        .execute(&pool)
        .await
        .expect("snapshot save must work after table recreation");
    }

    /// v42（origin #1507 服务器标签）：fresh DB 直升 TARGET_VERSION 后
    /// servers 必须带 tags 列（NULL = untagged），可直插直查；重跑幂等。
    #[tokio::test]
    async fn v42_servers_tags_column() {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .connect("sqlite::memory:")
            .await
            .expect("connect in-memory sqlite");

        run_pending(&pool).await.expect("run migrations");

        sqlx::query("INSERT INTO servers (id, name) VALUES ('t-id', 't')")
            .execute(&pool)
            .await
            .expect("insert without tags (untagged) must succeed");
        let tags: Option<String> = sqlx::query_scalar("SELECT tags FROM servers WHERE id = 't-id'")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(tags, None);

        sqlx::query("UPDATE servers SET tags = ? WHERE id = 't-id'")
            .bind(r#"["Frontend","data-etl"]"#)
            .execute(&pool)
            .await
            .expect("tags write must succeed");
        let tags: String = sqlx::query_scalar("SELECT tags FROM servers WHERE id = 't-id'")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(tags, r#"["Frontend","data-etl"]"#);

        // Idempotent skip branch: rewind the version stamp and re-run —
        // migrate_v42 must detect the existing column and skip the ALTER
        // (a bare re-run at TARGET_VERSION would be a no-op and prove
        // nothing about the pragma guard).
        set_version(&pool, TARGET_VERSION - 1).await.unwrap();
        run_pending(&pool).await.expect("re-run migrations idempotent");
        let version: i64 = sqlx::query_scalar("SELECT version FROM schema_version WHERE id = 1")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(version, TARGET_VERSION);
        // Column still intact after the skip-path re-run.
        let tags: String = sqlx::query_scalar("SELECT tags FROM servers WHERE id = 't-id'")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(tags, r#"["Frontend","data-etl"]"#);
    }

    /// v43: cleanup_runs 表存在（kind 主键 + finished_at + summary），
    /// 且 run_pending 幂等。
    #[tokio::test]
    async fn migrate_v43_creates_cleanup_runs_table() {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .connect("sqlite::memory:")
            .await
            .expect("connect in-memory sqlite");
        run_pending(&pool).await.expect("run migrations");
        assert_eq!(get_current_version(&pool).await.unwrap(), TARGET_VERSION);

        let cols: Vec<String> =
            sqlx::query("SELECT name FROM pragma_table_info('cleanup_runs')")
                .fetch_all(&pool)
                .await
                .unwrap()
                .into_iter()
                .map(|r| r.get::<String, _>("name"))
                .collect();
        for c in ["kind", "finished_at", "summary"] {
            assert!(cols.iter().any(|x| x == c), "column {c} missing in {:?}", cols);
        }
        // Upsert semantics: same kind updates in place.
        for finished in ["2026-01-01T00:00:00Z", "2026-01-02T00:00:00Z"] {
            sqlx::query(
                "INSERT INTO cleanup_runs (kind, finished_at, summary) VALUES ('periodic', ?1, 's')
                 ON CONFLICT(kind) DO UPDATE SET finished_at = excluded.finished_at",
            )
            .bind(finished)
            .execute(&pool)
            .await
            .unwrap();
        }
        let (n, at): (i64, String) =
            sqlx::query_as("SELECT COUNT(*), MAX(finished_at) FROM cleanup_runs")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(n, 1);
        assert_eq!(at, "2026-01-02T00:00:00Z");
        run_pending(&pool).await.expect("re-run migrations idempotent");
    }
}

/// v59：oauth_approvals PK = (client_id, scope, resource) 且存量行回填 resource=''。
#[tokio::test]
async fn migrate_v59_adds_resource_to_oauth_approvals_pk() {
    let pool = sqlx::sqlite::SqlitePoolOptions::new()
        .connect("sqlite::memory:")
        .await
        .expect("connect in-memory sqlite");
    run_pending(&pool).await.expect("run migrations");
    assert_eq!(get_current_version(&pool).await.unwrap(), TARGET_VERSION);

    // PK 三列（pragma_table_info 的 pk 序号 1/2/3）
    let pk: Vec<String> = sqlx::query(
        "SELECT name FROM pragma_table_info('oauth_approvals') WHERE pk > 0 ORDER BY pk",
    )
    .fetch_all(&pool)
    .await
    .unwrap()
    .into_iter()
    .map(|r| r.get::<String, _>("name"))
    .collect();
    assert_eq!(
        pk,
        vec!["client_id", "scope", "resource"],
        "PK must be (client_id, scope, resource)"
    );

    // 存量/缺省行 resource=''（走 DEFAULT ''）
    sqlx::query("INSERT INTO oauth_approvals (client_id, scope) VALUES ('c1','s1')")
        .execute(&pool)
        .await
        .unwrap();
    let resource: String = sqlx::query_scalar(
        "SELECT resource FROM oauth_approvals WHERE client_id='c1' AND scope='s1'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(resource, "", "legacy rows must backfill resource=''");

    // 同一 (client_id, scope) 在不同 resource 下可共存（PK 已含 resource 维度）
    sqlx::query("INSERT INTO oauth_approvals (client_id, scope, resource) VALUES ('c1','s1','http://h/mcp/a')")
        .execute(&pool)
        .await
        .expect("same client+scope under a different resource must insert");
}
