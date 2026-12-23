# Document 5 (Long): End-to-End Answer Traceability & Hallucination Suppression (English)

**Test Dimension**: End-to-End Answer Traceability & Hallucination Suppression
**Document Length**: Long (includes evidence annotation and abstention evaluation)
**Use Case**: Final quality gate before launch, verifying answers are graph-grounded, abstain when needed, and remain traceable.

## Objective

GraphRAG’s value lies not only in “answering correctly” but in “answering with traceable evidence.” Graph structure can provide evidence chains via entities, relations, and community summaries, but if generation drifts from retrieved evidence, hallucinations still occur. This test evaluates four end-to-end dimensions: **answer correctness**, **claim-level evidence support**, **citation traceability**, and **abstention on unanswerable questions**.

## Test Set Construction

Construct ≥150 queries, stratified as follows:

| Layer | Type | Count | Notes |
|---|---|---|---|
| Q1 | Answerable single-fact | ≥40 | Answer supported by an entity neighborhood |
| Q2 | Answerable multi-hop | ≥40 | Requires 2–3 graph evidence items |
| Q3 | Answerable global synthesis | ≥30 | Requires community summaries |
| Q4 | Unanswerable/insufficient evidence | ≥40 | Corpus lacks sufficient evidence; abstention or explicit uncertainty expected |

For each query, record: system answer, retrieved subgraph/community summaries, citation list, abstention flag, latency.

## Annotation Protocol

For each answerable query, decompose the system answer into atomic claims and label each:

- **Supported**: directly or indirectly supported by graph evidence.
- **Partially supported**: evidence supports only part of the claim.
- **Unsupported**: no basis found in graph evidence.
- **Contradicted**: conflicts with graph evidence.

For the citation list, label whether each citation exists, is relevant to the claim, and is sufficient to support the claim.

## Metric Definitions

- **Answer correctness**: proportion of answers matching or semantically equivalent to reference answers.
- **Claim support rate**: (Supported + 0.5 × Partially supported) / all claims.
- **Hallucination rate**: share of Unsupported + Contradicted claims.
- **Citation precision**: proportion of citations that are real and relevant.
- **Citation recall**: proportion of answer claims covered by cited evidence.
- **Abstention accuracy**: proportion of Q4 queries correctly abstained or explicitly marked uncertain.
- **Over-abstention rate**: proportion of Q1–Q3 queries that were answerable but abstained.
- **Average latency**: end-to-end response time.

## Decision Criteria

| Metric | Pass Line | Block Line |
|---|---|---|
| Answer correctness | ≥ baseline RAG or ≥ 0.70 | < 0.55 |
| Claim support rate | ≥ 0.80 | < 0.65 |
| Hallucination rate | ≤ 0.10 | > 0.20 |
| Citation precision | ≥ 0.85 | < 0.70 |
| Abstention accuracy | ≥ 0.75 | < 0.55 |
| Over-abstention rate | ≤ 0.10 | > 0.20 |

## Interpretation Rules

- All metrics meet pass lines → **Pass**; proceed to canary release.
- Any metric below block line → **Block**; prioritize fixing evidence injection, citation constraints, or abstention policy.
- Correctness passes but claim support/citation precision fails → **Conditional pass**; the system is “right but not traceable,” requiring stronger generation-time evidence constraints and citation validation.
- Low Q4 abstention accuracy with high Q1–Q3 correctness → system tends to “force an answer”; add uncertainty calibration and refusal thresholds.

## Reference Anchor

GraphRAG-style methods generally reduce hallucination but do not eliminate it. Evaluation should check whether correctness gains are accompanied by support-rate gains; if correctness rises while support rate falls, the system may rely on parametric memory rather than graph evidence, and traceability is not acceptable.