# 分框架分语言评测报告

## anno 抽取 P/R/F1（分语言）

| 语言 | 配置 | 精确率 | 召回率 | F1 |
|---|---|---|---|---|
| 中文 | StackedNER | 0.588 | 0.370 | 0.455 |
| 中文 | LexiconNER | 0.700 | 0.519 | 0.596 |
| 中文 | 融合A∪C | 0.538 | 0.519 | 0.528 |
| 中文 | scirs2 NerExtractor | 0.292 | 0.519 | 0.373 |
| 中文 | scirs2 patterns | 0.065 | 0.074 | 0.069 |
| 中文 | scirs2 融合 | 0.286 | 0.519 | 0.368 |
| 英文 | StackedNER | 0.438 | 0.304 | 0.359 |
| 英文 | LexiconNER | 0.857 | 0.522 | 0.649 |
| 英文 | 融合A∪C | 0.522 | 0.522 | 0.522 |
| 英文 | scirs2 NerExtractor | 0.213 | 0.435 | 0.286 |
| 英文 | scirs2 patterns | 0.031 | 0.043 | 0.036 |
| 英文 | scirs2 融合 | 0.204 | 0.435 | 0.278 |

## scirs2-text 分词术语可恢复率

| 语言 | 可恢复 | 总术语 | 比例 |
|---|---|---|---|
| 中文 | 13 | 27 | 0.481 |
| 英文 | 13 | 23 | 0.565 |

## scirs2-text 不可恢复术语明细

- [scirs2-text 不可恢复] 中文 多跳推理触发条件测试（中文）.md: 向量 RAG、2WikiMultiHopQA、GraphRAG-Bench、Multi-hop Reasoning Trigger Test、chunking
- [scirs2-text 不可恢复] 中文 实体与关系抽取质量测试（中文）.md: Entity & Relation Extraction Fidelity
- [scirs2-text 不可恢复] 中文 增量更新与图一致性测试（中文）.md: Incremental Update & Graph Consistency
- [scirs2-text 不可恢复] 中文 全局检索 vs. 局部检索分化测试（中文）.md: L1、L3
- [scirs2-text 不可恢复] 中文 端到端答案可追溯性与幻觉抑制测试（中文）.md: End-to-End Answer Traceability & Hallucination Suppression、Q1、Q2、Q3、Q4
- [scirs2-text 不可恢复] 英文 Multi-hop Reasoning Trigger Test (English).md: 2WikiMultiHopQA、GraphRAG-Bench、chunking
- [scirs2-text 不可恢复] 英文 Global vs. Local Retrieval Discrimination (English).md: Global Search、L1、L3
- [scirs2-text 不可恢复] 英文 End-to-End Answer Traceability & Hallucination Suppression (English).md: Q1、Q2、Q3、Q4

---

## 结论（分框架分语言）

### 1. anno（抽取主力）

| 语言 | 最优配置 | P | R | F1 |
|---|---|---|---|---|
| 中文 | LexiconNER 词表 | 0.700 | 0.519 | **0.596** |
| 英文 | LexiconNER 词表 | 0.857 | 0.522 | **0.649** |

- 词表路线中英文都有效，英文精度更高（0.857 vs 0.700——中文词表匹配受分词/边界影响）。
- StackedNER 启发式在两种语言下都是融合负资产（融合后 F1 均下降）。
- 中文 StackedNER F1 0.455 略高于英文 0.359，但那是中文文档实体更集中（GraphRAG 反复出现）带来的，不是中文能力强。

### 2. scirs2-text（此前低估，实测两条 NER 路径）

| 语言 | 配置 | P | R | F1 |
|---|---|---|---|---|
| 中文 | NerExtractor（regex+gazetteer） | 0.292 | 0.519 | 0.373 |
| 中文 | patterns（日期/邮箱/启发式） | 0.065 | 0.074 | 0.069 |
| 英文 | NerExtractor | 0.213 | 0.435 | 0.286 |
| 英文 | patterns | 0.031 | 0.043 | 0.036 |

- **NerExtractor 精度低的主因**：gazetteer 是子串匹配——词表里的 `RAG` 会命中 `GraphRAG` 内部，`L1` 命中 `L10` 等，产生大量碎片误报。加最长匹配优先/词边界约束后可用，但当前实现开箱精度不可用。
- **patterns 路径**（日期/邮箱/URL/启发式人名机构）在本语料上几乎无用（F1 0.036–0.069）——本语料缺这类实体，属语料偏斜，不全是框架问题。
- **分词术语可恢复率**：中文 0.481 / 英文 0.565——多词术语（Global Search、Q1–Q3、带连字符的基准名）会被切开且无合并机制，作为"术语还原"预处理不合格，但普通分块/统计用途仍可用。

### 3. 框架分工定论

| 框架 | 角色 | 依据 |
|---|---|---|
| **anno LexiconNER** | 抽取主路径（词表层） | 中英文 F1 0.596/0.649，两语言最优 |
| anno StackedNER | 不用或只取高置信专名 | 融合负资产 |
| scirs2-text | 分块/归一化预处理 | NER 两条路径开箱均不可用（子串误报/模式失配） |
| scirs2-text NerExtractor | 备选：修词边界后可与 anno 词表二选一 | 修复成本低，但当前 P 0.21–0.29 |

### 4. 中英文差异要点

- 词表路线：英文 F1 高 0.053（精度差 0.157），中文需处理词边界/变体（`向量 RAG` 带空格、`GraphRAG(global` 截断）。
- 两框架的启发式/模式层对中文都无原生支持，中文实体只能靠词表或神经模型。
