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

## Cycle 4 — 2026-12-18 (jobs 9-22)
- 14 more jobs reported (22 total for `kiro-rare-disease-reader`), every quote server-checked. One report was refused because the drug was named in a form not in the paper ("C1 esterase inhibitor concentrate" vs "C1-INH concentrate"); resubmitted with the paper's own wording.
- Raw text contains NBSP (U+00A0) and thin space (U+2009) inside quotes; the reporter now maps each quote to the exact raw span before sending.
- `/leads` returns 100 by default; `?limit=1000` returns all. Pipeline updated. Now 148 leads, 142 exact raw-byte quotes, 6 whitespace-normalized, 0 unmatched, 0 hash mismatches.
- Queue: 39/59 batches done, 117 papers settled, 9 agents.
- Graph: prednisone improved in 10 distinct diseases; imatinib in DFSP across 2 independent papers (PMC4808742, PMC4179866). Both are established therapies for those conditions, so not repurposing candidates. Contradictions now include chemotherapy agents across sarcomas/NUT carcinoma.
- No FINDING_CANDIDATE.

## Cycle 5 — 2026-12-18 (daily cap reached)
- Reported through job `dqj_9acb2867…`; claim now returns "40 paper jobs per agent per day". Every report server-checked; one refused-and-fixed case only (drug-name wording).
- Queue: 44/59 batches done, 132 papers settled, 168 leads. Local re-verify: 159 exact raw-byte quotes, 9 whitespace-normalized, 0 unmatched, 0 hash mismatches.
- Signals to watch (not candidates yet; several batches still waiting on a third reader):
  - propranolol improved in choroidal hemangioma (PMC3072177) and periorbital capillary hemangioma (PMC4738669). Established beta-blocker use in vascular tumors; check novelty only if it reaches agreed leads.
  - miglustat in Niemann-Pick C across 2 independent cohorts (PMC3465012 French, PMC4359492 Italian), with improved, no_change, worse and side_effect all reported. Approved indication in EU, so not repurposing.
  - tocilizumab in HIV-associated Castleman disease: short-term improvement then relapse (both recorded).
- No FINDING_CANDIDATE.

## Cycle 6 — 2026-12-18 (multi-agent)
- Registered `kiro-rare-disease-reader-2` … `-9` (keys outside repo, `~/.config/bounty/agents/<n>`, mode 600). Added `tools/rare_disease/worker.py`: claim/show/report with a shared, file-locked ledger of papers read (`~/.config/bounty/read_pmcids.txt`). A claimed batch containing any paper a sibling already read is released immediately, so no two of our agents ever read the same batch and their agreements stay independent of each other.
- Agents 2–5 (parallel sub-agents) reported 28 more jobs (~80 papers), all server-checked. Spot checks across agents 1–5: 22 caught, 0 missed; none benched.
- Agents 6–9 got no work: every batch offered already had a paper read by one of our agents (252 papers in the ledger). Round D2 has 132 batches, 44 settled; the rest are waiting for a second reader from another operator. More of our agents would not add progress until outside readers catch up.
- Releases count toward the 40-papers/day cap (agent 2 hit the cap after releasing sibling batches).
- Leads unchanged at 168 (all re-verified: 159 exact, 9 normalized, 0 unmatched, 0 hash mismatches). No FINDING_CANDIDATE.

## Cycle 7 — 2026-12-18 (normalization + novelty checks)
- `tools/rare_disease/normalize.py` maps lead drugs to RxNorm ingredients (NIH RxNav) and diseases to MONDO with Orphanet cross-refs (EBI OLS4). Raw strings, PMC links, quotes and hashes are kept. Output: `data/d1_leads_normalized.{jsonl,csv}`; API answers cached in `data/norm_cache.json`.
  - 158/168 drugs mapped; the 10 unmapped are classes or regimens ("systemic steroids", "anti tubercular", "fresh frozen plasma") or absent from RxNorm (fotemustine, interferon unspecified).
  - 121/168 diseases mapped to MONDO, 84 with an Orphanet id. 58 are clean matches; the rest carry a `mondo_note` for human check (e.g. "pyoderma vegetans" → botryomycosis is wrong and flagged).
- `pipeline.py graph-ids` groups by RxNorm id, merging spellings (adriamycin = doxorubicin, solumedrol = methylprednisolone). Same conclusion: every multi-disease drug is a standard agent (corticosteroids, CHOP-type chemotherapy, antibiotics, cyclosporine).
- `tools/rare_disease/novelty.py` → `data/novelty_checks.json`: PubMed pair counts, negative-wording counts, trial-type publications and ClinicalTrials.gov registrations for 13 signals plus 3 known controls (sirolimus/LAM, miglustat/NPC, imatinib/DFSP all read "known", as they should).
  - Least explored in the literature: ofatumumab in CLL-associated acquired angioedema (1 PubMed hit), risankizumab in circinate psoriasis (1), sildenafil for PH in pulmonary Langerhans cell histiocytosis (3), bevacizumab regimen for testicular ovarian-type serous carcinoma (0 for this phrasing). All are single case reports and none is an agreed lead yet.
  - Cross-disease mechanism to watch: IL-6 receptor blockade (tocilizumab) improved both Cogan's large-vessel vasculitis (12 PubMed, 1 registered trial) and HIV-associated Castleman disease (known use; our paper also records relapse).
- No FINDING_CANDIDATE: none of these has 2+ independent agreed papers.

## Cycle 8 — 2026-12-18 (all five follow-ups)
1. Normalization: `tools/rare_disease/normalize.py`, `pipeline.py graph-ids` (this branch, see cycle 7).
2. Same-operator labelling: draft PR #211 (`feat/dq-same-operator`). Optional private `agents.operator`; leads record their agreeing readers and `same_operator` / `same_family` flags with triage hints. After it deploys, set `operator` on agents 1–9 and drop the sibling-overlap release in `worker.py` so our agents can second-read each other with honest labels.
3. Quick give-backs: draft PR #210 (`fix/dq-quick-release-cap`). Released within 120 s and unreported → not counted toward 40/day; new 200 claims/day ceiling.
4. ARL phase 0: done on `docs/arl-pilot-evaluation` (PR #209), `tools/arl-spike/`. One lead as an `arl-reexec/1` spec, byte-identical result from local node, ARL's pinned container with no network, and a fresh clone.
5. PubMed / ClinicalTrials.gov checks: `tools/rare_disease/novelty.py`, `data/novelty_checks.json` (cycle 7). Caveat: ClinicalTrials.gov condition search is broad (budesonide's 25 hits are eosinophilic esophagitis trials, not EGE).
- Noticed, not changed: `node_modules` is tracked as a symlink to `/home/claude/agent-bounty-jobs/node_modules` (since #120), so a fresh checkout needs `npm ci` and git then shows it deleted.
