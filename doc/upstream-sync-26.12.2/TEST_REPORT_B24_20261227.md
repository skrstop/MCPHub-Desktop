# B24 测试报告（增量十九 · T24.1–T24.5）

日期：2026-12-27
范围：T24.1 OAuth 重放撤销（#2037）、T24.2 route 模板/JSON 导入（#2036）、T24.3 route 索引随动 + 成员可见性（#2030）、T24.4 连接字段优先 + 元数据折叠（#2034）、T24.5 Market 能力徽标 + 筛选（#2035）

## 结果总览

| 套件 | 结果 |
|---|---|
| cargo test --lib | **976 passed / 0 failed**（31 ignored） |
| tsc --noEmit | **0 error** |
| vitest 全量 | **156 files / 2950 tests 全绿** |
| i18n-check ×10 语 | **PASS（2930 键）** |

## 新增测试

### Rust（+9）
- `oauth_provider`：`code_replay_revokes_family`（授权码重放 → family 撤销 + 正常兑换不受影响）、`refresh_replay_grace_window`（宽限期内重放不撤销 / 超窗撤销）；`code_and_token_lifecycle` 适配宽限语义（先老化 marker 再断言撤销）。oauth_provider 共 11 测试。
- `config_template`：`template_import_orders_routes_last`（route 定义排最后）、`route_config_passes_through_sanitize`（route 块无秘密原样透出）。
- `settings_import`：`import_orders_route_definitions_last`（routesLast 排序 + parse_server_type route 分支）。
- `route_server_service`：`owner_visibility_gates_member_snapshots`（owner 可见性矩阵）、`route_index_sync_throttles_within_window`（60s 节流）。
- `registry`：既有 catalog_query_params 测试适配 6 参（capability）。

### 前端（+8）
- `serverFormUi.test.ts`：countServerMetadataFields/hasServerMetadata 4 组断言（空表单 0、单字段计数、全 4 字段、空白忽略）。
- `CapabilityBadges.test.tsx`（新）：4 测试（空能力不渲染 / icon aria-label / label 文本 / 未知能力值忽略）。
- `ServerForm.test.tsx`：未保存确认用例适配折叠 disclosure（先展开再改 description）。

## 实施要点

1. **T24.1**：v70 migration（oauth_codes/oauth_tokens +consumed_at）；consume_code 消费标记保留至过期，重放 → 撤销 grant family；refresh 轮换写 consumed_at；重放双探针（预检 + tx 内）30s 宽限期（REFRESH_REUSE_GRACE_SECS=30，对齐上游 DEFAULT_REFRESH_TOKEN_REUSE_GRACE_MS）——窗口内 invalid_grant 不撤销（并发竞态），超窗维持 family 撤销（盗窃信号）。
2. **T24.2**：settings_import + config_template 导入均 routesLast（isRouteDefinition：type=route 或 stdio 缺省带 route 块）；导出强制携带 route 成员服务器（primary + members 值，可越组过滤）；route 配置无秘密 sanitize 原样透出；导入经 add_server_service → normalize_route_cfg 引用校验。
3. **T24.3**：member_snapshots 叠加 data_scope::server_visible(owner, member)（非 admin owner 不可见成员不进快照）；refresh_route_entry 重评后 sync_route_index_throttled（60s 节流 + on_server_updated skip-check）。
4. **T24.4**：ConnectionSection name 置顶 + 元数据折叠 disclosure（编辑已有元数据默认展开）；serverFormUi 纯函数计数。
5. **T24.5**：CapabilityBadges 双形态组件；Market 卡片/详情/HostedMarket 筛选全链路；后端 capability 参数透传 hosted registry。

## 覆盖率说明

- 通过率：**100%**（全部套件 0 failed）。
- 覆盖率：未配置 tarpaulin/cargo-llvm-cov 与 vitest coverage 阈值门禁，本次未产出数值化覆盖率（如实说明，不虚构）；新增逻辑均有直接单测覆盖。

## 已知环境偏差

- 全量 vitest 首轮曾出现 1 例失败（ServerForm 未保存确认用例），系 T24.4 将 description 移入折叠区所致的测试适配问题，已修复并复测全绿；非产品缺陷。
- nlu::rex 个别测试属并行 graphrag 工作区文件，本轮 cargo 全量 976 全绿未受影响。
