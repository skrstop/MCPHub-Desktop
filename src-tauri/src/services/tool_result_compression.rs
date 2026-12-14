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
use serde_json::Value;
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
        Self {
            enabled,
            min_tokens,
            max_output_tokens,
            strategy,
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

// 预热：进程内首次使用前由 ensure_static_regexes 填充。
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
];

/// 预热静态正则（可选调用；`re` 首次访问也会惰性初始化）。
pub(crate) fn ensure_static_regexes() {
    let _ = CACHE_ONCE.get();
}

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
    let total_files = by_file.len() as u64;
    for (file, matches) in by_file.iter().take(20) {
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
    omitted += total_files.saturating_sub(20);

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
    let delta_re = re(r"^[+-](?![+-])");

    let mut keep = HashSet::new();
    for (index, line) in lines.iter().enumerate() {
        if header_re.is_match(line).unwrap() || delta_re.is_match(line).unwrap() {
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

    let max_chars = (max_output_tokens * 4) as usize;
    let head_chars = (max_chars as f64 * 0.65) as usize;
    let tail_chars = (max_chars as f64 * 0.25) as usize;
    let head: String = text.chars().take(head_chars).collect();
    let tail: String = text
        .chars()
        .skip(text.chars().count().saturating_sub(tail_chars))
        .collect();
    format!("{head}\n[... content omitted to fit output budget]\n{tail}")
}

fn compress_text_block(text: &str, config: &ToolResultCompressionConfig) -> String {
    let original_tokens = count_tokens(text);
    if original_tokens < config.min_tokens {
        return text.to_string();
    }

    let strategy = detect_strategy(text, &config.strategy);
    let result = compress_by_strategy(text, strategy);
    let fitted = fit_to_token_budget(&result.text, config.max_output_tokens);
    let compressed_tokens = count_tokens(&fitted);

    if compressed_tokens >= original_tokens {
        return text.to_string();
    }

    format!(
        "{}\n{}",
        result.metadata.marker(original_tokens, compressed_tokens),
        fitted
    )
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
    let mut new_content = Vec::with_capacity(content.len());
    for block in content {
        let is_text = block.get("type").and_then(|v| v.as_str()) == Some("text");
        let text = block
            .get("text")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());
        match (is_text, text) {
            (true, Some(text)) => {
                let compressed = compress_text_block(&text, config);
                if compressed == text {
                    new_content.push(block);
                } else {
                    let mut b = block;
                    if let Some(obj) = b.as_object_mut() {
                        obj.insert("text".to_string(), Value::String(compressed));
                    }
                    changed = true;
                    new_content.push(b);
                }
            }
            _ => new_content.push(block),
        }
    }

    if !changed {
        return result;
    }
    let mut out = result;
    if let Some(obj) = out.as_object_mut() {
        obj.insert("content".to_string(), Value::Array(new_content));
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
        assert_eq!(compress_text_block("short", &cfg), "short");
    }

    #[test]
    fn text_strategy_keeps_head_and_tail() {
        let cfg = config(true, 10, 1200, "text");
        let body: Vec<String> = (0..100).map(|i| format!("line-{i}")).collect();
        let out = compress_text_block(&body.join("\n"), &cfg);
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
        let out = compress_text_block(&body, &cfg);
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
        let out = compress_text_block(&lines.join("\n"), &cfg);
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
        let out = compress_text_block(&lines.join("\n"), &cfg);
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
        let out = compress_text_block(&lines.join("\n"), &cfg);
        assert!(out.contains("strategy=diff"));
        assert!(out.contains("diff --git a/x b/x"));
        assert!(out.contains("+added line"));
        assert!(out.contains("diff lines omitted"));
    }

    #[test]
    fn no_compression_when_not_smaller() {
        let cfg = config(true, 1, 1200, "text");
        let body = "a\nb\nc";
        assert_eq!(compress_text_block(body, &cfg), body);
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
}
