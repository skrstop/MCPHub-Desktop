pub mod authenticator;
pub mod contract;
pub mod dispatch;
pub mod lock;
pub mod projections;
pub mod server;
pub mod settings;
pub mod tool_catalog;

/// admin 工具 handler 的执行上下文（定义在此，全册唯一）。
/// 桌面不镜像上游 `AdminToolContext.call`（那是 Express REST 派发面）——
/// 桌面 admin 面直接调共享 service，上下文只承载「主体 + 调用期开关」。
/// 扩展点：T5.2 需要新上下文（如 request id / 只读生效值来源）= 本结构加字段。
#[derive(Debug, Clone, Default)]
pub struct ToolCtx {
    /// 调用主体标识（admin 面用户名；T5.2 authenticator 填入；契约层单测用 `ToolCtx::default()`）。
    pub actor: String,
    /// 生效的只读模式（`readOnly=true` 时 `dispatch_tool` 拒绝一切写工具）。
    pub read_only: bool,
}

impl ToolCtx {
    pub fn new(actor: impl Into<String>, read_only: bool) -> Self {
        Self { actor: actor.into(), read_only }
    }
}

#[cfg(test)]
mod tests;
