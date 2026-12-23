# 一体化抽取模型补充调研（实体+关系统一建模）

- 日期：2025-12-23
- 背景：GLiNER2.5（多语言，关系层弱）+ UniEX-110M（中文百科，无关系分支）之外，寻找其他"实体+关系一体"的本地模型
- 约束：纯 Rust/ONNX 推理、CPU 可跑、中文可用

## 候选全景

| 模型 | 架构 | 实体+关系 | 中文 | 权重大小 | ONNX/Rust 路径 | 评估 |
|---|---|---|---|---|---|---|
| **UIE (PaddleNLP)** | ERNIE 3.0 + span 分类头（prompt-based） | ✅ 实体/关系/事件/情感统一 | ✅ 原生中文 | base 449MB / medium 287MB / mini 102MB / micro 89MB / **nano 68MB** | ✅ 官方 paddle2onnx + uie_pytorch 的 export_model.py 直接导 ONNX；社区有 ncnn C++ 推理先例（futz12/uie_ncnn_windows） | **最值得测**：中文零样本关系抽取标杆，schema 是自然语言 prompt（与 GLiNER2.5 同风格），nano 版仅 68MB |
| UIE-M (m-base/m-large) | ERNIE-M + 跨模态 prompt | ✅ | 中英 | base ~450MB | 同上 | 多语言版，但权重在 bcebos 需转换 |
| InstructUIE | T5 指令生成式 | ✅ | 中 | ~700MB+ | 生成式解码，Rust 移植成本高（seq2seq） | 不推荐：生成式解码移植工作量大 |
| YAYI-UIE | Baichuan2 指令微调 | ✅ | 中 | 7B/13B | LLM 级别 | 不推荐：超出本地 CPU 预算 |
| UTC-IE (yhcc/utcie) | token-pair 分类 | ✅ | 中 | ~110M | 无现成 ONNX | 与 UniEX 同思路，社区小，无优势 |
| GLiNER-multitask | GLiNER2 架构 | ✅ | 多语言 | 650MB int8 | 与 GLiNER2.5 同管线 | 已知：关系层弱（此前调研结论） |
| OneKE / DeepKE-LLM | LLM 微调 | ✅ | 中 | 7B+ | 不可行 | 超预算 |

## 首选：UIE（PaddleNLP）

理由：
1. **中文关系抽取零样本能力是同类最强**（ACL 2022，CCKS 基准），正好补 GLiNER2.5 关系层伪配对的短板
2. **prompt 风格与 GLiNER2.5 相似**（schema 即自然语言），Rust 输入构造可复用现有 tokenizer 基建
3. **官方 ONNX 导出路径成熟**：paddle2onnx 或 uie_pytorch（HUSTAI，709 star）的 export_model.py；社区已有 ncnn（C++）和 ONNXRuntime 推理先例，证明图结构对推理引擎友好
4. **尺寸梯度全**：nano 68MB（4 层/312-hidden）到 base 449MB，可按设备预算选
5. 权重直链可下载（bcebos，实测 uie-nano 68MB / uie-base 449MB 均 200 OK）

### UIE 输出契约（uie_pytorch）

- 输入：`[CLS] prompt [SEP] text [SEP]`（prompt = schema 文本，如"时间"、"竞赛名称的主办方"）
- 输出：start/end 概率向量（Sigmoid 序列标注）+ span 概率；关系任务 = 主实体 prompt + 关系 prompt 两次前向拼接
- 解码：start/end 阈值 → 相邻组合 → span 概率 = start×end；比 UniEX 的 Triaffine 简单得多

### Rust 移植工作量估计

- tokenizer：ERNIE 3.0 词表与 BERT 兼容（vocab.txt），现有 uniex.rs 的 WordPiece+CJK Split 可直接复用
- 前向：单 BERT + 2 个线性头（start/end），比 UniEX 的 Triaffine 简单
- 解码：span 组合逻辑 ~100 行
- 预计 1 个会话可完成实体+关系全路径

## 建议下一步

1. 下载 uie-nano（68MB）+ uie-base（449MB）权重
2. 用 uie_pytorch 导出 ONNX（或 paddle2onnx）
3. 复用 uniex.rs 基建写 uie.rs，在 test_docs 15 篇上跑实体+关系
4. 与 GLiNER2.5 单模型方案对比——目标是**一个模型独立完成实体+关系**，不做多模型堆叠

## 结论报告（测试前选型裁定）

### 入围（≤500MB、有 ONNX 路径、中文可用）

| 优先级 | 模型 | 权重 | 测试理由 | 预期风险 |
|---|---|---|---|---|
| **P0** | UIE-nano | 68MB | 最小成本验证 UIE 架构的中文关系抽取能力；比 UniEX 小 6× | 4 层小模型零样本能力可能弱 |
| **P0** | UIE-base | 449MB | 中文 UIE 的完整能力（12 层），关系抽取主候选 | ERNIE 3.0 词表与 BERT 有差异，tokenizer 需核对 |
| P1 | UIE-medium | 287MB | base 与 mini 之间的平衡点 | 仅在 base 结果好但超预算时回头测 |
| P1 | GLiNER-multitask-large | 650MB int8 | 与 GLiNER2.5 同架构的关系层对照 | 此前调研已知关系层弱，优先级降 |
| P2 | InstructUIE | ~700MB+ | 生成式，中文指令抽取 | seq2seq 解码 Rust 移植成本高，最后测 |
| P2 | UTC-IE | ~110M | token-pair 对照 | 无现成 ONNX，需自行导出，社区小 |

### 排除（超预算/不可行）

- YAYI-UIE（7B/13B）、OneKE（7B+）：LLM 级别，超出本地 CPU 预算
- UIE-M 系列：权重在 bcebos 且需 ErnieMTokenizer（C++ faster_tokenizer），Rust 适配成本高，先不做

### 测试计划（与既有评测同口径）

**硬约束：单模型方案**。桌面端只跑一个模型，不做"实体一个模型+关系一个模型"的堆叠。评测对象是"一个模型独立完成 实体+关系（+共指）全流程"的能力。

- 语料：test_docs 15 篇（10 技术 + 5 百科）
- 指标：单/多文档耗时（含文件大小）、实体 P/R/F1（金标准 21 处/篇抽样）、关系质量人工核对、CPU/内存
- 对照基线（均为单模型）：GLiNER2.5（实体 84/技术域、F1 0.61、关系伪配对）、UniEX-110M（百科域 P 0.73、无关系分支）
- 判定标准：
  1. **单模型能同时出合格实体+关系**者优先；关系质量是主要区分项（GLiNER2.5 关系伪配对是当前最大短板）
  2. UIE-base 单模型实体+关系均达标 → 直接采纳为唯一抽取引擎
  3. UIE-nano 单模型实体 F1 ≥ GLiNER2.5 的 80% 且快 3×+ → 低配设备单模型方案
  4. 全部不达标 → 退回 GLiNER2.5 单模型 + 规则后处理（共现建边/标签仲裁），仍是单模型
- 共指：所有候选均无原生共指分支，统一用现有规则实现（不作为区分项）

### 会话预算

- S1：UIE-nano + base 下载、ONNX 导出、Rust uie.rs 实体路径
- S2：关系路径 + 15 篇全量评测 + 单模型对比报告（GLiNER2.5 vs UniEX vs UIE）
- S3（视结果）：medium / GLiNER-multitask / InstructUIE 补测

