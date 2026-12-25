fn main() {
    aggregate_servers_catalog();
    tauri_build::build()
}

/// T20.9（origin #1994 mirror）：aggregate the per-server catalog files in
/// `runtimes/servers/` into a single `servers.json` in OUT_DIR, which
/// `market_service` / `models::market` embed via `include_str!`.
///
/// Mirrors upstream `scripts/build-servers.js` semantics:
/// - files sorted by name (upstream uses JS localeCompare; catalog filenames
///   are ASCII so a byte sort is order-equivalent),
/// - key = filename minus `.json`,
/// - **case-insensitive key collision is a hard build error** (never silently
///   overwrite — a collision would silently drop a market entry),
/// - each file must parse as a JSON object.
///
/// The aggregated artifact is a build product: it is gitignored and never
/// committed. Incremental syncs copy upstream `servers/<name>.json` files
/// byte-for-byte into the directory; cargo reruns this aggregation whenever
/// any file under `runtimes/servers` changes.
fn aggregate_servers_catalog() {
    let manifest_dir = std::env::var("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR");
    let servers_dir = std::path::Path::new(&manifest_dir).join("runtimes/servers");
    println!("cargo:rerun-if-changed={}", servers_dir.display());

    let out_dir = std::env::var("OUT_DIR").expect("OUT_DIR");
    let out_path = std::path::Path::new(&out_dir).join("servers.json");

    let entries: Vec<_> = match std::fs::read_dir(&servers_dir) {
        Ok(rd) => rd
            .filter_map(|e| e.ok())
            .filter(|e| {
                e.path().is_file() && e.path().extension().and_then(|x| x.to_str()) == Some("json")
            })
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect(),
        Err(e) => panic!(
            "servers catalog directory missing ({}): {e}",
            servers_dir.display()
        ),
    };

    let mut names = entries;
    names.sort();

    let mut catalog = serde_json::Map::new();
    let mut seen_lower: std::collections::HashMap<String, String> =
        std::collections::HashMap::new();

    for filename in &names {
        let key = filename
            .strip_suffix(".json")
            .expect("catalog filename must end in .json");
        let lower = key.to_lowercase();
        if let Some(existing) = seen_lower.get(&lower) {
            panic!(
                "case-insensitive server key collision: \"{key}\" conflicts with \"{existing}\""
            );
        }
        seen_lower.insert(lower, key.to_string());

        let raw = std::fs::read_to_string(servers_dir.join(filename))
            .unwrap_or_else(|e| panic!("read servers/{filename}: {e}"));
        let parsed: serde_json::Value = serde_json::from_str(&raw)
            .unwrap_or_else(|e| panic!("invalid JSON in servers/{filename}: {e}"));
        if !parsed.is_object() {
            panic!("servers/{filename} must contain a JSON object");
        }
        catalog.insert(key.to_string(), parsed);
    }

    let aggregated = serde_json::Value::Object(catalog);
    std::fs::write(&out_path, aggregated.to_string())
        .unwrap_or_else(|e| panic!("write aggregated catalog to {}: {e}", out_path.display()));
}
