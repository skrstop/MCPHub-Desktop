# GraphRAG 功能调研与立项建议（独立调研文档）

> 生成日期：2026-12-20。调研目标：在当前桌面 RAG（candle GGUF 嵌入 + lancedb 向量库 + SQLite/FTS5 + MCP rag_* 工具）基础上增加 **GraphRAG**（知识图谱增强检索）能力。
> 文档性质：**调研 + 立项建议**，格式对齐任务卡手册（目标/前置/涉及文件/实施步骤/设计要求/i18n/验收/回归），供用户拍板后拆卡。
> 上游参考：桌面为自有 RAG 实现（上游 Node 版无 RAG 面），本调研**无上游 PR 对应**，属桌面自有特性立项（同 B13 技能历史判例：参照业界设计、取语义不取代码）。

---

## 0. 现状盘点（GraphRAG 要挂在什么上面）

### 0.1 当前 RAG 架构（实查源码结论）

| 层 | 现状 | 位置 |
| --- | --- | --- |
| 嵌入推理 | candle + GGUF 本地推理（nomic/qwen3/gemma/lfm2/modernbert/statim/jev 七族），`mv` 模块共享模型栈 | `src-tauri/src/mv/embedder.rs` + `gguf_*.rs` |
| 向量库 | lancedb 0.42（lance 15），`rag_chunk` 表（id/doc_id/doc_name/chunk_index/chunk_text/embedding FixedSizeList<f32>），cosine 距离 | `src-tauri/src/rag/vectordb.rs` |
| 分块 | `chunk_document` / `chunk_document_with_progress`（策略模式） | `src-tauri/src/rag/chunker.rs` |
| 内容抽取 | `ContentExtractor` trait 策略族：PDF / Office / 图片 OCR / 纯文本 | `src-tauri/src/rag/extract/` |
| 数据源 | 本地目录 + Git 源（gix 浅克隆/刷新/逐源凭据） | `src-tauri/src/rag/git.rs` |
| 结构化存储 | SQLite：`rag_docs`（元数据镜像）/ `rag_tags` + `rag_doc_tags`（标签）/ `snapshot_history`（文档历史）/ FTS5 `fts_rag_docs`（全文） | `src-tauri/src/db/migration.rs` + `services/fts_service.rs` |
| 检索 | 向量近邻（cosine）+ FTS 全文 + 标签过滤；`search(query, tags)` | `src-tauri/src/rag/service.rs:7664` |
| MCP 工具 | `rag_search` / `rag_get` / `rag_tag_search` / `rag_file_create` / `rag_file_update` / `rag_file_delete`（builtin server，HTTP 与 Tauri 双路分发） | `service.rs:2059 tool_definitions` + `:2287 call_builtin_tool` |
| 生命周期 | RAG 开关 → start（载模型 + 开库 + 挂工具）/ stop（全释放） | `service.rs:1609 toggle / :1654 start / :1827 stop` |
| 前端 | RagPage（导入/Git 源/批量/历史/diff/OCR/标签/分页） | `frontend/src/pages/RagPage.tsx` |

### 0.2 GraphRAG 缺口（相对向量 RAG 多出的能力面）

1. **实体/关系抽取**：从 chunk 抽 (实体, 关系, 实体) 三元组 —— 当前完全没有。
2. **图存储与遍历**：实体节点 + 关系边 + 出/入度检索 —— 当前无图结构。
3. **图增强检索**：local（实体邻域）/ global（社区摘要）/ hybrid 检索模式 —— 当前只有向量+FTS。
4. **社区检测与摘要**（可选，MS GraphRAG 路线）：Leiden 社区划分 + 逐层摘要 —— 重索引成本。
5. **增量维护**：文档增删改时图同步增删（实体合并/边去重/孤点清理）。

---

## 1. 技术选型调研（逐项查证，2026-12-20 数据）

### 1.1 GraphRAG 框架（语义参照系，非直接依赖）

| 框架 | 活跃度（实查） | 核心机制 | 对桌面的适用性 |
| --- | --- | --- | --- |
| **LightRAG**（HKUDS，EMNLP2025） | ✅ 活跃（41.2k star，pushed 2026-12-20） | 实体/关系抽取 → KV 图存储；**双层检索**（low-level 实体邻域 / high-level 主题邻域）+ naive/local/global/hybrid 四模式；**增量插入**（免全量重建）；无社区检测（轻） | ⭐ **首选语义蓝本**：增量插入 + 双层检索与桌面「文档增删频繁 + 本地优先」最契合；机制可 Rust 复刻（同 T11.4 取语义不取代码判例） |
| **Microsoft GraphRAG** | ✅ 活跃（37.2k star，pushed 2026-12-14） | Leiden 社区检测 + 逐层社区摘要 + global search（map-reduce）| ⚠️ 索引成本高（每文档多次 LLM 调用 + 社区摘要），global search 需要摘要层级存储；桌面本地推理算力下**索引耗时不可接受**，仅作 global 模式设计参照，**不建议首期做社区检测** |
| **nano-graphrag** | 维护放缓 | MS GraphRAG 最小复刻 | 仅作代码阅读参照 |

**结论**：**以 LightRAG 语义为主蓝本**（实体/关系抽取 prompt 形态、双层检索、增量图维护），MS GraphRAG 的社区摘要列为二期可选。

### 1.2 图存储选型（关键决策点）

| 候选 | 状态（实查） | 优势 | 劣势 | 判定 |
| --- | --- | --- | --- | --- |
| **SurrealDB 4.1.2**（Rust 原生，嵌入式 kv-surrealkv） | ✅ 活跃（33.4k star，pushed 2026-12-06） | Rust 原生嵌入式；图关系 `RELATE` 语法 + 图遍历查询；**内建向量索引（HNSW/MTREE）+ FTS**；单文件存储 | 新增重依赖（编译时间/体积 +16GB 级编译内存风险——Cargo.toml 已有 lancedb/candle 编译内存注释判例）；与既有 lancedb/SQLite 双存储并存增加一致性负担 | ⚠️ 备选（若要「图+向量合一」才考虑） |
| **Kuzu**（嵌入式属性图） | ❌ **已归档**（2025-10-10，公司关闭，repo archived） | — | 不再维护 | ⛔ 排除 |
| **CozoDB**（Rust 嵌入 Datalog 图库） | ❌ 停滞（最后 push 2024-12） | — | 维护停滞 | ⛔ 排除 |
| **Neo4j / FalkorDB**（外部服务） | — | 功能全 | 桌面应用要求用户另装数据库服务，违背本地开箱即用 | ⛔ 排除 |
| **SQLite 表 + 递归 CTE 遍历**（零新依赖） | ✅ 既有栈 | **零新依赖**；与 rag_docs/rag_tags 同库同事务（§4.3 铁律天然满足）；`WITH RECURSIVE` 做 k 跳邻域遍历；FTS5 复用；备份/清理/迁移链路全部现成 | 深图遍历性能弱于专用图库（桌面文档规模 ≤万级 chunk、图 ≤十万级边，CTE 足够）；无图查询语言（SQL 封装层自写） | ⭐ **首选** |

**结论**：**图存储用 SQLite 表（`rag_entities` / `rag_edges`）+ 递归 CTE 遍历**。理由：①桌面图规模（单库 ≤10 万边）远低于专用图库收益阈值；②与既有 SQLite 事务铁律（FTS 同事务同步）无缝；③零新依赖（禁引入任务卡未列依赖红线 + 编译内存风险规避）；④lancedb 向量面完全不动。SurrealDB 列为「图+向量合一」的二期备选，不进首期。

### 1.3 实体/关系抽取的 LLM 选型（关键决策点）

| 方案 | 优势 | 劣势 | 判定 |
| --- | --- | --- | --- |
| **A. 复用已配置的 OpenAI 兼容 LLM Provider**（smartRouting 已有 `llmProviderBaseUrl` / `llmProviderApiKey` / `llmModel` 配置面，实查 `SmartRoutingSection.tsx:88` + `admin_mcp/projections.rs:38`） | 零新增推理栈；抽取质量随用户模型；实现薄（HTTP chat completions + JSON 输出解析） | 依赖用户已配 LLM；未配置时功能不可用（需明确降级文案）；隐私（文档内容出本机） | ⭐ **首选**（主路径） |
| **B. 本地 candle GGUF 小模型生成**（复用 mv 模型栈） | 全离线 | candle 生成路径桌面未验证（当前只做 embedding）；7B 级模型桌面内存/速度吃紧；抽取质量差（结构化输出遵循弱） | ⚠️ 二期评估（先不做） |
| **C. 纯规则/NER 抽取**（rust-bert 或正则+词表） | 零 LLM 依赖、极快 | 中文 NER 质量差；关系抽取基本不可用 | ⛔ 排除（仅可作实体去重的辅助分词） |

**结论**：**抽取走方案 A**（复用 LLM Provider 配置），未配置 LLM 时 GraphRAG 开关置灰 + 提示文案（i18n）。抽取 prompt 照 LightRAG 的 entity extraction prompt 语义（多语言、实体类型表、关系三元组 JSON 输出、gleaning 一轮可选）。

### 1.4 三方依赖清单（首期新增）

| 依赖 | 用途 | 版本策略 | 备注 |
| --- | --- | --- | --- |
| （无新增 Rust crate） | — | — | 图存储走 SQLite；LLM 调用走既有 reqwest；JSON 解析 serde_json；嵌入复用 mv |
| 前端：无新增 | 图可视化若做，评估 `cytoscape` / `sigma.js`（**待二期拍板**，首期只做列表式实体/关系浏览） | — | 避免首期引入重前端依赖 |

> **红线自查**：T0.0「不引入任务卡未列的依赖」——本调研明确**首期零新依赖**，符合。

---

## 2. 功能设计定案（建议形态）

### 2.1 用户可见面

1. **RAG 页新增「知识图谱」开关**（独立于现有 RAG 开关，依赖 RAG enabled + LLM Provider 已配置）。
2. **索引流程**：文档导入（既有流程）成功后，若图谱开 → 后台逐 chunk 抽取实体/关系（进度条复用既有 import session 进度机制）；可对**已有文档**批量补建图（「构建图谱」按钮）。
3. **检索模式**：`rag_search` 增加可选 `mode` 参数（`vector`（默认，现状）/ `graph` / `hybrid`）；新增 `rag_entity_search` 工具（按实体名/类型查邻域子图）。
4. **图谱浏览**：RagPage 新增「图谱」tab：实体列表（名称/类型/度数/来源文档数）+ 实体详情（邻域关系列表 + 命中 chunk 引用跳转）。**首期不做力导向图可视化**（列表式，二期评估 cytoscape）。
5. **文档删除联动**：删文档 → 该文档贡献的实体/边引用计数减一，归零则清理孤点（复用既有 remove_doc_sql 同事务模式）。

### 2.2 检索语义（照 LightRAG 双层）

- **local**：查询 → （LLM 抽查询关键词实体）→ 图中匹配实体 → k 跳邻域 → 邻域实体关联 chunk → 向量重排返回。
- **global**：查询 → 高层实体（类型级/主题级聚合，按度数加权）→ 关联 chunk 返回。首期简化为「按实体类型 + 度数聚合」，不做社区摘要。
- **hybrid**：local + global 结果合并去重 + 向量分数融合（RRF 或加权）。

---

## 3. 立项任务卡拆分建议（拍板后落手册）

> 以下为建议卡拆分（编号接 B14/B15/B16 之后为 **B17 批**，卡号 T17.x；执行顺序即下述顺序）：

### T17.1 图存储层（SQLite 表 + 遍历纯函数）
- **目标**：迁移 v65 建 `rag_entities(id, name, name_lower, entity_type, description, degree, source_count)` + `rag_edges(src_id, dst_id, relation, description, weight, source_doc_ids JSON)`（唯一索引 `(name_lower, entity_type)` / `(src_id, dst_id, relation)`）+ `rag_doc_entities(doc_id, entity_id)`（文档-实体贡献表，删文档联动依据）；递归 CTE 邻域查询封装（`neighbors(entity_id, max_hops)`）+ 表驱动测试。
- **设计要求**：表结构常量与迁移照 v56 先查后加风格；遍历封装为纯 SQL + 参数绑定（禁字符串拼 SQL——sqlx SqlSafeStr 硬规）；degree 冗余列由触发维护或应用层事务内更新（实施时定，禁两处写）。
- **验收**：迁移链 v64→v65 真库演练；`cargo test --lib rag` 新用例全绿。

### T17.2 实体/关系抽取管线（LLM Provider 复用）
- **目标**：`rag/graph_extract.rs` 新建——抽取 prompt（照 LightRAG 语义：实体类型表 + 三元组 JSON 输出 + 一轮 gleaning 可选）+ LLM Provider HTTP 调用（复用 smartRouting `llmProviderBaseUrl/ApiKey/Model` 配置，reqwest + 超时/重试）+ JSON 输出解析（类型化错误，禁 unwrap）+ 实体归一（name_lower 合并、description 拼接、source 计数）+ 批量入库（同事务写 entities/edges/doc_entities + degree 维护）。
- **前置**：T17.1。
- **设计要求**：抽取器策略 trait（为二期本地模型留位）；LLM 未配置 → 类型化 `GraphExtractUnavailable` 错误（前端置灰依据）；单文档抽取失败不阻断整批（逐 chunk 容错 + 失败计数上报进度）。
- **验收**：mock LLM server 单测（no_proxy 判例——Clash 代理坑）；真实 LLM 手工冒烟。

### T17.3 索引编排与生命周期接线
- **目标**：图谱开关（systemConfig `ragConfig.graphEnabled` + 前端 RagPage 开关 + LLM 未配置置灰提示）；导入流程挂图构建（import session 进度扩展「图构建」阶段）；「构建图谱」批量补建按钮（全量/按文档）；删文档联动清理（remove_doc_sql 同事务删 doc_entities + degree 递减 + 孤点清理）；stop() 释放。
- **前置**：T17.2。
- **验收**：导入→图构建进度条；删文档后孤点消失；开关关闭后 rag_search 回落纯向量。

### T17.4 图增强检索 + MCP 工具面
- **目标**：`rag_search` 加 `mode` 参数（vector/graph/hybrid，默认 vector 保持现状——**不改既有行为**）；`rag_entity_search` 新工具（实体名/类型 → 邻域子图 JSON）；local/global/hybrid 三检索实现（照 §2.2 语义）；tool_definitions / call_builtin_tool / tool_i18n 三处注册表加行；HTTP 与 Tauri 双路分发自动生效（单点 dispatch 已有）。
- **前置**：T17.3。
- **设计要求**：检索模式枚举 + 策略分发（禁 if 链）；graph 模式 LLM 不可用时降级 vector + 提示；结果结构兼容现有 RagSearchResult（新增字段可选）。
- **i18n**：工具描述 + 前端图谱 tab 文案（预估 12–18 键 ×10 语）。
- **验收**：三模式检索单测（mock 图数据）；真机冒烟（§4）。

### T17.5 前端图谱浏览（列表式）
- **目标**：RagPage「图谱」tab：实体列表（分页/类型筛选/度数排序）+ 实体详情抽屉（邻域关系 + 来源文档跳转）+ 图谱统计（实体/边数）。
- **前置**：T17.4。
- **验收**：tsc 0 error + 全量 vitest；人工冒烟。

### 3.1 二期候选（首期不做，记录备查）
- 社区检测 + 逐层摘要（MS GraphRAG global search 完整形态）——索引成本高，待本地小模型生成成熟再评估。
- 本地 GGUF 小模型抽取（candle 生成路径）。
- 图可视化（cytoscape/sigma.js）。
- SurrealDB「图+向量合一」存储迁移评估。

---

## 4. 冒烟清单（GraphRAG 落地后追加到 MANUAL_SMOKE_CHECKLIST 的预置项）

- [ ] **图谱开关门控**：RAG 关 → 图谱开关不可用；RAG 开 + LLM 未配置 → 开关置灰 + 提示文案；配置 LLM 后可开
- [ ] **导入建图**：导入含实体的文档（如公司介绍 PDF）→ 进度条出现「图构建」阶段 → 完成后图谱 tab 出现实体/关系
- [ ] **批量补建**：对既有文档点「构建图谱」→ 逐文档进度 → 重复执行幂等（实体合并、边去重、计数不翻倍）
- [ ] **三模式检索**：同一查询分别 vector/graph/hybrid → graph 命中关联 chunk（向量不直接命中的语义关联可见）；hybrid 结果为前两者融合
- [ ] **rag_entity_search**：按实体名查 → 返回邻域关系与来源文档；按类型筛选正常
- [ ] **删文档联动**：删除文档 → 其独占实体/边消失，共享实体计数减一不消失
- [ ] **LLM 故障降级**：抽取中 LLM 断连 → 逐 chunk 失败计数、整体不崩、可重试
- [ ] **开关关闭回落**：图谱关 → rag_search 无 mode 参数时行为与现状完全一致（回归红线）

---

## 5. 风险与开放问题（需用户拍板）

| # | 问题 | 建议 |
| --- | --- | --- |
| 1 | 抽取走用户 LLM Provider 的**隐私与成本**（文档内容出本机、按 token 计费） | 开关默认关 + 开启时明示文案；仅对用户主动导入的文档抽取 |
| 2 | 图谱规模上限（防 LLM 抽取爆炸） | 沿用桌面既有限额风格：单文档实体 ≤N（建议 256）、边 ≤M（建议 1024）、总实体 ≤10 万——常量化 + 卡内定案 |
| 3 | 中文实体归一质量（大小写/别名/简称） | 首期 name_lower 精确合并 + LLM prompt 要求输出规范名；别名表二期 |
| 4 | 是否需要「图谱重建」（全量清图重抽） | 建议提供（prompt/模型变更后需要），复用 drop+rebuild 语义 |
| 5 | 执行优先级 vs B14 剩余卡（T15.2–T15.10 + T16.2/T16.3/T16.5） | 建议 **B14/B15/B16 收口后再开 B17**（GraphRAG 为新特性，不阻塞上游同步） |
