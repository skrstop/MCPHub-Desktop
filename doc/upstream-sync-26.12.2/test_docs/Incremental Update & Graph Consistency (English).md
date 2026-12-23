# Document 4 (Short): Incremental Update & Graph Consistency (English)

**Test Dimension**: Incremental Update & Graph Consistency
**Document Length**: Short (regression/smoke)
**Use Case**: After new documents are added, verify graph updates do not corrupt existing entities, relations, or community summaries.

## Objective

GraphRAG graphs must be updated incrementally as the corpus grows. Poorly handled updates can create duplicate entities, lose relations, leave community summaries stale, and increase isolated nodes. This test quickly determines whether an incremental update is “clean.”

## Test Design

1. Save a pre-update graph snapshot (entities, relations, community summaries, query baseline).
2. Inject 10–20 new documents into the corpus and run the incremental update pipeline.
3. Sample-check 100 existing entities, 50 existing relations, and 20 affected communities.
4. Check recall of key entities/relations from the new documents.
5. Run regression comparison on the pre-update baseline query set.

## Metrics

| Metric | Definition | Pass Threshold |
|---|---|---|
| Entity duplication rate | Share of duplicate nodes for the same entity in the new graph | ≤ 5% |
| Existing relation retention | Share of existing relations still present and semantically unchanged | ≥ 95% |
| Stale community summary rate | Share of affected communities whose summaries are not updated or inconsistent with members | ≤ 10% |
| Isolated-node delta | Increase in isolated-node share vs. baseline | ≤ 3 percentage points |
| Query regression drop | Accuracy drop on baseline query set | ≤ 3 percentage points |

## Interpretation

- All thresholds pass → **incremental update passes**.
- Entity duplication or relation retention fails → **block**; fix entity alignment and relation merging first.
- Only stale community summary rate fails → **conditional pass**; trigger summary rebuild for affected communities.
- Query regression exceeds threshold → roll back and check whether new documents introduce conflicting facts.