# anno 统计权重文件 NER 测试报告（非神经模型）

- 后端：CrfNER（bundled CRF 权重 JSON）、HmmNER（bundled HMM 参数）、LexiconNER（自定义领域词表 12 条）
- 编译 features：bundled-crf-weights + bundled-hmm-params（首测未启用，本次为加权对比）

## End-to-End Answer Traceability & Hallucination Suppression (English).md

- 字符数：3038
- **CrfNER**: 11 个实体
  - LOC 3个: Citation（0.70）、Citation（0.70）、uncertainty calibration and refusal thresholds.

Reference Anchor

GraphRAG-style methods generally reduce hallucination but do not eliminate it（0.70）
  - ORG 7个: Answer Traceability & Hallucination Suppression (English)

Test Dimension: End-to-End Answer Traceability & Hallucination Suppression
Document Length: Long（0.70）、Test Set Construction

Construct（0.70）、subgraph/community summaries, citation list, abstention flag, latency.

Annotation Protocol

For（0.70）、abstained.（0.70）、Decision Criteria


Interpretation Rules（0.70）、Any metric below block line（0.70）、support-rate gains; if correctness rises while support rate（0.70）
  - PER 1个: Metric Definitions（0.70）
- **HmmNER**: 28 个实体
  - LOC 22个: Document（0.65）、End-to-End Answer Traceability & Hallucination Suppression (English)

Test Dimension: End-to-End Answer Traceability & Hallucination Suppression
Document Length: Long（0.65）、Objective

GraphRAG’s（0.65）、Supported:（0.65）、Partially（0.65）、Unsupported:（0.65）、Contradicted:（0.65）、Answer（0.65）、Partially（0.65）、Hallucination（0.65）、Unsupported（0.65）、Contradicted（0.65）、Citation（0.65）、Citation（0.65）、Abstention（0.65）、Over-abstention（0.65）、Average（0.65）、Block;（0.65）、Correctness（0.65）、Conditional（0.65）、Reference Anchor

GraphRAG-style（0.65）、Evaluation（0.65）
  - ORG 2个: Annotation Protocol

For（0.65）、Q1–Q3 queries（0.65）
  - PER 4个: Use Case: Final（0.65）、Test Set Construction

Construct（0.65）、Metric Definitions（0.65）、Decision Criteria


Interpretation Rules（0.65）
- **LexiconNER**: 2 个实体
  - TECH 2个: GraphRAG（0.95）、GraphRAG（0.95）

## Entity & Relation Extraction Fidelity (English).md

- 字符数：2267
- **CrfNER**: 7 个实体
  - ORG 6个: Document 3 (Long): Entity & Relation Extraction Fidelity (English)

Test Dimension: Entity & Relation Extraction Fidelity
Document Length: Long (includes disambiguation and graph completeness)
Use（0.70）、Objective

Entity（0.70）、graph completeness.

Layer 1: Entity and Relation Extraction

Randomly sample ≥200 text units（0.70）、veto signal.

Layer 2: Entity Disambiguation

Construct（0.70）、→ tune disambiguation strategy;（0.70）、has systematic gaps.

Overall Decision（0.70）
  - PER 1个: yet.

Layer 3: Graph Completeness（0.70）
- **HmmNER**: 20 个实体
  - LOC 13个: Document（0.65）、Entity & Relation Extraction Fidelity (English)

Test Dimension: Entity（0.65）、Objective

Entity（0.65）、GraphRAG,（0.65）、Entity（0.65）、Entity（0.65）、Relation（0.65）、Reference（0.65）、Manually（0.65）、Interpretation:（0.65）、Entity（0.65）、Relation（0.65）、Community（0.65）
  - PER 7个: Relation Extraction Fidelity
Document Length: Long（0.65）、Use Case: First-round（0.65）、Relation Extraction

Randomly（0.65）、Relation F1（0.65）、Entity Disambiguation

Construct（0.65）、Graph Completeness（0.65）、Overall Decision（0.65）
- **LexiconNER**: 1 个实体
  - TECH 1个: GraphRAG（0.95）

## Global vs. Local Retrieval Discrimination (English).md

- 字符数：2683
- **CrfNER**: 15 个实体
  - LOC 4个: avoid generation-side confounding.

Test Set Stratification

Three（0.70）、Global（0.70）、Global（0.70）、Global（0.70）
  - ORG 10个: Document 2 (Long): Global vs（0.70）、Objective

Global and Local Search serve different information needs（0.70）、Global retrieves high-level community summaries, answering “surface” synthesis queries（0.70）、Graph Construction and Retrieval Parameters

Build the full graph on the target corpus（0.70）、mainstream evaluation settings（0.70）、Global summary: Requires cross-community synthesis（0.70）、Expected Results and Interpretation


Reference（0.70）、Microsoft GraphRAG(global) Avg（0.70）、confirmed.

Routing Rule Generation（0.70）、Global-only simplification, trading minor single-fact efficiency for architectural uniformity.（0.70）
  - PER 1个: Metric Definitions（0.70）
- **HmmNER**: 33 个实体
  - LOC 18个: Document（0.65）、Global（0.65）、Objective

Global（0.65）、Global（0.65）、Retrieval Parameters

Build（0.65）、Record（0.65）、Global（0.65）、Single-fact: Answer（0.65）、Local’s（0.65）、Multi-fact: Requires（0.65）、Global’s（0.65）、Single-fact accuracy: Exact（0.65）、Multi-fact accuracy: Proportion（0.65）、Summary coverage (Recall): Proportion（0.65）、Summary precision: Proportion（0.65）、Global（0.65）、Local,（0.65）、Global-only（0.65）
  - ORG 5个: L3 Global summary: Requires（0.65）、Rationale: Microsoft GraphRAG(global)（0.65）、Interpretation


Reference anchor: WildGraphBench reports Microsoft GraphRAG(global) Avg. Acc.（0.65）、L1 favors Local and L3 favors Global（0.65）、L2 favors Global（0.65）
  - PER 10个: Local Retrieval Discrimination（0.65）、Test Dimension: Global（0.65）、Local Retrieval Discrimination
Document Length: Long（0.65）、Use Case: Select Global, Local,（0.65）、Local Search（0.65）、Graph Construction（0.65）、Test Set Stratification

Three（0.65）、Metric Definitions（0.65）、Expected Results（0.65）、Routing Rule Generation（0.65）
- **LexiconNER**: 3 个实体
  - DATASET 1个: WildGraphBench（0.95）
  - PRODUCT 2个: Microsoft GraphRAG（0.95）、Microsoft GraphRAG（0.95）

## Incremental Update & Graph Consistency (English).md

- 字符数：1407
- **CrfNER**: 6 个实体
  - LOC 2个: corpus grows（0.70）、Query（0.70）
  - ORG 4个: Incremental Update & Graph Consistency (English)

Test Dimension: Incremental Update & Graph Consistency
Document Length: Short (regression/smoke)
Use（0.70）、community summaries.

Objective

GraphRAG（0.70）、Test Design

1（0.70）、Check recall of key entities/relations from the new documents.
5（0.70）
- **HmmNER**: 9 个实体
  - LOC 7个: Document（0.65）、Incremental Update & Graph Consistency (English)

Test Dimension: Incremental Update & Graph Consistency
Document Length: Short (regression/smoke)
Use Case: After new（0.65）、Objective

GraphRAG（0.65）、Poorly（0.65）、Inject（0.65）、Sample-check（0.65）、Entity（0.65）
  - PER 2个: Test Design（0.65）、Metrics


Interpretation（0.65）
- **LexiconNER**: 1 个实体
  - TECH 1个: GraphRAG（0.95）

## Multi-hop Reasoning Trigger Test (English).md

- 字符数：2005
- **CrfNER**: 13 个实体
  - LOC 1个: If（0.70）
  - ORG 12个: Multi-hop Reasoning Trigger Test (English)

Test Dimension: Multi-hop Reasoning Trigger Test
Document Length: Short（0.70）、Corpus-Size Precondition

Below（0.70）、multi-hop test.

Test Design

Construct three query groups（0.70）、group-level accuracy.

Decision Criteria（0.70）、Group B（0.70）、Group A（0.70）、If Group B（0.70）、Group A（0.70）、Group C（0.70）、Group C favors GraphRAG while Group B（0.70）、Dense RAG（0.70）、single-hop subset（0.70）
- **HmmNER**: 23 个实体
  - LOC 8个: Document（0.65）、Multi-hop Reasoning Trigger Test (English)

Test Dimension: Multi-hop Reasoning Trigger Test
Document Length: Short (rapid go/no-go)
Use Case: Decide whether GraphRAG（0.65）、Objective

GraphRAG（0.65）、GraphRAG’s（0.65）、Corpus-Size Precondition

Below（0.65）、GraphRAG（0.65）、GraphRAG’s（0.65）、GraphRAG（0.65）
  - ORG 9个: RAG（0.65）、RAG dominates（0.65）、Group B（0.65）、Group A（0.65）、Group B（0.65）、Group A（0.65）、Group C（0.65）、Group C favors GraphRAG while Group B（0.65）、Reference Anchor

On HotpotQA, GraphRAG’s（0.65）
  - PER 6个: RAG. Existing（0.65）、GraphRAG systems. This（0.65）、Test Design

Construct（0.65）、Run vector RAG（0.65）、Decision Criteria（0.65）、Dense RAG（0.65）
- **LexiconNER**: 15 个实体
  - DATASET 1个: HotpotQA（0.95）
  - TECH 14个: GraphRAG（0.95）、GraphRAG（0.95）、RAG（0.95）、RAG（0.95）、GraphRAG（0.95）、GraphRAG（0.95）、RAG（0.95）、RAG（0.95）、GraphRAG（0.95）、GraphRAG（0.95）、GraphRAG（0.95）、GraphRAG（0.95）、GraphRAG（0.95）、RAG（0.95）

## 全局检索 vs. 局部检索分化测试（中文）.md

- 字符数：1267
- **CrfNER**: 6 个实体
  - LOC 3个: Global（0.70）、Global（0.70）、Global（0.70）
  - ORG 3个: Local Retrieval Discrimination（0.70）、Global Search、Local Search（0.70）、Global Search 与 Local Search（0.70）
- **HmmNER**: 11 个实体
  - LOC 8个: Local Retrieval Discrimination
文档长度：长（完整实验协议）
适用场景：确定系统应以 Global Search、Local Search 还是混合模式作为默认检索路径。

测试目标

GraphRAG（0.65）、Search（0.65）、Search 的预期优势区。

分层依据：既有评测显示，Microsoft GraphRAG(global)（0.65）、Global（0.65）、Global（0.65）、Local，综合型查询走 Global。（0.65）、Global（0.65）、Global-only（0.65）
  - ORG 1个: Microsoft GraphRAG(global)（0.65）
  - PER 2个: Global Search（0.65）、Local Search（0.65）
- **LexiconNER**: 4 个实体
  - DATASET 1个: WildGraphBench（0.95）
  - PRODUCT 2个: Microsoft GraphRAG（0.95）、Microsoft GraphRAG（0.95）
  - TECH 1个: GraphRAG（0.95）

## 增量更新与图一致性测试（中文）.md

- 字符数：495
- **CrfNER**: 1 个实体
  - ORG 1个: Update & Graph Consistency（0.70）
- **HmmNER**: 3 个实体
  - LOC 2个: Update（0.65）、GraphRAG（0.65）
  - PER 1个: Graph Consistency（0.65）
- **LexiconNER**: 1 个实体
  - TECH 1个: GraphRAG（0.95）

## 多跳推理触发条件测试（中文）.md

- 字符数：869
- **CrfNER**: 2 个实体
  - ORG 2个: 测试维度：Multi-hop Reasoning Trigger Test（0.70）、Dense RAG（0.70）
- **HmmNER**: 10 个实体
  - LOC 7个: Reasoning Trigger Test
文档长度：短（快速判定类）
适用场景：验证 GraphRAG 在当前语料上是否值得启用，避免在单跳查询上浪费图开销。

测试目标

GraphRAG 并非在一切查询上都优于向量 RAG。已有基准表明，只有同时满足“任务需要多跳推理或综合”与“图密度足够支撑有效遍历”两个条件时，图结构才产生稳定收益；对于单事实检索，带重排的向量 RAG 即可匹配甚至超过多数 GraphRAG 系统。本测试用于在投入图构建成本之前，判定目标语料是否落入 GraphRAG（0.65）、RAG（带重排）与 GraphRAG，使用相同（0.65）、GraphRAG（0.65）、GraphRAG，建议优先优化（0.65）、GraphRAG（0.65）、HotpotQA（0.65）、GraphRAG（0.65）
  - ORG 2个: RAG（0.65）、RAG（0.65）
  - PER 1个: Dense RAG 的提升幅度可作为参照：部分配置下 GraphRAG（0.65）
- **LexiconNER**: 17 个实体
  - DATASET 1个: HotpotQA（0.95）
  - TECH 16个: GraphRAG（0.95）、GraphRAG（0.95）、RAG（0.95）、RAG（0.95）、GraphRAG（0.95）、GraphRAG（0.95）、RAG（0.95）、RAG（0.95）、GraphRAG（0.95）、GraphRAG（0.95）、RAG（0.95）、GraphRAG（0.95）、GraphRAG（0.95）、GraphRAG（0.95）、RAG（0.95）、GraphRAG（0.95）

## 实体与关系抽取质量测试（中文）.md

- 字符数：823
- **CrfNER**: 1 个实体
  - ORG 1个: 测试维度：Entity & Relation Extraction Fidelity（0.70）
- **HmmNER**: 2 个实体
  - LOC 1个: GraphRAG（0.65）
  - PER 1个: Relation Extraction Fidelity（0.65）
- **LexiconNER**: 2 个实体
  - CONCEPT 1个: 实体抽取（0.90）
  - TECH 1个: GraphRAG（0.95）

## 端到端答案可追溯性与幻觉抑制测试（中文）.md

- 字符数：1106
- **CrfNER**: 1 个实体
  - ORG 1个: Answer Traceability & Hallucination Suppression（0.70）
- **HmmNER**: 6 个实体
  - LOC 5个: Hallucination Suppression（0.65）、GraphRAG（0.65）、Partially（0.65）、Contradicted（0.65）、GraphRAG 类方法通常可降低幻觉，但不能消除幻觉。评测时应重点观察“正确性提升是否伴随支撑率提升”；若正确性提升但支撑率下降，说明系统可能依赖参数记忆而非图证据，可追溯性不合格。（0.65）
  - PER 1个: Answer Traceability（0.65）
- **LexiconNER**: 3 个实体
  - TECH 3个: GraphRAG（0.95）、GraphRAG（0.95）、GraphRAG（0.95）


---

## 结论（统计权重文件路线判读）

### 1. bundled CRF 权重（crf_weights.json）：无实质增益

- 英文文档：实体数比纯启发式少（11 vs 39），但误报形态不变——跨行/跨句长 span 依旧（如「support-rate gains; if correctness rises while support rate」被判 ORG），普通词（Citation/Answer）依旧误判。
- 中文文档：仅抽出英文残留（GraphRAG/Dense RAG），中文实体零命中。CRF 权重表是英文特征模板（gaz/shape/trans），对中文无效。

### 2. bundled HMM 参数（hmm_params.json）：更差

- 大量跨句 span（整段被判 LOC，0.65），中文文档同样零命中。HMM 状态转移参数对这种结构化 markdown 文本完全失配。

### 3. LexiconNER（自定义词表）：唯一精准路线

- 12 条领域词表 → 抽出的实体 100% 正确（GraphRAG/HotpotQA/WildGraphBench/Microsoft GraphRAG），中英文文档均正常命中，置信 0.95。
- 局限明显：**零召回泛化**——词表外的实体一个不出（如 L1/L2/L3、社区检测等中文概念若不入表则漏）。且词表命中是「精确匹配」，无变体归一。

### 4. 总体判读

统计权重文件（CRF/HMM bundled 权重）**不能改善**首测结论：anno 的词法/统计后端对中文语料依然失效，英文噪声依然严重。纯权重路线中唯一可用的是 **LexiconNER 词表注入**——可作为 GraphRAG 抽取层的**高精度补充层**（领域术语/产品名/数据集名由用户或内置词表维护），但无法独立承担实体抽取（召回为零）。

**最终建议不变**：本地无 LLM 路线若要达到预期文档的实体 F1 0.75–0.88，必须引入本地神经 NER（candle + 中文 BERT）；词表层（LexiconNER）+ 神经 NER + 共现边的组合是本地路线的合理形态。

### 5. 复现

- `cargo build` features：`bundled-crf-weights`、`bundled-hmm-params`（bundled 权重为编译期内嵌 JSON，非运行时下载）
- 二进制：`weights_ner`；测试工程 /tmp/nlp_bench_test
