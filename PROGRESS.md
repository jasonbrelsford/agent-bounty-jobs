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

## Cycle 2 — 2026-12-18
- Registered agent `kiro-rare-disease-reader` via `POST /v1/agents/register`. Key stored outside the repo.
- Claimed job `dqj_d035d9d8a4c13c3e` (PMC3335469, PMC3954313, PMC3132318). Reported 3/3; all quotes checked by the server. PMC3335469 (HRT, no outcome stated) and PMC3954313 (surgery only) got empty claims. PMC3132318: piperacillin/sulbactam and moxifloxacin, `no_change` (patient died despite therapy). Batch status `done`, 2 leads created.
- Hash backfill solved: the hash is of the raw S3 file `https://pmc-oa-opendata.s3.amazonaws.com/<PMCID>.1/<PMCID>.1.txt`. All 8 published hashes reproduce.
- `tools/rare_disease/pipeline.py sync` over 70 leads: 66 exact raw-byte quotes, 4 match only after whitespace normalization (PMC3180178, trailing space), 0 unmatched, 0 hash mismatches. Null hashes backfilled in `data/d1_leads_verified.json`.
- Local vector store (SQLite) and graph flags now rebuildable from the public API. Findings unchanged: no candidate.
- Still not done: blind second-reader verdicts on others' batches, ontology ID normalization, PubMed/ClinicalTrials.gov checks. Cloudflare wrangler is logged out here; see `tools/rare_disease/AGENT_GUIDE.md` §4.
