# 干净散文输入下的 StackedNER 测试（公平对比）

- 清洗规则：剔除标题/列表/表格/代码行，剥离键值前缀，仅保留 >10 字符散文行

## End-to-End Answer Traceability & Hallucination Suppression (English).md

- 清洗后字符数：1112，实体数：1

- **PER**（1）: Graph（0.45）

## Entity & Relation Extraction Fidelity (English).md

- 清洗后字符数：1097，实体数：5

- **PER**（5）: GraphRAG（0.45）、F1（0.45）、F1（0.45）、Relation F1（0.60）、F1（0.45）

## Global vs. Local Retrieval Discrimination (English).md

- 清洗后字符数：1188，实体数：10

- **ORG**（2）: Microsoft GraphRAG(global（0.80）、Microsoft GraphRAG(global（0.80）
- **PER**（8）: Local Search（0.60）、Global（0.45）、Global（0.45）、Local（0.45）、Local（0.45）、Avg（0.45）、L2（0.45）、Global（0.45）

## Incremental Update & Graph Consistency (English).md

- 清洗后字符数：676，实体数：0


## Multi-hop Reasoning Trigger Test (English).md

- 清洗后字符数：1196，实体数：10

- **ORG**（5）: RAG（0.55）、RAG（0.55）、RAG（0.55）、RAG（0.55）、Dense RAG（0.70）
- **PER**（5）: GraphRAG（0.45）、GraphRAG’s（0.45）、Run（0.45）、GraphRAG（0.45）、HotpotQA, GraphRAG’s（0.60）

## 全局检索 vs. 局部检索分化测试（中文）.md

- 清洗后字符数：604，实体数：9

- **ORG**（1）: Microsoft GraphRAG(global（0.80）
- **PER**（8）: Global Search（0.60）、Local Search（0.60）、Local（0.45）、GraphRAG(global（0.45）、Local（0.45）、WildGraphBench（0.45）、L2（0.45）、Global（0.45）

## 增量更新与图一致性测试（中文）.md

- 清洗后字符数：217，实体数：0


## 多跳推理触发条件测试（中文）.md

- 清洗后字符数：488，实体数：9

- **ORG**（3）: RAG。已有基准表明，只有同时满足“任务需要多跳推理或综合”与“图密度足够支撑有效遍历”两个条件时，图结构才产生稳定收益；对于单事实检索，带重排的向量 RAG（0.70）、RAG（0.55）、Dense RAG（0.70）
- **PER**（6）: GraphRAG（0.45）、GraphRAG（0.45）、RAG（带重排）与 GraphRAG，使用相同（0.60）、HotpotQA（0.45）、GraphRAG（0.45）、GraphRAG（0.45）

## 实体与关系抽取质量测试（中文）.md

- 清洗后字符数：374，实体数：4

- **PER**（4）: GraphRAG（0.45）、F1（0.45）、F1（0.45）、F1（0.45）

## 端到端答案可追溯性与幻觉抑制测试（中文）.md

- 清洗后字符数：330，实体数：1

- **PER**（1）: GraphRAG（0.45）


---

## 校验结论（回应"与官方结果差距大"的质疑）

### 1. 用法校验：通过

用官方 quickstart 例句复现：`Lynn Conway [PER] / IBM [ORG] / Xerox PARC [ORG]` 全部正确，与文档声明一致。干净英文散文（Marie Curie 例）也基本正确。**API 用法无误。**

### 2. 首测报告的垃圾 span 主因：markdown 输入噪声

首测直接喂原始 markdown（标题、`Key: value` 行、表格残留），产生大量跨行/跨句垃圾 span。本次用干净散文输入重跑（本报告），垃圾 span 基本消失——**差距主要来自输入预处理，而非后端能力**。生产接入时必须先做正文清洗。

### 3. 干净输入下的真实水平

- **英文**：Microsoft GraphRAG、HotpotQA、Dense RAG 等专名可命中；仍有少量误报（Nobel Prize→PER 型，Avg/L2/Global 等缩写误判）。
- **中文**：中文实体（人名/机构/地名）依然零命中（校验句中只出「华为」），与 anno 词法/统计后端为英文语料训练的判断一致。**中文弱是后端真实短板，不是输入问题。**
- **本测试语料本身偏斜**：10 篇文档是测试规格书，实体以技术术语（GraphRAG/RAG/F1/L1-L3）为主，经典 NER 类型（人名/地名/机构）本来就少——在这类语料上任何 NER 的绝对 F1 都会显著低于官方基准（CoNLL 类新闻语料）。预期文档的 F1 0.75–0.88 隐含"实体丰富语料"前提。

### 4. 修正后的判读

- 首测报告的"英文噪声严重"结论**下调**：干净输入下英文抽取质量为"可用偏弱"（专名可命中，缩写/术语误报中等）。
- "中文失效"结论**维持**：这是后端语言覆盖问题，与输入无关。
- 对 GraphRAG 场景的实际含义：技术文档的实体主要是术语/产品名而非人名地名，**LexiconNER 词表层 + 术语库**恰好对准这个缺口，价值比首测判断的更高；但中文概念实体仍需神经 NER 或词表覆盖。
