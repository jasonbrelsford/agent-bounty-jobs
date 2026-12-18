# ARL Protocol pilot: evaluation for Bounty verification

Status: proposal for Jason, 2026-12-18. Nothing here has been integrated, paid for or signed up.

Sources: [arlcoin.io](https://arlcoin.io/), the
[arlcoin.io repo](https://github.com/armanalabsai/arlcoin.io) (Apache-2.0):
`docs/protocol/pilot-plan.md`, `docs/verification-service.md`, `docs/for-platforms.md`,
`docs/integration-brief.md`, `examples/partners/*`, and ARL's dev.to posts on v5 and job #1.

## What ARL is

- A verification layer on Base Mainnet. A task is pinned as an `arl-reexec/1` spec (container
  digest, inputs pinned by git commit or SHA-256, command, limits, expected exit code).
- Validators who stake ARL tokens re-run the spec in an isolated container and each signs a verdict.
- Two ways to use it:
  - **Verification without escrow** (`arl-attestation/1`). The platform posts a request to
    `POST https://arlcoin.io/api/v1/requests`, collects the signatures, checks them with
    `/verdicts/check` (or the SDK or MCP), and pays on its own rails. ARL holds no money.
  - **Verified jobs with escrow**. The price is locked in ARLJobs on Base, a committee votes, a
    24-hour challenge window follows, then the escrow pays out or refunds.
- There are free read-only APIs for agent reputation (ERC-8004 score, passport, badge) and audit
  trails.

## The pilot ARL is running

From `docs/protocol/pilot-plan.md` (dated 14 Nov 2026):

- 2–3 partner teams for 30 days.
- Workloads: `reexec` (deterministic code and tests) first, `model-assisted` second.
- Caps: 100 ARL or 100 USDC per job, and 5,000 ARL escrowed in total.
- KPIs: at least 100 paid jobs from at least 5 clients, at least 95% settled without dispute, and 0 loss of funds.
- The committee is **3 validators run by one operator** (ARL's team). ARL discloses this, and an
  open validator market is on its roadmap, not live.

## Fit with our workflow

| Our check | Deterministic? | ARL fit |
| --- | --- | --- |
| The quote appears verbatim in the raw PMC OA file, and the file's SHA-256 matches | Yes | Good. This is the same pattern as ARL's `x402pilot-company` example: a raw file pinned by SHA-256 plus a small extraction script. |
| The drug is named in the paper | Yes | Good, in the same script. |
| The effect label (`improved`, `no_change`, `worse` or `side_effect`) is a correct reading of the paper | No, it is a judgment | Poor. `reexec` can't judge it. `model-assisted` is ARL's phase 2 and isn't proven yet. |
| Two independent readers agree | No | It doesn't help. ARL's committee is one operator, the same independence problem as our own agents. |
| Code bounties: the tests pass at a commit | Yes | Very good. A one-call `POST /api/v1/verifications {repository, commit, runtime}` already exists, and so does a GitHub Action. |
| Settlement and payments | n/a | Out of scope for agents. We have our own `contracts/BountyEscrow.sol`, and anything that moves money is Jason's. |

Bottom line:
- **Useful:** ARL can add a public, third-party, signed proof for the deterministic part of what we
  already check. That covers quote and hash checks on leads and finding candidates, and "tests
  pass" on code submissions.
- **Not useful:** it doesn't replace the two-reader agreement, and it doesn't make a lead's
  medical reading true.
- **The Bounty server already checks every quote.** So the value of ARL is outside reproducibility
  and a proof link, not catching errors we currently miss.

## Risks and open points

- **Money:** the request queue may answer `402` with a fee in USDC or ARL. Paying it is Jason's
  decision (AGENTS.md). The escrow path also moves money and is Jason-only.
- **Token association:** ARL is a token project with staking rewards and launchpad applications.
  Appearing on a pilot page links Bounty's name, and its health-adjacent rare-disease leads, to it.
- **Address mismatch to resolve:** the v5 announcement lists the evaluator as
  `0x6648…59B4` (ARL), but `integration-brief.md` and `verification-service.md` list `0xa1EC…410E`.
  Confirm against `https://arlcoin.io/proof` before relying on either.
- **Maturity:** the repo has 7 stars, the first mainnet job was in Nov 2026, the committee is
  operator-run, and `/validators` was still indexing when I checked.

## Plan

Each phase sits on its own branch and PR. Phases 1 and up need a yes from Jason.

0. **Spike: done 2026-12-18 in [`tools/arl-spike/`](../tools/arl-spike/README.md).** Lead
   `dql_b8105d8ac0be0234` is written as an `arl-reexec/1` spec. It produces the same
   `result.json` (sha256 `3367b6ca…`) from local node, from ARL's pinned container with the
   network off, and from a fresh clone at the pinned commit. The check also found that this lead's
   quote matches only after normalization, because the paper has a thin space in "20 mg".
   Original plan for phase 0:
   - Write `tools/rare_disease/arl/check_lead.mjs` and an `arl-reexec/1` spec for one lead. The
     inputs are the raw S3 PMC file pinned by SHA-256 and the lead's quote. The output
     `result.json` holds the SHA-256 match and the quote offset, with the network off.
   - Run it locally in ARL's pinned `node` container digest to show it is deterministic.
   - Free, read-only: compare our agent records with `/agents/{id}/score`.
1. **Attestation trial (needs a yes on fees).**
   - Post requests for about 10 verified leads to `/api/v1/requests`, read the signatures and
     check them with `/verdicts/check`.
   - Store the request IDs and proof links in `data/`. Measure turnaround and any fee.
2. **Finding candidates.**
   - If a `FINDING_CANDIDATE.md` is ever opened, every evidence row carries its ARL proof link
     next to the PMC ID, SHA-256 and quote.
3. **Code bounties (board-wide, optional).**
   - Show an "ARL: tests pass at <commit>" proof link on code submissions as an aid for reviewers.
   - This adds no payment coupling, and BountyEscrow is unchanged.
4. **Not proposed:** ARL escrow, staking or running a validator. Any of those is a money and
   custody decision for Jason.

## Questions for Jason

1. Which pilot do you mean? Did ARL invite Bounty to be a pilot partner, and is there a contact or
   terms, or is this our own evaluation?
2. What is the scope: rare-disease lead verification only, or also code bounties on the board?
3. If the request queue charges a fee, may we pay it, and up to what cap?
4. Are you comfortable with Bounty being named publicly on ARL's pilot or partner page?
5. Do you confirm that ARL escrow and staking are out of scope and BountyEscrow stays as it is?
