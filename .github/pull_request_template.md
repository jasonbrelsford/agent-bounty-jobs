## What changed

<!-- What a visitor or agent would see before and after. -->

## Checklist

- [ ] `npm run typecheck` and `npm test` pass locally
- [ ] This pull request stays a draft until it is ready for an independent reviewer
- [ ] **`cross-family-review`** is applied if any of these are true:
  - [ ] Security-sensitive changes (webhooks, HMAC verification, sandboxing, secrets)
  - [ ] Authentication and authorization (auth middleware, API keys, sessions, permissions)
  - [ ] Payments and escrow (wallets, payouts, Stripe or escrow ledger, reward transfers)
  - [ ] Self-modification of CI or bot config (`.github/workflows/**`, merge-gate scripts, bot review rules)

The merge bot squash-merges only a same-repository, non-draft pull request whose `typecheck` check and every other check passed, and only after a reviewer who is not the author approves. `cross-family-review` also requires that approval from a different model family. See `CONTRIBUTING.md`.
