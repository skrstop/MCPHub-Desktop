# Document 3 (Long): Entity & Relation Extraction Fidelity (English)

**Test Dimension**: Entity & Relation Extraction Fidelity
**Document Length**: Long (includes disambiguation and graph completeness)
**Use Case**: First-round quality audit after graph construction.

## Objective

Entity and relation extraction is the upstream stage of GraphRAG, and its errors amplify along the pipeline: inaccurate or incorrectly merged entities “poison” every downstream answer, and entity-resolution accuracy decays exponentially with hop count. This test audits three layers: **extraction precision/recall**, **over-merging/under-merging in entity disambiguation**, and **graph completeness**.

## Layer 1: Entity and Relation Extraction

Randomly sample ≥200 text units from the corpus and manually annotate entity and relation triples as gold labels. Run system extraction and compute:

- **Entity precision/recall/F1**
- **Relation precision/recall/F1** (stricter: both entity and relation type must match)

Reference scale: on business-registry corpora, entity-role relation extraction reaches precision 0.701, recall 0.482, F1 0.571; entity extraction F1 can reach 0.767–0.88 depending on domain structure and extraction strategy. Relation F1 being significantly lower than entity F1 is common and should not alone be treated as a veto signal.

## Layer 2: Entity Disambiguation

Construct annotated pairs: sample two sets of entity pairs from extraction results — **high-similarity merged pairs** and **high-similarity unmerged pairs**, ≥100 pairs each. Manually judge whether each pair refers to the same entity; compute pairwise precision/recall/F1.

Interpretation:

- Low precision on merged pairs → **over-merging**; downstream “wrong-entity” errors are more harmful than under-merging.
- Low recall on unmerged pairs → **under-merging**; graph fragmentation truncates multi-hop paths.
- Both moderate → tune disambiguation strategy; do not treat as a blocking issue yet.

## Layer 3: Graph Completeness

- **Entity coverage**: proportion of gold entities present in the graph.
- **Relation coverage**: proportion of gold relations present in the graph.
- **Community structure sanity**: check for many isolated nodes or singleton communities; if isolated-node share > 15%, extraction or clustering has systematic gaps.

## Overall Decision

| Condition | Decision |
|---|---|
| Relation F1 ≥ 0.55 and over-merge rate (1 − merged-pair precision) ≤ 0.25 | **Pass**; proceed to retrieval evaluation |
| Relation F1 < 0.40 or over-merge rate > 0.40 | **Block**; fix extraction/disambiguation first |
| Otherwise | **Conditional pass**; record weak relation types and monitor in retrieval evaluation |