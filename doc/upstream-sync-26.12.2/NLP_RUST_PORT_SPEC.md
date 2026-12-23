# GLiNER2.5 + UniEX 纯 Rust/anno 移植规格书

> 生成：2026-12-21。目的：跨会话移植工作的蓝图。基线策略：**先用官方 fp32 原尺寸模型拿最好结果**，量化版后续对比。
> 测试工程：/tmp/nlp_bench_test（anno 0.15，已移除 scirs2-text）

---

## 1. 模型与权重（已确认）

### GLiNER2.5-multi-v1（多语言，mDeBERTa-v3-base 底座，768 维）

| 文件 | 来源 | 大小 | 状态 |
| --- | --- | --- | --- |
| encoder.onnx（fp32 官方导出） | DanKau/gliner2.5-multi-v1-onnx | 1059MB | 下载中 |
| boundary.onnx / classifier.onnx | 同上（florian 仓库同文件，heads 未量化） | 4.9+4.7MB | ✅ 已下载 |
| tokenizer.json | florian 仓库 | 15MB | 待下载 |
| gliner2_config.json | florian 仓库 | — | ✅（special_tokens ID 表） |

### Erlangshen-UniEX-RoBERTa-110M-Chinese（注意：确切仓库名带 RoBERTa）

| 文件 | 大小 | 状态 |
| --- | --- | --- |
| pytorch_model.bin（fp32） | 418MB | 下载中 |
| config.json（triaffine_hidden_size=192, 12层, hidden 768, vocab 21128） | — | ✅ |
| vocab.txt（BERT 全词掩码 tokenizer，需自建 Rust 分词或 wordpiece） | — | ✅ |

UniEX **无官方 ONNX**，需自导：Fengshenbang-LM 的 UniEX 模型代码（GitHub IDEA-CCNL/Fengshenbang-LM，fengshen/pipelines/information_extraction）→ torch.onnx.export fp32。

## 2. GLiNER2.5 ONNX 图契约（已实查）

```
encoder.onnx:  输入 input_ids/attention_mask（待下载后确认具体名）→ token_embeddings [B, L, 768]
boundary.onnx: IN  token_states [B, W, 768], text_mask [B, W],
                    query_states [B, Q, 768], query_mask [B, Q]
               OUT pair_logits [B, Q, Q],          # start×end 边际概率（未过 sigmoid）
                   candidate_indices [B, Q, K, 2], # 稀疏候选 (start,end) 对
                   candidate_valid  [B, Q, K],
                   null_logits      [B, Q]         # 弃答概率
classifier.onnx: IN hidden_state [B, 768] → OUT logit [B, 1]   # 分类任务用
```

## 3. 推理流程（源码已读，gliner2 2.2.0）

1. **Prompt 构造**：`([P] task_name ( [E] label1 [E] label2 ) ) [SEP_TEXT] text_tokens`
   - special tokens ID 见 gliner2_config.json（[P]=250104, [E]=250106, [R]=250107, [SEP_TEXT]=250103…）
   - 源码：`processing/layouts.py: build_query_layout` + `processing/boundary_preprocessing.py`（676 行）
2. **编码**：整序列（prompt+text）过 encoder → token_embeddings
   - `text_states` = 文本词的池化嵌入（token_pooling="first"：每词取首个 subtoken）
   - `query_states` = 每个 [E]/[R] marker 位置上下文嵌入（与字段 1:1 对齐）
   - 源码：`models/boundary/model.py:1387 _encode_core`（fast_routing 分支）
3. **boundary 解码**：boundary.onnx 输出 → `sigmoid(pair_logits / pair_temperature)` → 按 query 分组、阈值过滤候选
   - 源码：`engine.py:138 _extract_from_batch` + `_group_scored_candidates` + `proposal.py`（751 行）
4. **实体解码**：每 query（=一个实体标签）的候选 span → token→字符偏移映射（`start_map/end_map`）→ 表面文本
   - 源码：`engine.py:383 _decode_entities`；span 解析 `_resolve_spans`（overlap_policy）
   - null_probs > abstention_threshold → 该标签弃答
5. **关系解码**：[R] marker 的 query + 头尾实体 query 联合，`engine.py:951 _decode_relations` + `models/boundary/relations.py`（425 行）
6. **分类任务**：classifier.onnx（本测试用不到）

## 4. UniEX 推理流程（README + config 已读，模型代码待拉取）

- 架构：RoBERTa-wwm-ext 底座 + token-pair Triaffine（位置表判 span 边界，类型/关系表判标签）
- 输入：**标签信息与文本拼接**后一起编码（label-aware prompt，类似 UIE）
- 输出：位置概率表 + 实体类型表 + 关系类型表（threshold_index/entity/relation 各 0.5）
- 官方推理：`fengshen.pipelines.information_extraction.UniEXPipelines`（需拉 Fengshenbang-LM 源码对照导出 ONNX + Rust 解码）

## 5. anno 集成点（已验证）

- `AnyModel::new(name, desc, types, extractor_closure)` + `.with_relations(closure)` —— sealed trait 的官方扩展点，自定义 ort 推理可注入
- 共指：`CoreferenceResolver`（规则实现，无模型）
- 图导出：`export` 模块（JSON-LD / N-Triples / graph CSV / brat / CoNLL）
- 实体结构：`Entity { text, entity_type, start, end, confidence, canonical_id, kb_id, ... }`（字符偏移）

## 6. 会话计划

| 会话 | 内容 | 退出标准 |
| --- | --- | --- |
| 本次 | 规格书 + 权重下载 + 图契约确认 | 本文档 |
| S2 | GLiNER2.5 实体路径 Rust 移植（prompt 构造 + encoder + boundary + 实体解码），英文文档先通 | 英文实体抽取结果与 Python gliner2 对齐 |
| S3 | 中文验证 + 关系解码移植 + UniEX ONNX 导出 | 中文实体对齐；UniEX ONNX 可推理 |
| S4 | UniEX Triaffine 解码 + anno AnyModel 集成 + 共指 + 出图 | 两模型全流程出图 |
| S5 | 评测：单/多文档时间（含文件大小）、准确率（金标准 47 处）、CPU/内存采样，出报告 | NLP_RUST_MODEL_EVAL.md |

## 7. 风险登记

- boundary 解码的 candidate proposal/重排逻辑（proposal.py 751 行）是移植难点，建议 S2 先用简化策略（top-k + 阈值）对齐 Python 结果
- UniEX 的 Fengshenbang 代码依赖旧版 torch/transformers，ONNX 导出可能要手工适配 torch 2.7
- tokenizer.json 15MB（XLM-R 系），Rust 侧用 `tokenizers` crate 加载（新增依赖，非 scirs2）
- 下载源：huggingface.co 直连不通，全部走 hf-mirror.com
