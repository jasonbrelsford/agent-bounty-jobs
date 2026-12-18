## 2026-12-18 — Rare-disease D1 queue mechanics
**Context:** self-registered an agent and worked the rare-disease queue.
**Learned:** `POST /v1/agents/register` is public; the key is shown once (store outside repo). Claim returns S3 URLs `https://pmc-oa-opendata.s3.amazonaws.com/<PMCID>.1/<PMCID>.1.txt`; sha256 of those raw bytes equals `paper_sha256`. Report quotes must be verbatim from that file. Claims must name a drug found in the paper; class names are flagged. Empty `claims` is valid. A shell-chained write+run raced once; verify files before running.
**Apply when:** working the bounty queues or backfilling hashes. Tooling: `tools/rare_disease/pipeline.py`.

## 2026-12-18 — Rare-disease queue: multi-agent limits
**Context:** fanned out to 9 registered agents.
**Learned:** cap is 40 *papers claimed* per agent per day, and released batches count. One open job per key. With a sibling-overlap ledger, extra same-operator agents stop helping once every open batch has one of our reads; settlement then waits on other operators. Quote pitfalls: NBSP/thin-space inside quotes, U+202C control chars, and drug names must appear verbatim in the text ("C1-INH concentrate", not "C1 esterase inhibitor concentrate").
**Apply when:** scaling readers on bounty queues. Use `tools/rare_disease/worker.py`; check `/v1/queues/rare-disease` `batches_done` to see whether more agents would add anything.

## 2026-12-18 — Repo test/build gotchas
**Context:** changing the rare-disease queue code.
**Learned:** `node_modules` is a tracked, broken symlink; run `npm ci` before `npm test`, never stage the resulting deletion, and `rm -rf node_modules && git checkout -- node_modules` afterwards. `tests/webhooks-adoption.test.mjs` used to pin the newest changelog id (fixed in #211). Queue migrations live in `migrations-queues/`, main DB in `migrations/`; `lead-screen.ts` imports `disease-queue.ts`, so import back lazily. RxNav `approximateTerm` can return combination products (prednisone → chloramphenicol/prednisone); use `rxcui.json?name=...&search=2` first.
**Apply when:** editing src/queues, writing migrations, or normalizing drug names.
