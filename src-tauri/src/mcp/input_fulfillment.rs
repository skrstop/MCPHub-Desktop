//! #1669 (D7) input_required 履约层：复用既有 Task 轮询，只补「问下游 → 回灌」一步。
//! 仅 perSessionClient 隔离连接、legacy 下游（!sep_2322）且注册了 ElicitationRelay 时启用
//! （调用方闸门，见 session_pool::run_call / rmcp_bridge::execute_tool_call）。

use std::time::{Duration, Instant};

use rmcp::model::{
    CallToolRequestParams, InputRequest, InputRequests, InputResponses, UpdateTaskParams,
};
use rmcp::service::ServiceError;

use crate::mcp::elicitation::{ElicitationRelay, UNSUPPORTED_MODE_MSG};
use crate::models::server::ToolCallResult;

/// 输入履约最大轮次（与 rmcp DEFAULT_MRTR_MAX_ROUNDS 对齐）。
pub const FULFILLMENT_MAX_ROUNDS: usize = 10;
/// 整体超时（须早于外层 mcp/time::TOOL_CALL_TIMEOUT=600s 收敛，留 60s 余量）。
pub const FULFILLMENT_OVERALL_TIMEOUT: Duration = Duration::from_secs(540);
/// Task 续跑轮询间隔兜底（与既有轮询器同值；真实值取上游 `pollIntervalMs` 后同样 clamp）。
pub const DEFAULT_TASK_POLL_INTERVAL_MS: u64 = 1000;

/// 履约循环限额（测试注入小值；生产用 `FulfillmentLimits::default()`）。
#[derive(Debug, Clone, Copy)]
pub struct FulfillmentLimits {
    pub max_rounds: usize,
    pub overall_timeout: Duration,
}

impl Default for FulfillmentLimits {
    fn default() -> Self {
        Self {
            max_rounds: FULFILLMENT_MAX_ROUNDS,
            overall_timeout: FULFILLMENT_OVERALL_TIMEOUT,
        }
    }
}

/// 类型化错误（T0.0⑧-5）；Display 文案即下游可见错误文本，边界不再拼串。
#[derive(Debug)]
pub enum DriveError {
    /// inputRequests 含非 elicitation 项（sampling/createMessage、roots/list、未来新变体）。
    UnsupportedInputRequest(String),
    /// 下游未声明所需 elicitation mode（relay.forward 的 mode 门拒绝）。
    UnsupportedElicitationMode,
    /// 输入履约轮次超上限（**带上限值**，Display 与测试断言含数值）。
    RoundsExceeded { max_rounds: usize },
    /// 整体超时（含 relay.forward 永不返回的情形）。
    DeadlineExceeded,
    /// relay.forward 的**其他**错误（不吞、不伪装成 mode 不支持）。
    Relay(rmcp::ErrorData),
    /// 既有调用/轮询管线返回的错误（transport 层文本原样透传，不改写）。
    Pipeline(String),
    /// rmcp 协议/传输错误原样保留（tasks/update 用）。
    Upstream(ServiceError),
}

impl std::fmt::Display for DriveError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::UnsupportedInputRequest(m) => {
                write!(f, "input-fulfillment: unsupported input request: {m}")
            }
            Self::UnsupportedElicitationMode => write!(f, "{UNSUPPORTED_MODE_MSG}"),
            Self::RoundsExceeded { max_rounds } => write!(
                f,
                "input-fulfillment: input_required rounds exceeded ({max_rounds})"
            ),
            Self::DeadlineExceeded => write!(f, "input-fulfillment: deadline exceeded"),
            Self::Relay(e) => write!(f, "input-fulfillment: relay failed: {e}"),
            Self::Pipeline(m) => write!(f, "{m}"),
            Self::Upstream(e) => write!(f, "{e}"),
        }
    }
}

impl std::error::Error for DriveError {}

/// 从 `ToolCallResult.raw_meta` 解析出的待履约请求。
#[derive(Debug, Clone)]
pub struct PendingInput {
    pub requests: InputRequests,
    pub request_state: Option<String>,
    /// Task 形态有值（回灌走 `tasks/update`）；直接 MRTR 形态为 None（回灌走 `params.input_responses`）。
    pub task_id: Option<String>,
    /// 上游建议轮询间隔（Task 形态；缺失则用 `DEFAULT_TASK_POLL_INTERVAL_MS`）。
    pub poll_interval_ms: Option<u64>,
}

/// 解析 raw_meta 里的 input_required。**两种键名都要认**（与既有 `downstream_mrtr_retry`
/// （`rmcp_http_transport.rs:139-156`）同款双拼写口径）：
/// - 直接 MRTR：`InputRequiredResult` 整体序列化 → 顶层 `inputRequests` / `requestState`；
/// - Task 轮询：轮询器插入 `io.modelcontextprotocol/inputRequests` + `io.modelcontextprotocol/resultType`，
///   并保留 `GetTaskResult` 扁平化出来的 `taskId` / `pollIntervalMs`。
pub fn pending_input(
    raw_meta: Option<&serde_json::Value>,
) -> Result<Option<PendingInput>, DriveError> {
    let Some(raw) = raw_meta.and_then(|v| v.as_object()) else { return Ok(None) };
    let is_input_required = raw
        .get("io.modelcontextprotocol/resultType")
        .or_else(|| raw.get("resultType"))
        .and_then(|v| v.as_str())
        == Some("input_required");
    if !is_input_required {
        return Ok(None);
    }
    let requests_val = raw
        .get("io.modelcontextprotocol/inputRequests")
        .or_else(|| raw.get("inputRequests"))
        .cloned()
        .unwrap_or_else(|| serde_json::json!({}));
    let requests: InputRequests = serde_json::from_value(requests_val).map_err(|e| {
        DriveError::UnsupportedInputRequest(format!("cannot parse inputRequests: {e}"))
    })?;
    if requests.is_empty() {
        return Ok(None);
    }
    Ok(Some(PendingInput {
        requests,
        request_state: raw
            .get("io.modelcontextprotocol/requestState")
            .or_else(|| raw.get("requestState"))
            .and_then(|v| v.as_str())
            .map(str::to_string),
        task_id: raw.get("taskId").and_then(|v| v.as_str()).map(str::to_string),
        poll_interval_ms: raw.get("pollIntervalMs").and_then(|v| v.as_u64()),
    }))
}

/// 传输层适配（生产 = 两个 rmcp 传输的薄适配器；测试 = 脚本 mock）。
/// **本 trait 不含任何轮询实现**——轮询在既有传输里。
#[async_trait::async_trait]
pub trait FulfillmentHost: Send + Sync {
    /// 走 transport **既有整条路径**：构造好的 params → `call_tool_once` → 既有响应映射
    /// （http `map_call_response_once` / stdio 内联 match）→ Task 时走既有轮询器。
    /// 若需履约，返回值的 `raw_meta` 带 `resultType == "input_required"`。
    async fn call_with_existing_pipeline(
        &self,
        params: CallToolRequestParams,
    ) -> Result<ToolCallResult, String>;

    /// 复用**既有轮询器**把已存在的 task 续跑到终态或下一次 input_required
    /// （http = `poll_task_to_terminal(task_id, poll_interval_ms)`；stdio = 抽出的同款循环）。
    async fn poll_existing_task(
        &self,
        task_id: &str,
        poll_interval_ms: u64,
    ) -> Result<ToolCallResult, String>;

    /// `tasks/update`：回灌 input_responses（`UpdateTaskParams::new` 第二参非 Option）。
    async fn update_task(&self, params: UpdateTaskParams) -> Result<(), ServiceError>;
}

/// 履约主入口：调用 + input_required 履约循环。
/// - 直接 MRTR 形态：履约后 `params.input_responses` / `request_state` 回灌，**重新 tools/call**；
/// - Task 形态：`tasks/update` 回灌后回到**既有轮询器**续跑同一 task（不重发 tools/call）。
pub async fn drive_call_with_input_fulfillment<H: FulfillmentHost + Sync>(
    host: &H,
    mut params: CallToolRequestParams,
    relay: &ElicitationRelay,
    limits: &FulfillmentLimits,
) -> Result<ToolCallResult, DriveError> {
    enum Next {
        Call,
        Poll { task_id: String, poll_interval_ms: u64 },
    }
    let deadline = Instant::now() + limits.overall_timeout;
    let mut rounds = 0usize;
    let mut next = Next::Call;
    loop {
        if Instant::now() >= deadline {
            return Err(DriveError::DeadlineExceeded);
        }
        if rounds >= limits.max_rounds {
            return Err(DriveError::RoundsExceeded { max_rounds: limits.max_rounds });
        }
        let result = match &next {
            Next::Call => host.call_with_existing_pipeline(params.clone()).await,
            Next::Poll { task_id, poll_interval_ms } => {
                host.poll_existing_task(task_id, *poll_interval_ms).await
            }
        }
        .map_err(DriveError::Pipeline)?;

        // 终态（Complete / Task Completed / Task Failed→管线已转 Err）：原样返回
        let Some(pending) = pending_input(result.raw_meta.as_ref())? else {
            return Ok(result);
        };

        rounds += 1;
        let responses = fulfill_input_requests(&pending.requests, relay, deadline).await?;
        match pending.task_id {
            Some(task_id) => {
                host.update_task(UpdateTaskParams::new(task_id.clone(), responses))
                    .await
                    .map_err(DriveError::Upstream)?;
                // clamp 与既有轮询器同值（200ms..30s），仅作为入参，不在此处轮询
                let poll_interval_ms = pending
                    .poll_interval_ms
                    .unwrap_or(DEFAULT_TASK_POLL_INTERVAL_MS)
                    .clamp(200, 30_000);
                next = Next::Poll { task_id, poll_interval_ms };
            }
            None => {
                params.input_responses = Some(responses);
                params.request_state = pending.request_state;
                next = Next::Call;
            }
        }
    }
}

/// 逐条履约 inputRequests：仅 Elicitation 走 relay；其余种类（含 `#[non_exhaustive]` 未来变体）
/// 一律 `UnsupportedInputRequest`。**每次 forward 都套 `tokio::time::timeout`**
/// （否则下游永不响应时整个调用挂死，`drive_overall_deadline_exceeded` 会超时）。
async fn fulfill_input_requests(
    requests: &InputRequests,
    relay: &ElicitationRelay,
    deadline: Instant,
) -> Result<InputResponses, DriveError> {
    let mut out = InputResponses::new(); // BTreeMap::new()
    for (key, req) in requests {
        let elicit_params = match req {
            InputRequest::Elicitation(elicit) => elicit.params.clone(),
            // #[non_exhaustive] 兜底：sampling/createMessage、roots/list、未来新变体都拒
            other => return Err(DriveError::UnsupportedInputRequest(format!("{other:?}"))),
        };
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err(DriveError::DeadlineExceeded);
        }
        let result = tokio::time::timeout(remaining, relay.forward(elicit_params))
            .await
            .map_err(|_| DriveError::DeadlineExceeded)?
            .map_err(map_relay_error)?;
        out.insert(
            key.clone(),
            serde_json::to_value(&result).map_err(|e| {
                DriveError::UnsupportedInputRequest(format!("cannot serialize ElicitResult: {e}"))
            })?,
        );
    }
    Ok(out)
}

/// relay.forward 错误分流：`forward`（`mcp/elicitation.rs:84-89`）先过 mode 门，
/// 不支持时返回 `elicitation_error(UNSUPPORTED_MODE_MSG)`；其余是 forward 回调的真实错误，
/// **不得用 `.map_err(|_| UnsupportedElicitationMode)` 一律吞成「mode 不支持」**。
fn map_relay_error(e: rmcp::ErrorData) -> DriveError {
    if e.message == UNSUPPORTED_MODE_MSG {
        DriveError::UnsupportedElicitationMode
    } else {
        DriveError::Relay(e)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::{Arc, Mutex};

    use rmcp::model::{CallToolRequestParams, ElicitRequestParams, ElicitResult, UpdateTaskParams};
    use rmcp::service::ElicitationMode;

    use crate::mcp::elicitation::ElicitationRelay;

    type ForwardScriptItem = Result<ElicitResult, rmcp::ErrorData>;

    /// 脚本化 relay：按脚本逐个返回；脚本耗尽后挂起（模拟永不返回）。
    fn scripted_relay(
        modes: Vec<ElicitationMode>,
        script: Vec<ForwardScriptItem>,
        seen: Arc<AtomicUsize>,
    ) -> ElicitationRelay {
        let script = Arc::new(Mutex::new(script));
        let forward = Arc::new(move |params: ElicitRequestParams| {
            let script = script.clone();
            let seen = seen.clone();
            Box::pin(async move {
                let _ = params;
                seen.fetch_add(1, Ordering::SeqCst);
                // Pop the next scripted item without holding the guard across
                // an await (MutexGuard is not Send).
                let item = {
                    let mut guard = script.lock().unwrap();
                    if guard.is_empty() {
                        None
                    } else {
                        Some(guard.remove(0))
                    }
                };
                match item {
                    Some(item) => item,
                    // 脚本耗尽：永不返回（由履约层 timeout 收敛）
                    None => std::future::pending().await,
                }
            }) as crate::mcp::elicitation::ForwardFuture
        });
        ElicitationRelay::new(modes.into_iter().collect(), forward, None)
    }

    fn form_relay(seen: Arc<AtomicUsize>) -> ElicitationRelay {
        scripted_relay(
            vec![ElicitationMode::Form],
            vec![Ok(ElicitResult::new(rmcp::model::ElicitationAction::Accept))],
            seen,
        )
    }

    /// 顶层裸键形态（模拟 InputRequiredResult 整体序列化）——用例 1
    const ELICIT_REQUEST_JSON: &str = r#"{
      "method": "elicitation/create",
      "params": {
        "mode": "form",
        "message": "pick one",
        "requestedSchema": {
          "type": "object",
          "properties": { "choice": { "type": "string" } }
        }
      }
    }"#;

    fn elicit_request_value() -> serde_json::Value {
        serde_json::from_str::<serde_json::Value>(ELICIT_REQUEST_JSON).unwrap()
    }

    fn complete_result(text: &str) -> ToolCallResult {
        ToolCallResult {
            content: vec![serde_json::json!({"type":"text","text":text})],
            is_error: false,
            structured_content: None,
            raw_meta: None,
        }
    }

    fn input_required_meta(value: serde_json::Value) -> ToolCallResult {
        ToolCallResult {
            content: vec![serde_json::json!({"type":"text","text":"task requires input"})],
            is_error: false,
            structured_content: None,
            raw_meta: Some(value),
        }
    }

    fn new_params() -> CallToolRequestParams {
        CallToolRequestParams::new("demo".to_string())
    }

    /// 脚本化 host：pipeline/poll/update 全记录、按脚本返回。
    struct MockHost {
        pipeline_script: Mutex<Vec<Result<ToolCallResult, String>>>,
        poll_script: Mutex<Vec<Result<ToolCallResult, String>>>,
        pipeline_calls: AtomicUsize,
        poll_calls: AtomicUsize,
        update_calls: AtomicUsize,
        last_update: Mutex<Option<UpdateTaskParams>>,
    }

    impl MockHost {
        fn new(
            pipeline: Vec<Result<ToolCallResult, String>>,
            poll: Vec<Result<ToolCallResult, String>>,
        ) -> Self {
            Self {
                pipeline_script: Mutex::new(pipeline),
                poll_script: Mutex::new(poll),
                pipeline_calls: AtomicUsize::new(0),
                poll_calls: AtomicUsize::new(0),
                update_calls: AtomicUsize::new(0),
                last_update: Mutex::new(None),
            }
        }
    }

    #[async_trait::async_trait]
    impl FulfillmentHost for MockHost {
        async fn call_with_existing_pipeline(
            &self,
            _params: CallToolRequestParams,
        ) -> Result<ToolCallResult, String> {
            self.pipeline_calls.fetch_add(1, Ordering::SeqCst);
            let mut guard = self.pipeline_script.lock().unwrap();
            if guard.is_empty() {
                return Err("mock pipeline exhausted".to_string());
            }
            guard.remove(0)
        }

        async fn poll_existing_task(
            &self,
            _task_id: &str,
            _poll_interval_ms: u64,
        ) -> Result<ToolCallResult, String> {
            self.poll_calls.fetch_add(1, Ordering::SeqCst);
            let mut guard = self.poll_script.lock().unwrap();
            if guard.is_empty() {
                return Err("mock poll exhausted".to_string());
            }
            guard.remove(0)
        }

        async fn update_task(&self, params: UpdateTaskParams) -> Result<(), rmcp::ServiceError> {
            self.update_calls.fetch_add(1, Ordering::SeqCst);
            *self.last_update.lock().unwrap() = Some(params);
            Ok(())
        }
    }

    fn small_limits() -> FulfillmentLimits {
        FulfillmentLimits {
            max_rounds: 5,
            overall_timeout: Duration::from_secs(5),
        }
    }

    #[tokio::test]
    async fn drive_direct_input_required_fulfills_and_completes() {
        let seen = Arc::new(AtomicUsize::new(0));
        let relay = form_relay(seen.clone());
        let raw_meta = serde_json::json!({
            "resultType": "input_required",
            "requestState": "st-1",
            "inputRequests": { "k1": elicit_request_value() },
        });
        let host = MockHost::new(
            vec![
                Ok(input_required_meta(raw_meta)),
                Ok(complete_result("done")),
            ],
            vec![],
        );
        let result = drive_call_with_input_fulfillment(&host, new_params(), &relay, &small_limits())
            .await
            .unwrap();
        assert_eq!(seen.load(Ordering::SeqCst), 1);
        assert_eq!(host.update_calls.load(Ordering::SeqCst), 0);
        assert_eq!(host.pipeline_calls.load(Ordering::SeqCst), 2);
        assert_eq!(result.content[0]["text"], "done");
    }

    #[tokio::test]
    async fn drive_task_poll_input_required_update_completes() {
        let seen = Arc::new(AtomicUsize::new(0));
        let relay = form_relay(seen.clone());
        let raw_meta = serde_json::json!({
            "io.modelcontextprotocol/resultType": "input_required",
            "io.modelcontextprotocol/inputRequests": { "k1": elicit_request_value() },
            "taskId": "t-1",
            "pollIntervalMs": 500,
        });
        let host = MockHost::new(
            vec![Ok(input_required_meta(raw_meta))],
            vec![Ok(complete_result("task done"))],
        );
        let result = drive_call_with_input_fulfillment(&host, new_params(), &relay, &small_limits())
            .await
            .unwrap();
        // Task 形态：不重发 tools/call，只 update + poll
        assert_eq!(host.pipeline_calls.load(Ordering::SeqCst), 1);
        assert_eq!(host.poll_calls.load(Ordering::SeqCst), 1);
        assert_eq!(host.update_calls.load(Ordering::SeqCst), 1);
        let update = host.last_update.lock().unwrap().clone().unwrap();
        assert_eq!(update.task_id, "t-1");
        assert!(update.input_responses.contains_key("k1"));
        assert_eq!(result.content[0]["text"], "task done");
    }

    #[tokio::test]
    async fn drive_unsupported_elicitation_mode_maps_error() {
        // modes 为空 → mode 门拒绝
        let seen = Arc::new(AtomicUsize::new(0));
        let relay = scripted_relay(vec![], vec![], seen);
        let raw_meta = serde_json::json!({
            "resultType": "input_required",
            "inputRequests": { "k1": elicit_request_value() },
        });
        let host = MockHost::new(vec![Ok(input_required_meta(raw_meta))], vec![]);
        let err = drive_call_with_input_fulfillment(&host, new_params(), &relay, &small_limits())
            .await
            .unwrap_err();
        assert!(matches!(err, DriveError::UnsupportedElicitationMode));
        assert_eq!(err.to_string(), crate::mcp::elicitation::UNSUPPORTED_MODE_MSG);
    }

    #[tokio::test]
    async fn drive_overall_deadline_exceeded() {
        // forward 永不返回 + 50ms 整体超时 → DeadlineExceeded
        let seen = Arc::new(AtomicUsize::new(0));
        let relay = scripted_relay(vec![ElicitationMode::Form], vec![], seen);
        let raw_meta = serde_json::json!({
            "resultType": "input_required",
            "inputRequests": { "k1": elicit_request_value() },
        });
        let host = MockHost::new(vec![Ok(input_required_meta(raw_meta))], vec![]);
        let limits = FulfillmentLimits {
            max_rounds: 5,
            overall_timeout: Duration::from_millis(50),
        };
        let err = drive_call_with_input_fulfillment(&host, new_params(), &relay, &limits)
            .await
            .unwrap_err();
        assert!(matches!(err, DriveError::DeadlineExceeded));
        assert_eq!(err.to_string(), "input-fulfillment: deadline exceeded");
    }

    #[tokio::test]
    async fn drive_rounds_exceeded() {
        let seen = Arc::new(AtomicUsize::new(0));
        // relay 脚本给足 accept 结果（每轮履约一次）
        let relay = scripted_relay(
            vec![ElicitationMode::Form],
            (0..10)
                .map(|_| Ok(ElicitResult::new(rmcp::model::ElicitationAction::Accept)))
                .collect(),
            seen,
        );
        let raw_meta = serde_json::json!({
            "resultType": "input_required",
            "inputRequests": { "k1": elicit_request_value() },
        });
        // 每次都回 input_required → 轮次帽触发
        let host = MockHost::new(
            vec![Err("unused".to_string()); 0],
            vec![],
        );
        // 手工填脚本：pipeline 每次都回 input_required
        {
            let mut guard = host.pipeline_script.lock().unwrap();
            *guard = (0..10)
                .map(|_| Ok(input_required_meta(raw_meta.clone())))
                .collect();
        }
        let limits = FulfillmentLimits {
            max_rounds: 2,
            overall_timeout: Duration::from_secs(5),
        };
        let err = drive_call_with_input_fulfillment(&host, new_params(), &relay, &limits)
            .await
            .unwrap_err();
        assert!(matches!(err, DriveError::RoundsExceeded { max_rounds: 2 }));
        assert!(err.to_string().contains("rounds exceeded (2)"));
    }

    #[tokio::test]
    async fn drive_relay_error_is_not_masked_as_mode() {
        let seen = Arc::new(AtomicUsize::new(0));
        let relay = scripted_relay(
            vec![ElicitationMode::Form],
            vec![Err(rmcp::ErrorData::new(
                rmcp::model::ErrorCode::INTERNAL_ERROR,
                "downstream disconnected",
                None,
            ))],
            seen,
        );
        let raw_meta = serde_json::json!({
            "resultType": "input_required",
            "inputRequests": { "k1": elicit_request_value() },
        });
        let host = MockHost::new(vec![Ok(input_required_meta(raw_meta))], vec![]);
        let err = drive_call_with_input_fulfillment(&host, new_params(), &relay, &small_limits())
            .await
            .unwrap_err();
        assert!(matches!(err, DriveError::Relay(_)));
        let msg = err.to_string();
        assert!(msg.contains("relay failed"), "got: {msg}");
        assert!(msg.contains("downstream disconnected"), "got: {msg}");
        assert!(!msg.contains(UNSUPPORTED_MODE_MSG));
    }

    #[tokio::test]
    async fn drive_rejects_non_elicitation_input_requests() {
        let seen = Arc::new(AtomicUsize::new(0));
        let relay = form_relay(seen);
        let raw_meta = serde_json::json!({
            "resultType": "input_required",
            "inputRequests": {
                "k1": {
                    "method": "roots/list",
                    "params": {},
                },
            },
        });
        let host = MockHost::new(vec![Ok(input_required_meta(raw_meta))], vec![]);
        let err = drive_call_with_input_fulfillment(&host, new_params(), &relay, &small_limits())
            .await
            .unwrap_err();
        assert!(matches!(err, DriveError::UnsupportedInputRequest(_)));
        assert!(err.to_string().contains("unsupported input request"));
    }

    #[tokio::test]
    async fn drive_pipeline_error_propagates() {
        let seen = Arc::new(AtomicUsize::new(0));
        let relay = form_relay(seen);
        let host = MockHost::new(
            vec![Err("upstream task 'x' was cancelled".to_string())],
            vec![],
        );
        let err = drive_call_with_input_fulfillment(&host, new_params(), &relay, &small_limits())
            .await
            .unwrap_err();
        assert!(matches!(err, DriveError::Pipeline(_)));
        assert_eq!(err.to_string(), "upstream task 'x' was cancelled");
    }

    #[test]
    fn pending_input_accepts_both_key_spellings() {
        // 裸键
        let bare = serde_json::json!({
            "resultType": "input_required",
            "requestState": "st-1",
            "inputRequests": { "k1": elicit_request_value() },
        });
        let pending = pending_input(Some(&bare)).unwrap().unwrap();
        assert_eq!(pending.request_state.as_deref(), Some("st-1"));
        assert_eq!(pending.task_id, None);
        assert_eq!(pending.requests.len(), 1);

        // 命名空间键 + Task 形态
        let namespaced = serde_json::json!({
            "io.modelcontextprotocol/resultType": "input_required",
            "io.modelcontextprotocol/inputRequests": { "k1": elicit_request_value() },
            "taskId": "t-1",
            "pollIntervalMs": 500,
        });
        let pending = pending_input(Some(&namespaced)).unwrap().unwrap();
        assert_eq!(pending.task_id.as_deref(), Some("t-1"));
        assert_eq!(pending.poll_interval_ms, Some(500));

        // resultType != input_required → None
        let other = serde_json::json!({ "resultType": "complete" });
        assert!(pending_input(Some(&other)).unwrap().is_none());

        // 空 inputRequests → None
        let empty = serde_json::json!({
            "resultType": "input_required",
            "inputRequests": {},
        });
        assert!(pending_input(Some(&empty)).unwrap().is_none());

        // 无 raw_meta → None
        assert!(pending_input(None).unwrap().is_none());
    }
}
