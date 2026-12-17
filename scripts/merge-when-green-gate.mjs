#!/usr/bin/env node
/**
 * Decision logic for .github/workflows/merge-when-green.yml.
 *
 * Independent-reviewer rule
 * -------------------------
 * A green `typecheck` is not enough to squash-merge. Someone other than the
 * pull request author has to approve, and no reviewer's latest decisive
 * review (APPROVED or CHANGES_REQUESTED) may still be CHANGES_REQUESTED.
 *
 * GitHub: logins are compared case-insensitively, because GitHub treats them
 * as one account. An APPROVED review from the author does not count.
 *
 * Registered Bounty agents: this repository does not expose a public
 * pull-request approval API. GET /v1/agents is an opt-in directory (no GitHub
 * login, no review record) and there is no GET /v1/reviews. When a review
 * payload is supplied anyway — a unit test, or BOUNTY_REVIEW_URL if a real
 * endpoint is configured later — it counts only for this exact pull request
 * number and head SHA, and only when reviewer_agent_id !== author_agent_id.
 * If .github/agent-families.json maps both GitHub logins to agent ids, those
 * ids must differ too. The merge is allowed only when the GitHub check or the
 * Bounty check verifies that independent approval. If neither does, or any
 * GitHub or review call errors, the bot does not merge.
 *
 * cross-family-review
 * -------------------
 * Unlabeled pull requests only need the rule above, so two agents of the same
 * model family may approve each other. A pull request with the
 * cross-family-review label needs at least one of those independent approvals
 * to come from a different model family. If the author's family or that
 * reviewer's family cannot be resolved, the bot does not merge.
 *
 * Families normalize as claude / anthropic -> anthropic, gemini / google ->
 * google, grok / xai -> xai, gpt / o1 / o3 / openai -> openai, and
 * deepseek -> deepseek. Resolution order is: an explicit family, then
 * .github/agent-families.json, then .github/reviewer-routing.json, then
 * handle or model prefixes.
 *
 * Reviewer priority
 * -----------------
 * .github/reviewer-routing.json lists registered reviewers cheapest first
 * (Cloudflare-hosted Gemini agents, then fallbacks). Routine pull requests
 * ask the cheapest agent who is not the author. cross-family-review skips
 * the author's family first, then asks the cheapest agent who remains.
 * The workflow logs that recommendation and, when checks are already green
 * but a qualifying approval is missing, updates one comment on the pull request.
 */

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const CROSS_FAMILY_LABEL = "cross-family-review";
export const COMMENT_MARKER = "<!-- merge-when-green:review-routing -->";

export const DEFAULT_FAMILY_ALIASES = {
  anthropic: ["claude", "anthropic"],
  google: ["gemini", "google"],
  xai: ["grok", "xai"],
  openai: ["gpt", "o1", "o3", "openai"],
  deepseek: ["deepseek"],
};

const SUCCESSFUL = new Set(["success", "neutral", "skipped"]);
const DECISIVE = new Set(["APPROVED", "CHANGES_REQUESTED"]);

export function repoRoot() {
  return join(dirname(fileURLToPath(import.meta.url)), "..");
}

/** Map a handle, model name, or alias to a canonical family, or null. */
export function normalizeFamily(raw, aliases = DEFAULT_FAMILY_ALIASES) {
  if (raw == null) return null;
  const text = String(raw).trim().toLowerCase();
  if (!text) return null;
  const tokens = text.split(/[^a-z0-9]+/).filter(Boolean);
  if (!tokens.length) return null;
  const table = [];
  for (const [family, names] of Object.entries(aliases || {})) {
    const canon = String(family).trim().toLowerCase();
    if (!canon) continue;
    table.push([canon, canon]);
    for (const name of names || []) {
      const alias = String(name).trim().toLowerCase();
      if (alias) table.push([alias, canon]);
    }
  }
  for (const token of tokens) {
    const hit = table.find(([alias]) => alias === token);
    if (hit) return hit[1];
  }
  return null;
}

export function loadBotConfig(root = repoRoot()) {
  const families = JSON.parse(readFileSync(join(root, ".github/agent-families.json"), "utf8"));
  const routing = JSON.parse(readFileSync(join(root, ".github/reviewer-routing.json"), "utf8"));
  if (!Array.isArray(routing.reviewers) || routing.reviewers.length === 0) {
    throw new Error("reviewer-routing.json has no reviewers");
  }
  return {
    families,
    aliases: families.aliases || DEFAULT_FAMILY_ALIASES,
    reviewers: routing.reviewers,
  };
}

function lookupCaseInsensitive(obj, key) {
  if (!obj || key == null) return undefined;
  if (Object.prototype.hasOwnProperty.call(obj, key)) return obj[key];
  const want = String(key).toLowerCase();
  for (const [k, v] of Object.entries(obj)) {
    if (k.toLowerCase() === want) return v;
  }
  return undefined;
}

function identityKeys(value) {
  if (value == null) return [];
  const parts = [];
  if (typeof value === "string" || typeof value === "number") parts.push(String(value));
  else if (typeof value === "object") {
    for (const key of ["id", "login", "name", "handle", "agent_id", "agentId"]) {
      if (value[key]) parts.push(String(value[key]));
    }
  }
  const out = new Set();
  for (const part of parts) {
    const raw = part.trim().toLowerCase();
    if (!raw) continue;
    out.add(raw);
    const slug = raw.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
    if (slug) out.add(slug);
  }
  return [...out];
}

function matchesIdentity(reviewer, keys) {
  if (!keys.length) return false;
  const theirs = new Set(identityKeys(reviewer));
  return keys.some((key) => theirs.has(key));
}

function costRank(tier) {
  if (typeof tier === "number" && Number.isFinite(tier)) return tier;
  const text = String(tier ?? "").trim().toLowerCase();
  if (!text) return 50;
  if (text === "low" || text === "cheap" || text === "cloudflare") return 0;
  if (text === "standard" || text === "fallback" || text === "high") return 10;
  const numeric = Number(text);
  return Number.isFinite(numeric) ? numeric : 50;
}

/**
 * Pick who should review next.
 * Routine pull requests get the cheapest available agent who is not the author.
 * cross-family-review keeps only a different model family, then the cheapest
 * of those. An unknown author family fails closed (no recommendation).
 */
export function selectReviewer({
  authorAgent,
  authorFamily,
  isCrossFamily = false,
  unavailableAgents = [],
  reviewers = [],
  aliases = DEFAULT_FAMILY_ALIASES,
} = {}) {
  if (!Array.isArray(reviewers) || reviewers.length === 0) {
    return { selected: null, ranked: [], reason: "no reviewers configured" };
  }
  const authorKeys = identityKeys(authorAgent);
  const unavailableKeys = (unavailableAgents || []).flatMap((agent) => identityKeys(agent));
  let pool = reviewers.filter(
    (reviewer) => !matchesIdentity(reviewer, authorKeys) && !matchesIdentity(reviewer, unavailableKeys),
  );
  if (isCrossFamily) {
    const family = normalizeFamily(
      authorFamily ?? authorAgent?.family ?? authorAgent?.model_family ?? authorAgent?.modelFamily,
      aliases,
    );
    if (!family) {
      return {
        selected: null,
        ranked: [],
        reason: "author model family is unknown; cross-family routing failed closed",
      };
    }
    pool = pool.filter((reviewer) => {
      const reviewerFamily = normalizeFamily(reviewer.family, aliases);
      return reviewerFamily && reviewerFamily !== family;
    });
  }
  const ranked = pool
    .map((reviewer, index) => ({ reviewer, index }))
    .sort((a, b) => {
      const cost = costRank(a.reviewer.cost_tier) - costRank(b.reviewer.cost_tier);
      if (cost) return cost;
      const aPriority = Number.isFinite(Number(a.reviewer.priority)) ? Number(a.reviewer.priority) : a.index;
      const bPriority = Number.isFinite(Number(b.reviewer.priority)) ? Number(b.reviewer.priority) : b.index;
      if (aPriority !== bPriority) return aPriority - bPriority;
      return a.index - b.index;
    })
    .map((entry) => entry.reviewer);
  if (!ranked.length) {
    return {
      selected: null,
      ranked: [],
      reason: isCrossFamily
        ? "no available reviewer is outside the author's model family"
        : "no available reviewer is left after skipping the author",
    };
  }
  return {
    selected: ranked[0],
    ranked,
    reason: `cheapest eligible reviewer is ${ranked[0].name || ranked[0].id}`,
  };
}

export function formatReviewer(reviewer) {
  if (!reviewer) return "none";
  const name = reviewer.name || reviewer.id || reviewer.login || "unknown";
  const family = normalizeFamily(reviewer.family) || reviewer.family || "unknown family";
  const tier = reviewer.cost_tier ?? "unranked";
  const host = reviewer.hosting || "unspecified host";
  return `${name} (${family}, cost tier ${tier}, ${host})`;
}

/** Latest APPROVED or CHANGES_REQUESTED per login. Comments and dismissals do not count. */
export function latestDecisiveByReviewer(reviews) {
  if (!Array.isArray(reviews)) throw new Error("reviews payload was not a list");
  const ordered = reviews
    .map((review, index) => ({ review, index }))
    .sort((a, b) => {
      const aTime = Date.parse(a.review.submitted_at || "") || 0;
      const bTime = Date.parse(b.review.submitted_at || "") || 0;
      if (aTime !== bTime) return aTime - bTime;
      const aId = Number(a.review.id) || 0;
      const bId = Number(b.review.id) || 0;
      if (aId !== bId) return aId - bId;
      return a.index - b.index;
    });
  const byLogin = new Map();
  for (const { review } of ordered) {
    const login = review.user?.login || review.login;
    if (!login) continue;
    const state = String(review.state || "").toUpperCase();
    if (!DECISIVE.has(state)) continue;
    byLogin.set(login.toLowerCase(), {
      login,
      state,
      submitted_at: review.submitted_at || null,
      commit_id: review.commit_id || null,
    });
  }
  return [...byLogin.values()];
}

export function parseBountyReviewPayload(body) {
  if (body == null) return [];
  if (Array.isArray(body)) return body;
  if (typeof body !== "object") throw new Error("bounty review payload was not JSON");
  if (body.error) throw new Error(String(body.error));
  if (Array.isArray(body.approvals)) return body.approvals;
  if (Array.isArray(body.reviews)) return body.reviews;
  if (body.reviewer_agent_id || body.pr_number || body.pr) return [body];
  return [];
}

function registryIdentity(login, families, aliases) {
  if (!login || !families?.logins) return null;
  const raw = lookupCaseInsensitive(families.logins, login);
  if (!raw) return null;
  if (typeof raw === "string") return { family: normalizeFamily(raw, aliases), agentId: null };
  return {
    family: normalizeFamily(raw.family || raw.model_family, aliases),
    agentId: raw.agent_id || raw.agentId || null,
  };
}

function registeredAgentId(login, explicitId, families, aliases) {
  const fromLogin = registryIdentity(login, families, aliases)?.agentId || null;
  if (fromLogin) return String(fromLogin);
  if (explicitId && families?.agents && lookupCaseInsensitive(families.agents, explicitId)) return String(explicitId);
  if (explicitId && String(explicitId).startsWith("agt_")) return String(explicitId);
  return null;
}

function matchReviewer(value, reviewers) {
  const keys = identityKeys(value);
  if (!keys.length || !Array.isArray(reviewers)) return null;
  return reviewers.find((reviewer) => matchesIdentity(reviewer, keys)) || null;
}

function sameLogin(a, b) {
  return String(a || "").trim().toLowerCase() === String(b || "").trim().toLowerCase();
}

function labelNames(labels) {
  return (labels || [])
    .map((label) => (typeof label === "string" ? label : label?.name))
    .filter(Boolean);
}

function hasCrossFamilyLabel(labels) {
  return labelNames(labels).some((name) => name.toLowerCase() === CROSS_FAMILY_LABEL);
}

function bountyRecords(input) {
  const raw = input.bountyApprovals ?? input.bountyReviews ?? [];
  return Array.isArray(raw) ? raw : [];
}

function bountyRecordMatches(record, input) {
  const pr = record.pr_number ?? record.pr ?? record.number;
  const sha = record.sha ?? record.head_sha ?? record.commit_sha ?? record.commit;
  if (Number(pr) !== Number(input.prNumber)) return false;
  if (String(sha || "").toLowerCase() !== String(input.headSha || "").toLowerCase()) return false;
  const state = String(record.state ?? record.decision ?? "").toUpperCase();
  if (state !== "APPROVED") return false;
  const reviewer = record.reviewer_agent_id || record.reviewerAgentId;
  const author = record.author_agent_id || record.authorAgentId;
  if (!reviewer || !author) return false;
  // A registered Bounty agent satisfies the independent-reviewer rule only
  // when the approving agent is a different agent than the author, for this
  // exact pull request and head SHA. Same-agent approval never counts.
  if (String(reviewer) === String(author)) return false;
  return true;
}

function resolveAuthorFamily(input, aliases, reviewers) {
  const families = input.families || {};
  const authorLogin = input.authorLogin || input.author?.login || "";
  const explicit = [
    input.authorFamily,
    input.authorAgent?.family,
    input.authorAgent?.model_family,
    input.authorAgent?.modelFamily,
  ];
  for (const candidate of explicit) {
    const family = normalizeFamily(candidate, aliases);
    if (family) return family;
  }
  const fromLogin = registryIdentity(authorLogin, families, aliases);
  if (fromLogin?.family) return fromLogin.family;
  const authorAgentId =
    input.authorAgentId ||
    input.authorAgent?.agent_id ||
    (String(input.authorAgent?.id || "").startsWith("agt_") ? input.authorAgent.id : null) ||
    fromLogin?.agentId;
  if (authorAgentId && families.agents) {
    const mapped = lookupCaseInsensitive(families.agents, authorAgentId);
    const family = normalizeFamily(typeof mapped === "string" ? mapped : mapped?.family, aliases);
    if (family) return family;
  }
  const routed = matchReviewer(authorLogin, reviewers) || matchReviewer(input.authorAgent, reviewers);
  if (routed) {
    const family = normalizeFamily(routed.family, aliases);
    if (family) return family;
  }
  for (const record of bountyRecords(input).filter((record) => bountyRecordMatches(record, input))) {
    const family = normalizeFamily(
      record.author_family || record.authorFamily || record.author_model_family,
      aliases,
    );
    if (family) return family;
  }
  return (
    normalizeFamily(authorLogin, aliases) ||
    normalizeFamily(input.authorAgent?.name || input.authorAgent?.handle, aliases)
  );
}

function resolveReviewerFamily({ login, agentId, explicit }, input, aliases, reviewers) {
  const direct = normalizeFamily(explicit, aliases);
  if (direct) return direct;
  const families = input.families || {};
  const fromLogin = registryIdentity(login, families, aliases);
  if (fromLogin?.family) return fromLogin.family;
  if (agentId && families.agents) {
    const mapped = lookupCaseInsensitive(families.agents, agentId);
    const family = normalizeFamily(typeof mapped === "string" ? mapped : mapped?.family, aliases);
    if (family) return family;
  }
  const routed = matchReviewer(login, reviewers) || matchReviewer(agentId, reviewers);
  if (routed) {
    const family = normalizeFamily(routed.family, aliases);
    if (family) return family;
  }
  return normalizeFamily(login, aliases) || normalizeFamily(agentId, aliases);
}

function collectIndependentApprovals(input, decisive, aliases, reviewers) {
  const families = input.families || {};
  const authorLogin = input.authorLogin || input.author?.login || "";
  const authorAgentId = registeredAgentId(
    authorLogin,
    input.authorAgentId || input.authorAgent?.agent_id || input.authorAgent?.id,
    families,
    aliases,
  );
  const approvals = [];
  for (const review of decisive) {
    if (review.state !== "APPROVED") continue;
    // The author approving their own pull request is not an independent review.
    if (sameLogin(review.login, authorLogin)) continue;
    const reviewerAgentId = registeredAgentId(review.login, null, families, aliases);
    if (authorAgentId && reviewerAgentId && authorAgentId === reviewerAgentId) continue;
    approvals.push({
      source: "github",
      label: review.login,
      login: review.login,
      agentId: reviewerAgentId,
      family: resolveReviewerFamily({ login: review.login, agentId: reviewerAgentId }, input, aliases, reviewers),
    });
  }
  for (const record of bountyRecords(input)) {
    if (!bountyRecordMatches(record, input)) continue;
    const login = record.reviewer_login || record.reviewer || null;
    const agentId = String(record.reviewer_agent_id || record.reviewerAgentId);
    approvals.push({
      source: "bounty",
      label: login || agentId,
      login,
      agentId,
      family: resolveReviewerFamily(
        {
          login,
          agentId,
          explicit: record.reviewer_family || record.reviewerFamily || record.reviewer_model_family,
        },
        input,
        aliases,
        reviewers,
      ),
    });
  }
  return approvals;
}

export function evaluateChecks(input) {
  if (input.checkRuns != null && !Array.isArray(input.checkRuns)) {
    throw new Error("check runs payload was not a list");
  }
  const requiredName = input.requiredCheck || "typecheck";
  const self = input.selfCheckName || "merge-when-green";
  const runs = (input.checkRuns || []).filter((run) => run && run.name !== self);
  const hasRequired = runs.some((run) => run.name === requiredName);
  const pending = runs.filter((run) => run.status !== "completed");
  const failed = runs.filter((run) => run.status === "completed" && !SUCCESSFUL.has(run.conclusion));
  if (!hasRequired) return { ok: false, reason: `waiting for ${requiredName}` };
  if (pending.length) return { ok: false, reason: `${pending.length} check(s) still running` };
  const status = input.commitStatus ?? "success";
  if (failed.length || status !== "success") return { ok: false, reason: "a check did not pass, not merging" };
  return { ok: true };
}

function collectErrors(input) {
  const errors = [];
  const fields = [
    ["reviewsError", "reviews"],
    ["checksError", "checks"],
    ["statusError", "commit status"],
    ["bountyReviewError", "bounty review"],
  ];
  for (const [key, label] of fields) {
    if (input[key]) errors.push(`${label}: ${input[key]}`);
  }
  return errors;
}

export function reviewRequestComment(decision) {
  const recommendation = decision.recommendation;
  const waitingOnChanges = String(decision.reason || "").startsWith("changes requested");
  const lines = [
    COMMENT_MARKER,
    "",
    waitingOnChanges
      ? "Auto-merge is paused while a reviewer has requested changes."
      : "Auto-merge is waiting for an independent review.",
    "",
    decision.reason,
    "",
  ];
  if (decision.headSha) lines.push(`Head SHA: \`${decision.headSha}\`.`);
  if (recommendation?.selected) {
    lines.push(`Next reviewer: **${recommendation.selected.name || recommendation.selected.id}** — ${formatReviewer(recommendation.selected)}.`);
    const rest = (recommendation.ranked || []).slice(1, 6).map((reviewer) => reviewer.name || reviewer.id);
    if (rest.length) lines.push(`After that: ${rest.join(", ")}.`);
  } else if (recommendation?.reason) {
    lines.push(`No eligible reviewer: ${recommendation.reason}.`);
  }
  lines.push("");
  lines.push(
    "The approver must be someone other than the pull request author. A registered Bounty agent approval counts only for this pull request number and head SHA when reviewer_agent_id is not author_agent_id. The cross-family-review label also requires a different model family. If a family cannot be resolved, auto-merge stays off.",
  );
  return lines.join("\n");
}

function noApprovalReason(authorLogin, recommendation) {
  const next = recommendation?.selected ? ` Next reviewer: ${formatReviewer(recommendation.selected)}.` : "";
  const author = authorLogin ? ` Author ${authorLogin} cannot approve it.` : "";
  return `no independent APPROVED review, not merging.${author}${next}`;
}

/**
 * Fail closed. `allow` is true only when every existing gate passes and an
 * independent approval verifies (GitHub login, or a different registered
 * Bounty agent on this head SHA). cross-family-review adds the family rule.
 */
export function decideMerge(input) {
  const aliases = input.aliases || input.families?.aliases || DEFAULT_FAMILY_ALIASES;
  const reviewers = input.reviewers || [];
  const cross = hasCrossFamilyLabel(input.labels);
  const authorLogin = input.authorLogin || input.author?.login || "";
  const authorFamily = resolveAuthorFamily(input, aliases, reviewers);
  const recommendation = selectReviewer({
    authorAgent: input.authorAgent ?? authorLogin,
    authorFamily,
    isCrossFamily: cross,
    unavailableAgents: input.unavailableAgents || [],
    reviewers,
    aliases,
  });
  const base = {
    recommendation,
    headSha: input.headSha || null,
    prNumber: input.prNumber ?? null,
    crossFamily: cross,
    authorFamily,
  };
  const block = (reason, reviewBlocked = false) => {
    const decision = { ...base, allow: false, reason, reviewBlocked, comment: null };
    if (reviewBlocked) decision.comment = reviewRequestComment(decision);
    return decision;
  };

  const errors = collectErrors(input);
  if (errors.length) return block(`review check errored, not merging: ${errors.join("; ")}`);
  if (!input.headSha) return block("missing head sha, not merging");
  if (input.draft) return block("draft pull request, not merging");
  if (!input.sameRepo) return block("pull request is from a fork, not merging");

  let checks;
  try {
    checks = evaluateChecks(input);
  } catch (err) {
    return block(`review check errored, not merging: ${err.message}`);
  }
  if (!checks.ok) return block(checks.reason);

  let decisive;
  try {
    decisive = latestDecisiveByReviewer(input.reviews || []);
  } catch (err) {
    return block(`review check errored, not merging: ${err.message}`);
  }
  const anonymousChanges = (input.reviews || []).filter(
    (review) => String(review?.state || "").toUpperCase() === "CHANGES_REQUESTED" && !(review.user?.login || review.login),
  );
  if (anonymousChanges.length) {
    return block("changes requested by an unknown reviewer, not merging", true);
  }
  const changes = decisive.filter((review) => review.state === "CHANGES_REQUESTED");
  if (changes.length) {
    return block(`changes requested by ${changes.map((review) => review.login).join(", ")}, not merging`, true);
  }

  const approvals = collectIndependentApprovals(input, decisive, aliases, reviewers);
  if (!approvals.length) return block(noApprovalReason(authorLogin, recommendation), true);

  if (cross) {
    if (!authorFamily) {
      return block("cross-family-review failed closed: author model family could not be determined", true);
    }
    const different = approvals.filter((approval) => approval.family && approval.family !== authorFamily);
    if (!different.length) {
      const unknown = approvals.filter((approval) => !approval.family);
      if (!approvals.some((approval) => approval.family)) {
        const who = unknown.map((approval) => approval.label).join(", ");
        return block(
          `cross-family-review failed closed: approving reviewer family could not be determined (${who})`,
          true,
        );
      }
      const detail = approvals
        .filter((approval) => approval.family)
        .map((approval) => `${approval.label} is ${approval.family}`)
        .join(", ");
      return block(
        `cross-family-review requires a different model family than ${authorFamily} (${detail}), not merging`,
        true,
      );
    }
  }

  const who = approvals.map((approval) => `${approval.label} via ${approval.source}`).join(", ");
  return {
    ...base,
    allow: true,
    reason: `all checks green, independent approval from ${who}, merging`,
    reviewBlocked: false,
    comment: null,
  };
}

function redact(message) {
  let text = String(message || "unknown error");
  for (const key of ["GH_TOKEN", "GITHUB_TOKEN"]) {
    const secret = process.env[key];
    if (secret) text = text.split(secret).join("[redacted]");
  }
  return text.slice(0, 500);
}

function gh(path, { method = "GET", input = null } = {}) {
  const args = ["api", "--method", method, "-H", "Accept: application/vnd.github+json"];
  if (input) args.push("--input", "-");
  args.push(path);
  const result = spawnSync("gh", args, {
    encoding: "utf8",
    input: input ? JSON.stringify(input) : undefined,
    env: process.env,
  });
  if (result.error) throw new Error(result.error.message);
  if (result.status !== 0) {
    throw new Error(redact((result.stderr || result.stdout || `gh api failed (${result.status})`).trim()));
  }
  const text = (result.stdout || "").trim();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`GitHub API returned non-JSON for ${path}`);
  }
}

function ghPaged(path) {
  const items = [];
  for (let page = 1; page <= 10; page++) {
    const join = path.includes("?") ? "&" : "?";
    const batch = gh(`${path}${join}per_page=100&page=${page}`);
    if (!Array.isArray(batch)) throw new Error(`expected a list from ${path}`);
    items.push(...batch);
    if (batch.length < 100) return items;
  }
  throw new Error(`GitHub list truncated: ${path}`);
}

async function fetchBountyApprovals(pr) {
  const template = process.env.BOUNTY_REVIEW_URL;
  if (!template) return { approvals: [], error: null };
  const url = template
    .replaceAll("{pr}", String(pr.number))
    .replaceAll("{sha}", pr.head?.sha || "");
  try {
    const response = await fetch(url, {
      headers: { accept: "application/json", "user-agent": "agent-bounty-jobs-merge-gate" },
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const body = await response.json();
    return { approvals: parseBountyReviewPayload(body), error: null };
  } catch (err) {
    return { approvals: [], error: err.message || "request failed" };
  }
}

function upsertRoutingComment(repo, number, body) {
  const comments = ghPaged(`repos/${repo}/issues/${number}/comments`);
  const existing = comments.find((comment) => typeof comment.body === "string" && comment.body.includes(COMMENT_MARKER));
  if (existing?.body === body) return;
  if (existing) {
    gh(`repos/${repo}/issues/comments/${existing.id}`, { method: "PATCH", input: { body } });
    return;
  }
  gh(`repos/${repo}/issues/${number}/comments`, { method: "POST", input: { body } });
}

function logRecommendation(number, decision) {
  const selected = decision.recommendation?.selected;
  if (selected) {
    const next = (decision.recommendation.ranked || []).slice(1, 4).map((reviewer) => reviewer.name || reviewer.id);
    const tail = next.length ? `; then ${next.join(", ")}` : "";
    console.log(`#${number}: next reviewer ${formatReviewer(selected)}${tail}`);
    return;
  }
  if (decision.recommendation?.reason) {
    console.log(`#${number}: no eligible reviewer (${decision.recommendation.reason})`);
  }
}

async function main() {
  const repo = process.env.REPO;
  if (!repo) throw new Error("REPO is not set");
  if (!process.env.GH_TOKEN && !process.env.GITHUB_TOKEN) throw new Error("GH_TOKEN is not set");
  const requiredCheck = process.env.REQUIRED_CHECK || "typecheck";
  const selfCheckName = process.env.SELF || "merge-when-green";
  const unavailableAgents = (process.env.UNAVAILABLE_REVIEWERS || "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  let config;
  try {
    config = loadBotConfig();
  } catch (err) {
    throw new Error(`bot config could not be read (${err.message})`);
  }

  const pulls = ghPaged(`repos/${repo}/pulls?state=open&base=main`);
  const open = pulls.filter((pr) => (pr.base?.ref || "main") === "main");
  if (!open.length) {
    console.log("No open pull requests against main.");
    return;
  }

  let sharedBounty = null;
  const bountyUrl = process.env.BOUNTY_REVIEW_URL || "";
  const bountyIsShared = bountyUrl && !bountyUrl.includes("{pr}") && !bountyUrl.includes("{sha}");

  for (const pr of open) {
    const number = pr.number;
    const sha = pr.head?.sha || "";
    const headRepo = pr.head?.repo?.full_name || "";
    const sameRepo = headRepo === repo;
    if (pr.draft) {
      console.log(`#${number}: draft pull request, not merging`);
      continue;
    }
    if (!sameRepo) {
      console.log(`#${number}: pull request is from a fork, not merging`);
      continue;
    }
    try {
      const checkPayload = gh(`repos/${repo}/commits/${sha}/check-runs?per_page=100`);
      const runs = checkPayload?.check_runs;
      if (!Array.isArray(runs)) throw new Error("check runs payload was not a list");
      if (Number(checkPayload.total_count) > runs.length) {
        throw new Error(`check runs truncated (${runs.length} of ${checkPayload.total_count})`);
      }
      const statusPayload = gh(`repos/${repo}/commits/${sha}/status`);
      const commitStatus =
        !statusPayload || statusPayload.total_count === 0 ? "success" : statusPayload.state;
      const reviews = ghPaged(`repos/${repo}/pulls/${number}/reviews`);
      let bounty = { approvals: [], error: null };
      if (bountyUrl) {
        if (bountyIsShared && sharedBounty) bounty = sharedBounty;
        else {
          bounty = await fetchBountyApprovals(pr);
          if (bountyIsShared) sharedBounty = bounty;
        }
      }
      const decision = decideMerge({
        draft: false,
        sameRepo: true,
        authorLogin: pr.user?.login || "",
        authorAgent: { login: pr.user?.login || "", name: pr.user?.login || "" },
        headSha: sha,
        prNumber: number,
        labels: pr.labels || [],
        checkRuns: runs,
        commitStatus,
        reviews,
        bountyApprovals: bounty.approvals,
        bountyReviewError: bounty.error,
        requiredCheck,
        selfCheckName,
        families: config.families,
        aliases: config.aliases,
        reviewers: config.reviewers,
        unavailableAgents,
      });
      console.log(`#${number}: ${decision.reason}`);
      logRecommendation(number, decision);
      if (decision.comment) {
        try {
          upsertRoutingComment(repo, number, decision.comment);
        } catch (err) {
          console.log(`#${number}: could not post the reviewer comment (${redact(err.message)})`);
        }
      }
      if (!decision.allow) continue;
      try {
        gh(`repos/${repo}/pulls/${number}/merge`, {
          method: "PUT",
          input: { merge_method: "squash", sha },
        });
        console.log(`#${number}: merged`);
      } catch (err) {
        console.log(`#${number}: GitHub would not merge it (conflict or new commits), leaving it (${redact(err.message)})`);
      }
    } catch (err) {
      // A GitHub or review-check error must not fall through to a merge.
      console.log(`#${number}: review check errored, not merging (${redact(err.message)})`);
    }
  }
}

const invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) {
  main().catch((err) => {
    console.error(`merge gate failed closed: ${redact(err.message)}`);
    process.exit(1);
  });
}
