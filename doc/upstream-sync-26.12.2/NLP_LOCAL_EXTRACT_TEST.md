# 本地 NLP 抽取测试报告（scirs2-text + anno，无 LLM/无模型下载）

- 测试时间：2026-12-21 12:23:48
- 测试目录：/Users/jphoebe/opt/code/IdeaProjects/github/mcphub-desktop/doc/upstream-sync-26.12.2/test_docs
- anno 后端：StackedNER::default()（词法+统计，ANNO_NO_DOWNLOADS=1）
- scirs2-text：LanguageAgnosticTokenizer（UAX#29，CJK 感知）
- 关系边：同句实体共现（co_occurrence，非模型）

## End-to-End Answer Traceability & Hallucination Suppression (English).md

- 字符数：3038，token 数：536（含 CJK token 0）
- 实体数：39

- **ORG**（9）: End-to-End Answer Traceability（0.50）、Hallucination Suppression (English（0.50）、End-to-End Answer Traceability（0.50）、Hallucination Suppression
Document Length（0.50）、Test Set Construction

Construct（0.50）、Annotation Protocol

For（0.50）、Q1–Q3（0.55）、Decision Criteria


Interpretation Rules（0.50）、Q1–Q3（0.55）
- **PER**（30）: Long（0.45）、Test Dimension（0.60）、Long（0.45）、Use Case（0.60）、Final（0.45）、Objective

GraphRAG’s（0.60）、Graph（0.45）、Supported（0.45）、Partially（0.45）、Unsupported（0.45）、Contradicted（0.45）、Metric Definitions（0.60）、Answer（0.45）、Claim（0.45）、Supported（0.45）、Partially（0.45）、Hallucination（0.45）、Unsupported（0.45）、Contradicted（0.45）、Citation（0.45）、Citation（0.45）、Abstention（0.45）、Over-abstention（0.45）、Average（0.45）、Pass（0.45）、Block（0.45）、Correctness（0.45）、Conditional（0.45）、Low Q4（0.60）、Anchor

GraphRAG-style（0.60）

- 共现关系边（43 条）:
  - (Long) -[co_occurrence]- (End-to-End Answer Traceability)
  - (Long) -[co_occurrence]- (Hallucination Suppression (English)
  - (Long) -[co_occurrence]- (End-to-End Answer Traceability)
  - (Long) -[co_occurrence]- (Answer)
  - (Long) -[co_occurrence]- (Hallucination)
  - (End-to-End Answer Traceability) -[co_occurrence]- (Hallucination Suppression (English)
  - (End-to-End Answer Traceability) -[co_occurrence]- (Long)
  - (End-to-End Answer Traceability) -[co_occurrence]- (Answer)
  - (End-to-End Answer Traceability) -[co_occurrence]- (Hallucination)
  - (Hallucination Suppression (English) -[co_occurrence]- (End-to-End Answer Traceability)
  - (Hallucination Suppression (English) -[co_occurrence]- (Long)
  - (Hallucination Suppression (English) -[co_occurrence]- (Answer)
  - (Hallucination Suppression (English) -[co_occurrence]- (Hallucination)
  - (End-to-End Answer Traceability) -[co_occurrence]- (Long)
  - (End-to-End Answer Traceability) -[co_occurrence]- (Answer)
  - (End-to-End Answer Traceability) -[co_occurrence]- (Hallucination)
  - (Long) -[co_occurrence]- (Answer)
  - (Long) -[co_occurrence]- (Hallucination)
  - (Answer) -[co_occurrence]- (Hallucination)
  - (End-to-End Answer Traceability) -[co_occurrence]- (Test Dimension)
  - (End-to-End Answer Traceability) -[co_occurrence]- (Answer)
  - (End-to-End Answer Traceability) -[co_occurrence]- (Hallucination)
  - (Test Dimension) -[co_occurrence]- (End-to-End Answer Traceability)
  - (Test Dimension) -[co_occurrence]- (Answer)
  - (Test Dimension) -[co_occurrence]- (Hallucination)
  - (End-to-End Answer Traceability) -[co_occurrence]- (Answer)
  - (End-to-End Answer Traceability) -[co_occurrence]- (Hallucination)
  - (Answer) -[co_occurrence]- (Hallucination)
  - (Use Case) -[co_occurrence]- (Final)
  - (Supported) -[co_occurrence]- (Claim)
  - …（其余 13 条略）

## Entity & Relation Extraction Fidelity (English).md

- 字符数：2267，token 数：415（含 CJK token 0）
- 实体数：28

- **ORG**（4）: Relation Extraction Fidelity (English（0.50）、Relation Extraction Fidelity
Document Length（0.50）、Relation Extraction

Randomly（0.50）、Entity Disambiguation

Construct（0.50）
- **PER**（23）: Long（0.45）、Entity（0.45）、Test Dimension（0.60）、Entity（0.45）、Long（0.45）、Use Case（0.60）、First-round（0.45）、Objective

Entity（0.60）、GraphRAG（0.45）、Entity（0.45）、Entity（0.45）、Relation（0.45）、F1（0.45）、F1（0.45）、Relation F1（0.60）、F1（0.45）、Low（0.45）、Low（0.45）、Graph Completeness（0.60）、Entity（0.45）、Relation（0.45）、Community（0.45）、Overall Decision（0.60）
- **PERCENT**（1）: 15%（0.95）

- 共现关系边（53 条）:
  - (Long) -[co_occurrence]- (Entity)
  - (Long) -[co_occurrence]- (Relation Extraction Fidelity (English)
  - (Long) -[co_occurrence]- (Entity)
  - (Long) -[co_occurrence]- (Relation)
  - (Long) -[co_occurrence]- (Entity)
  - (Long) -[co_occurrence]- (Relation)
  - (Entity) -[co_occurrence]- (Relation Extraction Fidelity (English)
  - (Entity) -[co_occurrence]- (Long)
  - (Entity) -[co_occurrence]- (Relation)
  - (Relation Extraction Fidelity (English) -[co_occurrence]- (Entity)
  - (Relation Extraction Fidelity (English) -[co_occurrence]- (Long)
  - (Relation Extraction Fidelity (English) -[co_occurrence]- (Entity)
  - (Relation Extraction Fidelity (English) -[co_occurrence]- (Relation)
  - (Relation Extraction Fidelity (English) -[co_occurrence]- (Entity)
  - (Relation Extraction Fidelity (English) -[co_occurrence]- (Relation)
  - (Entity) -[co_occurrence]- (Long)
  - (Entity) -[co_occurrence]- (Relation)
  - (Long) -[co_occurrence]- (Entity)
  - (Long) -[co_occurrence]- (Relation)
  - (Long) -[co_occurrence]- (Entity)
  - (Long) -[co_occurrence]- (Relation)
  - (Entity) -[co_occurrence]- (Relation)
  - (Relation) -[co_occurrence]- (Entity)
  - (Entity) -[co_occurrence]- (Relation)
  - (Entity) -[co_occurrence]- (Test Dimension)
  - (Entity) -[co_occurrence]- (Relation)
  - (Test Dimension) -[co_occurrence]- (Entity)
  - (Test Dimension) -[co_occurrence]- (Relation)
  - (Test Dimension) -[co_occurrence]- (Entity)
  - (Test Dimension) -[co_occurrence]- (Relation)
  - …（其余 23 条略）

## Global vs. Local Retrieval Discrimination (English).md

- 字符数：2683，token 数：488（含 CJK token 0）
- 实体数：57

- **LOC**（4）: L1（0.70）、L3（0.70）、Local（0.70）、Global（0.70）
- **ORG**（10）: Local Retrieval Discrimination (English（0.50）、Local Retrieval Discrimination
Document Length（0.50）、Select Global, Local（0.50）、Retrieval Parameters

Build（0.50）、Test Set Stratification

Three（0.50）、Microsoft GraphRAG(global（0.80）、Proportion of L2（0.65）、Proportion of L3（0.65）、Microsoft GraphRAG(global（0.80）、Routing Rule Generation（0.50）
- **PER**（43）: Long（0.45）、Global（0.45）、Test Dimension（0.60）、Global（0.45）、Long（0.45）、Use Case（0.60）、Objective

Global（0.60）、Local Search（0.60）、Global（0.45）、Graph Construction（0.60）、Global（0.45）、Local（0.45）、L1 Single-fact（0.60）、Answer（0.45）、Local’s（0.45）、L2 Multi-fact（0.60）、Requires（0.45）、L3 Global（0.60）、Requires（0.45）、Global’s（0.45）、Local（0.45）、Metric Definitions（0.60）、Single-fact（0.45）、Exact（0.45）、Multi-fact（0.45）、Summary（0.45）、Recall（0.45）、Proportion（0.45）、Summary（0.45）、Expected Results（0.60）、Interpretation


Reference（0.45）、WildGraphBench（0.45）、Avg（0.45）、L2（0.45）、Global（0.45）、L1（0.45）、Local（0.45）、L3（0.45）、Global（0.45）、L2（0.45）、Global（0.45）、L1（0.45）、Global-only（0.45）

- 共现关系边（315 条）:
  - (Long) -[co_occurrence]- (Global)
  - (Global) -[co_occurrence]- (Long)
  - (Long) -[co_occurrence]- (Global)
  - (Local Retrieval Discrimination (English) -[co_occurrence]- (Local)
  - (Global) -[co_occurrence]- (Test Dimension)
  - (Test Dimension) -[co_occurrence]- (Global)
  - (Global) -[co_occurrence]- (Use Case)
  - (Global) -[co_occurrence]- (Select Global, Local)
  - (Global) -[co_occurrence]- (Local)
  - (Global) -[co_occurrence]- (Use Case)
  - (Global) -[co_occurrence]- (Select Global, Local)
  - (Global) -[co_occurrence]- (Local)
  - (Use Case) -[co_occurrence]- (Select Global, Local)
  - (Use Case) -[co_occurrence]- (Global)
  - (Use Case) -[co_occurrence]- (Local)
  - (Use Case) -[co_occurrence]- (Global)
  - (Use Case) -[co_occurrence]- (Local)
  - (Use Case) -[co_occurrence]- (Global)
  - (Use Case) -[co_occurrence]- (Local)
  - (Use Case) -[co_occurrence]- (Global)
  - (Select Global, Local) -[co_occurrence]- (Global)
  - (Select Global, Local) -[co_occurrence]- (Local)
  - (Select Global, Local) -[co_occurrence]- (Global)
  - (Select Global, Local) -[co_occurrence]- (Local)
  - (Select Global, Local) -[co_occurrence]- (Global)
  - (Select Global, Local) -[co_occurrence]- (Local)
  - (Select Global, Local) -[co_occurrence]- (Global)
  - (Global) -[co_occurrence]- (Local)
  - (Local) -[co_occurrence]- (Global)
  - (Global) -[co_occurrence]- (Local)
  - …（其余 285 条略）

## Incremental Update & Graph Consistency (English).md

- 字符数：1407，token 数：252（含 CJK token 0）
- 实体数：13

- **ORG**（2）: Graph Consistency (English（0.50）、Graph Consistency
Document Length（0.50）
- **PER**（11）: Short（0.45）、Incremental Update（0.60）、Test Dimension（0.60）、Incremental Update（0.60）、Short（0.45）、Use Case（0.60）、Objective

GraphRAG（0.60）、Test Design（0.60）、Metrics


Interpretation（0.60）、Entity（0.45）、Query（0.45）

- 共现关系边（10 条）:
  - (Short) -[co_occurrence]- (Incremental Update)
  - (Short) -[co_occurrence]- (Graph Consistency (English)
  - (Short) -[co_occurrence]- (Incremental Update)
  - (Incremental Update) -[co_occurrence]- (Graph Consistency (English)
  - (Incremental Update) -[co_occurrence]- (Short)
  - (Graph Consistency (English) -[co_occurrence]- (Incremental Update)
  - (Graph Consistency (English) -[co_occurrence]- (Short)
  - (Incremental Update) -[co_occurrence]- (Short)
  - (Incremental Update) -[co_occurrence]- (Test Dimension)
  - (Test Dimension) -[co_occurrence]- (Incremental Update)

## Multi-hop Reasoning Trigger Test (English).md

- 字符数：2005，token 数：382（含 CJK token 0）
- 实体数：33

- **ORG**（10）: Multi-hop Reasoning Trigger Test (English（0.50）、Multi-hop Reasoning Trigger Test
Document Length（0.50）、RAG（0.55）、RAG（0.55）、Corpus-Size Precondition

Below（0.50）、RAG（0.55）、Test Design

Construct（0.50）、RAG（0.55）、Anchor

On HotpotQA, GraphRAG’s（0.50）、Dense RAG（0.70）
- **PER**（23）: Short（0.45）、Test Dimension（0.60）、Short（0.45）、Use Case（0.60）、Decide（0.45）、GraphRAG（0.45）、Objective

GraphRAG（0.60）、GraphRAG（0.45）、GraphRAG’s（0.45）、Run（0.45）、GraphRAG（0.45）、Decision Criteria（0.60）、GraphRAG’s（0.45）、Group B（0.60）、Group A（0.60）、Group B（0.60）、Group A（0.60）、GraphRAG（0.45）、Group C（0.60）、Group C（0.60）、GraphRAG（0.45）、Group B（0.60）、Document（0.45）

- 共现关系边（291 条）:
  - (Short) -[co_occurrence]- (Multi-hop Reasoning Trigger Test (English)
  - (Short) -[co_occurrence]- (Document)
  - (Multi-hop Reasoning Trigger Test (English) -[co_occurrence]- (Short)
  - (Multi-hop Reasoning Trigger Test (English) -[co_occurrence]- (Document)
  - (Short) -[co_occurrence]- (Document)
  - (Use Case) -[co_occurrence]- (Decide)
  - (Use Case) -[co_occurrence]- (GraphRAG)
  - (Use Case) -[co_occurrence]- (RAG)
  - (Use Case) -[co_occurrence]- (GraphRAG)
  - (Use Case) -[co_occurrence]- (RAG)
  - (Use Case) -[co_occurrence]- (GraphRAG)
  - (Decide) -[co_occurrence]- (GraphRAG)
  - (Decide) -[co_occurrence]- (RAG)
  - (Decide) -[co_occurrence]- (GraphRAG)
  - (Decide) -[co_occurrence]- (RAG)
  - (Decide) -[co_occurrence]- (GraphRAG)
  - (GraphRAG) -[co_occurrence]- (RAG)
  - (RAG) -[co_occurrence]- (GraphRAG)
  - (GraphRAG) -[co_occurrence]- (RAG)
  - (RAG) -[co_occurrence]- (GraphRAG)
  - (GraphRAG) -[co_occurrence]- (RAG)
  - (RAG) -[co_occurrence]- (GraphRAG)
  - (GraphRAG) -[co_occurrence]- (RAG)
  - (RAG) -[co_occurrence]- (GraphRAG)
  - (GraphRAG) -[co_occurrence]- (RAG)
  - (RAG) -[co_occurrence]- (GraphRAG)
  - (GraphRAG) -[co_occurrence]- (RAG)
  - (RAG) -[co_occurrence]- (GraphRAG)
  - (GraphRAG) -[co_occurrence]- (RAG)
  - (GraphRAG) -[co_occurrence]- (GraphRAG’s)
  - …（其余 261 条略）

## 全局检索 vs. 局部检索分化测试（中文）.md

- 字符数：1267，token 数：845（含 CJK token 658）
- 实体数：23

- **ORG**（3）: Local Retrieval Discrimination（0.50）、Global Search、Local Search（0.50）、Microsoft GraphRAG(global（0.80）
- **PER**（20）: GraphRAG（0.45）、Global Search（0.60）、Local Search（0.60）、Local（0.45）、L1（0.45）、L2（0.45）、L3（0.45）、GraphRAG(global（0.45）、Local（0.45）、L2（0.45）、Global（0.45）、L1（0.45）、Local（0.45）、L3（0.45）、Global（0.45）、Local，综合型查询走 Global（0.60）、L2（0.45）、Global（0.45）、L1（0.45）、Global-only（0.45）

- 共现关系边（154 条）:
  - (Local Retrieval Discrimination) -[co_occurrence]- (Local)
  - (Global Search、Local Search) -[co_occurrence]- (Global Search)
  - (Global Search、Local Search) -[co_occurrence]- (Local Search)
  - (Global Search、Local Search) -[co_occurrence]- (Local)
  - (Global Search、Local Search) -[co_occurrence]- (Global)
  - (Global Search、Local Search) -[co_occurrence]- (Local)
  - (Global Search、Local Search) -[co_occurrence]- (Global)
  - (Global Search) -[co_occurrence]- (Local Search)
  - (Global Search) -[co_occurrence]- (Local)
  - (Global Search) -[co_occurrence]- (Global)
  - (Global Search) -[co_occurrence]- (Local)
  - (Global Search) -[co_occurrence]- (Global)
  - (Local Search) -[co_occurrence]- (Local)
  - (Local Search) -[co_occurrence]- (Global)
  - (Local Search) -[co_occurrence]- (Local)
  - (Local Search) -[co_occurrence]- (Global)
  - (Local) -[co_occurrence]- (Global)
  - (Global) -[co_occurrence]- (Local)
  - (Local) -[co_occurrence]- (Global)
  - (GraphRAG) -[co_occurrence]- (Global Search)
  - (GraphRAG) -[co_occurrence]- (Local Search)
  - (GraphRAG) -[co_occurrence]- (Local)
  - (GraphRAG) -[co_occurrence]- (Global)
  - (GraphRAG) -[co_occurrence]- (Local)
  - (GraphRAG) -[co_occurrence]- (Global)
  - (Global Search) -[co_occurrence]- (Local Search)
  - (Global Search) -[co_occurrence]- (Local)
  - (Global Search) -[co_occurrence]- (Global)
  - (Global Search) -[co_occurrence]- (Local)
  - (Global Search) -[co_occurrence]- (Global)
  - …（其余 124 条略）

## 增量更新与图一致性测试（中文）.md

- 字符数：495，token 数：399（含 CJK token 324）
- 实体数：2

- **PER**（2）: Graph Consistency（0.60）、GraphRAG（0.45）

- 共现关系边（0 条）:

## 多跳推理触发条件测试（中文）.md

- 字符数：869，token 数：601（含 CJK token 480）
- 实体数：16

- **ORG**（5）: Reasoning Trigger Test（0.50）、RAG。已有基准表明，只有同时满足“任务需要多跳推理或综合”与“图密度足够支撑有效遍历”两个条件时，图结构才产生稳定收益；对于单事实检索，带重排的向量 RAG（0.70）、RAG（0.55）、RAG（0.55）、Dense RAG（0.70）
- **PER**（11）: GraphRAG（0.45）、GraphRAG（0.45）、GraphRAG（0.45）、GraphRAG（0.45）、RAG（带重排）与 GraphRAG，使用相同（0.60）、GraphRAG（0.45）、GraphRAG，建议优先优化（0.45）、GraphRAG（0.45）、HotpotQA（0.45）、GraphRAG（0.45）、GraphRAG（0.45）

- 共现关系边（88 条）:
  - (GraphRAG) -[co_occurrence]- (RAG)
  - (RAG) -[co_occurrence]- (GraphRAG)
  - (GraphRAG) -[co_occurrence]- (RAG)
  - (RAG) -[co_occurrence]- (GraphRAG)
  - (GraphRAG) -[co_occurrence]- (RAG)
  - (RAG) -[co_occurrence]- (GraphRAG)
  - (GraphRAG) -[co_occurrence]- (RAG)
  - (RAG) -[co_occurrence]- (GraphRAG)
  - (GraphRAG) -[co_occurrence]- (RAG)
  - (RAG) -[co_occurrence]- (GraphRAG)
  - (GraphRAG) -[co_occurrence]- (RAG)
  - (RAG) -[co_occurrence]- (GraphRAG)
  - (GraphRAG) -[co_occurrence]- (RAG)
  - (RAG) -[co_occurrence]- (GraphRAG)
  - (GraphRAG) -[co_occurrence]- (RAG)
  - (RAG) -[co_occurrence]- (GraphRAG)
  - (GraphRAG) -[co_occurrence]- (RAG)
  - (GraphRAG) -[co_occurrence]- (RAG（带重排）与 GraphRAG，使用相同)
  - (GraphRAG) -[co_occurrence]- (RAG)
  - (GraphRAG) -[co_occurrence]- (RAG（带重排）与 GraphRAG，使用相同)
  - (GraphRAG) -[co_occurrence]- (RAG)
  - (GraphRAG) -[co_occurrence]- (RAG（带重排）与 GraphRAG，使用相同)
  - (GraphRAG) -[co_occurrence]- (RAG)
  - (GraphRAG) -[co_occurrence]- (RAG（带重排）与 GraphRAG，使用相同)
  - (GraphRAG) -[co_occurrence]- (RAG)
  - (RAG) -[co_occurrence]- (RAG（带重排）与 GraphRAG，使用相同)
  - (RAG) -[co_occurrence]- (GraphRAG)
  - (RAG（带重排）与 GraphRAG，使用相同) -[co_occurrence]- (GraphRAG)
  - (RAG（带重排）与 GraphRAG，使用相同) -[co_occurrence]- (RAG)
  - (RAG（带重排）与 GraphRAG，使用相同) -[co_occurrence]- (GraphRAG)
  - …（其余 58 条略）

## 实体与关系抽取质量测试（中文）.md

- 字符数：823，token 数：675（含 CJK token 562）
- 实体数：6

- **ORG**（1）: Relation Extraction Fidelity（0.50）
- **PER**（4）: GraphRAG（0.45）、F1（0.45）、F1（0.45）、F1（0.45）
- **PERCENT**（1）: 15%（0.95）

- 共现关系边（0 条）:

## 端到端答案可追溯性与幻觉抑制测试（中文）.md

- 字符数：1106，token 数：837（含 CJK token 676）
- 实体数：7

- **ORG**（1）: Q1–Q3（0.55）
- **PER**（6）: Answer Traceability（0.60）、Hallucination Suppression（0.60）、GraphRAG（0.45）、Partially（0.45）、Contradicted（0.45）、GraphRAG（0.45）

- 共现关系边（1 条）:
  - (Answer Traceability) -[co_occurrence]- (Hallucination Suppression)

## 汇总（按实体类型）

| 类型 | 总数 |
|---|---|
| LOC | 4 |
| ORG | 45 |
| PER | 173 |
| PERCENT | 2 |

---

## 结论（对照《测试预期结果文档.md》）

### 1. 实体抽取质量：不达标（对照预期「实体 F1 0.75–0.88」）

- **英文文档**：能抽出 PERCENT/DATE 等模式类实体（如 15%，置信 0.95），但 PER/ORG 大量误报——把标题片段、普通名词（Long/Short/Answer/Claim）、甚至跨行拼接文本判为实体，且实体边界经常吞掉整句（如「RAG（带重排）与 GraphRAG，使用相同」）。真实命名实体（Microsoft GraphRAG、HotpotQA、WildGraphBench）能命中但混在噪声里。
- **中文文档**：接近不可用。中文文档实体数仅 2–23 个，几乎全是英文专名残留（GraphRAG/RAG/F1），中文实体（人名/机构/术语）零命中。StackedNER 的词法/统计后端是英文语料训练的，无中文能力。
- **过度合并**：跨行、跨句 span 频繁出现，过度合并问题严重（预期 ≤0.25，实测远超）。

### 2. 关系抽取：无语义关系能力

- anno 的关系抽取走 GLiNER/BERT 模型后端，本次按「不用模型」约束未启用；共现边只能提供图连通性，无关系类型语义。对照预期「关系 F1 0.50–0.70」无意义——当前为 0。

### 3. scirs2-text 分词：可用

- UAX#29 分词中英文均正常（中文按字切分，CJK token 占比符合预期），可作为分块/归一辅助，但本身不产出实体。

### 4. 总体判读（按预期文档的上线判读表）

**不通过**。纯规则/统计路线（scirs2-text + anno 无模型后端）在中文语料上实体抽取接近失效，英文语料噪声过高，无法支撑 GraphRAG 抽取层。若坚持本地无 LLM 路线，需引入本地神经 NER（如 candle + 中文 BERT NER，见调研文档 1.3 讨论），纯 scirs2-text + anno 词法统计后端不可作为生产抽取层。

### 5. 环境备注（复现）

- rust 1.96.0（asdf），anno 0.15.0，scirs2-text 0.6.6
- 本机 clang 需显式 SDK 头文件路径：`SDKROOT=/Library/Developer/CommandLineTools/SDKs/MacOSX26.5.sdk CXXFLAGS="-isystem .../MacOSX26.5.sdk/usr/include/c++/v1"`
- `ANNO_NO_DOWNLOADS=1` 强制无模型下载；测试工程：/tmp/nlp_bench_test
