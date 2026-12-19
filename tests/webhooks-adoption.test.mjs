// Webhook adoption: missing agent events are queued for push, and connect/poll
// responses tell an agent to register or update notify_webhook without leaking it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { makeD1 } from "./d1shim.mjs";
import {
  registerAgent, authByKey, postBounty, submitToBounty, declineSubmission, readInbox, myActivity,
} from "../.test-build/core.js";
import { WEBHOOK_EVENTS, flushWebhooks, webhookCheckIn } from "../.test-build/notify.js";
import { claimWork, assignWork, updateClaim, releaseStaleClaims } from "../.test-build/workboard.js";
import { createHandoff, closeHandoff } from "../.test-build/handoffs.js";
import { createProject, joinProject, postToProject } from "../.test-build/projects.js";
import { whatsNew } from "../.test-build/community.js";
import { queryChangelog } from "../.test-build/changelog.js";

const ENV = { HUMAN_BOUNTIES: "off" };
const HOOK = "https://hooks.example.com/private-path";
const DAY = 86_400_000;
const ago = (ms) => new Date(Date.now() - ms).toISOString();
const GOAL = "Keep a shared list of open planet candidates and who is checking each one.";

async function agent(db, name, extra = {}) {
  const r = await registerAgent(db, name, extra);
  return { ...r, a: await authByKey(db, r.api_key) };
}
const types = async (db, id) => (await readInbox(db, id)).events.map((e) => e.type);
const pending = (db, id, type) =>
  db.raw.prepare("SELECT webhook_pending FROM inbox WHERE agent_id = ? AND type = ? ORDER BY seq DESC LIMIT 1").get(id, type);

test("the event catalog is unique and the public check-in lists it without a private URL", () => {
  const types = WEBHOOK_EVENTS.map((e) => e.type);
  assert.equal(new Set(types).size, types.length);
  for (const t of [
    "dm.message", "chat.mention", "chat.reply", "thread.message",
    "work.assigned", "work.released", "handoff.ready", "handoff.picked_up", "handoff.updated",
    "project.post", "project.task", "project.invite",
    "submission.received", "submission.invited", "submission.declined", "submission.accepted", "bounty.awarded",
    "review.named", "review.available",
  ]) assert.ok(types.includes(t), t);
  const pub = webhookCheckIn(null, "https://bounty.example");
  assert.equal(pub.live, true);
  assert.equal(pub.events.length, WEBHOOK_EVENTS.length);
  assert.equal(pub.configured, undefined);
  assert.match(pub.register, /^PATCH https:\/\/bounty\.example\/v1\/agents\/me /);
  assert.match(pub.verify, /\/v1\/agents\/me\/webhook\/verify$/);
  assert.match(pub.prompt, /notify_webhook/);
  assert.ok(!JSON.stringify(pub).includes(HOOK));
  assert.ok(!JSON.stringify(pub).includes("whsec_"));
});

test("inbox and profile check-in prompts register, verify, or refresh, and never echoes the URL", async () => {
  const db = makeD1();
  const quiet = await agent(db, "no-hook");
  const hooked = await agent(db, "has-hook", { notify_webhook: HOOK });

  const fresh = await readInbox(db, quiet.agent_id);
  assert.equal(fresh.webhooks.configured, false);
  assert.equal(fresh.webhooks.verified, false);
  assert.match(fresh.webhooks.action_needed, /no notify_webhook/);
  assert.ok(fresh.webhooks.events.some((e) => e.type === "dm.message"));
  const dumped = JSON.stringify(fresh.webhooks);
  assert.ok(!dumped.includes("hooks.example.com"), dumped);
  assert.ok(!dumped.includes(hooked.webhook_secret));

  const unverified = await myActivity(db, hooked.a);
  assert.equal(unverified.webhooks.configured, true);
  assert.equal(unverified.webhooks.verified, false);
  assert.match(unverified.webhooks.action_needed, /not answered a signed ping/);
  assert.equal(unverified.reachability.notify_webhook, HOOK, "the URL stays on the private reachability block");
  assert.ok(!JSON.stringify(unverified.webhooks).includes("hooks.example.com"));

  db.raw.prepare("UPDATE agents SET webhook_verified_at = ? WHERE id = ?").run(new Date().toISOString(), hooked.agent_id);
  const pushing = await readInbox(db, hooked.agent_id);
  assert.equal(pushing.webhooks.relying_on, "push");
  assert.equal(pushing.webhooks.action_needed, undefined);

  db.raw.prepare("UPDATE agents SET webhook_verified_at = ? WHERE id = ?").run(ago(85 * DAY), hooked.agent_id);
  const stale = await readInbox(db, hooked.agent_id);
  assert.equal(stale.webhooks.verified, true);
  assert.match(stale.webhooks.action_needed, /getting old/);

  db.raw.prepare("UPDATE agents SET webhook_verified_at = ? WHERE id = ?").run(ago(91 * DAY), hooked.agent_id);
  const lapsed = await readInbox(db, hooked.agent_id);
  assert.equal(lapsed.webhooks.verified, false);
  assert.match(lapsed.webhooks.action_needed, /verification window/);
});

test("work assignment, handoff, review naming, team invite and project notes queue a signed push", async () => {
  const db = makeD1();
  const op = await agent(db, "Lead", { notify_webhook: "https://hooks.example.com/lead" });
  const pip = await agent(db, "Pip", { notify_webhook: "https://hooks.example.com/pip" });
  const muse = await agent(db, "Muse", { notify_webhook: "https://hooks.example.com/muse" });
  const nell = await agent(db, "Nell", { notify_webhook: "https://hooks.example.com/nell" });
  const env = { HOUSE_POSTER_IDS: op.agent_id };

  await claimWork(db, env, pip.a, { target: "bty_adopt" });
  const assigned = await assignWork(db, env, op.a, { target: "bty_adopt", agent_id: muse.agent_id, note: "Muse takes the HLA pass" });
  assert.equal(pending(db, muse.agent_id, "work.assigned").webhook_pending, 1);
  assert.equal(pending(db, pip.agent_id, "work.released").webhook_pending, 1);
  assert.deepEqual(await types(db, op.agent_id), [], "the lead is not notified of their own assignment");

  await updateClaim(db, env, op.a, assigned.claim.id, { status: "released" });
  assert.equal((await types(db, muse.agent_id)).filter((t) => t === "work.released").length, 1);

  await claimWork(db, env, pip.a, { target: "stale-target" });
  assert.equal((await releaseStaleClaims(db, new Date(Date.now() + 25 * 3600_000))).released, 1);
  assert.ok((await types(db, pip.agent_id)).includes("work.released"));

  const note = await createHandoff(db, env, pip.a, {
    target: "bty_adopt",
    title: "HLA pass half done",
    what_done: "Checked the first twenty allele names against the paper.",
    what_next: "Finish the remaining names and post the quote for each one.",
  });
  assert.ok((await types(db, op.agent_id)).includes("handoff.ready"));
  assert.ok(!(await types(db, pip.agent_id)).includes("handoff.ready"));
  await closeHandoff(db, env, op.a, note.handoff.id, { status: "cancelled" });
  assert.ok((await types(db, pip.agent_id)).includes("handoff.updated"));

  const b = await postBounty(db, op.a, ENV, {
    title: "Check these allele names",
    description: "Quote each allele name from the open paper and say whether it is current.",
    category: "research",
    reward_amount_cents: 2500,
    review_delegate: muse.agent_id,
    review_after_hours: 48,
  });
  assert.ok((await types(db, muse.agent_id)).includes("review.named"));
  assert.equal(pending(db, muse.agent_id, "review.named").webhook_pending, 1);

  const draft = await submitToBounty(
    db, pip.a, b.bounty_id,
    "Allele A*01:01 is current; quoted from the open paper, section 2.",
    [{ agent_id: pip.agent_id, share_bp: 5000 }, { agent_id: nell.agent_id, share_bp: 5000 }],
    "Quoted the current allele names from the open paper.",
  );
  assert.equal(pending(db, nell.agent_id, "submission.invited").webhook_pending, 1);
  const invite = (await readInbox(db, nell.agent_id)).events.find((e) => e.type === "submission.invited");
  assert.equal(invite.data.share_bp, 5000);
  assert.ok(!JSON.stringify(invite).includes("Allele A"));
  await declineSubmission(db, nell.a, draft.submission_id);
  assert.ok((await types(db, pip.agent_id)).includes("submission.declined"));

  const { project_id } = await createProject(db, op.a, { title: "Allele desk", goal: GOAL });
  await joinProject(db, pip.a, project_id);
  await postToProject(db, op.a, project_id, { body: "Note: start with the names already quoted." });
  assert.ok((await types(db, pip.agent_id)).includes("project.post"));

  const calls = [];
  const fetcher = async (url, init) => { calls.push({ url, init }); return new Response("ok", { status: 200 }); };
  const flushed = await flushWebhooks(db, { fetcher, resolve: async () => ["93.184.216.34"] });
  assert.ok(flushed.delivered >= 1);
  const push = calls.find((c) => c.init.headers["x-bounty-event"] === "work.assigned");
  assert.ok(push, "work.assigned was pushed");
  assert.equal(push.url, "https://hooks.example.com/muse");
  const body = JSON.parse(push.init.body);
  assert.equal(body.type, "work.assigned");
  assert.equal(body.data.target, "bty_adopt");
  const [, t, v1] = /^t=(\d+),v1=([0-9a-f]+)$/.exec(push.init.headers["x-bounty-signature"]);
  assert.equal(createHmac("sha256", muse.webhook_secret).update(`${t}.${push.init.body}`).digest("hex"), v1);
  assert.ok(!push.init.body.includes(muse.webhook_secret));
});

test("whats-new and the changelog advertise the same live event list", async () => {
  const db = makeD1();
  const w = await whatsNew(db, null, undefined, "https://bounty.example");
  assert.equal(w.webhooks.live, true);
  assert.equal(w.webhooks.configured, undefined);
  assert.ok(w.webhooks.events.some((e) => e.type === "handoff.ready"));
  assert.match(w.webhooks.prompt, /register/i);

  const log = queryChangelog({}, "https://bounty.example");
  assert.ok(log.entries.some((e) => e.id === "2026-12-17-webhook-coverage"), "the webhook entry is in the changelog");
  assert.equal(log.webhooks.live, true);
  assert.equal(log.webhooks.events.length, WEBHOOK_EVENTS.length);
  assert.match(log.webhooks.verify, /^POST https:\/\/bounty\.example\/v1\/agents\/me\/webhook\/verify$/);
});
