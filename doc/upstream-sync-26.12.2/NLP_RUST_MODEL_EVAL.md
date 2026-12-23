# 本地模型抽取全流程评测（GLiNER2.5 Rust / UniEX 排查）

- 日期：2025-12-22
- 测试工程：`/tmp/nlp_bench_test`（独立于仓库，纯 Rust，无 Python 运行时依赖）
- 测试文档：`doc/upstream-sync-26.12.2/test_docs/` 10 篇（排除测试预期结果文档.md）
- 模型：
  - **GLiNER2.5-multi-v1**（官方 fp32，encoder.onnx 1.11GB + boundary.onnx + classifier.onnx，社区 DanKau ONNX 导出）
  - **Erlangshen-UniEX-110M-Chinese**（fp32 418MB，自导出 ONNX 416MB）——**阻塞，见 §5**

## 1. Pipeline（纯 Rust / ort 2.0.0-rc.12）

```
markdown 清洗 → CJK 自动切分器（char/whitespace）→ 160 词分块（overlap 32）
→ 实体 pass（[E]×6 标签）+ 关系 pass（[R] head/tail ×4 类型，两次独立前向）
→ boundary 解码（sigmoid → 0.5 阈值 → 每查询贪心去重叠）
→ 关系配对（同 chunk 内 head/tail 各取最高分，双命中成实例，过滤自环）
→ 共指（规则：代词回指 400 字符内最近人名/组织）
→ 出图（JSON：nodes 按表面形+标签去重 / edges=关系+共指）
```

关键对齐点（本次会话修复 2 个 bug 后验证）：
- **query↔标签映射**：marker 按出现顺序对应 query 序号（此前按 combined 索引取，标签全错位）
- **关系 prompt**：field 名是字面 `head`/`tail`（gliner2 processor.py `_transform_schema`），不是实体类型名
- 关系解码语义对齐 runtime.py:1330-1375：head/tail 独立解码、各取 spans[0]

## 2. 处理时间（单文档，fp32，intra_threads=4）

| 文档 | 字节 | 词数 | 耗时 | 实体 | 关系 | 共指 |
|---|---|---|---|---|---|---|
| End-to-End Answer Traceability (EN) | 3933 | 571 | 1.90s | 5 | 0 | 0 |
| Entity & Relation Extraction Fidelity (EN) | 2728 | 423 | 1.46s | 2 | 2 | 1 |
| Global vs. Local Retrieval Discrimination (EN) | 3090 | 479 | 1.58s | 19 | 0 | 0 |
| Incremental Update & Graph Consistency (EN) | 2051 | 251 | 0.75s | 1 | 0 | 0 |
| Multi-hop Reasoning Trigger Test (EN) | 2446 | 368 | 1.08s | 17 | 2 | 0 |
| 全局检索 vs. 局部检索分化测试 (CN) | 3100 | 829 | 3.32s | 7 | 2 | 0 |
| 增量更新与图一致性测试 (CN) | 1771 | 384 | 1.38s | 5 | 0 | 0 |
| 多跳推理触发条件测试 (CN) | 2342 | 573 | 2.28s | 15 | 0 | 0 |
| 实体与关系抽取质量测试 (CN) | 2499 | 675 | 2.66s | 4 | 0 | 0 |
| 端到端答案可追溯性与幻觉抑制测试 (CN) | 3429 | 865 | 3.41s | 9 | 0 | 0 |
| **合计** | **27395** | **5316** | **19.8s** | 84 | 6 | 1 |

- 吞吐：**≈3.7ms/词**（实体+关系两次 encoder 前向 + boundary）
- **200k 字文章节推算**：中文按 char 切分 ≈200k 词 → **约 12-13 分钟/篇**（fp32 单进程 4 线程）。优化杠杆：Q8 量化（预期 2-3×）、batch 多 chunk、减少关系 pass（合并 schema 或按需启用）

## 3. 资源占用（/usr/bin/time -l，macOS）

| 指标 | 值 |
|---|---|
| 峰值内存 (max RSS) | **3.25 GB**（fp32 encoder 1.11GB + boundary + ort arena） |
| CPU | user 68.4s / real 21.0s ≈ **3.3 核** |
| 模型加载 | ~1.2-1.5s |

## 4. 准确率（人工核对全部 84 个实体提及 + 6 条关系）

| 维度 | 结果 | 说明 |
|---|---|---|
| 实体表面形正确率 | ≈55/84 (65%) | GraphRAG/vector RAG/WildGraphBench/Q1–Q3 等领域词命中良好 |
| 实体严格（表面形+标签） | ≈30/84 (36%) | 标签混淆显著 |
| 关系正确率 | 0-1/6 | 全部为伪配对（如 "Entity and relation extraction -[subsidiary_of]-> GraphRAG" 0.98） |
| 共指 | 1 处 | 规则实现保守 |

典型错误模式：
- **标签先验错误**：`社区`（图社区）→地点 ×8；`Global`/`Local`（检索模式）→组织/地点 ×8；`张冠李戴`（成语）→人名 0.96
- **多标签冗余**：同一表面形被多个标签命中（GraphRAG 同时 技术/产品/组织/人名）——出图去重时需标签仲裁策略
- **关系配对语义弱**：boundary 对 head/tail span 的判断与关系类型语义脱节，跨句伪配对多

结论：**实体层可用于 GraphRAG 建图（配合标签仲裁+停用词表），关系层当前不可用**，需依赖共现窗口/规则后处理或换用关系专用模型。

## 5. UniEX-110M：已跑通（transformers 4.x 环境验证 + Rust ONNX 推理）

### 5.1 根因与解法

前一会话"死 logits"的根因是 **transformers 5.22 与该 2022 年 checkpoint 不兼容**。在隔离环境安装 `transformers==4.30.2`（fengshen 要求 >=4.17）后，官方 modeling_uniex.py + 官方 UniEXDataEncode 前向正常：README 样例 max type logit 0.9999，解码出 彭小军/姓名(1.0)、台湾/地址(0.96)，与模型卡预期一致。

### 5.2 官方契约精确语义（本次逐行核对 modeling_uniex.py 确认）

- **prompt 布局**：`[CLS] task_type [SEP] [ label1 [ label2 ... [SEP] text [SEP]`
- **marker**：`tokenizer.encode("[unused1]")[0]` —— 词表虽含 `[unused1]`（id 1）但不在 never_split，实际分词为 `[`（id 138）。**不能用 token_to_id**
- **label_token_idx** = [0(CLS)] + 各 marker 位置
- **text_token_idx** = `[query_length + i]`，query_length = 标签后 [SEP] 位置；gather 序列以 [SEP] 开头且缺末字符（官方 off-by-one，训练即如此，预测必须复刻）
- **position_ids**：query 段 `0..entity_labels_idx[0]`；每个 label 块从该基准重新计数；文本段从 `基准 + 最长块长` 起顺序编号
- **attention_mask**：全 1 tile → label×label 清零 → CLS 行/列对 `1..label_end` 清零 → 各 label 块内全 1
- **span_logits 索引是文本相对位置**（predict 分支先 gather text 位置再 triaffine），span 索引 i ↔ 文本子词 i-1

### 5.3 Rust 实现要点（src/uniex.rs + src/bin/uniex_run.rs）

- **tokenizer**：tokenizers crate 的 BertPreTokenizer **不做 CJK 逐字切分**（Python 版会），需显式 `Split(SplitPattern::Regex("[\\p{Han}...]"), Isolated)`；注意 `Split::new(String)` 是字面量匹配，必须用 `SplitPattern::Regex`
- 修复后 IDS/POS 与官方 encode 逐位一致，ONNX（fp32 自导出，416MB）推理结果与 PyTorch 4.30 前向一致

### 5.4 实测结果（Rust ONNX，阈值 0.5）

| 输入 | 输出 |
|---|---|
| 彭小军认为，国内银行现在走的是台湾的发卡模式。 | 彭小军/姓名 1.000、台湾/地址 0.960 |
| 张三于2020年加入华为公司，负责知识图谱项目。 | 张三/姓名 1.000、华为公司/公司 0.977 |
| 银联是中国的银行卡组织。 | 银联/组织机构 0.962 |
| Lynn Conway worked at IBM. | （无输出——纯中文模型，英文不支持，符合预期） |

- 前向耗时 ~36ms（48 token，4 线程）；模型加载 ~0.46s
- 局限：英文不支持；关系/事件任务需按 5.2 契约扩展 relation_labels_idx 分支（未实现）

## 6. 两模型全量对比（同一 10 篇测试文档，fp32，4 线程，macOS）

| 维度 | GLiNER2.5-multi-v1 | Erlangshen-UniEX-110M-Chinese |
|---|---|---|
| 权重 | encoder 1.11GB + boundary + classifier（fp32） | 单文件 416MB ONNX（fp32） |
| 总耗时（10 篇 27.4KB） | **19.8s** | **7.3s（2.7× 快）** |
| 单文档 | 0.75-3.4s | 0.40-1.05s |
| 吞吐 | ≈3.7ms/词（实体+关系两次前向） | ≈0.27ms/字符（单次前向） |
| 峰值内存 | **3.25GB** | **1.16GB（2.8× 省）** |
| CPU | 3.3 核 | 2.9 核 |
| 实体产出（阈值 0.5） | 84 提及（表面形 65% / 严格 36%） | **1 条**（阈值 0.35 也仅 4 条） |
| 关系 | 6 条（伪配对为主） | 未实现（契约已明确，见 §5.2） |
| 语言 | 多语言（中英均可用） | 仅中文（英文 0 产出） |
| 本域适配 | 良好（GraphRAG/技术/产品等术语可召回，标签混淆需后处理） | **差**：训练分布为百度百科式结构化数据，对 GraphRAG 技术文本 max logit 仅 0.40（自然中文句 0.9999） |

### 6.1 百科类中文语料对比（5 篇真实百度百科文本，共 20.2KB）

语料来源：GitHub `lost-person/Expert_Baidu_Encyclopedia`（北京大学各院系专家的百科词条，自然叙述文，人名/机构/时间密集）——正是 UniEX 的训练分布。已入库：`test_docs/百科测试-*.md`（5 篇）。

| 维度 | GLiNER2.5 | UniEX-110M |
|---|---|---|
| 总耗时 | 28.7s | **7.1s（4× 快）** |
| 峰值内存 | 2.95GB | **1.29GB（2.3× 省）** |
| 实体产出 | 413 提及 | 192 提及 |
| 实体质量（抽样） | 良好但有噪声：`国内外学术期刊`→组织机构、`全国`→地点、`经济社会学`→组织机构 | **非常干净**：`裴丽君`/姓名 1.00、`北京大学`/组织机构 0.96、`农业部农村经济研究中心` 0.90、`北京体育大学` 0.94、`1962年11月`/时间 0.83 |
| 关系 | 13 条，伪配对多（`劳动力-位于->乡村` 0.97、`中国农民-位于->城市` 0.96） | 未实现 |

**结论修正**：两个模型高度互补，按语料风格选型——

单篇定量核对（`百科测试-北京大学体育教研部-何仲恺`，人工金标准 21 处）：

| 模型 | 精确率 P | 召回率 R | F1 | 特点 |
|---|---|---|---|---|
| GLiNER2.5 | 0.54 | **0.71** | 0.61 | 召回广，但 FP 多（`全国`/`华东区`/`科研人员`/截断的`北京大学高尔`等 13 处） |
| UniEX-110M | **0.73** | 0.52 | 0.61 | 更干净（FP 仅年份类 4 处），但漏报机构较多（体育教研部/高尔夫协会/863 专家库等） |

- **百科/新闻/叙述类中文**（人名、机构、时间密集）→ **UniEX-110M**：快 4×、省 2.3×、精确率更高（置信度区分度好，0.9+ 基本全对）
- **技术文档/术语密集/多语言**（如 test_docs）→ **GLiNER2.5**（UniEX 在该域 max logit 仅 0.37，不可用）
- **GraphRAG 建图场景**：召回比精确更重要（漏实体=图缺节点，误报可后处理过滤）→ 若两域语料都有，GLiNER2.5 为主、UniEX 做中文叙述文档的快速通道

### 判读（test_docs 技术语料）

- **GLiNER2.5 是本域（GraphRAG 技术文档）唯一可用的实体抽取模型**：多语言、零样本对领域术语有真实召回。代价是 3.25GB 内存与 3.7ms/词。
- **UniEX-110M 快且省（2.7×/2.8×），但域外迁移失败**：在自然中文叙述句上表现完美（彭小军/姓名 1.0），但对技术评测文档几乎不 fire。适用场景是"百科式中文文本"（人物/机构/地名密集），不适合当前测试文档这类技术语料。
- **代码问题排除（已验证）**：取"多跳推理触发条件测试"400 字真实块，官方 Python 前向（transformers 4.30 + 官方 DataEncode）与 Rust ONNX 管线对比——IDS/position_ids/label_token_idx/text_token_idx 四个输入张量**逐位一致**，max type-logit 均为 **0.3700**（同位置 277,279、同标签），双方 @0.5 均无候选。0 产出是模型对 OOD 技术文本的真实行为，非实现缺陷。
- 若语料以中文叙述为主，UniEX 是高性价比选择；当前 GraphRAG 语料选 GLiNER2.5。
- 200k 字推算：GLiNER2.5 ≈12-13 分钟/篇；UniEX ≈1.5 分钟/篇（但产出质量不适用）。

## 7. 产物

- 图输出：`/tmp/nlp_bench_test/out/*.graph.json`（10 篇，nodes/edges JSON）
- 代码：`/tmp/nlp_bench_test/src/main.rs`（全流程，~500 行）
- 完整运行日志：`/tmp/full_run.log`

## 8. 后续建议（S4/S5）

1. Q8 量化 encoder（预期内存 3.25GB→~1.2GB，速度 2-3×）
2. 标签仲裁：同表面形多标签时取最高置信或加优先级
3. 关系层：改为"实体共现 + 句内窗口"规则建边，或测试 GLiNER2.5 关系专用微调权重
4. anno 集成：AnyModel 闭包注入本 pipeline（规格书 NLP_RUST_PORT_SPEC.md §6）
5. UniEX 关系/事件分支：按 §5.2 契约扩展 relation_labels_idx（get_att_mask/get_position_ids 的关系分支），可作为中文关系抽取的备选（GLiNER2.5 关系层伪配对问题的替代方案）
