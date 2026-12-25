//! GraphQL HTTP executor (upstream `clients/graphql.ts` parity): SSRF
//! double-check (save-side + per-call), no redirects, security injection,
//! passthrough header filtering, oauth2 client-credentials with token
//! persistence in `oauth_upstream_tokens`.

use std::collections::HashMap;
use std::time::{SystemTime, UNIX_EPOCH};

use crate::models::server::{GraphqlConfig, OpenApiSecurity};

use super::{GraphqlError, OperationSource, OperationTool, OperationOverrides, FileSourceContext};

/// Result of one tool execution: the raw response body plus whether the
/// GraphQL `errors` array was non-empty (drives `isError: true` upstream).
#[derive(Debug)]
pub struct GraphqlToolResult {
    pub body: serde_json::Value,
    pub has_errors: bool,
}

pub struct GraphqlExecutor {
    server_name: String,
    http: reqwest::Client,
    endpoint: Option<String>,
    tools: Vec<OperationTool>,
    /// Security-derived static headers (apiKey-in-header / bearer / basic /
    /// oauth2 / oidc) applied to every call.
    security_headers: Vec<(String, String)>,
    /// apiKey-in-query security (name + value appended to the endpoint URL).
    security_query: Vec<(String, String)>,
    /// apiKey-in-cookie security (name + value sent as a Cookie header).
    security_cookies: Vec<(String, String)>,
    passthrough_headers: Vec<String>,
    oauth2: Option<crate::models::server::OpenApiOAuth2>,
}

/// Sensitive headers never passed through (upstream
/// `httpSecurity.ts::isSafePassthroughHeader` set + transport hop headers).
fn is_safe_passthrough_header(name: &str) -> bool {
    let normalized = name.trim().to_ascii_lowercase();
    const SENSITIVE: &[&str] = &[
        "authorization",
        "proxy-authorization",
        "cookie",
        "x-auth-token",
        "x-api-key",
        "host",
        "content-length",
    ];
    !normalized.is_empty() && !SENSITIVE.contains(&normalized.as_str())
}

impl GraphqlExecutor {
    pub fn new(server_name: impl Into<String>) -> Self {
        Self::new_with_client(
            server_name,
            reqwest::Client::builder()
                .redirect(reqwest::redirect::Policy::none())
                .build()
                .unwrap_or_default(),
        )
    }

    /// 注入预构建的 HTTP client（测试用 no_proxy client；生产路径走 `new`）。
    pub fn new_with_client(server_name: impl Into<String>, http: reqwest::Client) -> Self {
        Self {
            server_name: server_name.into(),
            http,
            endpoint: None,
            tools: Vec::new(),
            security_headers: Vec::new(),
            security_query: Vec::new(),
            security_cookies: Vec::new(),
            passthrough_headers: Vec::new(),
            oauth2: None,
        }
    }

    /// Shared allowedCidrs read for the SSRF guard (same source as
    /// `openapi_transport.rs`).
    async fn ssrf_allowed_cidrs() -> Vec<String> {
        crate::services::config_service::get()
            .await
            .ok()
            .and_then(|c| {
                c.get("network")
                    .and_then(|n| n.get("allowedCidrs"))
                    .and_then(|v| v.as_array())
                    .map(|a| {
                        a.iter()
                            .filter_map(|x| x.as_str().map(|s| s.to_string()))
                            .collect::<Vec<String>>()
                    })
            })
            .unwrap_or_default()
    }

    /// Load schema + operations, build tools. Any failure disconnects the
    /// whole server (caller maps the error onto the pool's error state).
    pub async fn initialize(
        &mut self,
        cfg: &GraphqlConfig,
        endpoint: &str,
        owner_is_admin: bool,
    ) -> Result<Vec<OperationTool>, String> {
        // Save-side SSRF check (the call-side check runs again per request).
        let allowed_cidrs = Self::ssrf_allowed_cidrs().await;
        if let Err(reason) =
            crate::services::ssrf_guard::assert_safe_url(endpoint, &allowed_cidrs).await
        {
            return Err(format!(
                "UNSAFE_URL: GraphQL endpoint '{endpoint}' blocked by SSRF guard ({reason})"
            ));
        }

        let ctx = FileSourceContext {
            root: cfg.root.clone(),
            allow_local_files: owner_is_admin,
        };

        // Schema: inline | path, exactly one.
        let schema_source = super::read_document(
            &graphql_source(&cfg.schema, &cfg.schema_path)
                .map_err(|e| e.to_string())?,
            &ctx,
            "schema",
        )
        .map_err(|e| e.to_string())?;
        let provider = super::InlineSchemaProvider { sdl: schema_source };

        // oauth2: reuse a persisted unexpired token before refreshing.
        self.oauth2 = cfg.security.as_ref().and_then(|s| s.oauth2.clone());
        if let Some(oauth2) = &mut self.oauth2 {
            if oauth2.token.is_empty() {
                if let Ok(Some(saved)) =
                    crate::services::oauth_upstream::load_graphql_oauth2_token(&self.server_name)
                        .await
                {
                    oauth2.token = saved
                        .get("token")
                        .and_then(|t| t.as_str())
                        .unwrap_or_default()
                        .to_string();
                    oauth2.expires_at = saved.get("expiresAt").and_then(|e| e.as_u64());
                }
            }
        }
        self.apply_security(cfg)?;
        self.ensure_oauth2_token().await?;

        let mut tools: Vec<OperationTool> = Vec::new();
        let mut seen = std::collections::HashSet::new();
        let operations = cfg.operations.clone().unwrap_or_default();
        for (index, operation) in operations.iter().enumerate() {
            let label = format!("operation {}", index + 1);
            let source = graphql_source(&operation.document, &operation.path)
                .map_err(|e| format!("{label}: {e}"))?;
            let text = super::read_document(&source, &ctx, &label)
                .map_err(|e| format!("{label}: {e}"))?;
            let tool = super::build_operation_tool(
                &provider,
                &OperationSource::Inline(text),
                OperationOverrides {
                    description: operation.description.clone(),
                },
            )
            .map_err(|e| format!("{label}: {e}"))?;
            if !seen.insert(tool.name.clone()) {
                return Err(GraphqlError::DuplicateToolName(tool.name).to_string());
            }
            tools.push(tool);
        }

        for tool in &tools {
            for warning in &tool.warnings {
                log::warn!("[{}] {warning}", self.server_name);
            }
        }

        self.endpoint = Some(endpoint.to_string());
        self.tools = tools.clone();
        self.passthrough_headers = cfg.passthrough_headers.clone().unwrap_or_default();
        Ok(tools)
    }

    /// Map the openapi security shape onto request positions.
    fn apply_security(&mut self, cfg: &GraphqlConfig) -> Result<(), String> {
        let Some(security) = &cfg.security else {
            return Ok(());
        };
        match security.security_type.as_str() {
            "apiKey" => {
                if let Some(ak) = &security.api_key {
                    match ak.location.as_str() {
                        "query" => self.security_query.push((ak.name.clone(), ak.value.clone())),
                        "cookie" => self
                            .security_cookies
                            .push((ak.name.clone(), ak.value.clone())),
                        _ => self
                            .security_headers
                            .push((ak.name.clone(), ak.value.clone())),
                    }
                }
            }
            "http" => {
                if let Some(h) = &security.http {
                    let value = if h.scheme.eq_ignore_ascii_case("basic") {
                        format!("Basic {}", h.credentials)
                    } else {
                        format!("Bearer {}", h.credentials)
                    };
                    self.security_headers.push(("Authorization".to_string(), value));
                }
            }
            "oauth2" | "openIdConnect" => {
                // Token applied per-request after refresh (ensure_oauth2_token).
            }
            _ => {}
        }
        Ok(())
    }

    fn oauth2_valid(oauth2: &crate::models::server::OpenApiOAuth2) -> bool {
        if oauth2.token.is_empty() {
            return false;
        }
        match oauth2.expires_at {
            Some(expires_at) => {
                let now = SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .map(|d| d.as_millis() as u64)
                    .unwrap_or(0);
                expires_at > now
            }
            None => true,
        }
    }

    /// Use the configured/persisted token; refresh via client-credentials when
    /// it is missing/expired and the flow fields are present. Refreshed tokens
    /// persist to `oauth_upstream_tokens` (desktop decision: tokens never go
    /// back into the `servers.graphql` column).
    async fn ensure_oauth2_token(&mut self) -> Result<(), String> {
        let Some(oauth2) = &mut self.oauth2 else {
            return Ok(());
        };
        if Self::oauth2_valid(oauth2) {
            return Ok(());
        }
        let (token_url, client_id) = match (&oauth2.token_url, &oauth2.client_id) {
            (Some(url), Some(id)) if !url.is_empty() && !id.is_empty() => (url.clone(), id.clone()),
            _ => return Ok(()), // no flow configured; static token only
        };
        let client_secret = oauth2.client_secret.clone().unwrap_or_default();
        let scopes = oauth2.scopes.clone().unwrap_or_default();

        let allowed_cidrs = Self::ssrf_allowed_cidrs().await;
        if let Err(reason) =
            crate::services::ssrf_guard::assert_safe_url(&token_url, &allowed_cidrs).await
        {
            return Err(format!(
                "UNSAFE_URL: GraphQL token endpoint '{token_url}' blocked by SSRF guard ({reason})"
            ));
        }

        let mut params: Vec<(String, String)> = vec![
            ("grant_type".to_string(), "client_credentials".to_string()),
            ("client_id".to_string(), client_id),
            ("client_secret".to_string(), client_secret),
        ];
        if !scopes.is_empty() {
            params.push(("scope".to_string(), scopes.join(" ")));
        }
        let resp = self
            .http
            .post(&token_url)
            .form(&params)
            .send()
            .await
            .map_err(|e| format!("GraphQL oauth2 token request failed: {e}"))?;
        if !resp.status().is_success() {
            return Err(format!("GraphQL oauth2 token request failed: {}", resp.status()));
        }
        let body: serde_json::Value =
            resp.json().await.map_err(|e| format!("GraphQL oauth2 token parse failed: {e}"))?;
        let token = body
            .get("access_token")
            .and_then(|t| t.as_str())
            .ok_or("GraphQL oauth2 token response missing access_token")?
            .to_string();
        let expires_in = body.get("expires_in").and_then(|e| e.as_u64());
        oauth2.token = token.clone();
        oauth2.expires_at = expires_in.map(|secs| {
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_millis() as u64 + secs * 1000)
                .unwrap_or(0)
        });

        crate::services::oauth_upstream::save_graphql_oauth2_token(
            &self.server_name,
            &serde_json::json!({
                "token": oauth2.token,
                "expiresAt": oauth2.expires_at,
            }),
        )
        .await?;
        Ok(())
    }

    pub fn tools(&self) -> &[OperationTool] {
        &self.tools
    }

    /// Execute one tool: per-call SSRF check, POST (no redirects), 2xx body
    /// inspected for a non-empty `errors` array (body preserved verbatim).
    pub async fn call_tool(
        &mut self,
        tool_name: &str,
        args: &serde_json::Value,
        passthrough: &HashMap<String, String>,
    ) -> Result<GraphqlToolResult, String> {
        let tool = self
            .tools
            .iter()
            .find(|t| t.name == tool_name)
            .ok_or_else(|| format!("Unknown GraphQL tool '{tool_name}'"))?
            .clone();
        let endpoint = self
            .endpoint
            .clone()
            .ok_or_else(|| "GraphQL client is not initialized".to_string())?;

        // Call-side SSRF check (double-check with the save-side one).
        let allowed_cidrs = Self::ssrf_allowed_cidrs().await;
        if let Err(reason) =
            crate::services::ssrf_guard::assert_safe_url(&endpoint, &allowed_cidrs).await
        {
            return Err(format!(
                "UNSAFE_URL: GraphQL endpoint '{endpoint}' blocked by SSRF guard ({reason})"
            ));
        }

        self.ensure_oauth2_token().await?;

        // Variables: drop undefined values (upstream parity).
        let mut variables = serde_json::Map::new();
        if let Some(obj) = args.as_object() {
            for (k, v) in obj {
                if !v.is_null() {
                    variables.insert(k.clone(), v.clone());
                }
            }
        }

        // Passthrough headers: only declared names, filtered for safety.
        let mut headers: Vec<(String, String)> = Vec::new();
        for header_name in &self.passthrough_headers {
            if is_safe_passthrough_header(header_name) {
                if let Some(value) = passthrough.get(header_name) {
                    headers.push((header_name.clone(), value.clone()));
                }
            }
        }
        // Security headers (static + credential-bound) — bound names win over
        // passthrough duplicates.
        for (k, v) in &self.security_headers {
            headers.retain(|(name, _)| !name.eq_ignore_ascii_case(k));
            headers.push((k.clone(), v.clone()));
        }
        for (name, value) in &self.security_cookies {
            headers.retain(|(n, _)| !n.eq_ignore_ascii_case("cookie"));
            headers.push(("Cookie".to_string(), format!("{name}={value}")));
        }
        if let Some(oauth2) = &self.oauth2 {
            if !oauth2.token.is_empty() {
                headers.retain(|(n, _)| !n.eq_ignore_ascii_case("authorization"));
                headers.push(("Authorization".to_string(), format!("Bearer {}", oauth2.token)));
            }
        }

        // apiKey-in-query: append to the endpoint URL.
        let mut url = endpoint.clone();
        for (name, value) in &self.security_query {
            let sep = if url.contains('?') { '&' } else { '?' };
            url = format!("{url}{sep}{}={}", urlencode(name), urlencode(value));
        }

        let mut req = self
            .http
            .post(&url)
            .header("Content-Type", "application/json")
            .json(&serde_json::json!({
                "query": tool.document,
                "variables": variables,
                "operationName": tool.name,
            }));
        for (k, v) in &headers {
            req = req.header(k, v);
        }
        let resp = req
            .send()
            .await
            .map_err(|e| format!("GraphQL request failed: {e}"))?;
        let status = resp.status();
        if (300..400).contains(&status.as_u16()) {
            return Err(GraphqlError::ExecRedirect.to_string());
        }
        if !(200..300).contains(&status.as_u16()) {
            // T21.4（origin #2006）：GraphQL over HTTP 用 4xx 表达校验/变量
            // 错误，body 是常规 GraphQL 响应——含非空 errors 数组时透出
            // （isError 语义由 result_from_graphql 接管），不再丢成裸状态码。
            let body: serde_json::Value = resp.json().await.unwrap_or(serde_json::Value::Null);
            if let Some(result) = graphql_4xx_with_errors(&body) {
                return Ok(result);
            }
            return Err(GraphqlError::ExecHttp(status.as_u16()).to_string());
        }
        let body: serde_json::Value = resp
            .json()
            .await
            .map_err(|e| format!("GraphQL response parse failed: {e}"))?;
        let has_errors = body
            .get("errors")
            .and_then(|e| e.as_array())
            .map(|a| !a.is_empty())
            .unwrap_or(false);
        Ok(GraphqlToolResult { body, has_errors })
    }
}

/// T21.4（origin #2006）：4xx body 含非空 errors 数组 → 透出为 has_errors
/// 结果（None = 按 HTTP 错误处理）。
fn graphql_4xx_with_errors(body: &serde_json::Value) -> Option<GraphqlToolResult> {
    let has_errors = body
        .get("errors")
        .and_then(|e| e.as_array())
        .map(|a| !a.is_empty())
        .unwrap_or(false);
    has_errors.then(|| GraphqlToolResult {
        body: body.clone(),
        has_errors: true,
    })
}

fn graphql_source(
    document: &Option<String>,
    path: &Option<String>,
) -> Result<OperationSource, GraphqlError> {
    graphql_source_impl(document, path)
}

/// Test seam: the exactly-one rule is exercised from tests.rs through here.
#[cfg(test)]
pub(crate) mod test_hooks {
    use crate::models::server::GraphqlOperationConfig;

    pub(crate) fn graphql_source_for_test(
        op: &GraphqlOperationConfig,
    ) -> Result<super::OperationSource, super::GraphqlError> {
        super::graphql_source(&op.document, &op.path)
    }
}

fn graphql_source_impl(
    document: &Option<String>,
    path: &Option<String>,
) -> Result<OperationSource, GraphqlError> {
    let has_inline = document.as_deref().map(|d| !d.trim().is_empty()).unwrap_or(false);
    let has_path = path.as_deref().map(|p| !p.trim().is_empty()).unwrap_or(false);
    if has_inline == has_path {
        return Err(GraphqlError::SourceAmbiguous("source".to_string()));
    }
    if has_inline {
        Ok(OperationSource::Inline(document.clone().unwrap_or_default()))
    } else {
        Ok(OperationSource::Path {
            path: path.clone().unwrap_or_default(),
        })
    }
}

fn urlencode(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char)
            }
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

/// Security-shape helper kept next to the executor for the pool's mapping
/// (four types, same as the openapi branch).
pub fn security_kind(security: &OpenApiSecurity) -> &'static str {
    match security.security_type.as_str() {
        "apiKey" => "apiKey",
        "http" => "http",
        "oauth2" => "oauth2",
        "openIdConnect" => "openIdConnect",
        _ => "none",
    }
}

#[cfg(test)]
mod t21_graphql_4xx_tests {
    use super::graphql_4xx_with_errors;

    /// T21.4（origin #2006）：4xx + errors body → 透出为 has_errors 结果。
    #[test]
    fn surfaces_server_errors_on_4xx() {
        let body = serde_json::json!({
            "errors": [{ "message": "Variable '$limit' of required type 'Int!' was not provided." }]
        });
        let got = graphql_4xx_with_errors(&body).expect("errors body must surface");
        assert!(got.has_errors);
        assert_eq!(got.body["errors"][0]["message"], body["errors"][0]["message"]);
    }

    #[test]
    fn non_json_or_errorless_body_falls_back_to_http_error() {
        assert!(graphql_4xx_with_errors(&serde_json::Value::Null).is_none());
        assert!(graphql_4xx_with_errors(&serde_json::json!({"data": null})).is_none());
        // 空 errors 数组不算。
        assert!(graphql_4xx_with_errors(&serde_json::json!({"errors": []})).is_none());
    }
}
