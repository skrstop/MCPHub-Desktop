/// OpenAPI transport — uses `rmcp-openapi` as a library to convert OpenAPI specs
/// into MCP tools and handle HTTP calls to the actual API endpoints.
///
/// Supports two modes:
/// - URL mode: fetches the OpenAPI spec from a remote URL
/// - Schema mode: uses an inline JSON schema directly
use super::client::McpTransport;
use crate::models::server::{Tool, ToolCallResult};
use crate::services::app_logger;
use anyhow::{anyhow, Result};
use async_trait::async_trait;
use rmcp_openapi::{Server as OpenApiServer, config::Authorization};
use serde_json::{json, Value};
use std::collections::HashMap;
use url::Url;

/// Configuration for an OpenAPI MCP server
#[derive(Debug, Clone)]
pub struct OpenApiConfig {
    /// URL to fetch the OpenAPI spec from
    pub spec_url: Option<String>,
    /// Inline OpenAPI spec JSON (if not using URL)
    pub spec_schema: Option<Value>,
    /// OpenAPI version (e.g. "3.1.0")
    pub version: String,
    /// Security configuration
    pub security: Option<OpenApiSecurity>,
    /// Authentication for the spec document download (origin #1079/#1604).
    /// `None` inherits the default behaviour (user headers attached, no
    /// `security` credentials). `Some(Anonymous)` downloads with no
    /// credentials and no static headers. `Some(Credential)` names a
    /// dedicated credential applied only to the document fetch.
    pub spec_security: Option<SpecSecurity>,
    /// Headers to pass through to the API
    pub passthrough_headers: HashMap<String, String>,
    /// Extra headers configured for this server
    pub headers: HashMap<String, String>,
}

/// Spec-download authentication (origin #1079/#1604).
#[derive(Debug, Clone)]
pub enum SpecSecurity {
    /// Fetch the document anonymously: no credentials, no static headers.
    Anonymous,
    /// Dedicated credential applied only to the spec fetch.
    Credential(OpenApiSecurity),
}

#[derive(Debug, Clone)]
pub enum OpenApiSecurity {
    ApiKey {
        name: String,
        location: String, // "header" | "query" | "cookie"
        value: String,
    },
    Http {
        scheme: String, // "bearer" | "basic"
        credentials: String,
    },
    OAuth2 {
        token: String,
    },
    OpenIdConnect {
        url: String,
        token: String,
    },
}

pub struct OpenapiTransport {
    config: OpenApiConfig,
    server_name: String,
    /// The rmcp-openapi server instance (populated after connect)
    server: Option<OpenApiServer>,
    /// Base URL extracted from the spec
    base_url: Option<Url>,
    /// Whether we've successfully connected (loaded the spec)
    connected: bool,
}

impl OpenapiTransport {
    /// R25: shared allowedCidrs read for both SSRF-guarded hops (spec fetch
    /// AND the spec-declared base_url — a public spec can otherwise declare
    /// `servers: [{url: "http://169.254.169.254/..."}]` and turn the app
    /// into an internal-network proxy).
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

    pub fn new(server_name: impl Into<String>, config: OpenApiConfig) -> Self {
        Self {
            config,
            server_name: server_name.into(),
            server: None,
            base_url: None,
            connected: false,
        }
    }

    /// Fetch the OpenAPI spec from URL or use inline schema
    async fn fetch_spec(&self) -> Result<Value> {
        if let Some(ref schema) = self.config.spec_schema {
            // Use inline schema directly
            log::info!("[{}] Using inline OpenAPI schema", self.server_name);
            return Ok(schema.clone());
        }

        if let Some(ref url) = self.config.spec_url {
            // Fetch spec from URL (bounded: 30s total + 32MB body cap).
            // R21: spec URLs commonly carry ?api_key=... — scrub userinfo
            // before the message lands in app_log + FTS.
            log::info!(
                "[{}] Fetching OpenAPI spec from URL: {}",
                self.server_name,
                crate::rag::git::scrub_credentials(url)
            );
            // SSRF guard (origin #1300/#1294 mirror): validate scheme + every
            // resolved IP against the internal-range blocklist, with
            // system_config.network.allowedCidrs carve-outs, then PIN the
            // validated IPs so a rebinding DNS answer between validation and
            // connect cannot bypass the check. Fail closed.
            let allowed_cidrs = Self::ssrf_allowed_cidrs().await;
            let pinned = match crate::services::ssrf_guard::assert_safe_url(url, &allowed_cidrs)
                .await
            {
                Ok(addrs) => addrs,
                Err(reason) => {
                    let msg = format!(
                        "UNSAFE_URL: spec fetch blocked by SSRF guard ({reason}); configure system_config.network.allowedCidrs to allow internal ranges"
                    );
                    log::warn!("[{}] {}", self.server_name, msg);
                    return Err(anyhow::anyhow!(msg));
                }
            };
            let pinned_domain = url::Url::parse(url)
                .ok()
                .and_then(|u| u.host_str().map(|h| h.trim_start_matches('[').trim_end_matches(']').to_string()));
            // SSRF: no redirects at all — a public spec URL that 302s to an
            // internal host would re-resolve through system DNS with no
            // validation and no pin, fully bypassing the guard below
            // (round-18 review; origin closes this with per-hop
            // re-validation + 5-hop cap — desktop fails closed instead).
            let mut builder = reqwest::Client::builder()
                .timeout(std::time::Duration::from_secs(30))
                .redirect(reqwest::redirect::Policy::none());
            if let (Some(domain), addrs) = (&pinned_domain, pinned.as_slice()) {
                if !addrs.is_empty() {
                    builder = builder.resolve_to_addrs(domain, addrs);
                }
            }
            // Fail closed: a builder failure on this security-relevant path
            // must NOT fall back to an unpinned default client (round-18
            // review).
            let client = builder
                .build()
                .map_err(|e| anyhow::anyhow!("UNSAFE_URL: spec-fetch client build failed: {e}"))?;

            // Spec-fetch headers per `specSecurity` (origin #1079/#1604):
            // absent → user static headers (inherit); `none` → anonymous (no
            // credentials, no static headers); dedicated credential → user
            // headers plus the named credential applied only to this fetch.
            let mut query_pairs: Vec<(String, String)> = Vec::new();
            let spec_headers: Vec<(String, String)> = match &self.config.spec_security {
                Some(SpecSecurity::Anonymous) => {
                    log::info!(
                        "[{}] specSecurity=none: fetching spec anonymously (no credentials, no static headers)",
                        self.server_name
                    );
                    Vec::new()
                }
                Some(SpecSecurity::Credential(sec)) => {
                    let mut headers = self.config.headers.clone();
                    query_pairs = Self::apply_spec_credential(&mut headers, sec, self.server_name.as_str())?;
                    headers.into_iter().collect()
                }
                None => {
                    // 上游 parity（openapi.ts specClient = specHttpClient ??
                    // httpClient）：specSecurity 缺省时 spec 下载走主客户端
                    // 语义——继承 `security` 凭据（spec URL 常与 API 同一
                    // 凭据保护，#1079 文档化的回退场景）。
                    let mut headers = self.config.headers.clone();
                    if let Some(sec) = &self.config.security {
                        if let Ok(pairs) =
                            Self::apply_spec_credential(&mut headers, sec, self.server_name.as_str())
                        {
                            query_pairs = pairs;
                        } else {
                            log::warn!(
                                "[{}] inheriting `security` credential for spec fetch failed",
                                self.server_name
                            );
                        }
                    }
                    headers.into_iter().collect()
                }
            };
            // query 凭据拼到本次 spec URL（在 headers 匹配之后，凭据已收集）。
            let url = if query_pairs.is_empty() {
                url.to_string()
            } else {
                let sep = if url.contains('?') { '&' } else { '?' };
                let extra: Vec<String> = query_pairs
                    .iter()
                    .map(|(k, v)| format!("{k}={v}"))
                    .collect();
                format!("{url}{sep}{}", extra.join("&"))
            };
            let mut req = client.get(&url);
            for (k, v) in &spec_headers {
                // Validate name/value: RequestBuilder::header PANICS on invalid
                // HeaderName/HeaderValue (non-ASCII, control chars) — a bad
                // user config would crash the connect path. Same guard as
                // build_default_headers.
                let name = reqwest::header::HeaderName::try_from(k.as_str());
                let value = reqwest::header::HeaderValue::try_from(v.as_str());
                let (name, value) = match (name, value) {
                    (Ok(n), Ok(val)) => (n, val),
                    (Err(e), _) => {
                        log::warn!("[{}] Skipping invalid spec-fetch header name '{}': {}", self.server_name, k, e);
                        continue;
                    }
                    (_, Err(e)) => {
                        log::warn!("[{}] Skipping invalid spec-fetch header '{}': {}", self.server_name, k, e);
                        continue;
                    }
                };
                log::debug!("[{}] Adding header: {} (len={})", self.server_name, k, v.len());
                req = req.header(name, value);
            }

            let resp = req.send().await.map_err(|e| {
                // R25: reqwest error Display embeds the full URL — scrub
                // before it lands in app_log + FTS.
                log::error!(
                    "[{}] Failed to fetch OpenAPI spec: {}",
                    self.server_name,
                    crate::rag::git::scrub_credentials(&e.to_string())
                );
                e
            })?;

            log::info!("[{}] OpenAPI spec response: status={}", self.server_name, resp.status());

            if !resp.status().is_success() {
                return Err(anyhow!(
                    "Failed to fetch OpenAPI spec from {}: HTTP {}",
                    crate::rag::git::scrub_credentials(&url),
                    resp.status()
                ));
            }

            // Cap the download size: specs come from user-configured URLs —
            // an unbounded body read is a memory-exhaustion hazard.
            const MAX_SPEC_BYTES: usize = 32 * 1024 * 1024;
            if let Some(len) = resp.content_length() {
                if len as usize > MAX_SPEC_BYTES {
                    return Err(anyhow!(
                        "OpenAPI spec from {} exceeds the {}MB size limit ({} bytes)",
                        crate::rag::git::scrub_credentials(&url),
                        MAX_SPEC_BYTES / (1024 * 1024),
                        len
                    ));
                }
            }
            // Stream with a hard cap: `bytes()` buffers the WHOLE body before
            // the length check runs — a chunked (no content-length) malicious
            // server could allocate gigabytes inside the 30s timeout window.
            let mut body: Vec<u8> = Vec::new();
            let mut stream = resp;
            while let Some(chunk) = stream.chunk().await? {
                if body.len() + chunk.len() > MAX_SPEC_BYTES {
                    return Err(anyhow!(
                        "OpenAPI spec from {} exceeds the {}MB size limit (>{} bytes streamed)",
                        crate::rag::git::scrub_credentials(&url),
                        MAX_SPEC_BYTES / (1024 * 1024),
                        body.len() + chunk.len()
                    ));
                }
                body.extend_from_slice(&chunk);
            }
            let spec: Value = serde_json::from_slice(&body)?;
            log::info!("[{}] OpenAPI spec fetched successfully", self.server_name);
            return Ok(spec);
        }

        Err(anyhow!(
            "OpenAPI server '{}' has no spec_url or spec_schema configured",
            self.server_name
        ))
    }

    /// Build the outbound default headers: user headers + passthrough headers
    /// + configured security credentials.
    ///
    /// rmcp-openapi and the desktop now share reqwest 0.13 (unified during the
    /// rmcp migration), so `HeaderMap` types are compatible and the credentials
    /// can be applied for real — previously this was impossible (version
    /// mismatch) and `config.security` was dead config (logged, never used).
    /// Query/cookie-placed apiKey cannot ride default headers; those fall back
    /// to whatever the spec's security schemes define.
    /// Apply a dedicated spec-download credential to the header map (origin
    /// #1079/#1604): the named credential is used ONLY for the document
    /// fetch — API-call credentials (`security`) never mix into it. A
    /// credential carrying Authorization overwrites the user header, matching
    /// "the spec endpoint authenticates differently from the API".
    /// Basic 凭据编码（上游 httpSecurity.ts:52-70 #1079 parity）：裸
    /// `user:pass` 自动 base64；已是可解码为含 `:` 可打印文本的预编码值
    /// 则原样保留。
    fn basic_auth_value(credentials: &str) -> String {
        fn looks_preencoded(s: &str) -> bool {
            use base64::Engine as _;
            base64::engine::general_purpose::STANDARD
                .decode(s)
                .ok()
                .and_then(|b| String::from_utf8(b).ok())
                .map(|d| d.contains(':') && d.chars().all(|c| c.is_ascii_graphic() || c == ' '))
                .unwrap_or(false)
        }
        if credentials.contains(':') && !looks_preencoded(credentials) {
            use base64::Engine as _;
            format!(
                "Basic {}",
                base64::engine::general_purpose::STANDARD.encode(credentials)
            )
        } else {
            format!("Basic {}", credentials)
        }
    }

    fn apply_spec_credential(
        headers: &mut HashMap<String, String>,
        sec: &OpenApiSecurity,
        server_name: &str,
    ) -> anyhow::Result<Vec<(String, String)>> {
        // 返回 query 位置的凭据对（由调用方拼到本次 spec URL）——不再用
        // 全局静态暂存：静态会被下一次 fetch 的 take 提前消费（首次 fetch
        // 丢凭据）且并发/多服务器场景互相污染（A 的 key 拼到 B 的 URL）。
        let mut query_pairs: Vec<(String, String)> = Vec::new();
        // Malformed fallback (pool.rs parity): all-empty fields mean "no
        // usable credential" — skip instead of emitting empty header values.
        let malformed = match sec {
            OpenApiSecurity::ApiKey { name, value, .. } => name.is_empty() && value.is_empty(),
            OpenApiSecurity::Http { credentials, .. } => credentials.is_empty(),
            OpenApiSecurity::OAuth2 { token } => token.is_empty(),
            OpenApiSecurity::OpenIdConnect { token, .. } => token.is_empty(),
        };
        if malformed {
            // 上游 parity（openapi.ts 构造器）：oauth2/openIdConnect 声明了
            // specSecurity 却没有 token 是配置错误——fail closed 拒绝连接，
            // 而不是静默匿名拉取可能无权访问的 spec。
            if matches!(
                sec,
                OpenApiSecurity::OAuth2 { .. } | OpenApiSecurity::OpenIdConnect { .. }
            ) {
                return Err(anyhow!(
                    "server '{server_name}': specSecurity declares oauth2/openIdConnect but no token is configured"
                ));
            }
            log::warn!(
                "[{}] specSecurity malformed (missing payload); skipping spec auth headers",
                server_name
            );
            return Ok(query_pairs);
        }
        match sec {
            OpenApiSecurity::ApiKey { name, location, value } => {
                if location.eq_ignore_ascii_case("header") {
                    headers.insert(name.clone(), value.clone());
                } else if location.eq_ignore_ascii_case("cookie") {
                    // 上游 applySecurityToClient 支持 cookie 位置（Cookie 头）。
                    let existing = headers
                        .iter()
                        .find(|(k, _)| k.eq_ignore_ascii_case("cookie"))
                        .map(|(_, v)| v.clone());
                    let merged = match existing {
                        Some(prev) => format!("{prev}; {name}={value}"),
                        None => format!("{name}={value}"),
                    };
                    headers.retain(|k, _| !k.eq_ignore_ascii_case("cookie"));
                    headers.insert("Cookie".to_string(), merged);
                } else if location.eq_ignore_ascii_case("query") {
                    // query 位置：返回给调用方拼到本次 spec URL。
                    query_pairs.push((name.clone(), value.clone()));
                } else {
                    return Err(anyhow!(
                        "server '{}': specSecurity apiKey location '{}' is not supported (header/cookie/query)",
                        server_name,
                        location
                    ));
                }
            }
            OpenApiSecurity::Http { scheme, credentials } => {
                let v = if scheme.eq_ignore_ascii_case("basic") {
                    Self::basic_auth_value(credentials)
                } else {
                    format!("Bearer {}", credentials)
                };
                headers.insert("Authorization".to_string(), v);
            }
            OpenApiSecurity::OAuth2 { token } => {
                headers.insert("Authorization".to_string(), format!("Bearer {}", token));
            }
            OpenApiSecurity::OpenIdConnect { token, .. } => {
                headers.insert("Authorization".to_string(), format!("Bearer {}", token));
            }
        }
        Ok(query_pairs)
    }

    fn build_default_headers(&self) -> anyhow::Result<reqwest::header::HeaderMap> {
        let mut map = reqwest::header::HeaderMap::new();
        let mut insert = |name: &str, value: &str| {
            if let (Ok(n), Ok(v)) = (
                reqwest::header::HeaderName::try_from(name),
                reqwest::header::HeaderValue::from_str(value),
            ) {
                map.insert(n, v);
            } else {
                log::warn!("[{}] skipping invalid header '{}' (value encoding)", self.server_name, name);
            }
        };
        for (k, v) in &self.config.headers {
            insert(k, v);
        }
        for (k, v) in &self.config.passthrough_headers {
            insert(k, v);
        }
        if let Some(sec) = &self.config.security {
            // Malformed config fallback (pool.rs): a security variant with all
            // empty fields means "no usable credentials" — skip instead of
            // emitting empty header values that would mask spec-level schemes.
            let malformed = match sec {
                OpenApiSecurity::ApiKey { name, value, .. } => name.is_empty() && value.is_empty(),
                OpenApiSecurity::Http { credentials, .. } => credentials.is_empty(),
                OpenApiSecurity::OAuth2 { token } => token.is_empty(),
                OpenApiSecurity::OpenIdConnect { token, .. } => token.is_empty(),
            };
            if malformed {
                log::warn!(
                    "[{}] security config malformed (missing payload); skipping auth headers, relying on spec security schemes",
                    self.server_name
                );
            } else {
                match sec {
                    OpenApiSecurity::ApiKey { name, location, value } => {
                        if location.eq_ignore_ascii_case("header") {
                            insert(name, value);
                        } else {
                            // rmcp-openapi 0.32 NEVER applies spec securitySchemes
                            // to outgoing requests (verified in vendored source:
                            // only default_headers + Authorization passthrough
                            // inject credentials). The old "relying on spec
                            // security schemes" log pointed users at a fallback
                            // that does not exist — every call went out
                            // unauthenticated and failed 401 downstream. Fail
                            // loudly at connect instead of silently unauthenticated.
                            return Err(anyhow!(
                                "server '{}': apiKey security scheme with location '{}' is not supported (only 'header'); configure the credential as a header or add it to the tool's parameters explicitly",
                                self.server_name, location
                            ));
                        }
                    }
                    OpenApiSecurity::Http { scheme, credentials } => {
                        let v = if scheme.eq_ignore_ascii_case("basic") {
                            Self::basic_auth_value(credentials)
                        } else {
                            format!("Bearer {}", credentials)
                        };
                        insert("Authorization", &v);
                    }
                    OpenApiSecurity::OAuth2 { token } => {
                        insert("Authorization", &format!("Bearer {}", token));
                    }
                    OpenApiSecurity::OpenIdConnect { token, .. } => {
                        insert("Authorization", &format!("Bearer {}", token));
                    }
                }
            }
        }
        Ok(map)
    }

    /// Extract base URL from the OpenAPI spec.
    ///
    /// Tries multiple strategies:
    /// 1. OpenAPI 3.x: `servers[0].url`
    /// 2. Swagger 2.0: `schemes[0] + host + basePath`
    /// 3. Falls back to `http://localhost` if nothing found
    /// R25: `spec_url` anchors relative server URLs (OpenAPI spec: relative
    /// URLs resolve against the spec's own host) — the previous
    /// `http://localhost` fallback sent every tool call at arbitrary local
    /// ports. Unresolvable (inline schema + relative URL) → None → connect
    /// fails closed with the "no base URL" error.
    fn extract_base_url(spec: &Value, spec_url: Option<&str>) -> Option<Url> {
        // Strategy 1: OpenAPI 3.x servers array
        if let Some(servers) = spec.get("servers").and_then(|v| v.as_array()) {
            if let Some(first) = servers.first() {
                if let Some(url) = first.get("url").and_then(|v| v.as_str()) {
                    if !url.is_empty() {
                        // OpenAPI server URLs may contain {variable} templates that must be
                        // substituted with the variable's `default` before use (e.g. a spec
                        // declares `url: '{server}/api/v1'` with `variables.server.default`).
                        // Without substitution the literal '{server}/api/v1' is misclassified
                        // as a relative path and glued onto the spec source host, 404-ing
                        // every tool call. Mirrors upstream fix (#959/#960).
                        let mut resolved_url = url.to_string();
                        if let Some(variables) = first.get("variables").and_then(|v| v.as_object()) {
                            for (name, variable) in variables {
                                if let Some(default) = variable.get("default").and_then(|v| v.as_str()) {
                                    resolved_url = resolved_url.replace(&format!("{{{}}}", name), default);
                                }
                            }
                        }

                        // Handle relative URLs (e.g. "/api/v1"): resolve
                        // against the spec source host (R25).
                        if resolved_url.starts_with('/') {
                            let origin = spec_url
                                .and_then(|u| Url::parse(u).ok())
                                .and_then(|u| {
                                    if u.host_str().is_some() {
                                        Some(u)
                                    } else {
                                        None
                                    }
                                })?;
                            let mut u = origin;
                            u.set_path(&resolved_url);
                            u.set_query(None);
                            u.set_fragment(None);
                            return Some(u);
                        }
                        if let Ok(parsed) = Url::parse(&resolved_url) {
                            return Some(parsed);
                        }
                    }
                }
            }
        }

        // Strategy 2: Swagger 2.0 (host + basePath + schemes)
        if let Some(host) = spec.get("host").and_then(|v| v.as_str()) {
            let scheme = spec
                .get("schemes")
                .and_then(|v| v.as_array())
                .and_then(|a| a.first())
                .and_then(|v| v.as_str())
                .unwrap_or("https");
            let base_path = spec
                .get("basePath")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let url_str = format!("{}://{}{}", scheme, host, base_path);
            if let Ok(parsed) = Url::parse(&url_str) {
                return Some(parsed);
            }
        }

        // Strategy 3: Check x-base-url extension (custom)
        if let Some(url) = spec.get("x-base-url").and_then(|v| v.as_str()) {
            if let Ok(parsed) = Url::parse(url) {
                return Some(parsed);
            }
        }

        None
    }
}

#[async_trait]
impl McpTransport for OpenapiTransport {
    async fn connect(&mut self) -> Result<()> {
        log::info!(
            "[{}] loading OpenAPI spec (url={:?}, schema={:?})",
            self.server_name,
            self.config.spec_url,
            self.config.spec_schema.as_ref().map(|_| "<inline>")
        );
        log::info!(
            "[{}] OpenAPI config: version={}, headers={}, security={}",
            self.server_name,
            self.config.version,
            format!("{} header(s) [values redacted]", self.config.headers.len()),
            self.config.security.as_ref().map_or("none".to_string(), |s| match s {
                OpenApiSecurity::ApiKey { .. } => "apiKey",
                OpenApiSecurity::Http { .. } => "http",
                OpenApiSecurity::OAuth2 { .. } => "oauth2",
                OpenApiSecurity::OpenIdConnect { .. } => "openIdConnect",
            }
            .to_string())
        );

        // 1. Fetch the spec
        let mut spec_value = self.fetch_spec().await?;
        // Origin #1482 at spec-import time: convert OpenAPI `nullable` into
        // JSON Schema `type: [T, "null"]` BEFORE tool generation, so
        // rmcp-openapi's call-time jsonschema validation accepts null exactly
        // where list_tools advertises it (F-1, review100full).
        crate::services::openapi_schema::normalize_spec_nullable(&mut spec_value);

        // 2. Extract base URL
        let base_url = Self::extract_base_url(&spec_value, self.config.spec_url.as_deref())
            .ok_or_else(|| anyhow!(
                "OpenAPI spec for '{}' has no base URL. Add one of:\n  - servers: [{{url: \"https://api.example.com\"}}]\n  - host + basePath (Swagger 2.0)\n  - x-base-url extension",
                self.server_name
            ))?;
        // R25: the spec-declared base_url drives EVERY outbound tool call —
        // run it through the same SSRF guard as the spec fetch. A public
        // spec declaring `servers: [{url: "http://169.254.169.254/..."}]`
        // must not turn the app into an internal-network/IMDS proxy.
        {
            let allowed_cidrs = Self::ssrf_allowed_cidrs().await;
            if let Err(reason) =
                crate::services::ssrf_guard::assert_safe_url(base_url.as_str(), &allowed_cidrs)
                    .await
            {
                return Err(anyhow!(
                    "UNSAFE_URL: OpenAPI base_url '{}' blocked by SSRF guard ({reason}); configure system_config.network.allowedCidrs to allow internal ranges",
                    base_url
                ));
            }
        }
        log::info!("[{}] OpenAPI base_url: {}", self.server_name, base_url);

        // 3. Create the rmcp-openapi server with real outbound credentials:
        // reqwest 0.13 is shared with rmcp-openapi, so configured security
        // (apiKey-in-header / bearer / basic / oauth2 / oidc) + user headers
        // apply to every API call. Previously default_headers was forced to
        // None (version-mismatch workaround) and `config.security` was dead.
        let default_headers = self.build_default_headers()?;
        log::info!(
            "[{}] outbound default headers: {} entrie(s), security applied: {}",
            self.server_name,
            default_headers.len(),
            self.config.security.is_some()
        );

        let mut server = OpenApiServer::new(
            spec_value,
            base_url.clone(),
            Some(default_headers),
            None, // filters
            false, // skip_tool_descriptions
            false, // skip_parameter_descriptions
            false, // insecure
        );

        // 5. Load the spec and generate tools — spec snapshot/restore is
        // CPU-bound ($ref lattice can explode); keep it off the async worker.
        let load = tokio::task::spawn_blocking(move || {
            server.load_openapi_spec().map(|_| server)
        })
        .await
        .map_err(|e| anyhow!("OpenAPI spec load task panicked for '{}': {}", self.server_name, e))?
        .map_err(|e| anyhow!("Failed to load OpenAPI spec for '{}': {}", self.server_name, e))?;
        let server = load;

        let tool_count = server.tool_count();
        log::info!(
            "[{}] OpenAPI transport connected ({} tools, base_url={})",
            self.server_name,
            tool_count,
            base_url
        );

        // Log tool names for debugging
        let mcp_tools = server.tool_collection.to_mcp_tools();
        for t in &mcp_tools {
            log::info!("[{}] OpenAPI tool: {}", self.server_name, t.name);
        }

        self.server = Some(server);
        self.base_url = Some(base_url);
        self.connected = true;
        Ok(())
    }

    async fn disconnect(&mut self) -> Result<()> {
        let msg = format!("[{}] Disconnecting OpenAPI transport...", self.server_name);
        log::info!("{}", msg);
        app_logger::log_to_db("info", &msg);

        self.server = None;
        self.connected = false;
        Ok(())
    }

    fn is_connected(&self) -> bool {
        self.connected
    }

    async fn list_tools(&self) -> Result<Vec<Tool>> {
        let server = self.server.as_ref()
            .ok_or_else(|| anyhow!("OpenAPI server '{}' not connected", self.server_name))?;

        let mcp_tools = server.tool_collection.to_mcp_tools();
        let tools = mcp_tools
            .into_iter()
            .map(|t| {
                let description = t.description
                    .map(|d| d.into_owned())
                    .filter(|d| !d.is_empty());
                let input_schema = serde_json::to_value(&*t.input_schema)
                    .unwrap_or(json!({"type": "object"}));
                // Mirror of origin #1482: normalize OpenAPI `nullable` into
                // JSON Schema `type: [T, "null"]` before exposing the tool.
                let input_schema = crate::services::openapi_schema::from_openapi_schema(&input_schema);
                Tool {
                    hidden_params: None,
            disable_result_compression: None,
                    name: t.name.into_owned(),
                    description,
                    input_schema,
                    server_name: self.server_name.clone(),
                    enabled: true,
                    // OpenAPI tools are synthesized, not from a real tools/list,
                    // so they carry no MCP annotations / outputSchema.
                    annotations: None,
                    output_schema: None,
                    title: None,
                    execution: None,
                    icons: None,
                    meta: None,
                    description_overridden: false,
                }
            })
            .collect();

        Ok(tools)
    }

    async fn call_tool(&self, name: &str, arguments: Value) -> Result<ToolCallResult> {
        let server = self.server.as_ref()
            .ok_or_else(|| anyhow!("OpenAPI server '{}' not connected", self.server_name))?;

        // Get the tool from the collection
        let tool = server.tool_collection.get_tool(name)
            .ok_or_else(|| anyhow!("Tool '{}' not found in OpenAPI server '{}'", name, self.server_name))?;

        // Log to database so it shows in the app's log viewer.
        // Arguments routinely carry secrets (API keys/tokens as tool params)
        // and app_logger PERSISTS info lines to the log DB — log key names +
        // a size summary instead of the full JSON (same reason header values
        // are redacted in this file).
        let arg_keys: Vec<&str> = arguments.as_object().map(|m| m.keys().map(String::as_str).collect()).unwrap_or_default();
        let start_msg = format!(
            "[{}] OpenAPI call_tool: name={}, base_url={:?}, arg_keys={:?}, arg_bytes={}",
            self.server_name,
            name,
            self.base_url,
            arg_keys,
            arguments.to_string().len()
        );
        log::info!("{}", start_msg);
        app_logger::log_to_db("info", &start_msg);

        // Execute the tool call with no authorization (auth is handled by headers)
        let result = tool.call(&arguments, Authorization::None, None).await
            .map_err(|e| {
                let err_msg = format!(
                    "[{}] OpenAPI call_tool FAILED: name={}, error={:#}",
                    self.server_name, name, e
                );
                log::warn!("{}", err_msg);
                app_logger::log_to_db("warn", &err_msg);
                anyhow!("Tool '{}' call failed: {:#}", name, e)
            })?;

        // Convert rmcp CallToolResult to our ToolCallResult
        let content: Vec<Value> = result.content
            .into_iter()
            .map(|c| serde_json::to_value(c).unwrap_or(json!(null)))
            .collect();

        let is_error = result.is_error.unwrap_or(false);

        // Log shape only (count + per-item size), not content — payloads
        // routinely carry secrets and log_to_db persists to the log DB
        // (same policy as the args logging above).
        let sizes: Vec<usize> = content
            .iter()
            .map(|c| serde_json::to_string(c).map(|s| s.len()).unwrap_or(0))
            .collect();
        let ok_msg = format!(
            "[{}] OpenAPI call_tool OK: name={}, is_error={}, content_items={}, bytes={:?}",
            self.server_name, name, is_error, content.len(), sizes
        );
        if is_error {
            log::warn!("{}", ok_msg);
            app_logger::log_to_db("warn", &ok_msg);
        } else {
            log::info!("{}", ok_msg);
        }

        Ok(ToolCallResult { content, is_error, structured_content: None, raw_meta: None })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn extract_base_url_substitutes_server_variables() {
        // Mirrors upstream #959: a server URL with a {variable} template must be
        // resolved against the variable's `default` before parsing.
        let spec = json!({
            "servers": [{
                "url": "{server}/api/v1",
                "variables": {
                    "server": { "default": "https://api.example.com" }
                }
            }]
        });
        let url = OpenapiTransport::extract_base_url(&spec, None).expect("should resolve");
        assert_eq!(url.as_str(), "https://api.example.com/api/v1");
    }

    #[test]
    fn extract_base_url_handles_plain_server_url() {
        let spec = json!({
            "servers": [{ "url": "https://api.example.com/v2" }]
        });
        let url = OpenapiTransport::extract_base_url(&spec, None).expect("should resolve");
        assert_eq!(url.as_str(), "https://api.example.com/v2");
    }

    #[test]
    fn extract_base_url_resolves_relative_against_spec_host() {
        // R25: relative server URLs resolve against the spec source host
        // (OpenAPI spec semantics), NOT http://localhost.
        let spec = json!({
            "servers": [{ "url": "/api/v1" }]
        });
        let url = OpenapiTransport::extract_base_url(
            &spec,
            Some("https://specs.example.com/x/openapi.json"),
        )
        .expect("should resolve");
        assert_eq!(url.as_str(), "https://specs.example.com/api/v1");
    }

    #[test]
    fn extract_base_url_relative_without_spec_url_fails_closed() {
        // R25: inline schema + relative server URL is unresolvable — no
        // http://localhost fallback (local-port scan/interaction primitive).
        let spec = json!({
            "servers": [{ "url": "/api/v1" }]
        });
        assert!(OpenapiTransport::extract_base_url(&spec, None).is_none());
    }

    #[test]
    fn extract_base_url_falls_back_to_swagger_2_host() {
        let spec = json!({
            "host": "api.example.com",
            "basePath": "/v3",
            "schemes": ["https"]
        });
        let url = OpenapiTransport::extract_base_url(&spec, None).expect("should resolve");
        assert_eq!(url.as_str(), "https://api.example.com/v3");
    }

    // ── specSecurity (origin #1079/#1604) ──────────────────────────────────

    fn spec_headers(config: OpenApiConfig) -> Vec<(String, String)> {
        // Mirrors the fetch_spec header selection: absent → user headers;
        // Anonymous → none; Credential → user headers + named credential.
        match &config.spec_security {
            Some(SpecSecurity::Anonymous) => Vec::new(),
            Some(SpecSecurity::Credential(sec)) => {
                let mut headers = config.headers.clone();
                OpenapiTransport::apply_spec_credential(&mut headers, sec, "test").unwrap();
                headers.into_iter().collect()
            }
            None => config.headers.clone().into_iter().collect(),
        }
    }

    #[test]
    fn spec_security_absent_inherits_user_headers() {
        let config = OpenApiConfig {
            spec_url: None,
            spec_schema: None,
            version: "3.1.0".into(),
            security: None,
            spec_security: None,
            passthrough_headers: HashMap::new(),
            headers: [("X-Custom".to_string(), "v".to_string())].into_iter().collect(),
        };
        let headers = spec_headers(config);
        assert!(headers.contains(&("X-Custom".to_string(), "v".to_string())));
    }

    #[test]
    fn spec_security_none_downloads_anonymously() {
        let config = OpenApiConfig {
            spec_url: None,
            spec_schema: None,
            version: "3.1.0".into(),
            security: None,
            spec_security: Some(SpecSecurity::Anonymous),
            passthrough_headers: HashMap::new(),
            headers: [("Authorization".to_string(), "Bearer x".to_string())].into_iter().collect(),
        };
        assert!(spec_headers(config).is_empty());
    }

    #[test]
    fn spec_security_credential_applies_only_to_spec_fetch() {
        let config = OpenApiConfig {
            spec_url: None,
            spec_schema: None,
            version: "3.1.0".into(),
            security: None,
            spec_security: Some(SpecSecurity::Credential(OpenApiSecurity::Http {
                scheme: "basic".into(),
                credentials: "dXNlcjpwYXNz".into(),
            })),
            passthrough_headers: HashMap::new(),
            headers: [("X-Custom".to_string(), "v".to_string())].into_iter().collect(),
        };
        let headers = spec_headers(config);
        assert!(headers.contains(&("X-Custom".to_string(), "v".to_string())));
        let auth = headers
            .iter()
            .find(|(k, _)| k == "Authorization")
            .map(|(_, v)| v.clone())
            .expect("spec credential applied");
        assert!(auth.starts_with("Basic "));
    }

    #[test]
    fn spec_security_credential_overwrites_user_authorization() {
        let config = OpenApiConfig {
            spec_url: None,
            spec_schema: None,
            version: "3.1.0".into(),
            security: None,
            spec_security: Some(SpecSecurity::Credential(OpenApiSecurity::OAuth2 {
                token: "spec-token".into(),
            })),
            passthrough_headers: HashMap::new(),
            headers: [("Authorization".to_string(), "Bearer api-token".to_string())]
                .into_iter()
                .collect(),
        };
        let headers = spec_headers(config);
        let auth = headers
            .iter()
            .find(|(k, _)| k == "Authorization")
            .map(|(_, v)| v.clone())
            .expect("authorization present");
        assert!(auth.ends_with("spec-token"));
    }

    #[test]
    fn spec_security_malformed_credential_skips_headers() {
        let mut headers = HashMap::new();
        headers.insert("X-Custom".to_string(), "v".to_string());
        OpenapiTransport::apply_spec_credential(
            &mut headers,
            &OpenApiSecurity::Http { scheme: "bearer".into(), credentials: String::new() },
            "test",
        )
        .unwrap();
        // Malformed (empty payload) → no auth header added, user headers kept.
        assert!(!headers.contains_key("Authorization"));
        assert!(headers.contains_key("X-Custom"));
    }

    #[test]
    fn spec_security_api_key_query_location_defers_to_url() {
        // 上游 applySecurityToClient 支持 query 位置（request interceptor
        // 语义）：apply_spec_credential 把凭据暂存，由 spec fetch 拼到 URL。
        let mut headers = HashMap::new();
        let err = OpenapiTransport::apply_spec_credential(
            &mut headers,
            &OpenApiSecurity::ApiKey {
                name: "api_key".into(),
                location: "query".into(),
                value: "v".into(),
            },
            "test",
        );
        assert!(err.is_ok(), "query 位置受支持（上游 parity）");
        assert!(!headers.contains_key("api_key"), "query 凭据不进 headers");
        // 凭据对由返回值交给调用方拼 URL（不再有全局暂存区）
        let pairs = err.unwrap();
        assert!(pairs.iter().any(|(k, v)| k == "api_key" && v == "v"));
    }

    #[test]
    fn spec_security_api_key_cookie_location_merges() {
        let mut headers = HashMap::new();
        headers.insert("Cookie".to_string(), "a=1".to_string());
        let err = OpenapiTransport::apply_spec_credential(
            &mut headers,
            &OpenApiSecurity::ApiKey {
                name: "api_key".into(),
                location: "cookie".into(),
                value: "v".into(),
            },
            "test",
        );
        assert!(err.is_ok());
        assert_eq!(headers.get("Cookie").unwrap(), "a=1; api_key=v");
    }

    #[test]
    fn spec_security_oauth2_without_token_fails_closed() {
        let mut headers = HashMap::new();
        let err = OpenapiTransport::apply_spec_credential(
            &mut headers,
            &OpenApiSecurity::OAuth2 { token: String::new() },
            "test",
        );
        assert!(err.is_err(), "oauth2 空 token 必须拒绝（上游构造器 parity）");
    }
}
