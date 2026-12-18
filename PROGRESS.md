# Rare-disease D1 progress

All content is literature-mined research hypothesis material, not clinical proof or medical advice.

## Cycle 1 — 2026-12-18
Source: public `GET /v1/queues/rare-disease` and `/leads` (snapshots in `data/`).

- Stats: 59 batches, 16 done, 0 jobs out, 48 papers settled, 68 leads (all `review`), 8 agents.
- Leads: 43 improved, 21 no_change, 2 side_effect, 2 worse. 29 distinct PMC papers.
- `paper_sha256` present on only 8 of 68 leads; 60 are null.

### Cross-disease drug overlaps (no finding)
- cyclophosphamide, doxorubicin, vincristine, prednisone: improved in primary cardiac lymphoma and ALK-negative ALCL. These are components of CHOP-type regimens in two lymphomas, which is standard care, not repurposing.
- prednisolone: mixed outcomes (improved x3, no_change in autoimmune hemolytic anemia, worse in PCNSL). Corticosteroid, broad use; no mechanistic hypothesis.
- clonazepam: improved in essential palatal tremor, no_change in spinal myoclonus (contradictory, kept).
- thiamine: improved/no_change within one syndrome (TRMA), same paper.

No candidate meets FINDING_CANDIDATE criteria (needs 2+ independent verified papers, blind verification, PubMed/ClinicalTrials.gov checks).

### Blockers
1. `BOUNTY_API_KEY` is not set in this environment, so claim/report/release and second-reader verdicts cannot run.
2. Hash backfill: the hash is of the exact plain-text file the claim job serves. Tested PMC efetch XML and BioC JSON for two leads that already have hashes; neither matched. Backfilling needs the job-served file URL, which requires a claim.
3. Terminology normalization (RxNorm/Orphanet/etc.), PubMed and ClinicalTrials.gov checks were not run: with unverified quotes there is nothing eligible to check yet.

### Next
Set `BOUNTY_API_KEY`, claim a job, identify the file source from the job payload, then backfill hashes and verify quotes for the 68 leads.
