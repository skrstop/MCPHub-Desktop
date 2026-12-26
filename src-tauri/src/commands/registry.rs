const REGISTRY_BASE: &str = "https://registry.modelcontextprotocol.io/v0.1";

/// Proxy GET /registry/servers?limit=&cursor=&search= to the official MCP registry.
#[tauri::command]
pub async fn list_registry_servers(
    limit: Option<u32>,
    cursor: Option<String>,
    search: Option<String>,
) -> Result<serde_json::Value, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .map_err(|e| format!("failed to build http client: {e}"))?;
    let mut req = client
        .get(format!("{}/servers", REGISTRY_BASE))
        .header("Accept", "application/json, application/problem+json");

    let mut params: Vec<(&str, String)> = Vec::new();
    if let Some(l) = limit {
        params.push(("limit", l.to_string()));
    }
    if let Some(c) = cursor {
        if !c.is_empty() {
            params.push(("cursor", c));
        }
    }
    if let Some(s) = search {
        if !s.is_empty() {
            params.push(("search", s));
        }
    }
    req = req.query(&params);

    proxy_send(req).await
}

/// Proxy GET /registry/servers/versions?serverName= to the official MCP registry.
/// Uses query parameter style as per frontend useRegistryData.ts.
#[tauri::command]
pub async fn get_registry_server_versions(server_name: String) -> Result<serde_json::Value, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .map_err(|e| format!("failed to build http client: {e}"))?;
    let req = client
        .get(format!("{}/servers/{}/versions", REGISTRY_BASE, url_encode_path(&server_name)))
        .header("Accept", "application/json, application/problem+json");
    proxy_send(req).await
}

/// Proxy GET /registry/servers/version?serverName=&version= to the official MCP registry.
/// Uses query parameter style as per frontend useRegistryData.ts.
#[tauri::command]
pub async fn get_registry_server_version(server_name: String, version: String) -> Result<serde_json::Value, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .map_err(|e| format!("failed to build http client: {e}"))?;
    let req = client
        .get(format!(
            "{}/servers/{}/versions/{}",
            REGISTRY_BASE,
            url_encode_path(&server_name),
            url_encode_path(&version)
        ))
        .header("Accept", "application/json, application/problem+json");
    proxy_send(req).await
}

async fn proxy_send(req: reqwest::RequestBuilder) -> Result<serde_json::Value, String> {
    let resp = req.send().await.map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("Registry returned HTTP {}", resp.status()));
    }
    let body = read_body_capped(resp).await?;
    serde_json::from_slice(&body).map_err(|e| e.to_string())
}

/// 32MB 流式限幅读体（proxy_send 与 hosted_registry_get 共用；抽公共防复制）。
/// 流式 running cap：chunked（无 Content-Length）响应不得先整读进内存再检查。
/// Err 文案服务于 `proxy_send` 的既有语义；hosted 调用点必须 map_err 成
/// `MCPHub Registry unavailable`。
async fn read_body_capped(resp: reqwest::Response) -> Result<Vec<u8>, String> {
    if let Some(len) = resp.content_length() {
        if len as usize > HOSTED_MAX_BODY {
            return Err("Registry response too large".to_string());
        }
    }
    use futures_util::StreamExt;
    let mut stream = resp.bytes_stream();
    let mut body: Vec<u8> = Vec::with_capacity(64 * 1024);
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| e.to_string())?;
        if body.len() + chunk.len() > HOSTED_MAX_BODY {
            return Err("Registry response too large".to_string());
        }
        body.extend_from_slice(&chunk);
    }
    Ok(body)
}


/// Percent-encode a value for safe interpolation into a URL path segment:
/// server names/versions come from callers and could otherwise rewrite the
/// path with `/` or `?`.
fn url_encode_path(v: &str) -> String {
    const SAFE: &percent_encoding::AsciiSet = &percent_encoding::NON_ALPHANUMERIC
        .remove(b'-')
        .remove(b'_')
        .remove(b'.')
        .remove(b'~');
    percent_encoding::utf8_percent_encode(v, SAFE).to_string()
}

// ---------------------------------------------------------------------------
// HostedMarket（T6.1，上游 PR #1519）：MCPHub Registry 在线目录代理。
// 统一 fetch 助手 + 纯函数校验/组装；4 命令薄壳，返回内层 data。
// ---------------------------------------------------------------------------

/// MCPHub Registry 在线目录（HostedMarket）。上游 controller 同源 URL。
const HOSTED_BASE: &str = "https://www.mcphub.app/api/v1/registry/";
const HOSTED_TIMEOUT_SECS: u64 = 8;
const HOSTED_QUERY_MAX_CHARS: usize = 128;
const HOSTED_MAX_BODY: usize = 32 * 1024 * 1024;

/// Registry 身份段（author/name）：字母数字开头，其余 [a-z0-9._-]，总长 <= 128
/// （上游 REGISTRY_SLUG = /^[a-z\d][a-z\d._-]{0,127}$/i）。
pub fn is_registry_slug(s: &str) -> bool {
    let s = s.trim();
    if s.is_empty() || s.len() > 128 {
        return false;
    }
    let mut chars = s.chars();
    let first = chars.next().map(|c| c.is_ascii_alphanumeric()).unwrap_or(false);
    first && chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
}

/// 查询参数 128 字符截断（按 char，防多字节切半）。
pub fn clamp_query_value(v: &str) -> String {
    v.chars().take(HOSTED_QUERY_MAX_CHARS).collect()
}

/// catalog 5 参数透传（q/category/transport/page/pageSize），空值跳过。
pub fn catalog_query_params(
    q: Option<&str>,
    category: Option<&str>,
    transport: Option<&str>,
    capability: Option<&str>,
    page: Option<u32>,
    page_size: Option<u32>,
) -> Vec<(String, String)> {
    let mut out: Vec<(String, String)> = Vec::new();
    if let Some(v) = q.filter(|v| !v.is_empty()) {
        out.push(("q".to_string(), clamp_query_value(v)));
    }
    if let Some(v) = category.filter(|v| !v.is_empty()) {
        out.push(("category".to_string(), clamp_query_value(v)));
    }
    if let Some(v) = transport.filter(|v| !v.is_empty()) {
        out.push(("transport".to_string(), clamp_query_value(v)));
    }
    // #2035：能力筛选（apps/skills/events）透传 hosted registry。
    if let Some(v) = capability.filter(|v| !v.is_empty()) {
        out.push(("capability".to_string(), clamp_query_value(v)));
    }
    if let Some(v) = page {
        out.push(("page".to_string(), v.to_string()));
    }
    if let Some(v) = page_size {
        out.push(("pageSize".to_string(), v.to_string()));
    }
    out
}

/// 上游状态码语义映射：is_detail 时 404 -> "Registry server not found"；
/// 2xx -> Ok(())；其余 -> "MCPHub Registry unavailable"。
pub fn map_registry_status(status: u16, is_detail: bool) -> Result<(), String> {
    if (200..300).contains(&status) {
        return Ok(());
    }
    if is_detail && status == 404 {
        return Err("Registry server not found".to_string());
    }
    Err("MCPHub Registry unavailable".to_string())
}

/// envelope 解包：success!==true 或 data 缺失/为 null -> Err；
/// 返回内层 data（不带 success 包装层——命令返回内层 data 约定）。
pub fn extract_envelope(payload: serde_json::Value) -> Result<serde_json::Value, String> {
    if payload.get("success") != Some(&serde_json::Value::Bool(true)) {
        return Err("MCPHub Registry unavailable".to_string());
    }
    match payload.get("data") {
        Some(data) if !data.is_null() => Ok(data.clone()),
        _ => Err("MCPHub Registry unavailable".to_string()),
    }
}

/// 统一 client：8s 超时 + 禁重定向。hosted_registry_get 与测试共用（禁两处各建一套）。
fn hosted_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(HOSTED_TIMEOUT_SECS))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|e| format!("failed to build http client: {e}"))
}

/// 统一代理：8s 超时 + redirect::Policy::none() + 32MB 限幅 + envelope 解包。
/// path 形如 "servers" / "categories" / "featured" / "servers/<author>/<name>"。
async fn hosted_registry_get(
    path: &str,
    query: &[(String, String)],
) -> Result<serde_json::Value, String> {
    let client = hosted_client()?;
    let resp = client
        .get(format!("{HOSTED_BASE}{path}"))
        .query(query)
        .send()
        .await
        .map_err(|_| "MCPHub Registry unavailable".to_string())?;
    map_registry_status(resp.status().as_u16(), path.starts_with("servers/"))?;
    // 错误语义统一：读体失败 / 超 32MB 一律回 `MCPHub Registry unavailable`，
    // 不得把 read_body_capped 的原始错误文本上抛。
    let body = read_body_capped(resp).await.map_err(|_| "MCPHub Registry unavailable".to_string())?;
    let value: serde_json::Value =
        serde_json::from_slice(&body).map_err(|_| "MCPHub Registry unavailable".to_string())?;
    extract_envelope(value)
}

/// GET /market/catalog —— 6 参数透传（q/category/transport/capability/page/pageSize）+ 128 截断。
#[tauri::command]
pub async fn get_hosted_market_catalog(
    q: Option<String>,
    category: Option<String>,
    transport: Option<String>,
    capability: Option<String>,
    page: Option<u32>,
    page_size: Option<u32>,
) -> Result<serde_json::Value, String> {
    hosted_registry_get(
        "servers",
        &catalog_query_params(
            q.as_deref(),
            category.as_deref(),
            transport.as_deref(),
            capability.as_deref(),
            page,
            page_size,
        ),
    )
    .await
}

/// GET /market/catalog/categories
#[tauri::command]
pub async fn get_hosted_market_categories() -> Result<serde_json::Value, String> {
    hosted_registry_get("categories", &[]).await
}

/// GET /market/catalog/featured
#[tauri::command]
pub async fn get_hosted_market_featured() -> Result<serde_json::Value, String> {
    hosted_registry_get("featured", &[]).await
}

/// GET /market/catalog/:author/:name —— slug 正则校验 + 404 语义。
#[tauri::command]
pub async fn get_hosted_market_detail(author: String, name: String) -> Result<serde_json::Value, String> {
    if !is_registry_slug(&author) || !is_registry_slug(&name) {
        return Err("Invalid Registry server identity".to_string());
    }
    hosted_registry_get(
        &format!("servers/{}/{}", url_encode_path(&author), url_encode_path(&name)),
        &[],
    )
    .await
}


#[cfg(test)]
mod hosted_market_tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn hosted_registry_slug_table() {
        for ok in ["a", "author-1", "A.B_c", &"x".repeat(128)] {
            assert!(is_registry_slug(ok), "slug {ok} should pass");
        }
        for bad in ["", &"x".repeat(129), "/", "a/b", " ", "作者", "-lead", ".lead"] {
            assert!(!is_registry_slug(bad), "slug {bad} should be rejected");
        }
    }

    #[test]
    fn hosted_registry_query_params() {
        let got = catalog_query_params(Some("q1"), Some("cat"), Some("stdio"), None, Some(2), Some(9));
        assert_eq!(
            got,
            vec![
                ("q".to_string(), "q1".to_string()),
                ("category".to_string(), "cat".to_string()),
                ("transport".to_string(), "stdio".to_string()),
                ("page".to_string(), "2".to_string()),
                ("pageSize".to_string(), "9".to_string()),
            ]
        );
        // None / 空串跳过
        assert!(catalog_query_params(None, Some(""), None, None, None, None).is_empty());
        // >128 字符截断（多字节按 char 不切半）
        let long = "汉".repeat(200);
        let got = catalog_query_params(Some(&long), None, None, None, None, None);
        assert_eq!(got[0].1.chars().count(), 128);
    }

    #[test]
    fn hosted_registry_client_contract() {
        assert_eq!(HOSTED_TIMEOUT_SECS, 8);
        assert_eq!(HOSTED_MAX_BODY, 32 * 1024 * 1024);
        assert!(hosted_client().is_ok(), "client 必须能构建（timeout/redirect 配置不得非法）");
    }

    #[test]
    fn hosted_registry_envelope_success_returns_inner_data() {
        let payload = json!({
            "success": true,
            "data": { "items": [], "total": 3, "page": 1, "pageSize": 12 }
        });
        let inner = extract_envelope(payload).unwrap();
        assert_eq!(inner["total"], json!(3));
        assert_eq!(inner["page"], json!(1));
        assert_eq!(inner["pageSize"], json!(12));
        assert!(inner.get("items").is_some());
    }

    #[test]
    fn hosted_registry_status_semantics() {
        assert_eq!(map_registry_status(404, true), Err("Registry server not found".to_string()));
        assert_eq!(
            map_registry_status(404, false),
            Err("MCPHub Registry unavailable".to_string())
        );
        assert_eq!(map_registry_status(200, false), Ok(()));
        assert_eq!(
            map_registry_status(500, true),
            Err("MCPHub Registry unavailable".to_string())
        );
    }

    #[test]
    fn hosted_registry_envelope_rejects_double_wrap_and_bad_envelope() {
        // 解包结果不含包装层 success 键
        let inner = extract_envelope(json!({"success": true, "data": {"a": 1}})).unwrap();
        assert!(inner.get("success").is_none());
        // 坏 envelope 全拒
        for bad in [
            json!({"success": false, "data": {}}),
            json!({"success": true}),
            json!({"success": true, "data": null}),
            json!("not-an-object"),
        ] {
            assert_eq!(
                extract_envelope(bad),
                Err("MCPHub Registry unavailable".to_string())
            );
        }
    }
}
