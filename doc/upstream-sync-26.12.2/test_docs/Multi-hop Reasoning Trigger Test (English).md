# Document 1 (Short): Multi-hop Reasoning Trigger Test (English)

**Test Dimension**: Multi-hop Reasoning Trigger Test
**Document Length**: Short (rapid go/no-go)
**Use Case**: Decide whether GraphRAG is justified on the current corpus before paying graph construction cost.

## Objective

GraphRAG does not uniformly outperform vector RAG. Existing benchmarks show that graph structure yields reliable gains only when the task requires multi-hop reasoning or synthesis **and** the graph is dense enough for meaningful traversal; for single-fact retrieval, vector RAG with reranking matches or beats most GraphRAG systems. This test determines whether the target corpus falls within GraphRAG’s effective regime before graph construction cost is incurred.

## Corpus-Size Precondition

Below roughly 100K tokens, vector RAG dominates on complex reasoning; the crossover lies in the 100K–600K band; above 600K, graph methods begin to lead on complex reasoning (approximately +15 accuracy points). If the corpus is under 100K tokens, do not proceed to the multi-hop test.

## Test Design

Construct three query groups from the target corpus, ≥50 queries each:

| Group | Query Type | Construction |
|---|---|---|
| A | Single-hop factual | Answer readable from one chunk; standard RAG benchmark style |
| B | Multi-hop reasoning | Requires chaining evidence across 2–3 chunks; HotpotQA/2WikiMultiHopQA style |
| C | Aggregation/synthesis | Requires summarizing across multiple entities or communities; GraphRAG-Bench Level 3–4 style |

Run vector RAG (with reranking) and GraphRAG on each group with the same reader model; record group-level accuracy.

## Decision Criteria

- If GraphRAG’s gain on Group B ≥ 8 points and Group A degradation ≤ 3 points → **graph structure is effective**; proceed to full evaluation.
- If Group B gain < 5 points or Group A degradation > 5 points → **GraphRAG is not justified on this corpus**; prioritize chunking and reranking.
- Group C as reference: if Group C favors GraphRAG while Group B does not, the corpus is better suited to global summarization; move to the retrieval-mode test (Document 2).

## Reference Anchor

On HotpotQA, GraphRAG’s improvement over Dense RAG in some configurations reaches roughly 13–20 points on the multi-hop subset while *degrading* on the single-hop subset. If local results exhibit the same hop-dependent split, the test design is behaving as intended.