# 本地无模型抽取准确率评测（金标准对比）

- 金标准：人工标注 10 篇文档的专有名 + 关键领域术语（共 47 处标注）
- 匹配规则：表面形归一化（小写、去空白差异）精确匹配，按文档集合计

## 总体 P/R/F1

| 配置 | 精确率 | 召回率 | F1 |
|---|---|---|---|
| A StackedNER(启发式) | 0.515 | 0.340 | 0.410 |
| B LexiconNER(基础12条) | 0.889 | 0.320 | 0.471 |
| C LexiconNER(扩充42条) | 0.765 | 0.520 | 0.619 |
| D 融合 A∪C | 0.531 | 0.520 | 0.525 |

## 融合配置（D）逐文档误报/漏报

### 多跳推理触发条件测试（中文）.md
- 误报: RAG。已有基准表明，只有同时满足“任务需要多跳推理或综合”与“图密度足够支撑有效遍历”两个条件时，图结构才产生稳定收益；对于单事实检索，带重排的向量 RAG、RAG（带重排）与 GraphRAG，使用相同、RAG、reader
- 漏报: 2WikiMultiHopQA、GraphRAG-Bench、Multi-hop Reasoning Trigger Test、chunking

### 实体与关系抽取质量测试（中文）.md
- 误报: 实体抽取
- 漏报: Entity & Relation Extraction Fidelity

### 增量更新与图一致性测试（中文）.md
- 误报: 社区摘要
- 漏报: Incremental Update & Graph Consistency

### 全局检索 vs. 局部检索分化测试（中文）.md
- 误报: GraphRAG(global、Global、Local、Microsoft GraphRAG(global、reader
- 漏报: L1、L3

### 端到端答案可追溯性与幻觉抑制测试（中文）.md
- 误报: 社区摘要
- 漏报: End-to-End Answer Traceability & Hallucination Suppression、Q1、Q2、Q3、Q4

### Multi-hop Reasoning Trigger Test (English).md
- 误报: GraphRAG’s、Run、reader、HotpotQA, GraphRAG’s
- 漏报: 2WikiMultiHopQA、GraphRAG-Bench、chunking

### Entity & Relation Extraction Fidelity (English).md
- 误报: Relation F1

### Global vs. Local Retrieval Discrimination (English).md
- 误报: Local、Microsoft GraphRAG(global、reader、Avg、Global
- 漏报: GraphRAG、Global Search、L1、L3

### End-to-End Answer Traceability & Hallucination Suppression (English).md
- 误报: Graph
- 漏报: Q1、Q2、Q3、Q4


---

## 结论

### 1. 当前框架（无模型）的真实准确率

| 配置 | P | R | F1 | 判读 |
|---|---|---|---|---|
| A StackedNER 启发式 | 0.515 | 0.340 | 0.410 | 一半输出是错的，召回也低 |
| B 词表（基础 12 条） | **0.889** | 0.320 | 0.471 | 精准但覆盖靠词表 |
| C 词表（扩充 42 条） | 0.765 | **0.520** | **0.619** | **最优**——词表扩充直接抬 F1 |
| D 融合 A∪C | 0.531 | 0.520 | 0.525 | NER 噪声拖累融合，不如纯词表 C |

### 2. 关键发现

- **词表是本地无模型路线的主力**：从 12 条扩到 42 条，F1 从 0.471 → 0.619（+0.148），且扩充条目全是"领域术语/基准名/指标名"——正是 GraphRAG 场景的主要实体类型。
- **启发式 NER 在融合中是负资产**：D 比 C 差 0.094 F1，其误报（Run/Avg/Graph/跨句 span）全部成为融合层的噪声。若融合，应只取 NER 的高置信专名（confidence ≥0.7）而非全量。
- **词表匹配的工程缺陷可修**（漏报主因）：
  - `L1`/`Q1` 漏报：LexiconNER 默认词边界匹配，`L1 单事实`/`Q1–Q3`（en-dash）处断词失败 → 关闭 word_boundary 或加变体条目可解
  - `Entity & Relation Extraction Fidelity` 漏报：`&` 分词问题 → 同上
  - `GraphRAG(global` 误报：边界截断 → 后处理归一可解
- 修复后 C 的 F1 估计可达 **0.70+**（漏报的 24 处里约 10 处属此类工程问题）。

### 3. 对 GraphRAG 落地的建议

1. **抽取层主路径 = 词表 + 术语库**：桌面可内置 GraphRAG/RAG 领域词表 + 允许用户自定义词表（rag_tags 表已有类似机制可复用）。
2. **启发式 NER 降级为辅助**：只采纳高置信专名，或干脆不用（其增量召回 0.18 换来精度 -0.23）。
3. **距离预期 F1 0.75–0.88 仍差一档**：纯词表路线天花板取决于词表覆盖，长尾实体（词表外新术语）无泛化能力——这一档差距只能靠本地神经 NER（candle + 中文 BERT）或 LLM 抽取补齐。
4. 词表自动扩充是可行的中间路线：用 scirs2-text 分词统计高频大写词/CJK 术语候选 → 人工确认入表。
