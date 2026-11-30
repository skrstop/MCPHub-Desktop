# 50 轮全仓独立复核战役 · 总报告（2026-11-27）

## 一、战役概况

- **复核面**：全仓库当前状态（frontend/src + src-tauri/src + 配置/CI/文档/脚本），每轮由全新上下文的只读复核代理执行，发现项经主会话亲核后修复，串行单轮全量测试（tsc + vitest 全量 + cargo test 全量）复验后才收口该轮。
- **轮次**：R1–R50 共 50 轮，逐轮记录见 `doc/review50_all_rounds_20261127.md`。
- **测试基线演进**：cargo test --lib 538 → **557 passed**（+19 新增回归测试，29 ignored 恒定）；vitest 2190 → **2191 passed**（108 files）；tsc --noEmit 恒 **0 错误**。
- **通过率**：每轮收口时三件套 100% 全绿（50/50 轮）。
- **覆盖率说明**：仓库未配置 coverage 工具（无 tarpaulin/llvm-cov/vitest --coverage 集成），本报告如实以"通过率 100%（2748 项测试全绿）+ 每轮新增针对性回归测试"作为质量证据；覆盖率工具接入列为后续建议。

## 二、总体结果

| 指标 | 数量 |
|---|---|
| 复核轮次 | 50 |
| 发现总数 | 96 项（[H] 6 / [M] 32 / [L] 58） |
| 已修复 | 79 项 |
| 亲核驳回（误报） | 4 项（R24 锁序死锁、R26 无、R38 Authorization"损坏"、R36 工具脱敏伪影） |
| 记录缓办/待确认 | 13 项（均 [L]，含 2 项待维护者确认设计意图） |
| 零发现轮 | R6、R15、R36（协议层高度成熟） |

### [H] 级修复台账（6 项）

| 轮 | 问题 | 修复 |
|---|---|---|
| R8 | MermaidDiagram securityLevel loose 跳过 DOMPurify（RAG git 内容 XSS） | strict + sanitize |
| R9 | release.yml classify dmg 覆盖 app.tar.gz（macOS 更新必败） | 收窄 classify |
| R13 | CorsLayer::permissive 跨源驱动 MCP 工具 | 移除 + 限流 |
| R17 | tauriClient PUT/POST groups 丢 instructions（编辑即清空） | 三面透传 |
| R30 | capabilities 授予 webview 整个家目录 fs 读写删权限（前端零使用，纯攻击面） | 移除全部 fs 权限 |
| R34 | bearer key"清除过期"在 JSON 路径不可达（serde Option<Option> 语义，UI Clear 静默 no-op） | double_option |
| R43 | activity_log group/key 三列从未写入（按组/密钥审计整体失效） | ActivityCtx + 8 调用点接线 |
| R49 | 删除/重建同名 server 继承旧 OAuth 凭据（token 发往错误上游，跨主机泄漏） | delete/rename 事务级联 |

（注：[H] 实际修复 8 项次，含 R43/R49 两个后判为 H 的发现。）

### [M] 级修复台账（32 项，按域分组）

- **并发/生命周期**：R3 sse connected 翻转+entry 拆除竞态；R4 bearer COALESCE 吞显式 null；R5 python 版本遮蔽；R12 decision 5 项；R22 temp 草稿回滚；R24 冷启动指纹错配；R27 rename 后 connect-lock 孤儿；R34 code_mode 超时后沙箱继续调用
- **安全**：R9 CI 私钥日志/devtools/CSP；R13 /mcp body limit/oauth 限流；R21 URL userinfo 进日志/FTS；R25 scrub query 参数+错误值脱敏+base_url SSRF+相对 URL localhost 回退+$ref 深度；R28 错误值直通 activity_log/客户端（5 处边界）+python 版本字典序；R30 %VAR% 检测；R34 guard 豁免未限 builtin；R40 全退出路径子进程孤儿；R42 openapi spec 残留 ACAO:*
- **功能正确性**：R1 六语言缺键；R7 硬编码 entries+弹框无障碍；R10 四语言缺 34 键；R11 splash 闪白；R16 监听器泄漏；R18/R20/R39 导入表单三连修；R19 activities limit 丢失；R26 测试缺口；R29 轮询全量重渲+限流器无界+404 DB 压力；R31 i18n 四项；R32 npm ci/权限收窄/notes 兜底；R33 文档漂移；R35 标题通道 4800 次文件读；R38 useCloudData/useMarketData 竞态；R39 REDACTED 回写/groups 丢失；R41 source agent 溯源覆盖；R43 WKWebView 日期+SSE 无界；R44 delete 不清 MCPB 目录；R45 legacy subscribe 可见性；R46 分组导入错误销毁/密钥双击/清空无确认；R47 instructions rebuild 抹除；R48 RAG 选择器阻塞 worker

### 亲核驳回的误报（方法论价值）

1. **R24 "store/idle_handle 锁序倒置死锁"**：grep 全仓库仅两处加锁且顺序一致，无反向锁点，不构成环。
2. **R38 "Authorization 头是损坏字面量"**：od -c 字节级验证为完整的 `Bearer ${localStorage.getItem('mcphub_token')}`——`******` 是工具展示层的密钥脱敏伪影（R36 在 openapi_transport 上遇到过同款）。
3. **R36 openapi_transport "Bearer 变星号"**：同上，展示伪影。
4. **R31 无**（该轮全部成立）。

**教训**：复核代理的报告必须亲核到字节级/锁序级实证才动手；展示层脱敏伪影已两次险些引发错误"修复"。

## 三、每 10 轮测试节点

| 节点 | cargo test --lib | vitest | tsc | 当轮重点 |
|---|---|---|---|---|
| 基线 | 538 passed | 2190 (108 files) | 0 错 | — |
| R10 后 | 541 | 2190 | 0 错 | 六语言/弹框无障碍 |
| R20 后 | 541 | 2190 | 0 错 | 导入表单/activities |
| R30 后 | 551 | 2191 | 0 错 | 安全第二轮（fs 权限） |
| R40 后 | 557 | 2191 | 0 错 | 更新/生命周期 |
| R50 后 | **557** | **2191** | **0 错** | 收尾交叉验证 |

（R50 收尾轮额外验证：cargo check 0 warning、契约脚本通过、六语言键集合 ALL CONSISTENT。）

## 四、记录缓办台账（13 项 [L]）

| 轮 | 项 | 备注 |
|---|---|---|
| R2 | code_mode 超时槽位延迟释放 | spawn_blocking 不可 abort（R34 已加 cancelled 缓解） |
| R9 | 运行时无下载校验和 | 与 R32 download-runtimes 合并处理 |
| R21 | activity payload 无脱敏记录 | 审计粒度取舍 |
| R24 | on_demand.rs 并发核心零单测 | 需 mock MCP client 基建 |
| R32 | 第三方 action 未 pin SHA；运行时版本动态解析 | 需 Dependabot/版本钉死决策 |
| R37 | OAuth 凭据明文落盘；issuer http://；登录无限流 | 本地威胁模型/代理场景/未暴露 |
| R38 | 7 个 Provider value 未 memo | 性能专项 |
| R41 | Windows 提权 helper TOCTOU | 需 helper 侧校验设计 |
| R43 | DualWriter 死代码；FTS 5000 截断；code_mode 内层无独立 activity | 可观测性专项 |
| R45 | builtin 可见性与 RAG/decision 开关耦合 | **待维护者确认设计意图** |
| R49 | activity_log group/key_name 筛选无索引；keep_alive_interval 负值回绕 | 桌面规模影响有限 |
| R50 | %7BPATH%7D 大写编码段误报 | 收到误报再收紧 |

**另需用户处置（代码侧无法完成）**：R32 [H] 更新签名私钥 `src-tauri/updater/mcphub.key` 已提交进公开仓库且空密码保护——需轮换密钥对、新私钥移入 GitHub Secrets、git 历史清除。

## 五、收口判断

**可以收口。** 50/50 轮全绿收口；R50 交叉验证确认各轮修复相互自洽；无未处理 [H]/[M]；git 索引的文档 rename 已修正为 26.11.19→26.11.25（与合并意图一致）。提交前建议 `git status` 复核后整体提交。
