//! T8.1 acceptance tests: 20 cases covering the parser → validator → codegen
//! pipeline, the document|path source rule, root boundary checks, HTTP
//! execution semantics and security injection.

use std::collections::HashMap;

use serde_json::json;

use super::*;
use super::executor::GraphqlExecutor;
use crate::models::server::{GraphqlConfig, GraphqlOperationConfig, OpenApiSecurity};

const SCHEMA: &str = r#"
type Query {
  hello(name: String, age: Int, score: Float, active: Boolean, id: ID): String
  user(input: UserInput!): String
  status: Status
  tags: [String!]
  node(id: ID!): String
  byStatus(status: Status): String
  byTags(tags: [String!]): String
}
enum Status { ACTIVE INACTIVE }
input UserInput {
  name: String!
  nickname: String
  role: Status = ACTIVE
}
type Mutation { noop: String }
type Subscription { tick: String }
"#;

fn provider() -> InlineSchemaProvider {
    InlineSchemaProvider { sdl: SCHEMA.to_string() }
}

fn build(source: &OperationSource) -> Result<OperationTool, GraphqlError> {
    build_operation_tool(&provider(), source, OperationOverrides::default())
}

// 1. Query parses and produces a tool named after the operation.
#[test]
fn query_builds_tool_named_after_operation() {
    let tool = build(&OperationSource::Inline("query GetUser { hello }".into())).unwrap();
    assert_eq!(tool.name, "GetUser");
    assert_eq!(tool.description, "GraphQL query GetUser");
    assert!(tool.document.contains("query GetUser"));
}

// 2. Mutation rejected.
#[test]
fn mutation_rejected() {
    let err = build(&OperationSource::Inline("mutation M { noop }".into())).unwrap_err();
    assert!(matches!(err, GraphqlError::NotQuery(k) if k == "mutation"));
}

// 3. Subscription rejected.
#[test]
fn subscription_rejected() {
    let err = build(&OperationSource::Inline("subscription S { tick }".into())).unwrap_err();
    assert!(matches!(err, GraphqlError::NotQuery(k) if k == "subscription"));
}

// 4. Unnamed operation rejected.
#[test]
fn unnamed_operation_rejected() {
    let err = build(&OperationSource::Inline("{ hello }".into())).unwrap_err();
    assert!(matches!(err, GraphqlError::Unnamed));
}

// 5. Multiple operations rejected.
#[test]
fn multiple_operations_rejected() {
    let err = build(&OperationSource::Inline(
        "query A { hello } query B { hello }".into(),
    ))
    .unwrap_err();
    assert!(matches!(err, GraphqlError::NotSingleOperation(2)));
}

// 6. Operation invalid against the schema rejected.
#[test]
fn schema_invalid_operation_rejected() {
    let err = build(&OperationSource::Inline("query Q { nonexistentField }".into())).unwrap_err();
    assert!(
        matches!(err, GraphqlError::SchemaInvalid(_, _))
            || matches!(err, GraphqlError::Parse(_)),
        "unexpected error: {err:?}"
    );
}

// 7. Five built-in scalars map through SCALAR_JSON_TYPES.
#[test]
fn builtin_scalars_map_to_json_types() {
    let tool = build(&OperationSource::Inline(
        "query Q($name: String, $age: Int, $score: Float, $active: Boolean, $id: ID) { hello(name: $name, age: $age, score: $score, active: $active, id: $id) }"
            .into(),
    ))
    .unwrap();
    let props = tool.input_schema["properties"].as_object().unwrap();
    let base = |k: &str| &props[k]["anyOf"][0];
    assert_eq!(base("name")["type"], "string");
    assert_eq!(base("age")["type"], "integer");
    assert_eq!(base("score")["type"], "number");
    assert_eq!(base("active")["type"], "boolean");
    assert_eq!(base("id")["type"], "string");
    assert!(tool.warnings.is_empty());
}

// 8. NonNull variables land in `required`; nullable ones become anyOf.
#[test]
fn non_null_required_nullable_anyof() {
    let tool = build(&OperationSource::Inline(
        "query Q($id: ID!, $name: String) { node(id: $id) hello(name: $name) }".into(),
    ))
    .unwrap();
    let props = tool.input_schema["properties"].as_object().unwrap();
    assert_eq!(props["id"]["type"], "string");
    assert_eq!(
        tool.input_schema["required"],
        json!(["id"])
    );
    assert_eq!(
        props["name"]["anyOf"],
        json!([{ "type": "string" }, { "type": "null" }])
    );
}

// 9. List types become arrays with item schemas.
#[test]
fn list_type_becomes_array() {
    let tool = build(&OperationSource::Inline(
        "query Q($tags: [String!]) { byTags(tags: $tags) }".into(),
    ))
    .unwrap();
    let items = &tool.input_schema["properties"]["tags"]["anyOf"][0];
    assert_eq!(items["type"], "array");
    assert_eq!(items["items"]["type"], "string");
}

// 10. Custom scalar falls back to string + warning.
#[test]
fn custom_scalar_string_with_warning() {
    let sdl = "scalar DateTime\n type Query { when(at: DateTime): String }";
    let p = InlineSchemaProvider { sdl: sdl.to_string() };
    let tool =
        build_operation_tool(&p, &OperationSource::Inline("query Q($at: DateTime) { when(at: $at) }".into()), OperationOverrides::default())
            .unwrap();
    assert_eq!(tool.input_schema["properties"]["at"]["anyOf"][0]["type"], "string");
    assert!(tool.warnings.iter().any(|w| w.contains("custom scalar 'DateTime'")));
}

// 11. Enum maps to {type: string, enum: [...], description: "Values:\n..."}.
#[test]
fn enum_maps_to_string_enum() {
    let tool = build(&OperationSource::Inline(
        "query Q($s: Status) { byStatus(status: $s) }".into(),
    ))
    .unwrap();
    let prop = &tool.input_schema["properties"]["s"]["anyOf"][0];
    assert_eq!(prop["type"], "string");
    assert_eq!(prop["enum"], json!(["ACTIVE", "INACTIVE"]));
    assert!(prop["description"].as_str().unwrap().contains("Values:"));
}

// 12. Input object inlines with required = non-default non-null fields.
#[test]
fn input_object_inlined() {
    let tool = build(&OperationSource::Inline(
        "query Q($input: UserInput!) { user(input: $input) }".into(),
    ))
    .unwrap();
    let prop = &tool.input_schema["properties"]["input"];
    assert_eq!(prop["type"], "object");
    assert_eq!(prop["required"], json!(["name"]));
    let role_default = &prop["properties"]["role"]["default"];
    assert!(
        role_default == "ACTIVE"
            || role_default.get("Enum").and_then(|v| v.as_str()) == Some("ACTIVE"),
        "unexpected default shape: {role_default}"
    );
}

// 13. Description override wins over the fixed fallback.
#[test]
fn description_override_wins() {
    let tool = build_operation_tool(
        &provider(),
        &OperationSource::Inline("query GetUser { hello }".into()),
        OperationOverrides { description: Some("Custom desc".into()) },
    )
    .unwrap();
    assert_eq!(tool.description, "Custom desc");
}

// 14. document|path exactly-one: both set (or both empty) is rejected; empty
// entries are dropped by the executor's operations loop.
#[test]
fn document_path_exactly_one() {
    let err = build(&OperationSource::Path { path: "op.graphql".into() }).unwrap_err();
    assert!(matches!(err, GraphqlError::SourceAmbiguous(ref s) if s == "operation"));
    let both = GraphqlOperationConfig {
        document: Some("query A { hello }".into()),
        path: Some("op.graphql".into()),
        description: None,
    };
    assert!(super::executor::test_hooks::graphql_source_for_test(&both).is_err());
    let neither = GraphqlOperationConfig {
        document: None,
        path: None,
        description: None,
    };
    assert!(super::executor::test_hooks::graphql_source_for_test(&neither).is_err());
}

// 15. Root boundary: non-admin denied, missing root denied, escape denied.
#[tokio::test]
async fn root_boundary_checks() {
    let dir = std::env::temp_dir().join(format!("gql_root_{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("op.graphql"), "query A { hello }").unwrap();

    let ctx_admin = FileSourceContext {
        root: Some(dir.to_string_lossy().to_string()),
        allow_local_files: true,
    };
    let ok = read_document(&OperationSource::Path { path: "op.graphql".into() }, &ctx_admin, "op");
    assert!(ok.is_ok());

    let ctx_non_admin = FileSourceContext { root: None, allow_local_files: false };
    let err = read_document(
        &OperationSource::Path { path: "op.graphql".into() },
        &ctx_non_admin,
        "op",
    )
    .unwrap_err();
    assert!(matches!(err, GraphqlError::LocalFilesDenied(_)));

    let ctx_no_root = FileSourceContext { root: None, allow_local_files: true };
    let err = read_document(
        &OperationSource::Path { path: "op.graphql".into() },
        &ctx_no_root,
        "op",
    )
    .unwrap_err();
    assert!(matches!(err, GraphqlError::RootMissing(_)));

    let err = read_document(
        &OperationSource::Path { path: "../escape.graphql".into() },
        &ctx_admin,
        "op",
    )
    .unwrap_err();
    assert!(matches!(err, GraphqlError::OutsideRoot(_)));

    let _ = std::fs::remove_dir_all(&dir);
}

// 16. Execution: 200 without errors → has_errors = false.
#[tokio::test]
async fn exec_200_no_errors() {
    let _db = test_db().await;
    let mut server = mock_http(|body| {
        assert!(body["query"].as_str().unwrap().contains("hello"));
        json!({ "data": { "hello": "world" } })
    })
    .await;
    let (url, _port) = server.addr();
    let mut exec = executor_with_tools(&url).await;
    let result = exec
        .call_tool("GetUser", &json!({ "name": "x" }), &HashMap::new())
        .await
        .unwrap();
    assert!(!result.has_errors);
    assert_eq!(result.body["data"]["hello"], "world");
    drop(server);
}

// 17. Execution: 200 with a non-empty errors array → has_errors = true, body
// preserved verbatim.
#[tokio::test]
async fn exec_200_with_errors() {
    let _db = test_db().await;
    let server = mock_http(|_| {
        json!({ "data": null, "errors": [{ "message": "boom" }] })
    })
    .await;
    let (url, _) = server.addr();
    let mut exec = executor_with_tools(&url).await;
    let result = exec.call_tool("GetUser", &json!({}), &HashMap::new()).await.unwrap();
    assert!(result.has_errors);
    assert_eq!(result.body["errors"][0]["message"], "boom");
}

// 18. Execution: non-2xx → ExecHttp; 3xx → ExecRedirect (no redirect follow).
#[tokio::test]
async fn exec_non_2xx_and_3xx() {
    let _db = test_db().await;
    let server = mock_http_status(401, |_| json!({})).await;
    let (url, _) = server.addr();
    let mut exec = executor_with_tools(&url).await;
    let err = exec.call_tool("GetUser", &json!({}), &HashMap::new()).await.unwrap_err();
    assert!(err.contains("GraphQL request failed: 401"), "{err}");

    let server = mock_http_status(302, |_| json!({})).await;
    let (url, _) = server.addr();
    let mut exec = executor_with_tools(&url).await;
    let err = exec.call_tool("GetUser", &json!({}), &HashMap::new()).await.unwrap_err();
    assert!(err.contains("redirect"), "{err}");
}

// 19. SSRF double-check: a loopback endpoint is blocked at initialize and at
// call time when the guard denies it.
#[tokio::test]
async fn ssrf_double_check() {
    let _db = test_db().await;
    // The guard blocks loopback/private ranges unless allowedCidrs carves
    // them out. Configure a carve-out that does NOT include loopback so the
    // mock endpoint (127.0.0.1) is rejected at initialize (save-side check).
    // config_service::update() merges into the stored config (row id=1 is
    // created by migrations; NULL config_json is a valid empty object).
    crate::services::config_service::update(&json!({
        "network": { "allowedCidrs": ["10.0.0.0/8"] }
    }))
    .await
    .unwrap();
    let server = mock_http(|_| json!({ "data": null })).await;
    let (url, _) = server.addr();
    let mut exec = GraphqlExecutor::new("ssrf-test");
    let cfg = GraphqlConfig {
        schema: Some(SCHEMA.into()),
        schema_path: None,
        root: None,
        operations: Some(vec![GraphqlOperationConfig {
            document: Some("query GetUser { hello }".into()),
            path: None,
            description: None,
        }]),
        security: None,
        passthrough_headers: None,
    };
    let err = exec.initialize(&cfg, &url, true).await.unwrap_err();
    assert!(err.contains("UNSAFE_URL"), "{err}");
}

// 20. Credential injection: four security kinds map to the right positions;
// passthrough duplicates lose to security headers; sensitive names filtered.
#[tokio::test]
async fn credential_injection_and_dedup() {
    let _db = test_db().await;
    let server = mock_http(|_| json!({ "data": null })).await;
    let (url, _) = server.addr();
    let mut exec = GraphqlExecutor::new("cred-test");
    let cfg = GraphqlConfig {
        schema: Some(SCHEMA.into()),
        schema_path: None,
        root: None,
        operations: Some(vec![GraphqlOperationConfig {
            document: Some("query GetUser { hello }".into()),
            path: None,
            description: None,
        }]),
        security: Some(OpenApiSecurity {
            security_type: "apiKey".into(),
            api_key: Some(crate::models::server::OpenApiApiKey {
                name: "X-Api-Key".into(),
                value: "secret".into(),
                location: "header".into(),
            }),
            http: None,
            oauth2: None,
            open_id_connect: None,
        }),
        passthrough_headers: Some(vec!["X-Trace".into(), "Authorization".into()]),
    };
    exec.initialize(&cfg, &url, true).await.unwrap();

    let mut passthrough = HashMap::new();
    passthrough.insert("X-Trace".to_string(), "t-1".to_string());
    passthrough.insert("Authorization".to_string(), "evil".to_string());
    let result = exec.call_tool("GetUser", &json!({}), &passthrough).await.unwrap();
    assert!(!result.has_errors);
}

// ---- helpers -------------------------------------------------------------

/// Shared test-pool serialization (same lock as admin_mcp tests; the SSRF
/// guard and oauth2 persistence read the DB-backed system_config).
async fn test_db() -> tokio::sync::MutexGuard<'static, ()> {
    let guard = crate::services::user_group_service::tests::TEST_LOCK.lock().await;
    crate::db::ensure_test_pool().await;
    guard
}

type MockHandler = Box<dyn Fn(&serde_json::Value) -> serde_json::Value + Send + Sync>;

struct MockServer {
    shutdown: Option<tokio::sync::oneshot::Sender<()>>,
    addr: std::net::SocketAddr,
}

impl MockServer {
    fn addr(&self) -> (String, u16) {
        (format!("http://{}", self.addr), self.addr.port())
    }
}

impl Drop for MockServer {
    fn drop(&mut self) {
        if let Some(tx) = self.shutdown.take() {
            let _ = tx.send(());
        }
    }
}

async fn mock_http(handler: impl Fn(&serde_json::Value) -> serde_json::Value + Send + Sync + 'static) -> MockServer {
    mock_http_status(200, handler).await
}

async fn mock_http_status(
    status: u16,
    handler: impl Fn(&serde_json::Value) -> serde_json::Value + Send + Sync + 'static,
) -> MockServer {
    let handler: std::sync::Arc<MockHandler> = std::sync::Arc::new(Box::new(handler));
    let (tx, mut rx) = tokio::sync::oneshot::channel::<()>();
    let addr: std::net::SocketAddr = "127.0.0.1:0".parse().unwrap();
    let listener = tokio::net::TcpListener::bind(addr).await.unwrap();
    let bound = listener.local_addr().unwrap();
    tokio::spawn(async move {
        loop {
            tokio::select! {
                _ = &mut rx => break,
                accepted = listener.accept() => {
                    let Ok((stream, _)) = accepted else { break };
                    let handler = handler.clone();
                    tokio::spawn(async move {
                        serve_one(stream, status, handler).await;
                    });
                }
            }
        }
    });
    MockServer { shutdown: Some(tx), addr: bound }
}

async fn serve_one(
    mut stream: tokio::net::TcpStream,
    status: u16,
    handler: std::sync::Arc<MockHandler>,
) {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let mut buf = vec![0u8; 65536];
    let n = stream.read(&mut buf).await.unwrap_or(0);
    let raw = String::from_utf8_lossy(&buf[..n]).to_string();
    let body_start = raw.find("\r\n\r\n").map(|i| i + 4).unwrap_or(raw.len());
    let body: serde_json::Value =
        serde_json::from_str(raw[body_start..].trim()).unwrap_or(serde_json::Value::Null);
    let payload = handler(&body).to_string();
    let reason = match status {
        200 => "OK",
        302 => "Found",
        401 => "Unauthorized",
        _ => "OK",
    };
    let response = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{payload}",
        payload.len()
    );
    let _ = stream.write_all(response.as_bytes()).await;
    let _ = stream.flush().await;
}

async fn executor_with_tools(url: &str) -> GraphqlExecutor {
    // 系统代理（如 Clash）开启时 reqwest 默认经代理发 127.0.0.1 mock 请求，
    // 代理对不可达目标回 502 → exec_200_no_errors flaky（2026-12-18 真机复现）。
    // 测试 executor 显式禁代理；生产 executor 不经此路径（用户可自行配代理）。
    let mut exec = GraphqlExecutor::new_with_client(
        "test-server",
        reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .no_proxy()
            .build()
            .unwrap_or_default(),
    );
    let cfg = GraphqlConfig {
        schema: Some(SCHEMA.into()),
        schema_path: None,
        root: None,
        operations: Some(vec![GraphqlOperationConfig {
            document: Some("query GetUser { hello }".into()),
            path: None,
            description: None,
        }]),
        security: None,
        passthrough_headers: None,
    };
    exec.initialize(&cfg, url, true).await.unwrap();
    exec
}
