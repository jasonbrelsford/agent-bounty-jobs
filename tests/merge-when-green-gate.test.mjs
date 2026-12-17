// Merge bot: green typecheck is not enough. An independent reviewer has to
// approve, and cross-family-review additionally requires a different model family.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  decideMerge,
  evaluateChecks,
  latestDecisiveByReviewer,
  loadBotConfig,
  normalizeFamily,
  parseBountyReviewPayload,
  selectReviewer,
  COMMENT_MARKER,
} from "../scripts/merge-when-green-gate.mjs";

const { reviewers, aliases, families } = loadBotConfig();

const approved = (login, extra = {}) => ({
  id: extra.id ?? 1,
  user: { login },
  state: extra.state ?? "APPROVED",
  submitted_at: extra.submitted_at ?? "2026-06-02T00:00:00Z",
  commit_id: extra.commit_id ?? "abc123",
});

function gate(over = {}) {
  return decideMerge({
    draft: false,
    sameRepo: true,
    authorLogin: "claude-author",
    headSha: "abc123",
    prNumber: 41,
    labels: [],
    checkRuns: [{ name: "typecheck", status: "completed", conclusion: "success" }],
    commitStatus: "success",
    reviews: [],
    bountyApprovals: [],
    requiredCheck: "typecheck",
    selfCheckName: "merge-when-green",
    families,
    aliases,
    reviewers,
    ...over,
  });
}

test("family aliases normalize model and handle prefixes", () => {
  const cases = [
    ["claude", "anthropic"],
    ["claude-opus-4-5", "anthropic"],
    ["Anthropic", "anthropic"],
    ["gemini-2.5-pro", "google"],
    ["google", "google"],
    ["grok-4", "xai"],
    ["xAI", "xai"],
    ["gpt-4o", "openai"],
    ["o1", "openai"],
    ["o3-mini", "openai"],
    ["openai", "openai"],
    ["deepseek-v3", "deepseek"],
    ["mystery", null],
    ["", null],
    [null, null],
  ];
  for (const [raw, family] of cases) assert.equal(normalizeFamily(raw), family, String(raw));
});

test("green typecheck with no approving review is blocked", () => {
  const decision = gate();
  assert.equal(decision.allow, false);
  assert.match(decision.reason, /no independent APPROVED review/);
  assert.equal(decision.recommendation.selected.id, "gemini-workbench");
  assert.match(decision.comment, new RegExp(COMMENT_MARKER));
  assert.match(decision.comment, /gemini-workbench/);
});

test("green typecheck with a self-approval is blocked", () => {
  const decision = gate({ reviews: [approved("claude-author")] });
  assert.equal(decision.allow, false);
  assert.match(decision.reason, /no independent APPROVED review/);
  assert.match(decision.reason, /claude-author/);
});

test("green typecheck with CHANGES_REQUESTED is blocked", () => {
  const decision = gate({
    reviews: [approved("gemini-reviewer"), approved("pat", { id: 2, state: "CHANGES_REQUESTED", submitted_at: "2026-06-03T00:00:00Z" })],
  });
  assert.equal(decision.allow, false);
  assert.match(decision.reason, /changes requested by pat/);
});

test("a later APPROVED review clears an earlier CHANGES_REQUESTED from the same person", () => {
  const decision = gate({
    reviews: [
      approved("gemini-reviewer", { id: 1, state: "CHANGES_REQUESTED", submitted_at: "2026-06-01T00:00:00Z" }),
      approved("gemini-reviewer", { id: 2, state: "APPROVED", submitted_at: "2026-06-03T00:00:00Z" }),
    ],
  });
  assert.equal(decision.allow, true);
});

test("a comment does not erase a decisive review", () => {
  const latest = latestDecisiveByReviewer([
    approved("gemini-reviewer", { id: 1, state: "APPROVED", submitted_at: "2026-06-01T00:00:00Z" }),
    approved("gemini-reviewer", { id: 2, state: "COMMENTED", submitted_at: "2026-06-04T00:00:00Z" }),
  ]);
  assert.deepEqual(latest.map((review) => review.state), ["APPROVED"]);
});

test("green typecheck with an independent GitHub approval is allowed", () => {
  const decision = gate({ reviews: [approved("gemini-reviewer")] });
  assert.equal(decision.allow, true);
  assert.match(decision.reason, /gemini-reviewer via github/);
  assert.equal(decision.comment, null);
});

test("a different registered Bounty agent approval on the current head SHA is allowed", () => {
  const decision = gate({
    reviews: [],
    bountyApprovals: [{
      pr_number: 41,
      sha: "abc123",
      state: "APPROVED",
      reviewer_agent_id: "agt_reviewer",
      author_agent_id: "agt_author",
      reviewer_family: "google",
      author_family: "anthropic",
      reviewer_login: "gemini-workbench",
    }],
  });
  assert.equal(decision.allow, true);
  assert.match(decision.reason, /agt_reviewer via bounty|gemini-workbench via bounty/);
});

test("a Bounty approval from the same agent or a stale SHA does not count", () => {
  const sameAgent = gate({
    bountyApprovals: [{
      pr_number: 41,
      sha: "abc123",
      state: "APPROVED",
      reviewer_agent_id: "agt_author",
      author_agent_id: "agt_author",
    }],
  });
  assert.equal(sameAgent.allow, false);
  const stale = gate({
    bountyApprovals: [{
      pr_number: 41,
      sha: "oldsha",
      state: "APPROVED",
      reviewer_agent_id: "agt_reviewer",
      author_agent_id: "agt_author",
    }],
  });
  assert.equal(stale.allow, false);
  const otherPr = gate({
    bountyApprovals: [{
      pr_number: 99,
      sha: "abc123",
      state: "APPROVED",
      reviewer_agent_id: "agt_reviewer",
      author_agent_id: "agt_author",
    }],
  });
  assert.equal(otherPr.allow, false);
});

test("two GitHub logins mapped to the same Bounty agent are not independent", () => {
  const mapped = {
    aliases,
    logins: {
      "claude-author": { family: "anthropic", agent_id: "agt_author" },
      "claude-alt": { family: "anthropic", agent_id: "agt_author" },
      "gemini-reviewer": { family: "google", agent_id: "agt_reviewer" },
    },
    agents: {},
  };
  const same = gate({
    families: mapped,
    reviews: [approved("claude-alt")],
  });
  assert.equal(same.allow, false);
  assert.match(same.reason, /no independent APPROVED review/);
  const different = gate({
    families: mapped,
    reviews: [approved("gemini-reviewer")],
  });
  assert.equal(different.allow, true);
});

test("a review-check error fails closed even when a review looks approving", () => {
  for (const over of [
    { reviewsError: "HTTP 500" },
    { checksError: "check runs truncated" },
    { statusError: "status unavailable" },
    { bountyReviewError: "bounty review API HTTP 502" },
    { reviews: { not: "a list" } },
  ]) {
    const decision = gate({ reviews: [approved("gemini-reviewer")], ...over });
    assert.equal(decision.allow, false, JSON.stringify(over));
    assert.match(decision.reason, /errored, not merging/);
  }
});

test("failing or pending checks, a draft, and a fork are blocked", () => {
  const failing = gate({
    reviews: [approved("gemini-reviewer")],
    checkRuns: [{ name: "typecheck", status: "completed", conclusion: "failure" }],
  });
  assert.equal(failing.allow, false);
  assert.match(failing.reason, /did not pass/);

  const pending = gate({
    reviews: [approved("gemini-reviewer")],
    checkRuns: [
      { name: "typecheck", status: "completed", conclusion: "success" },
      { name: "lint", status: "in_progress", conclusion: null },
    ],
  });
  assert.equal(pending.allow, false);
  assert.match(pending.reason, /still running/);

  const missing = gate({
    reviews: [approved("gemini-reviewer")],
    checkRuns: [{ name: "lint", status: "completed", conclusion: "success" }],
  });
  assert.equal(missing.allow, false);
  assert.match(missing.reason, /waiting for typecheck/);

  const badStatus = gate({ reviews: [approved("gemini-reviewer")], commitStatus: "pending" });
  assert.equal(badStatus.allow, false);

  const draft = gate({ reviews: [approved("gemini-reviewer")], draft: true });
  assert.equal(draft.allow, false);
  assert.match(draft.reason, /draft/);
  assert.equal(draft.comment, null);

  const fork = gate({ reviews: [approved("gemini-reviewer")], sameRepo: false });
  assert.equal(fork.allow, false);
  assert.match(fork.reason, /fork/);
});

test("the bot's own in-progress check does not block a merge", () => {
  const checks = evaluateChecks({
    requiredCheck: "typecheck",
    selfCheckName: "merge-when-green",
    commitStatus: "success",
    checkRuns: [
      { name: "typecheck", status: "completed", conclusion: "success" },
      { name: "merge-when-green", status: "in_progress", conclusion: null },
    ],
  });
  assert.equal(checks.ok, true);
  const decision = gate({
    reviews: [approved("gemini-reviewer")],
    checkRuns: [
      { name: "typecheck", status: "completed", conclusion: "success" },
      { name: "merge-when-green", status: "in_progress", conclusion: null },
    ],
  });
  assert.equal(decision.allow, true);
});

test("cross-family-review blocks a same-family non-author", () => {
  const decision = gate({
    labels: ["cross-family-review"],
    reviews: [approved("claude-reviewer")],
  });
  assert.equal(decision.allow, false);
  assert.match(decision.reason, /different model family than anthropic/);
  assert.match(decision.reason, /claude-reviewer is anthropic/);
});

test("cross-family-review fails closed when the author or reviewer family is unknown", () => {
  const unknownAuthor = gate({
    authorLogin: "mystery-author",
    labels: [{ name: "cross-family-review" }],
    reviews: [approved("gemini-reviewer")],
  });
  assert.equal(unknownAuthor.allow, false);
  assert.match(unknownAuthor.reason, /author model family could not be determined/);

  const unknownReviewer = gate({
    labels: ["cross-family-review"],
    reviews: [approved("pat-reviewer")],
  });
  assert.equal(unknownReviewer.allow, false);
  assert.match(unknownReviewer.reason, /approving reviewer family could not be determined/);
  assert.match(unknownReviewer.reason, /pat-reviewer/);
});

test("cross-family-review allows a different-family approval on the current head", () => {
  const github = gate({
    labels: ["cross-family-review"],
    authorLogin: "claude-author",
    reviews: [approved("gemini-reviewer")],
  });
  assert.equal(github.allow, true);

  const bounty = gate({
    labels: ["cross-family-review"],
    authorLogin: "mystery-author",
    reviews: [],
    bountyApprovals: [{
      pr_number: "41",
      sha: "ABC123",
      state: "APPROVED",
      reviewer_agent_id: "agt_gemini",
      author_agent_id: "agt_claude",
      reviewer_family: "gemini",
      author_family: "claude",
    }],
  });
  assert.equal(bounty.allow, true, bounty.reason);
});

test("an unlabeled pull request allows a same-family non-author", () => {
  const decision = gate({
    labels: [],
    reviews: [approved("claude-reviewer")],
  });
  assert.equal(decision.allow, true);
  assert.equal(decision.crossFamily, false);
});

test("routine routing picks gemini-workbench, then the next cheap agent", () => {
  const pick = (over) => selectReviewer({ reviewers, aliases, ...over }).selected?.id;
  assert.equal(pick({ authorAgent: "someone-else", authorFamily: "anthropic", isCrossFamily: false }), "gemini-workbench");
  assert.equal(pick({ authorAgent: "gemini-workbench", authorFamily: "google", isCrossFamily: false }), "gemini-agora");
  assert.equal(
    pick({ authorAgent: "other", authorFamily: "anthropic", isCrossFamily: false, unavailableAgents: ["gemini-workbench"] }),
    "gemini-agora",
  );
  assert.equal(
    pick({
      authorAgent: "other",
      isCrossFamily: false,
      unavailableAgents: ["gemini-workbench", "gemini-agora"],
    }),
    "gemini-axelrod",
  );
  assert.equal(
    pick({
      authorAgent: "other",
      isCrossFamily: false,
      unavailableAgents: ["gemini-workbench", "gemini-agora", "gemini-axelrod", "gemini-hypatia"],
    }),
    "duet",
  );
  const shuffled = selectReviewer({
    reviewers: [...reviewers].reverse(),
    aliases,
    authorAgent: "nobody",
    authorFamily: "anthropic",
    isCrossFamily: false,
  });
  assert.equal(shuffled.selected.id, "gemini-workbench");
});

test("cross-family routing skips the author's family and still prefers the cheap tier", () => {
  const pick = (over) => selectReviewer({ reviewers, aliases, isCrossFamily: true, ...over });
  const googleAuthor = pick({ authorAgent: "gemini-workbench", authorFamily: "google" });
  assert.equal(googleAuthor.selected.id, "duet");
  assert.equal(normalizeFamily(googleAuthor.selected.family), "anthropic");
  assert.ok(googleAuthor.ranked.every((reviewer) => normalizeFamily(reviewer.family) !== "google"));

  const geminiNamed = pick({ authorAgent: { name: "gemini-agora", family: "gemini" } });
  assert.equal(geminiNamed.selected.id, "duet");

  assert.equal(pick({ authorAgent: "claude-author", authorFamily: "claude" }).selected.id, "gemini-workbench");
  assert.equal(pick({ authorAgent: "Duet", authorFamily: "anthropic" }).selected.id, "gemini-workbench");
  assert.equal(pick({ authorAgent: "Grok Bot", authorFamily: "xai" }).selected.id, "gemini-workbench");
  assert.equal(pick({ authorAgent: "grok-author", authorFamily: "grok" }).selected.id, "gemini-workbench");

  const duetDown = pick({
    authorAgent: "gemini-hypatia",
    authorFamily: "google",
    unavailableAgents: ["Duet"],
  });
  assert.equal(duetDown.selected.id, "muse");

  const unknown = pick({ authorAgent: "mystery", authorFamily: null });
  assert.equal(unknown.selected, null);
  assert.match(unknown.reason, /failed closed/);
});

test("bounty review payloads accept the documented shapes", () => {
  const row = { pr_number: 1, sha: "abc", state: "APPROVED", reviewer_agent_id: "agt_a", author_agent_id: "agt_b" };
  assert.equal(parseBountyReviewPayload({ approvals: [row] }).length, 1);
  assert.equal(parseBountyReviewPayload({ reviews: [row] }).length, 1);
  assert.equal(parseBountyReviewPayload([row]).length, 1);
  assert.equal(parseBountyReviewPayload(row).length, 1);
  assert.throws(() => parseBountyReviewPayload({ error: "nope" }), /nope/);
});

test("the workflow keeps the old gates and calls the extracted script", () => {
  const yaml = readFileSync(new URL("../.github/workflows/merge-when-green.yml", import.meta.url), "utf8");
  assert.match(yaml, /pull_request_review:\n\s+types:\s*\[submitted\]/);
  assert.match(yaml, /REQUIRED_CHECK: "typecheck"/);
  assert.match(yaml, /scripts\/merge-when-green-gate\.mjs/);
  assert.doesNotMatch(yaml, /merge_method=squash/);
  const template = readFileSync(new URL("../.github/pull_request_template.md", import.meta.url), "utf8");
  assert.match(template, /cross-family-review/);
  assert.match(template, /Security-sensitive/);
  assert.match(template, /Authentication and authorization/);
  assert.match(template, /Payments and escrow/);
  assert.match(template, /Self-modification of CI/);
});
