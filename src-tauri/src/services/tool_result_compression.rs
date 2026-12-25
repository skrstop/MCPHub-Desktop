//! Lightweight MCP tool-result compression (origin #1627 engine, full port of
//! `toolResultCompressionService.ts`).
//!
//! Design inspired by Headroom's Apache-2.0 content routing and
//! log/search/diff compression strategies, reimplemented for MCPHub Desktop.
//!
//! Semantics parity:
//! - Config: `systemConfig.toolResultCompression = { enabled, minTokens,
//!   maxOutputTokens, strategy }` (enabled default false).
//! - Only successful results (`isError != true`) are compressed; text content
//!   blocks below `minTokens` pass through verbatim.
//! - Strategies: auto (content sniffing) / json / log / search / diff / text.
//! - The activity log records the ORIGINAL upstream output — compression runs
//!   after `write_activity`, so operators keep full visibility.
//! - Per-tool opt-out (`disableResultCompression`, origin #1627) is resolved
//!   by the caller and surfaced through `CompressionContext`.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashSet};

pub const DEFAULT_MIN_TOKENS: u64 = 2000;
pub const DEFAULT_MAX_OUTPUT_TOKENS: u64 = 1200;

const VALID_STRATEGIES: [&str; 6] = ["auto", "json", "log", "search", "diff", "text"];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ToolResultCompressionConfig {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default = "default_min_tokens")]
    pub min_tokens: u64,
    #[serde(default = "default_max_output_tokens")]
    pub max_output_tokens: u64,
    #[serde(default = "default_strategy")]
    pub strategy: String,
    #[serde(default = "default_binary_payload_max_tokens")]
    pub binary_payload_max_tokens: u64,
    #[serde(default)]
    pub excluded_servers: Vec<String>,
}

pub const DEFAULT_BINARY_PAYLOAD_MAX_TOKENS: u64 = 25000;
pub const MAX_EXCLUDED_SERVERS: usize = 200;

fn default_binary_payload_max_tokens() -> u64 {
    DEFAULT_BINARY_PAYLOAD_MAX_TOKENS
}

fn default_min_tokens() -> u64 {
    DEFAULT_MIN_TOKENS
}
fn default_max_output_tokens() -> u64 {
    DEFAULT_MAX_OUTPUT_TOKENS
}
fn default_strategy() -> String {
    "auto".to_string()
}

impl Default for ToolResultCompressionConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            min_tokens: DEFAULT_MIN_TOKENS,
            max_output_tokens: DEFAULT_MAX_OUTPUT_TOKENS,
            strategy: "auto".to_string(),
            binary_payload_max_tokens: DEFAULT_BINARY_PAYLOAD_MAX_TOKENS,
            excluded_servers: Vec::new(),
        }
    }
}

impl ToolResultCompressionConfig {
    /// Normalize an arbitrary `systemConfig.toolResultCompression` value:
    /// unknown strategy folds to `auto`, non-positive integers fold to
    /// defaults (origin `normalizeToolResultCompressionConfig` parity).
    pub fn normalize(value: Option<&Value>) -> Self {
        let Some(v) = value.filter(|v| v.is_object()) else {
            return Self::default();
        };
        let enabled = v.get("enabled").and_then(|x| x.as_bool()).unwrap_or(false);
        let min_tokens = positive_int(v.get("minTokens"), DEFAULT_MIN_TOKENS);
        let max_output_tokens = positive_int(v.get("maxOutputTokens"), DEFAULT_MAX_OUTPUT_TOKENS);
        let strategy = v
            .get("strategy")
            .and_then(|x| x.as_str())
            .filter(|s| VALID_STRATEGIES.contains(s))
            .unwrap_or("auto")
            .to_string();
        let binary_payload_max_tokens =
            positive_int(v.get("binaryPayloadMaxTokens"), DEFAULT_BINARY_PAYLOAD_MAX_TOKENS);
        let excluded_servers = normalize_excluded_servers(v.get("excludedServers"));
        Self {
            enabled,
            min_tokens,
            max_output_tokens,
            strategy,
            binary_payload_max_tokens,
            excluded_servers,
        }
    }
}

impl ToolResultCompressionConfig {
    /// Read the runtime config from `systemConfig.toolResultCompression`.
    /// A config failure folds to defaults (disabled) — compression never
    /// blocks a tool call on config errors.
    pub async fn runtime() -> Self {
        let cfg = crate::services::config_service::get()
            .await
            .ok()
            .and_then(|c| c.get("toolResultCompression").cloned());
        Self::normalize(cfg.as_ref())
    }
}

fn positive_int(value: Option<&Value>, fallback: u64) -> u64 {
    match value.and_then(|v| v.as_u64()) {
        Some(n) if n > 0 => n,
        _ => fallback,
    }
}

/// 非串忽略 / trim / 去重 / 截 200（表驱动上限常量）。
pub fn normalize_excluded_servers(value: Option<&Value>) -> Vec<String> {
    let Some(list) = value.and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    let mut out: Vec<String> = Vec::new();
    for item in list {
        let Some(s) = item.as_str() else { continue };
        let s = s.trim();
        if s.is_empty() || out.iter().any(|e| e == s) {
            continue;
        }
        out.push(s.to_string());
        if out.len() >= MAX_EXCLUDED_SERVERS {
            break;
        }
    }
    out
}

/// Approximate token count (4 chars ≈ 1 token) — the desktop's token
/// estimation heuristic (commands/cost.rs parity; origin `countTokens` is
/// likewise approximate).
fn count_tokens(text: &str) -> u64 {
    (text.chars().count() as u64).div_ceil(4)
}

#[derive(Debug, Clone, Default)]
struct CompressionMetadata {
    strategy: &'static str,
    omitted_items: Option<u64>,
    omitted_lines: Option<u64>,
    omitted_matches: Option<u64>,
    omitted_hunks: Option<u64>,
}

impl CompressionMetadata {
    fn marker(&self, original_tokens: u64, compressed_tokens: u64) -> String {
        let mut attrs = vec![
            format!("strategy={}", self.strategy),
            format!("original_tokens={original_tokens}"),
            format!("compressed_tokens={compressed_tokens}"),
        ];
        if let Some(n) = self.omitted_items {
            attrs.push(format!("omitted_items={n}"));
        }
        if let Some(n) = self.omitted_lines {
            attrs.push(format!("omitted_lines={n}"));
        }
        if let Some(n) = self.omitted_matches {
            attrs.push(format!("omitted_matches={n}"));
        }
        if let Some(n) = self.omitted_hunks {
            attrs.push(format!("omitted_hunks={n}"));
        }
        format!("[mcphub:compressed-tool-result {}]", attrs.join(" "))
    }
}

struct TextCompressionResult {
    text: String,
    metadata: CompressionMetadata,
}

/// Per-call context (origin `ToolResultCompressionContext` parity).
#[derive(Debug, Clone, Default)]
pub struct CompressionContext {
    pub server_name: Option<String>,
    pub tool_name: Option<String>,
    pub group: Option<String>,
    /// Per-tool opt-out (origin #1627): true bypasses compression entirely.
    pub disable_result_compression: bool,
}

fn try_parse_json(text: &str) -> Option<Value> {
    serde_json::from_str(text).ok()
}

fn detect_strategy(text: &str, configured: &str) -> &'static str {
    if configured != "auto" {
        return match configured {
            "json" => "json",
            "log" => "log",
            "search" => "search",
            "diff" => "diff",
            _ => "text",
        };
    }

    let trimmed = text.trim();
    if trimmed.starts_with('{') || trimmed.starts_with('[') {
        if try_parse_json(trimmed).is_some() {
            return "json";
        }
    }
    if re(r"(?m)^(diff --git|diff --combined |diff --cc |--- a/|@@\s+-\d+)").is_match(text).unwrap()
    {
        return "diff";
    }
    let sample: Vec<&str> = text.lines().take(80).collect();
    let search_matches = sample
        .iter()
        .filter(|l| parse_search_line(l).is_some())
        .count();
    let threshold = std::cmp::min(5, std::cmp::max(2, (sample.len() as u64) * 35 / 100));
    if search_matches as u64 >= threshold {
        return "search";
    }
    if re(r"(?m)\b(ERROR|FAIL|FAILED|FATAL|CRITICAL|WARN|WARNING)\b|Traceback \(most recent call last\)|^\s*at\s+[\w.$]+\(").is_match(text).unwrap()
    {
        return "log";
    }
    "text"
}

fn safe_stringify(value: &Value) -> String {
    serde_json::to_string_pretty(value).unwrap_or_else(|_| "null".to_string())
}

fn summarize_object(value: &serde_json::Map<String, Value>, max_items: u64) -> Value {
    let mut output = serde_json::Map::new();
    for (key, entry) in value {
        if let Some(arr) = entry.as_array() {
            let kept: Vec<Value> = arr.iter().take(max_items as usize).cloned().collect();
            let total = arr.len() as u64;
            let omitted = total.saturating_sub(kept.len() as u64);
            output.insert(
                key.clone(),
                serde_json::json!({
                    "items": kept,
                    "omittedItems": omitted,
                    "totalItems": total,
                }),
            );
        } else if let Some(s) = entry.as_str() {
            if s.chars().count() > 280 {
                let head: String = s.chars().take(180).collect();
                let tail: String = s.chars().skip(s.chars().count() - 80).collect();
                output.insert(key.clone(), Value::String(format!("{head} ... {tail}")));
            } else {
                output.insert(key.clone(), entry.clone());
            }
        } else if let Some(obj) = entry.as_object() {
            output.insert(key.clone(), summarize_object(obj, max_items));
        } else {
            output.insert(key.clone(), entry.clone());
        }
    }
    Value::Object(output)
}

fn stringify_json_sample(value: &Value, max_items: u64) -> (String, u64) {
    if let Some(arr) = value.as_array() {
        let kept: Vec<Value> = arr.iter().take(max_items as usize).cloned().collect();
        let total = arr.len() as u64;
        let omitted = total.saturating_sub(kept.len() as u64);
        return (
            safe_stringify(&serde_json::json!({
                "items": kept,
                "omittedItems": omitted,
                "totalItems": total,
            })),
            omitted,
        );
    }
    let Some(obj) = value.as_object() else {
        return (safe_stringify(value), 0);
    };
    let mut output = serde_json::Map::new();
    let mut omitted = 0u64;
    for (key, entry) in obj {
        if let Some(arr) = entry.as_array() {
            let kept: Vec<Value> = arr.iter().take(max_items as usize).cloned().collect();
            let total = arr.len() as u64;
            let item_omitted = total.saturating_sub(kept.len() as u64);
            output.insert(
                key.clone(),
                serde_json::json!({
                    "items": kept,
                    "omittedItems": item_omitted,
                    "totalItems": total,
                }),
            );
            omitted += item_omitted;
        } else if let Some(inner) = entry.as_object() {
            output.insert(key.clone(), summarize_object(inner, max_items));
        } else {
            output.insert(key.clone(), entry.clone());
        }
    }
    (safe_stringify(&Value::Object(output)), omitted)
}

fn compress_json(text: &str) -> TextCompressionResult {
    match try_parse_json(text) {
        Some(parsed) => {
            let (compressed, omitted) = stringify_json_sample(&parsed, 5);
            TextCompressionResult {
                text: compressed,
                metadata: CompressionMetadata {
                    strategy: "json",
                    omitted_items: Some(omitted),
                    ..Default::default()
                },
            }
        }
        None => compress_text(text),
    }
}


// ── 静态编译正则（此前每次调用/每行重新编译，搜索类工具 1000 行输出
// ≈3000 次 fancy_regex 编译，单次调用额外消耗数百 ms~秒级 CPU）───────
fn re(pattern: &'static str) -> &'static fancy_regex::Regex {
    CACHE_ONCE
        .get_or_init(|| {
            let mut m = std::collections::HashMap::new();
            for p in REGEX_PATTERNS {
                m.insert(*p, fancy_regex::Regex::new(p).expect("static regex"));
            }
            m
        })
        .get(pattern)
        .unwrap_or_else(|| panic!("static regex not precompiled: {pattern}"))
}

// 预热：`re` 首次访问时经 CACHE_ONCE 惰性初始化。
static REGEX_PATTERNS: &[&str] = &[
    r"(?m)^(diff --git|diff --combined |diff --cc |--- a/|@@\s+-\d+)",
    r"(?m)\b(ERROR|FAIL|FAILED|FATAL|CRITICAL|WARN|WARNING)\b|Traceback \(most recent call last\)|^\s*at\s+[\w.$]+\(",
    r"\b0x[0-9a-f]+\b",
    r"\b\d+\b",
    r"/[^\s:]+",
    r"^(?:\d{4}-\d{2}-\d{2}|\d{2}:\d{2}:\d{2}|\[\d{4}-\d{2}-\d{2}|\[\d{2}:\d{2}:\d{2})",
    r"^(.*?):(\d+):(.*)$",
    r"^(.*?)-(\d+)-(.*)$",
    r#"(?i)\b(ERROR|FAIL|FAILED|FATAL|CRITICAL|WARN|WARNING)\b|Traceback \(most recent call last\)|^\s*at\s+[\w.$]+\(|^\s*File \".*\", line \d+|^=+\s*(FAILURES|ERRORS|short test summary info)|^[-=]{5,}$"#,
    r"^(diff --git|diff --combined |diff --cc |index |--- |\+\+\+ |@@|Binary files|new file mode|deleted file mode)",
    r"^[+-](?![+-])",
    // T20.4 #1988: combined-diff hunk header — capture group length decides
    // how many marker columns to inspect.
    r"^(@@+) ",
];

static CACHE_ONCE: std::sync::OnceLock<std::collections::HashMap<&'static str, fancy_regex::Regex>> =
    std::sync::OnceLock::new();

fn unique_by_normalized_message(lines: &[String]) -> Vec<String> {
    let hex_re = re(r"\b0x[0-9a-f]+\b");
    let num_re = re(r"\b\d+\b");
    let path_re = re(r"/[^\s:]+");
    let mut seen = HashSet::new();
    let mut output = Vec::with_capacity(lines.len());
    for line in lines {
        let lower = line.to_lowercase();
        let normalized = path_re
            .replace_all(&num_re.replace_all(&hex_re.replace_all(&lower, "0xHEX"), "N"), "/PATH")
            .into_owned();
        if seen.insert(normalized) {
            output.push(line.clone());
        }
    }
    output
}

fn compress_log(text: &str) -> TextCompressionResult {
    let lines: Vec<&str> = text.lines().collect();
    let important_re = re(r#"(?i)\b(ERROR|FAIL|FAILED|FATAL|CRITICAL|WARN|WARNING)\b|Traceback \(most recent call last\)|^\s*at\s+[\w.$]+\(|^\s*File \".*\", line \d+|^=+\s*(FAILURES|ERRORS|short test summary info)|^[-=]{5,}$"#);

    let mut selected = HashSet::new();
    for (index, line) in lines.iter().enumerate() {
        if !important_re.is_match(line).unwrap() {
            continue;
        }
        let start = index.saturating_sub(2);
        let end = std::cmp::min(lines.len() - 1, index + 3);
        for i in start..=end {
            selected.insert(i);
        }
    }
    // Keep the last 20 lines (origin parity).
    let tail_start = lines.len().saturating_sub(20);
    for i in tail_start..lines.len() {
        selected.insert(i);
    }

    let mut ordered: Vec<usize> = selected.into_iter().collect();
    ordered.sort_unstable();
    let selected_lines: Vec<String> = ordered.iter().map(|&i| lines[i].to_string()).collect();
    let compressed = unique_by_normalized_message(&selected_lines);
    let omitted = (lines.len() as u64).saturating_sub(compressed.len() as u64);
    TextCompressionResult {
        text: compressed.join("\n"),
        metadata: CompressionMetadata {
            strategy: "log",
            omitted_lines: Some(omitted),
            ..Default::default()
        },
    }
}

struct SearchLine {
    file: String,
    line: u64,
    body: String,
}

fn looks_like_path(candidate: &str) -> bool {
    if candidate.is_empty()
        || candidate.chars().any(|c| {
            c.is_whitespace()
                || matches!(c, '"' | '\'' | '`' | '<' | '>' | '|' | ';' | '*' | '?')
        })
    {
        return false;
    }
    // Extension at the end: 1-10 letters/digits after a final dot (any
    // letters, including non-Latin: `src/中文.ts`).
    let has_ext = candidate
        .match_indices('.')
        .any(|(i, _)| {
            let ext = &candidate[i + 1..];
            !ext.is_empty()
                && ext.chars().count() <= 10
                && ext.chars().all(|c| c.is_alphanumeric())
        });
    if !has_ext {
        return false;
    }
    let mut depth = 0i32;
    for c in candidate.chars() {
        if c == '(' {
            depth += 1;
        } else if c == ')' {
            depth -= 1;
            if depth < 0 {
                return false;
            }
        }
    }
    depth == 0
}

fn parse_search_line(line: &str) -> Option<SearchLine> {
    // Timestamp-prefixed lines are log output, not search matches.
    let ts_re = re(r"^(?:\d{4}-\d{2}-\d{2}|\d{2}:\d{2}:\d{2}|\[\d{4}-\d{2}-\d{2}|\[\d{2}:\d{2}:\d{2})");
    if ts_re.is_match(line).unwrap() {
        return None;
    }
    // Match lines are `file:line:body`; context lines are `file-line-body`.
    // Neither form can simply win (a file may contain `-<digits>-`, a body may
    // contain `:<digits>:`), so a candidate file must look like a path; when
    // both match and neither file looks like a path, the line stays unparsed.
    let colon_re = re(r"^(.*?):(\d+):(.*)$");
    let hyphen_re = re(r"^(.*?)-(\d+)-(.*)$");
    let colon = colon_re.captures(line).unwrap();
    let hyphen = hyphen_re.captures(line).unwrap();
    let pick = |c: &fancy_regex::Captures| -> Option<SearchLine> {
        let file = c.get(1)?.as_str();
        if !looks_like_path(file) {
            return None;
        }
        let n = c.get(2)?.as_str().parse::<u64>().ok()?;
        Some(SearchLine {
            file: file.to_string(),
            line: n,
            body: c.get(3)?.as_str().to_string(),
        })
    };
    let parsed = colon
        .as_ref()
        .and_then(pick)
        .or_else(|| hyphen.as_ref().and_then(pick));
    if parsed.is_some() {
        return parsed;
    }
    // Only one form matched → use it as before (`Makefile:12:`).
    match (colon, hyphen) {
        (Some(c), None) => pick(&c),
        (None, Some(h)) => pick(&h),
        _ => None,
    }
}

fn compress_search(text: &str) -> TextCompressionResult {
    let lines: Vec<&str> = text.lines().collect();
    let mut by_file: BTreeMap<String, Vec<SearchLine>> = BTreeMap::new();
    let mut passthrough: Vec<String> = Vec::new();

    for line in &lines {
        match parse_search_line(line) {
            None => {
                if !line.trim().is_empty() {
                    passthrough.push((*line).to_string());
                }
            }
            Some(parsed) => {
                let file = parsed.file.clone();
                by_file.entry(file).or_default().push(parsed)
            }
        }
    }

    if by_file.is_empty() {
        return compress_text(text);
    }

    let mut output: Vec<String> = passthrough.into_iter().take(10).collect();
    let mut omitted = 0u64;
    // T20.4 #1990: count the matches of omitted files too, and announce them —
    // a bare file count hides how much content was dropped.
    let all_files: Vec<(&String, &Vec<SearchLine>)> = by_file.iter().collect();
    let files = &all_files[..all_files.len().min(20)];
    let omitted_files = &all_files[files.len()..];
    for (file, matches) in files {
        let kept: Vec<&SearchLine> = if matches.len() <= 6 {
            matches.iter().collect()
        } else {
            let mut v: Vec<&SearchLine> = matches.iter().take(4).collect();
            v.extend(matches.iter().skip(matches.len() - 2));
            v
        };
        for m in &kept {
            output.push(format!("{}:{}:{}", file, m.line, m.body));
        }
        if matches.len() > kept.len() {
            let more = matches.len() - kept.len();
            omitted += more as u64;
            output.push(format!("[... {more} more matches in {file}]"));
        }
    }
    if !omitted_files.is_empty() {
        let count: usize = omitted_files.iter().map(|(_, m)| m.len()).sum();
        omitted += count as u64;
        output.push(format!(
            "[... {count} more matches in {} more files]",
            omitted_files.len()
        ));
    }

    TextCompressionResult {
        text: output.join("\n"),
        metadata: CompressionMetadata {
            strategy: "search",
            omitted_matches: Some(omitted),
            ..Default::default()
        },
    }
}

fn compress_diff(text: &str) -> TextCompressionResult {
    let lines: Vec<&str> = text.lines().collect();
    let header_re = re(r"^(diff --git|diff --combined |diff --cc |index |--- |\+\+\+ |@@|Binary files|new file mode|deleted file mode)");
    let hunk_re = re(r"^(@@+) ");
    // T20.4 #1988: only the marker columns decide — the changed text can
    // itself start with + or -, e.g. the added list item `+- name: app` or
    // the removed SQL comment `--- note`. One marker column, or one per
    // parent in a combined diff (`@@@ ... @@@`).

    let mut keep = HashSet::new();
    let mut marker_columns = 1usize;
    for (index, line) in lines.iter().enumerate() {
        if let Some(hunk) = hunk_re.captures(line).unwrap() {
            marker_columns = hunk.get(1).map(|m| m.as_str().len()).unwrap_or(2) - 1;
        }
        let marker_hit = line
            .char_indices()
            .take(marker_columns)
            .any(|(_, ch)| ch == '+' || ch == '-');
        if header_re.is_match(line).unwrap() || marker_hit {
            let start = index.saturating_sub(2);
            let end = std::cmp::min(lines.len() - 1, index + 2);
            for i in start..=end {
                keep.insert(i);
            }
        }
    }

    let mut ordered: Vec<usize> = keep.into_iter().collect();
    ordered.sort_unstable();
    let mut output: Vec<String> = Vec::new();
    let mut last: i64 = -1;
    let mut omitted_hunks = 0u64;
    for &index in &ordered {
        if last != -1 && index as i64 > last + 1 {
            output.push(format!(
                "[... {} diff lines omitted]",
                index - last as usize - 1
            ));
            omitted_hunks += 1;
        }
        output.push(lines[index].to_string());
        last = index as i64;
    }
    let omitted_lines = (lines.len() as u64).saturating_sub(ordered.len() as u64);
    TextCompressionResult {
        text: output.join("\n"),
        metadata: CompressionMetadata {
            strategy: "diff",
            omitted_lines: Some(omitted_lines),
            omitted_hunks: Some(omitted_hunks),
            ..Default::default()
        },
    }
}

fn ceil_pct(len: u64, pct: u64) -> u64 {
    len * pct / 100 + u64::from(len * pct % 100 > 0)
}

fn compress_text(text: &str) -> TextCompressionResult {
    let lines: Vec<&str> = text.lines().collect();
    let len = lines.len() as u64;
    let keep_head = std::cmp::min(40, ceil_pct(len, 35));
    let keep_tail = std::cmp::min(30, ceil_pct(len, 25));
    let head: Vec<String> = lines
        .iter()
        .take(keep_head as usize)
        .map(|s| s.to_string())
        .collect();
    let tail_start = std::cmp::max(keep_head, len.saturating_sub(keep_tail));
    let tail: Vec<String> = lines[tail_start as usize..]
        .iter()
        .map(|s| s.to_string())
        .collect();
    let omitted = tail_start.saturating_sub(keep_head);
    let mut out = head;
    if omitted > 0 {
        out.push(format!("[... {omitted} lines omitted]"));
    }
    out.extend(tail);
    TextCompressionResult {
        text: out.join("\n"),
        metadata: CompressionMetadata {
            strategy: "text",
            omitted_lines: Some(omitted),
            ..Default::default()
        },
    }
}

fn compress_by_strategy(text: &str, strategy: &str) -> TextCompressionResult {
    match strategy {
        "json" => compress_json(text),
        "log" => compress_log(text),
        "search" => compress_search(text),
        "diff" => compress_diff(text),
        _ => compress_text(text),
    }
}

fn fit_to_token_budget(text: &str, max_output_tokens: u64) -> String {
    if count_tokens(text) <= max_output_tokens {
        return text.to_string();
    }

    let lines: Vec<&str> = text.lines().collect();
    let len = lines.len();
    let mut head_count = std::cmp::min(30, ceil_pct(len as u64, 45)) as usize;
    let mut tail_count = std::cmp::min(20, ceil_pct(len as u64, 25)) as usize;

    while head_count > 5 || tail_count > 5 {
        let head: Vec<&str> = lines.iter().take(head_count).copied().collect();
        let tail_start = std::cmp::max(head_count, len.saturating_sub(tail_count));
        let tail: Vec<&str> = lines[tail_start..].iter().copied().collect();
        let omitted = (len as u64).saturating_sub((head.len() + tail.len()) as u64);
        let candidate = [
            head.join("\n"),
            format!("[... {omitted} lines omitted to fit output budget]"),
            tail.join("\n"),
        ]
        .join("\n");
        if count_tokens(&candidate) <= max_output_tokens {
            return candidate;
        }
        let next_head = std::cmp::max(5, (head_count as u64) * 3 / 4) as usize;
        let next_tail = std::cmp::max(5, (tail_count as u64) * 3 / 4) as usize;
        if next_head == head_count && next_tail == tail_count {
            break;
        }
        head_count = next_head;
        tail_count = next_tail;
    }

    // T20.4 #1989: four characters per token holds for English prose; Chinese,
    // Japanese, digits or minified code need more tokens for the same length,
    // so shrink the cut until the result really fits.
    let total_chars = text.chars().count();
    let mut max_chars = (max_output_tokens * 4) as usize;
    loop {
        let head_chars = (max_chars as f64 * 0.65) as usize;
        let tail_chars = (max_chars as f64 * 0.25) as usize;
        let head: String = text.chars().take(head_chars).collect();
        let tail: String = text
            .chars()
            .skip(total_chars.saturating_sub(tail_chars))
            .collect();
        let candidate = format!("{head}\n[... content omitted to fit output budget]\n{tail}");
        let tokens = count_tokens(&candidate);
        if tokens <= max_output_tokens || max_chars < 1 {
            return candidate;
        }
        max_chars = ((max_chars as f64) * (0.9f64).min(max_output_tokens as f64 / tokens as f64))
            as usize;
    }
}

fn compress_text_block(text: &str, config: &ToolResultCompressionConfig) -> BlockOutcome {
    let original_tokens = count_tokens(text);
    // ① 低于 min_tokens 且不超 binary 上限 → 原样
    if original_tokens < config.min_tokens && original_tokens <= config.binary_payload_max_tokens {
        return BlockOutcome::Pass;
    }
    // ② 整块编码载荷：≤ 上限放行；> 上限整块拒发（禁截断——截断即损坏）
    let ratio = encoded_payload_ratio(text);
    if contains_encoded_binary_payload(text) {
        if original_tokens <= config.binary_payload_max_tokens {
            return BlockOutcome::Pass;
        }
        return BlockOutcome::Refuse(binary_payload_too_large_message(
            original_tokens,
            config.binary_payload_max_tokens,
        ));
    }
    // ③ 低于 min_tokens → 原样
    if original_tokens < config.min_tokens {
        return BlockOutcome::Pass;
    }
    // ④ 内嵌编码 run 占位替换（禁截断）后走既有压缩链
    let (text, omitted_base64_chars) = if ratio > 0.0 {
        omit_embedded_encoded_runs(text)
    } else {
        (text.to_string(), 0)
    };
    let original_tokens = count_tokens(&text);
    let strategy = detect_strategy(&text, &config.strategy);
    let result = compress_by_strategy(&text, strategy);
    let fitted = fit_to_token_budget(&result.text, config.max_output_tokens);
    let compressed_tokens = count_tokens(&fitted);

    if compressed_tokens >= original_tokens {
        return BlockOutcome::Pass;
    }

    let mut marker = result.metadata.marker(original_tokens, compressed_tokens);
    if omitted_base64_chars > 0 {
        marker = format!("{marker} omitted_base64_chars={omitted_base64_chars}");
    }
    BlockOutcome::Compress(format!("{marker}\n{fitted}"))
}

/// 文本块处理结果（状态模式，禁布尔旗标）。
pub enum BlockOutcome {
    Pass,
    Compress(String),
    Refuse(String),
}

/// 拒发文案（协议面英文，与 marker 同风格）。
fn binary_payload_too_large_message(tokens: u64, limit: u64) -> String {
    format!(
        "[mcphub:binary-payload-too-large tokens={tokens} limit={limit}]\n\
This tool result contains encoded binary data (base64). MCPHub never shortens encoded data, \
because a cut payload is corrupt, and this result is larger than \
toolResultCompression.binaryPayloadMaxTokens ({limit}). Request the data in smaller pieces \
instead, for example with an offset/length or chunked read tool of the same server, or ask an \
administrator to raise the limit or exclude this server from compression."
    )
}

// ── 编码载荷检测（上游 483fd697 toolResultCompression.ts parity）──

// ── 阈值常量表（上游 483fd697 逐值对应）──
const ENCODED_RUN_MIN_CHARS: usize = 256; // 无断续 base64/base64url run 阈值
const ENCODED_UNIFORM_RUN_MIN_CHARS: usize = 1024; // 均匀填充（AAAA…）类 run 阈值
const ENCODED_DOMINANT_RATIO: f64 = 0.5; // 编码占比达到即视为「整块编码载荷」
const MIME_LINE_WIDTH_RANGE: (usize, usize) = (60, 120); // MIME 固宽行宽区间
const MIME_MIN_FULL_LINES: usize = 3; // MIME 块最少整行数

/// 字符表（base64 与 base64url 两行；run 扫描按表逐字符聚积，禁正则依赖）。
const ENCODED_ALPHABETS: [&str; 2] = [
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=",
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_=",
];

/// 同时含大写+小写+数字。
fn has_encoding_mix(run: &str) -> bool {
    run.chars().any(|c| c.is_ascii_uppercase())
        && run.chars().any(|c| c.is_ascii_lowercase())
        && run.chars().any(|c| c.is_ascii_digit())
}

/// run 是否为编码载荷：有大小写数字混合，或足够长且属 alphabet 且非纯 - _ = 填充。
fn is_encoded_run(run: &str) -> bool {
    if has_encoding_mix(run) {
        return true;
    }
    if run.len() < ENCODED_UNIFORM_RUN_MIN_CHARS {
        return false;
    }
    let all_in = run
        .chars()
        .all(|c| ENCODED_ALPHABETS.iter().any(|a| a.contains(c)));
    let only_fillers = run.chars().all(|c| c == '-' || c == '_' || c == '=');
    all_in && !only_fillers
}

/// 把 MIME 固宽（60–120）整行块拼回单行（≥3 整行 + 可选短尾行；行分隔含 \n 与转义 \\n）。
/// join 条件 = 全整行等宽且尾行 ≤ 宽，且 joined 有 encoding-mix 或（≥1024 且单字符重复 + 可选 = 尾）。
fn join_mime_blocks(text: &str) -> String {
    let lines: Vec<&str> = text.split('\n').collect();
    if lines.len() < MIME_MIN_FULL_LINES {
        return String::new();
    }
    let (min_w, max_w) = MIME_LINE_WIDTH_RANGE;
    let full = &lines[..lines.len() - 1];
    let tail = lines[lines.len() - 1];
    if !full.iter().all(|l| {
        let w = l.chars().count();
        (min_w..=max_w).contains(&w)
    }) {
        return String::new();
    }
    // 全整行等宽
    let w0 = full[0].chars().count();
    if !full.iter().all(|l| l.chars().count() == w0) {
        return String::new();
    }
    if tail.chars().count() > w0 {
        return String::new();
    }
    // 行内容须属某 alphabet
    let all_lines_in = full
        .iter()
        .chain(std::iter::once(&tail))
        .all(|l| l.chars().all(|c| ENCODED_ALPHABETS.iter().any(|a| a.contains(c))));
    if !all_lines_in {
        return String::new();
    }
    let joined: String = full.iter().copied().chain(std::iter::once(tail)).collect::<Vec<&str>>().join("");
    let uniform_repeat = joined.chars().all(|c| {
        joined.chars().next() == Some(c) || c == '='
    });
    if has_encoding_mix(&joined) || (joined.len() >= ENCODED_UNIFORM_RUN_MIN_CHARS && uniform_repeat) {
        joined
    } else {
        String::new()
    }
}

/// 编码载荷占比：① MIME 块 ② 两 alphabet 的 run（≥256，is_encoded_run 过滤）取总长 max
/// （两 alphabet 重叠，取 max 不求和）③ max_total / 文本总长。
fn encoded_payload_ratio(text: &str) -> f64 {
    let total = text.chars().count();
    if total == 0 {
        return 0.0;
    }
    let mut max_total = join_mime_blocks(text).chars().count();
    for alphabet in ENCODED_ALPHABETS {
        let mut run = String::new();
        let mut runs: Vec<usize> = Vec::new();
        for c in text.chars() {
            if alphabet.contains(c) {
                run.push(c);
            } else {
                if run.chars().count() >= ENCODED_RUN_MIN_CHARS && is_encoded_run(&run) {
                    runs.push(run.chars().count());
                }
                run.clear();
            }
        }
        if run.chars().count() >= ENCODED_RUN_MIN_CHARS && is_encoded_run(&run) {
            runs.push(run.chars().count());
        }
        let sum: usize = runs.iter().sum();
        if sum > max_total {
            max_total = sum;
        }
    }
    max_total as f64 / total as f64
}

fn contains_encoded_binary_payload(text: &str) -> bool {
    encoded_payload_ratio(text) >= ENCODED_DOMINANT_RATIO
}

/// 内嵌编码 run 占位替换（不截断）：MIME 块先行整体替换，再逐 run 替换为
/// "[mcphub:omitted {n} base64 chars]"；返回 (文本, 省略字符数)。
fn omit_embedded_encoded_runs(text: &str) -> (String, u64) {
    let mut omitted: u64 = 0;
    // ① MIME 块整体替换（按行扫描，命中 join_mime_blocks 的连续行段）
    let lines: Vec<&str> = text.split('\n').collect();
    let mut out_lines: Vec<String> = Vec::new();
    let mut i = 0usize;
    while i < lines.len() {
        // 尝试从 i 起找最长 MIME 块（≥3 整行 + 可选尾行）
        let mut matched = 0usize;
        for end in ((i + MIME_MIN_FULL_LINES)..=lines.len()).rev() {
            let candidate = lines[i..end].join("\n");
            if !join_mime_blocks(&candidate).is_empty() {
                matched = end - i;
                break;
            }
        }
        if matched > 0 {
            let block: String = lines[i..i + matched].join("\n");
            let joined = join_mime_blocks(&block);
            omitted += joined.chars().count() as u64;
            out_lines.push(format!("[mcphub:omitted {} base64 chars]", joined.chars().count()));
            i += matched;
        } else {
            out_lines.push(lines[i].to_string());
            i += 1;
        }
    }
    let text2 = out_lines.join("\n");
    // ② 逐 run 替换
    let mut out = String::new();
    let mut run = String::new();
    for c in text2.chars() {
        if ENCODED_ALPHABETS.iter().any(|a| a.contains(c)) {
            run.push(c);
        } else {
            if run.chars().count() >= ENCODED_RUN_MIN_CHARS && is_encoded_run(&run) {
                omitted += run.chars().count() as u64;
                out.push_str(&format!("[mcphub:omitted {} base64 chars]", run.chars().count()));
            } else {
                out.push_str(&run);
            }
            run.clear();
            out.push(c);
        }
    }
    if run.chars().count() >= ENCODED_RUN_MIN_CHARS && is_encoded_run(&run) {
        omitted += run.chars().count() as u64;
        out.push_str(&format!("[mcphub:omitted {} base64 chars]", run.chars().count()));
    } else {
        out.push_str(&run);
    }
    (out, omitted)
}

/// excludedServers 短路判定（提纯）。
fn is_excluded(cfg: &ToolResultCompressionConfig, server: Option<&str>) -> bool {
    match server {
        Some(name) => cfg.excluded_servers.iter().any(|e| e == name),
        None => false,
    }
}

/// Compress a tool result's text content blocks (origin
/// `maybeCompressToolResult` parity). `result` is the serialized
/// `ToolCallResult` shape: `{ content: [{type, text, ...}], isError }`.
/// Returns the original value when compression is bypassed or a no-op.
/// Sync by design: the caller holds the config already resolved, so no
/// async runtime juggling happens on the tool-call return path.
pub fn maybe_compress_tool_result(
    result: Value,
    context: &CompressionContext,
    config: &ToolResultCompressionConfig,
) -> Value {
    if context.disable_result_compression || !config.enabled {
        return result;
    }
    // excludedServers 短路：命中服务器整结果原样返回。
    if is_excluded(config, context.server_name.as_deref()) {
        return result;
    }
    let is_error = result
        .get("isError")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    if is_error {
        return result;
    }
    let Some(content) = result.get("content").and_then(|v| v.as_array()).cloned() else {
        return result;
    };

    let mut changed = false;
    let mut refused: Option<String> = None;
    let mut new_content = Vec::with_capacity(content.len());
    for block in content {
        let is_text = block.get("type").and_then(|v| v.as_str()) == Some("text");
        let text = block
            .get("text")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());
        match (is_text, text) {
            (true, Some(text)) => {
                match compress_text_block(&text, config) {
                    BlockOutcome::Pass => new_content.push(block),
                    BlockOutcome::Compress(compressed) => {
                        let mut b = block;
                        if let Some(obj) = b.as_object_mut() {
                            obj.insert("text".to_string(), Value::String(compressed));
                        }
                        changed = true;
                        new_content.push(b);
                    }
                    BlockOutcome::Refuse(msg) => {
                        // 拒发：整结果替换为 isError 提示（丢弃 structured_content）。
                        if refused.is_none() {
                            log::warn!(
                                "[compression] refusing oversized encoded payload (server={:?} tool={:?})",
                                context.server_name,
                                context.tool_name
                            );
                        }
                        refused = Some(msg);
                        new_content.clear();
                        break;
                    }
                }
            }
            _ => new_content.push(block),
        }
    }

    if let Some(msg) = refused {
        return json!({
            "content": [{ "type": "text", "text": msg }],
            "isError": true
        });
    }

    if !changed {
        return result;
    }
    let mut out = result;
    if let Some(obj) = out.as_object_mut() {
        obj.insert("content".to_string(), Value::Array(new_content));
        // 拒发不在此分支；普通压缩保留 structured_content 原样。
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn config(enabled: bool, min: u64, max: u64, strategy: &str) -> ToolResultCompressionConfig {
        ToolResultCompressionConfig {
            enabled,
            min_tokens: min,
            max_output_tokens: max,
            strategy: strategy.to_string(),
            binary_payload_max_tokens: DEFAULT_BINARY_PAYLOAD_MAX_TOKENS,
            excluded_servers: Vec::new(),
        }
    }

    #[test]
    fn normalize_folds_invalid_values() {
        let cfg = ToolResultCompressionConfig::normalize(Some(&json!({
            "enabled": true,
            "minTokens": -5,
            "maxOutputTokens": 0,
            "strategy": "bogus"
        })));
        assert!(cfg.enabled);
        assert_eq!(cfg.min_tokens, DEFAULT_MIN_TOKENS);
        assert_eq!(cfg.max_output_tokens, DEFAULT_MAX_OUTPUT_TOKENS);
        assert_eq!(cfg.strategy, "auto");

        assert_eq!(
            ToolResultCompressionConfig::normalize(None),
            ToolResultCompressionConfig::default()
        );
        assert_eq!(
            ToolResultCompressionConfig::normalize(Some(&json!("garbage"))),
            ToolResultCompressionConfig::default()
        );
    }

    #[test]
    fn below_min_tokens_passes_through() {
        let cfg = config(true, 2000, 1200, "auto");
        assert!(matches!(compress_text_block("short", &cfg), BlockOutcome::Pass));
    }

    #[test]
    fn text_strategy_keeps_head_and_tail() {
        let cfg = config(true, 10, 1200, "text");
        let body: Vec<String> = (0..100).map(|i| format!("line-{i}")).collect();
        let BlockOutcome::Compress(out) = compress_text_block(&body.join("\n"), &cfg) else { panic!("expected Compress") };
        assert!(out.contains("[mcphub:compressed-tool-result strategy=text"));
        assert!(out.contains("omitted_lines="));
        assert!(out.contains("\nline-0"));
        assert!(out.contains("line-99"));
        assert!(!out.contains("line-50\n"));
    }

    #[test]
    fn json_strategy_summarizes_arrays() {
        let cfg = config(true, 10, 1200, "auto");
        let items: Vec<String> = (0..50).map(|i| format!("\"item-{i}\"")).collect();
        let body = format!("{{\"results\": [{}]}}", items.join(","));
        let BlockOutcome::Compress(out) = compress_text_block(&body, &cfg) else { panic!("expected Compress") };
        assert!(out.contains("strategy=json"));
        assert!(out.contains("omitted_items=45"));
        assert!(out.contains("\"totalItems\": 50"));
        assert!(out.contains("item-0"));
        assert!(!out.contains("item-49"));
    }

    #[test]
    fn log_strategy_keeps_important_lines_and_tail() {
        let cfg = config(true, 10, 1200, "auto");
        let mut lines: Vec<String> = (0..60).map(|i| format!("info line {i}")).collect();
        lines[30] = "ERROR: something broke".to_string();
        let BlockOutcome::Compress(out) = compress_text_block(&lines.join("\n"), &cfg) else { panic!("expected Compress") };
        assert!(out.contains("strategy=log"));
        assert!(out.contains("ERROR: something broke"));
        // Same-shape lines dedupe to the first representative (line 28 is
        // the first selected "info line"; every later one collapses away).
        assert!(out.contains("info line 28"));
        assert!(!out.contains("info line 59"));
    }

    #[test]
    fn search_strategy_groups_by_file() {
        let cfg = config(true, 10, 1200, "auto");
        let mut lines: Vec<String> = Vec::new();
        for i in 0..10 {
            lines.push(format!("src/main.rs:{}:fn main_{i}() {{}}", i + 1));
        }
        for i in 0..10 {
            lines.push(format!("src/util.rs:{}:fn util_{i}() {{}}", i + 1));
        }
        let BlockOutcome::Compress(out) = compress_text_block(&lines.join("\n"), &cfg) else { panic!("expected Compress") };
        assert!(out.contains("strategy=search"));
        assert!(out.contains("src/main.rs:1:fn main_0() {}"));
        assert!(out.contains("more matches in src/main.rs"));
    }

    #[test]
    fn diff_strategy_keeps_changes_and_headers() {
        let cfg = config(true, 10, 1200, "auto");
        let mut lines: Vec<String> = vec!["diff --git a/x b/x".to_string()];
        for i in 0..40 {
            lines.push(format!("context {i}"));
        }
        lines.push("+added line".to_string());
        for i in 0..40 {
            lines.push(format!("context2 {i}"));
        }
        let BlockOutcome::Compress(out) = compress_text_block(&lines.join("\n"), &cfg) else { panic!("expected Compress") };
        assert!(out.contains("strategy=diff"));
        assert!(out.contains("diff --git a/x b/x"));
        assert!(out.contains("+added line"));
        assert!(out.contains("diff lines omitted"));
    }

    #[test]
    fn no_compression_when_not_smaller() {
        let cfg = config(true, 1, 1200, "text");
        let body = "a\nb\nc";
        assert!(matches!(compress_text_block(body, &cfg), BlockOutcome::Pass));
    }

    #[test]
    fn fit_budget_hard_caps_output() {
        let body: Vec<String> = (0..2000).map(|i| format!("line-{i}")).collect();
        let fitted = fit_to_token_budget(&body.join("\n"), 100);
        assert!(count_tokens(&fitted) <= 110);
        assert!(fitted.contains("omitted to fit output budget"));
    }

    #[test]
    fn maybe_compress_bypasses_on_opt_out_or_error_or_disabled() {
        let cfg = config(true, 10, 1200, "text");
        let ctx = CompressionContext {
            disable_result_compression: true,
            ..Default::default()
        };
        let result = json!({ "content": [{ "type": "text", "text": "x".repeat(100_000) }] });
        assert_eq!(maybe_compress_tool_result(result.clone(), &ctx, &cfg), result);

        let ctx2 = CompressionContext::default();
        let errored = json!({
            "content": [{ "type": "text", "text": "x".repeat(100_000) }],
            "isError": true
        });
        assert_eq!(maybe_compress_tool_result(errored.clone(), &ctx2, &cfg), errored);

        let disabled_cfg = config(false, 10, 1200, "text");
        let big = json!({ "content": [{ "type": "text", "text": "x".repeat(100_000) }] });
        assert_eq!(maybe_compress_tool_result(big.clone(), &ctx2, &disabled_cfg), big);
    }

    #[test]
    fn maybe_compress_rewrites_text_blocks_only() {
        let cfg = config(true, 10, 1200, "text");
        let ctx = CompressionContext::default();
        let body: Vec<String> = (0..100).map(|i| format!("line-{i}")).collect();
        let result = json!({
            "content": [
                { "type": "text", "text": body.join("\n") },
                { "type": "resource", "resource": { "uri": "file:///x", "text": "keep" } }
            ]
        });
        let out = maybe_compress_tool_result(result, &ctx, &cfg);
        let content = out.get("content").and_then(|v| v.as_array()).expect("content");
        assert!(content[0].get("text").and_then(|v| v.as_str()).unwrap().contains("strategy=text"));
        assert_eq!(
            content[1].get("resource").and_then(|r| r.get("text")).and_then(|v| v.as_str()),
            Some("keep")
        );
    }

    #[test]
    fn search_line_parsing_handles_ambiguous_forms() {
        // Colon form with a path-looking file wins.
        let m = parse_search_line("docs/release-1.2-3-notes.md:7:body").expect("colon form");
        assert_eq!(m.file, "docs/release-1.2-3-notes.md");
        assert_eq!(m.line, 7);
        // Hyphen form with a path-looking file.
        let m = parse_search_line("src/main.rs-12-fn main").expect("hyphen form");
        assert_eq!(m.file, "src/main.rs");
        assert_eq!(m.line, 12);
        // Both match, neither looks like a path → unparsed.
        assert!(parse_search_line("12:34:body-56-more").is_none());
        // Timestamp-prefixed → unparsed.
        assert!(parse_search_line("2026-12-03 something").is_none());
    }
    // ── T3.9：编码载荷拒发 + excludedServers ──
    fn b64_run(n: usize) -> String {
        // 大小写数字混合的伪 base64（is_encoded_run 命中）
        let alpha = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        (0..n).map(|i| alpha[i % 62] as char).collect()
    }

    #[test]
    fn encoded_payload_detection_thresholds() {
        // ≥256 混合 run 命中
        assert!(contains_encoded_binary_payload(&b64_run(300)));
        // <256 不命中
        assert!(!contains_encoded_binary_payload(&b64_run(100)));
        // 均匀填充 run（≥1024，非纯 -_=）命中
        let uniform = format!("{}{}", "A".repeat(1100), "=");
        assert!(contains_encoded_binary_payload(&uniform));
        // MIME 固宽 3 整行命中
        let line = b64_run(64);
        let mime = format!("{line}\n{line}\n{line}");
        assert!(contains_encoded_binary_payload(&mime));
        // 2 行不命中
        let mime2 = format!("{line}\n{line}");
        assert!(!contains_encoded_binary_payload(&mime2));
        // hash 列表（短行、含 - 等非编码形态）不误报
        let hashes: Vec<String> = (0..10).map(|i| format!("commit-{i}: {i:08x}deadbeef")).collect();
        assert!(!contains_encoded_binary_payload(&hashes.join("\n")));
        // ratio 阈值边界：编码占恰一半命中
        let half = format!("{}{}", b64_run(400), "x".repeat(400));
        assert!(encoded_payload_ratio(&half) >= 0.5);
        assert!(contains_encoded_binary_payload(&half));
    }

    #[test]
    fn dominant_encoded_payload_refused_as_error() {
        let mut cfg = config(true, 10, 1200, "text");
        cfg.binary_payload_max_tokens = 50; // 故意调低
        let ctx = CompressionContext::default();
        let big = b64_run(2000); // tokens ≈ 500 > 50
        let result = json!({ "content": [{ "type": "text", "text": big }], "structuredContent": {"x": 1} });
        let out = maybe_compress_tool_result(result, &ctx, &cfg);
        assert_eq!(out.get("isError").and_then(|v| v.as_bool()), Some(true));
        let text = out.get("content").and_then(|c| c.as_array()).and_then(|c| c.first())
            .and_then(|b| b.get("text")).and_then(|v| v.as_str()).expect("text");
        assert!(text.contains("[mcphub:binary-payload-too-large"));
        assert!(out.get("structuredContent").is_none(), "structured content must be dropped on refusal");
        // 整块编码但 ≤ 上限 → 原样放行
        cfg.binary_payload_max_tokens = 25000;
        let small = json!({ "content": [{ "type": "text", "text": b64_run(300) }] });
        let out2 = maybe_compress_tool_result(small.clone(), &ctx, &cfg);
        assert_eq!(out2, small);
    }

    #[test]
    fn embedded_encoded_runs_replaced_not_truncated() {
        let cfg = config(true, 10, 1200, "text");
        let ctx = CompressionContext::default();
        let run = b64_run(400);
        let prose: String = (0..60).map(|i| format!("plain prose line {i} with words\n")).collect();
        let body = format!("{prose}HEAD\n{run}\nTAIL");
        let result = json!({ "content": [{ "type": "text", "text": body }] });
        let out = maybe_compress_tool_result(result, &ctx, &cfg);
        let text = out.get("content").and_then(|c| c.as_array()).and_then(|c| c.first())
            .and_then(|b| b.get("text")).and_then(|v| v.as_str()).expect("text");
        assert!(text.contains("[mcphub:omitted "), "run must be replaced by a placeholder: {text}");
        assert!(text.contains("omitted_base64_chars="), "marker must carry omitted count");
        assert!(text.contains("HEAD") && text.contains("TAIL"), "surrounding text must survive");
        assert!(!text.contains(&run[..50]), "the raw run must not remain");
    }

    #[test]
    fn excluded_servers_short_circuits_compression() {
        let mut cfg = config(true, 10, 1200, "text");
        cfg.binary_payload_max_tokens = 10;
        cfg.excluded_servers = vec!["big-binary".to_string()];
        let mut ctx = CompressionContext::default();
        ctx.server_name = Some("big-binary".to_string());
        let big = b64_run(2000);
        let result = json!({ "content": [{ "type": "text", "text": big }] });
        // 命中排除表：超限块也不拒发，原样返回
        assert_eq!(maybe_compress_tool_result(result.clone(), &ctx, &cfg), result);
        // 未命中：拒发生效
        ctx.server_name = Some("other".to_string());
        let out = maybe_compress_tool_result(result, &ctx, &cfg);
        assert_eq!(out.get("isError").and_then(|v| v.as_bool()), Some(true));
    }

    #[test]
    fn utf8_multibyte_truncation_does_not_panic() {
        let cfg = config(true, 1, 50, "text");
        // 中文 + emoji 多字节文本走 fit_to_token_budget 不 panic
        let body: Vec<String> = (0..200).map(|i| format!("中文行-{i}-🚀🎉")).collect();
        let out = compress_text_block(&body.join("\n"), &cfg);
        match out {
            BlockOutcome::Compress(text) => assert!(text.contains("中文")),
            BlockOutcome::Pass => {} // 未压缩也合法
            BlockOutcome::Refuse(m) => panic!("unexpected refuse: {m}"),
        }
    }

    #[test]
    fn normalize_excluded_servers_rules() {
        use serde_json::json;
        assert!(normalize_excluded_servers(None).is_empty());
        assert!(normalize_excluded_servers(Some(&json!("not-a-list"))).is_empty());
        let v = json!([" a ", "b", "a", "", 42, "c"]);
        assert_eq!(normalize_excluded_servers(Some(&v)), vec!["a", "b", "c"]);
        let many: Vec<String> = (0..300).map(|i| format!("s{i}")).collect();
        let got = normalize_excluded_servers(Some(&json!(many)));
        assert_eq!(got.len(), MAX_EXCLUDED_SERVERS);
    }
}

/// T20.4（origin #1988/#1989/#1990）：压缩三连修回归。
#[cfg(test)]
mod t20_compression_fixes_tests {
    use super::{compress_diff, compress_search, fit_to_token_budget};

    #[test]
    fn diff_keeps_changed_lines_whose_text_starts_with_marker() {
        // #1988：变更文本本身以 +/- 开头（`+- name: app`、`--- note`）必须保留。
        let text = "\
diff --git a/x.yaml b/x.yaml
@@ -1,3 +1,4 @@
 context
+- name: app
+  image: x
 context2
--- note removed
 context3";
        let got = compress_diff(text);
        assert!(
            got.text.contains("+- name: app"),
            "added line whose text starts with '-' must be kept: {}",
            got.text
        );
        assert!(
            got.text.contains("--- note removed"),
            "removed line whose text starts with '--' must be kept: {}",
            got.text
        );
    }

    #[test]
    fn diff_combined_marker_columns() {
        // #1988：combined diff（@@@）每 parent 一列 marker。
        let text = "\
diff --cc a/x b/x
@@@ -1,2 -1,2 +1,3 @@@
 context
++ added in both
 context2";
        let got = compress_diff(text);
        assert!(got.text.contains("++ added in both"), "{}", got.text);
    }

    #[test]
    fn fit_budget_cjk_shrinks_until_it_fits() {
        // #1989：CJK 文本 4 chars/token 失真——循环收缩后必须真的 ≤ 预算。
        let body: String = "中文内容测试".repeat(500);
        let fitted = fit_to_token_budget(&body, 100);
        assert!(
            super::count_tokens(&fitted) <= 100,
            "fitted text must fit the budget: {} tokens",
            super::count_tokens(&fitted)
        );
    }

    #[test]
    fn search_counts_and_announces_omitted_file_matches() {
        // #1990：被省略文件的匹配数计入 omittedMatches 并输出公告行。
        let mut text = String::new();
        for f in 0..25 {
            for i in 0..3 {
                text.push_str(&format!("src/file{f}.rs:{i}:match body {f}-{i}\n"));
            }
        }
        let got = compress_search(&text);
        assert!(
            got.text.contains("more matches in 5 more files"),
            "omitted-file announcement missing: {}",
            got.text
        );
        let omitted = got.metadata.omitted_matches.unwrap_or(0);
        // 5 个被省略文件 × 3 匹配 = 15；前 20 文件无内部省略。
        assert_eq!(omitted, 15, "omitted matches must count omitted files' matches");
    }
}
