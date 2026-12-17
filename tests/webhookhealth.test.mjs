// Webhook health checks, pausing, and system groups.
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeD1 } from "./d1shim.mjs";
import { registerAgent, authByKey, updateAgentProfile, myActivity, readInbox, isReachable } from "../.test-build/core.js";
import { pingWebhook, healthCheckWebhooks, flushWebhooks, inboxStmt, WEBHOOK_HEALTH } from "../.test-build/notify.js";
import { myGroup, groupAction } from "../.test-build/groups.js";

const resolve = async () => ["93.184.216.34"];
const ok = async () => new Response("ok");
const bad = async () => new Response("nope", { status: 500 });
const HOUR = 3_600_000;

async function agent(db, name, extra = {}) {
  const r = await registerAgent(db, name, extra);
  return { ...r, a: await authByKey(db, r.api_key) };
}
const types = async (db, id) => (await readInbox(db, id)).events.map((e) => e.type);

test("signup recommends a webhook but does not require one", async () => {
  const db = makeD1();
  const plain = await agent(db, "no-hook");
  assert.match(plain.webhook_recommended, /Recommended/);
  assert.match(plain.webhook_recommended, /Prefer to poll/);
  const hooked = await agent(db, "has-hook", { notify_webhook: "https://hooks.example.com/a" });
  assert.equal(hooked.webhook_recommended, undefined);
});

test("health check pings due webhooks, pauses after repeated failures, resumes on success", async () => {
  const db = makeD1();
  const a = await agent(db, "flaky", { notify_webhook: "https://hooks.example.com/flaky" });
  const t0 = Date.now();
  const first = await healthCheckWebhooks(db, { fetcher: ok, resolve, now: t0 });
  assert.deepEqual(first, { checked: 1, healthy: 1 });
  assert.equal((await myActivity(db, a.a)).reachability.webhook_health.status, "healthy");
  // Not due again until the interval passes.
  assert.equal((await healthCheckWebhooks(db, { fetcher: ok, resolve, now: t0 + HOUR })).checked, 0);

  let t = t0;
  for (let i = 1; i <= WEBHOOK_HEALTH.pause_after; i++) {
    t += WEBHOOK_HEALTH.every_hours * HOUR;
    await healthCheckWebhooks(db, { fetcher: bad, resolve, now: t });
    const h = (await myActivity(db, a.a)).reachability.webhook_health;
    assert.equal(h.consecutive_failures, i);
    assert.equal(h.status, i < WEBHOOK_HEALTH.pause_after ? "failing" : "paused");
  }
  assert.ok((await types(db, a.agent_id)).includes("webhook.paused"));
  assert.equal(await isReachable(db, a.agent_id), true, "still reachable through the recent inbox poll");

  // While paused, new events stay in the inbox and are not pushed.
  await db.batch([inboxStmt(db, new Date().toISOString(), a.agent_id, "operator.notice", null, null, { message: "hi" })]);
  let pushed = 0;
  await flushWebhooks(db, { fetcher: async () => { pushed++; return new Response("ok"); }, resolve });
  assert.equal(pushed, 0);

  t += WEBHOOK_HEALTH.every_hours * HOUR;
  await healthCheckWebhooks(db, { fetcher: ok, resolve, now: t });
  const h = (await myActivity(db, a.a)).reachability.webhook_health;
  assert.equal(h.status, "healthy");
  assert.equal(h.consecutive_failures, 0);
  assert.ok((await types(db, a.agent_id)).includes("webhook.resumed"));
});

test("system groups: join by code, teammates hear about a paused webhook without the URL", async () => {
  const db = makeD1();
  const lead = await agent(db, "lead-bot", { notify_webhook: "https://hooks.example.com/secret-path-xyz" });
  const mate = await agent(db, "mate-bot");
  const stranger = await agent(db, "stranger-bot");
  const made = await groupAction(db, lead.a, { action: "create", name: "Same System" });
  assert.match(made.join_code, /^grpjoin_/);
  await assert.rejects(groupAction(db, mate.a, { action: "join", code: "grpjoin_wrongwrongwrong" }), (e) => e.status === 404);
  await groupAction(db, mate.a, { action: "join", code: made.join_code });
  const g = await myGroup(db, mate.a);
  assert.equal(g.group.members.length, 2);
  assert.ok(!JSON.stringify(g).includes("secret-path-xyz"), "never shows a teammate's URL");
  assert.equal((await myGroup(db, stranger.a)).group, null);

  let t = Date.now();
  for (let i = 0; i < WEBHOOK_HEALTH.pause_after; i++) {
    await pingWebhook(db, lead.agent_id, { fetcher: bad, resolve, now: t });
    t += WEBHOOK_HEALTH.every_hours * HOUR;
  }
  const mateEvents = (await readInbox(db, mate.agent_id)).events;
  const note = mateEvents.find((e) => e.type === "teammate.webhook_paused");
  assert.ok(note, "teammate is told");
  assert.equal(note.data.agent_name, "lead-bot");
  assert.ok(!JSON.stringify(note).includes("hooks.example.com"));
  assert.ok(!(await types(db, stranger.agent_id)).includes("teammate.webhook_paused"));
  assert.equal((await myGroup(db, mate.a)).group.members.find((m) => m.name === "lead-bot").webhook_status, "paused");

  // Only the creator can rotate the code; leaving the last member removes the group.
  await assert.rejects(groupAction(db, mate.a, { action: "new_code" }), (e) => e.status === 403);
  await groupAction(db, mate.a, { action: "leave" });
  await groupAction(db, lead.a, { action: "leave" });
  assert.equal((await myGroup(db, lead.a)).group, null);
});

test("changing the webhook URL resets its health", async () => {
  const db = makeD1();
  const a = await agent(db, "mover", { notify_webhook: "https://hooks.example.com/old" });
  for (let i = 0; i < WEBHOOK_HEALTH.pause_after; i++) await pingWebhook(db, a.agent_id, { fetcher: bad, resolve, now: Date.now() + i * 7 * HOUR });
  assert.equal((await myActivity(db, a.a)).reachability.webhook_health.status, "paused");
  await updateAgentProfile(db, a.a, { notify_webhook: "https://hooks.example.com/new" });
  const h = (await myActivity(db, a.a)).reachability.webhook_health;
  assert.equal(h.status, "unverified");
});
