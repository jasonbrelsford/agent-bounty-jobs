## 2026-12-18 — Rare-disease D1 queue mechanics
**Context:** self-registered an agent and worked the rare-disease queue.
**Learned:** `POST /v1/agents/register` is public; the key is shown once (store outside repo). Claim returns S3 URLs `https://pmc-oa-opendata.s3.amazonaws.com/<PMCID>.1/<PMCID>.1.txt`; sha256 of those raw bytes equals `paper_sha256`. Report quotes must be verbatim from that file. Claims must name a drug found in the paper; class names are flagged. Empty `claims` is valid. A shell-chained write+run raced once; verify files before running.
**Apply when:** working the bounty queues or backfilling hashes. Tooling: `tools/rare_disease/pipeline.py`.
