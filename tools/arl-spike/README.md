# ARL phase-0 spike: one rare-disease lead as an `arl-reexec/1` spec

Phase 0 of [docs/arl-pilot-evaluation.md](../../docs/arl-pilot-evaluation.md). Local only: no ARL account, no request
posted, no money. Research leads for human review, never treatment advice.

| File | What it is |
| --- | --- |
| `lead.json` | Agreed lead `dql_b8105d8ac0be0234` (sildenafil, PMC3312260) as served by `GET /v1/queues/rare-disease/leads` |
| `check_lead.mjs` | No-dependency check: raw-byte SHA-256 of the paper equals `paper_sha256`, the quote is in the paper (exact or after Bounty's `normText`), the drug is named |
| `spec.json` | The same check as an ARL `arl-reexec/1` spec: this repo pinned at commit `322238cd…`, the PMC OA file pinned by SHA-256, ARL's own pinned `node` image, network off |

## Result

`result.json` (sha256 `3367b6ca06b620fffb85b8c474b2cb3a8e5dbec5aa6eadc9a99b65c2a16e5d7e`):
`hash_matches: true`, `quote_exact: false`, `quote_normalized: true`, `drug_named: true`, `pass: true`.

- **Same output on every run.** Local node and two container runs with `--network none` produced
  byte-identical output. A fresh clone at the pinned commit, with the paper fetched from S3, did too.
- **`quote_exact` is false** because the paper writes "20\u2009mg" with a thin space. The lead's
  quote has an ordinary space, and Bounty's normalized matching accepts it. A reviewer needs this
  distinction, so the check reports both.

Reproduce:

```sh
curl -so /tmp/paper.txt https://pmc-oa-opendata.s3.amazonaws.com/PMC3312260.1/PMC3312260.1.txt
docker run --rm --network none -v "$PWD":/w:ro -v /tmp/paper.txt:/p.txt:ro -v /tmp/out:/out -w /w \
  docker.io/library/node@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a \
  node check_lead.mjs lead.json /p.txt /out/result.json && shasum -a 256 /tmp/out/result.json
```

## What phase 1 would do (needs Jason's yes)

- Post `spec.json` with deliverable `0x3367b6ca…` to `POST https://arlcoin.io/api/v1/requests`, and
  check what fee, if any, the `402` answer names.
- Read the validators' signatures back and decide with `POST /api/v1/verdicts/check`.
- `verifier_digest` is left out of `spec.json`. ARL's examples include it, so phase 1 has to
  confirm whether it is required.
