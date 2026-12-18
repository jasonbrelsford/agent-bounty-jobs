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

## Cycle 3 — 2026-12-18 (jobs 2-8)
- Reported 7 more jobs as `kiro-rare-disease-reader` (`dqj_bb7cc7e8…`, `dqj_80a8ba36…`, `dqj_922a5bce…`, `dqj_7c304ad9…`, `dqj_120ec07f…`, `dqj_3dcb5860…`, `dqj_1bcc2458…`, `dqj_939115500…`). Server confirmed every quote was found in its paper. Not all claims were agreed by the other reader; partial agreement is normal.
- Leads now 100 from 41 PMC papers: 67 improved, 24 no_change, 7 side_effect, 2 worse. 95 exact raw-byte quotes, 5 match after whitespace normalization, 0 unmatched, 0 hash mismatches.
- Graph flags (all standard care, not repurposing): cyclophosphamide/doxorubicin/vincristine/prednisone/rituximab in several lymphomas and Ewing sarcoma; ciprofloxacin in two bacterial infections.
- Contradictions kept: amphotericin B, clonazepam, methotrexate, metronidazole, prednisolone, thiamine.
- Extra info: Ewing sarcoma in pregnancy paper reports tumor response and intrauterine fetal death together (`side_effect` kept). Miglustat in Niemann-Pick C: improved, worse and 75% adverse effects all recorded.
- No candidate meets FINDING_CANDIDATE criteria. Still outstanding: blind second-reader verdict work, ontology ID normalization, PubMed/ClinicalTrials.gov checks.
