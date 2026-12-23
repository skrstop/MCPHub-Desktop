# Document 2 (Long): Global vs. Local Retrieval Discrimination (English)

**Test Dimension**: Global vs. Local Retrieval Discrimination
**Document Length**: Long (full experimental protocol)
**Use Case**: Select Global, Local, or hybrid retrieval as the default path.

## Objective

Global and Local Search serve different information needs. Local retrieves entity neighborhoods and lower-level community reports, answering “point” factual queries; Global retrieves high-level community summaries, answering “surface” synthesis queries. This test quantifies the accuracy divergence across the single-fact-to-global-summary spectrum to inform default retrieval routing.

## Graph Construction and Retrieval Parameters

Build the full graph on the target corpus. Record community hierarchy distribution and summary counts. Fix top_k = 5 for single-fact/multi-fact queries and top_k = 10 for summary queries, aligned with mainstream evaluation settings. Use the same reader for Global and Local to avoid generation-side confounding.

## Test Set Stratification

Three strata, ≥60 queries each:

- **L1 Single-fact**: Answer supported by a single entity neighborhood — Local’s expected advantage zone.
- **L2 Multi-fact**: Requires aggregating 2–4 separated entities/communities — the **discrimination layer**.
- **L3 Global summary**: Requires cross-community synthesis — Global’s expected advantage zone.

Rationale: Microsoft GraphRAG(global) achieves 56.52 single-fact accuracy and 47.64 multi-fact accuracy, while the Local mode trails at 39.43 single-fact accuracy; the gap widens as factual density rises. This test should reproduce that direction.

## Metric Definitions

- **Single-fact accuracy**: Exact match between answer entity and reference entity in L1.
- **Multi-fact accuracy**: Proportion of L2 answers containing all required fact units.
- **Summary coverage (Recall)**: Proportion of reference summary key statements covered in L3.
- **Summary precision**: Proportion of L3 answer statements supported by graph evidence.

## Expected Results and Interpretation

| Layer | Local Expected | Global Expected | Valid Interpretation |
|---|---|---|---|
| L1 | Higher | Moderate–low | If Local does not lead, check entity linking |
| L2 | Moderate | Higher | **Key discrimination layer**; Global should lead significantly |
| L3 | Low | High | Global should dominate |

Reference anchor: WildGraphBench reports Microsoft GraphRAG(global) Avg. Acc. 54.54 vs. Local 38.23, with the gap concentrated in multi-fact and summary layers. If local L2 shows Global leading by ≥10 points, the discrimination is confirmed.

## Routing Rule Generation

- L1 favors Local and L3 favors Global → enable **query-intent routing**: factual to Local, synthesis to Global.
- L2 favors Global while L1 gap < 5 points → consider **Global-only** simplification, trading minor single-fact efficiency for architectural uniformity.
- No significant divergence in either layer → retrieval mode is not the bottleneck; move to entity extraction or incremental update testing.