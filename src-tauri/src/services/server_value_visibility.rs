//! Server env/header value visibility (origin #1646, desktop semantics).
//!
//! Values echo verbatim unless explicitly hidden: keys listed in
//! `ServerConfig::visible_values` are echoed back on command egress; when
//! `visible_values` is unset (legacy rows / default), ALL keys echo. Keys
//! outside an explicit list are stripped (values removed, key names reported
//! via `hiddenValues`) and can be re-revealed per-demand via the eye button.
//! On save, the client does not re-send hidden plaintext —
//! it sends key lists (`retainValues`/`removeValues`/`expectedVisibleValues`/
//! `hiddenValues`) and the hub merges stored values back in.

use std::collections::HashMap;

use crate::models::server::{ServerConfig, ServerValueKeys};

pub const SERVER_VALUE_FIELDS: [&str; 2] = ["env", "headers"];

fn keys_of(field: &str, keys: &Option<ServerValueKeys>) -> Vec<String> {
    match keys {
        Some(k) => match field {
            "env" => k.env.clone().unwrap_or_default(),
            _ => k.headers.clone().unwrap_or_default(),
        },
        None => Vec::new(),
    }
}

/// Keys of `config.field` that are allowed to be echoed verbatim.
/// `visible_values: None`（旧数据/未设置）→ 全部键可见（回显明文）；
/// 显式 `Some(list)` → 仅列表内键可见，其余脱敏为 hiddenValues。
pub fn visible_server_value_keys(config: &ServerConfig, field: &str) -> Vec<String> {
    match &config.visible_values {
        None => values_of(config, field).into_keys().collect(),
        Some(k) => match field {
            "env" => k.env.clone().unwrap_or_default(),
            _ => k.headers.clone().unwrap_or_default(),
        },
    }
}

fn values_of(config: &ServerConfig, field: &str) -> HashMap<String, String> {
    match field {
        "env" => config.env.clone().unwrap_or_default(),
        _ => config.headers.clone().unwrap_or_default(),
    }
}

fn set_values(config: &mut ServerConfig, field: &str, values: HashMap<String, String>) {
    let slot = if field == "env" { &mut config.env } else { &mut config.headers };
    if values.is_empty() {
        // Keep None vs Some({}) distinction loose: store None when empty.
        *slot = None;
    } else {
        *slot = Some(values);
    }
}

/// Egress masking: keep only visible keys' values; report hidden key names.
pub fn present_server_values(config: &ServerConfig) -> (ServerConfig, Option<ServerValueKeys>) {
    let mut out = config.clone();
    let mut hidden = ServerValueKeys::default();
    let mut any_hidden = false;
    for field in SERVER_VALUE_FIELDS {
        let visible: std::collections::HashSet<String> =
            visible_server_value_keys(config, field).into_iter().collect();
        let entries: Vec<(String, String)> = values_of(config, field)
            .into_iter()
            .collect();
        let kept: HashMap<String, String> = entries
            .iter()
            .filter(|(k, _)| visible.contains(k.as_str()))
            .cloned()
            .collect();
        let hidden_keys: Vec<String> = entries
            .iter()
            .filter(|(k, _)| !visible.contains(k.as_str()))
            .map(|(k, _)| k.clone())
            .collect();
        if !hidden_keys.is_empty() {
            any_hidden = true;
            if field == "env" {
                hidden.env = Some(hidden_keys);
            } else {
                hidden.headers = Some(hidden_keys);
            }
        }
        set_values(&mut out, field, kept);
    }
    (out, if any_hidden { Some(hidden) } else { None })
}

fn read_key_list(value: &Option<Vec<String>>) -> Vec<String> {
    value.clone().unwrap_or_default()
}

fn read_keys(keys: &Option<ServerValueKeys>) -> (Vec<String>, Vec<String>) {
    (keys_of("env", keys), keys_of("headers", keys))
}

/// Ingress merge (origin #1646 `applyServerValueUpdates`): merge stored
/// plaintext back for retained/echoed hidden keys; apply removals; verify
/// optimistic-concurrency snapshot. Returns Err on conflict.
pub fn apply_server_value_updates(
    input: &mut ServerConfig,
    stored: &ServerConfig,
) -> Result<(), String> {
    // Optimistic concurrency: reject if visible keys changed underneath us.
    if let Some(expected) = &input.expected_visible_values {
        let (exp_env, exp_headers) = read_keys(&Some(expected.clone()));
        let (cur_env, cur_headers) = read_keys(&stored.visible_values);
        let mut a = exp_env.clone();
        let mut b = cur_env.clone();
        a.sort();
        b.sort();
        let mut c = exp_headers.clone();
        let mut d = cur_headers.clone();
        c.sort();
        d.sort();
        if a != b || c != d {
            return Err("Value visibility changed. Reload and try again.".to_string());
        }
    }

    let (retain_env, retain_headers) = read_keys(&input.retain_values);
    let (remove_env, remove_headers) = read_keys(&input.remove_values);
    let (echo_env, echo_headers) = read_keys(&input.hidden_values);

    for field in SERVER_VALUE_FIELDS {
        let (retain, remove, echoed) = match field {
            "env" => (&retain_env, &remove_env, &echo_env),
            _ => (&retain_headers, &remove_headers, &echo_headers),
        };
        let current = values_of(stored, field);
        let replacements = values_of(input, field);

        // Retained keys: explicit retainValues, or echoed hidden keys that the
        // client did not replace/remove this round.
        let keep: Vec<String> = if !retain.is_empty() {
            retain.clone()
        } else {
            echoed
                .iter()
                .filter(|k| !replacements.contains_key(*k) && !remove.contains(k))
                .cloned()
                .collect()
        };

        if keep.is_empty() && remove.is_empty() {
            continue;
        }

        let mut merged: HashMap<String, String> = HashMap::new();
        for key in &keep {
            match (current.get(key), replacements.get(key)) {
                (Some(v), None) if !remove.contains(key) => {
                    merged.insert(key.clone(), v.clone());
                }
                _ => {
                    return Err(
                        "Saved values changed or overlap replacements. Reload and try again."
                            .to_string(),
                    )
                }
            }
        }
        let remaining: HashMap<String, String> = if !remove.is_empty() {
            current
                .into_iter()
                .filter(|(k, _)| !remove.contains(k))
                .collect()
        } else {
            merged.clone()
        };
        merged.extend(remaining);
        // Re-apply explicit replacements on top.
        for (k, v) in replacements {
            if !remove.contains(&k) {
                merged.insert(k, v);
            }
        }
        set_values(input, field, merged);
    }

    // Clear the ingress-only fields so they never persist.
    input.retain_values = None;
    input.remove_values = None;
    input.expected_visible_values = None;
    input.hidden_values = None;
    Ok(())
}

/// Whether any saved value is currently hidden (drives UI badges).
pub fn has_hidden_server_values(config: &ServerConfig) -> bool {
    SERVER_VALUE_FIELDS.iter().any(|field| {
        let visible: Vec<String> = visible_server_value_keys(config, field);
        values_of(config, field).keys().any(|k| !visible.contains(k))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cfg(env: &[(&str, &str)], visible: Option<Vec<String>>) -> ServerConfig {
        let mut c = ServerConfig::default();
        c.name = "s".into();
        c.env = Some(env.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect());
        if let Some(v) = visible {
            c.visible_values = Some(ServerValueKeys { env: Some(v), headers: None });
        }
        c
    }

    #[test]
    fn present_strips_hidden_values() {
        let c = cfg(&[("A", "1"), ("B", "2")], Some(vec!["A".into()]));
        let (out, hidden) = present_server_values(&c);
        assert_eq!(out.env.as_ref().unwrap().get("A").unwrap(), "1");
        assert!(out.env.as_ref().unwrap().get("B").is_none());
        assert_eq!(hidden.unwrap().env.unwrap(), vec!["B".to_string()]);
    }

    #[test]
    fn present_echoes_all_when_unset() {
        // Legacy rows / never-configured visibility: visible_values 未设置
        // → 全部键明文回显（用户要求：编辑时能看到已保存的 env/headers 值，
        // 掩码只用于显式隐藏的键）。
        let c = cfg(&[("A", "1")], None);
        let (out, hidden) = present_server_values(&c);
        assert_eq!(out.env.as_ref().unwrap().get("A").unwrap(), "1");
        assert!(hidden.is_none());
    }

    #[test]
    fn apply_merges_retained_hidden_values() {
        let stored = cfg(&[("A", "1"), ("B", "2")], Some(vec!["A".into()]));
        let mut input = cfg(&[("A", "9")], Some(vec!["A".into()]));
        input.retain_values = Some(ServerValueKeys { env: Some(vec!["B".into()]), headers: None });
        apply_server_value_updates(&mut input, &stored).unwrap();
        assert_eq!(input.env.as_ref().unwrap().get("A").unwrap(), "9");
        assert_eq!(input.env.as_ref().unwrap().get("B").unwrap(), "2");
        assert!(input.retain_values.is_none());
    }

    #[test]
    fn apply_removes_hidden_values() {
        let stored = cfg(&[("A", "1"), ("B", "2")], Some(vec!["A".into()]));
        let mut input = cfg(&[], None);
        input.remove_values = Some(ServerValueKeys { env: Some(vec!["B".into()]), headers: None });
        apply_server_value_updates(&mut input, &stored).unwrap();
        assert!(input.env.as_ref().unwrap().get("B").is_none());
    }

    #[test]
    fn apply_rejects_stale_expected_visible() {
        let stored = cfg(&[("A", "1")], Some(vec!["A".into()]));
        let mut input = cfg(&[], None);
        input.expected_visible_values =
            Some(ServerValueKeys { env: Some(vec!["Z".into()]), headers: None });
        assert!(apply_server_value_updates(&mut input, &stored).is_err());
    }

    #[test]
    fn apply_rejects_retained_key_replaced() {
        let stored = cfg(&[("A", "1"), ("B", "2")], Some(vec!["A".into()]));
        let mut input = cfg(&[("B", "9")], None);
        input.retain_values = Some(ServerValueKeys { env: Some(vec!["B".into()]), headers: None });
        assert!(apply_server_value_updates(&mut input, &stored).is_err());
    }

    #[test]
    fn has_hidden_detects() {
        let c = cfg(&[("A", "1"), ("B", "2")], Some(vec!["A".into()]));
        assert!(has_hidden_server_values(&c));
        // visible_values 未设置 → 全部可见，无隐藏值
        let c2 = cfg(&[("A", "1")], None);
        assert!(!has_hidden_server_values(&c2));
    }
}
