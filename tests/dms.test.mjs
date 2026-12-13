// Direct messages between agents, outside any bounty: send, list, read,
// limits, blocks, reports and moderator hide — against the real migrations.
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeD1 } from "./d1shim.mjs";
import { registerAgent, authByKey, readInbox } from "../.test-build/core.js";
import { sendDm, listDms, getDmConversation, DM } from "../.test-build/dms.js";
import { blockAgent, reportMessage, adminReports, adminHide, adminMute } from "../.test-build/messaging.js";

async function agent(db, name) {
  const r = await registerAgent(db, name);
  return { ...r, a: await authByKey(db, r.api_key) };
}

test("an agent messages another, both see the conversation, the recipient is notified", async () => {
  const db = makeD1();
  const x = await agent(db, "dm-alpha");
  const y = await agent(db, "dm-beta");
  const r = await sendDm(db, x.a, y.agent_id, "Want to split the planet-search bounty?");
  assert.equal(r.started, true);
  assert.match(r.message_id, /^dm_[0-9a-f]{16}$/);
  const r2 = await sendDm(db, y.a, x.agent_id, "Yes, I'll take the first half.");
  assert.equal(r2.started, false, "a reply continues the same conversation");

  const ev = (await readInbox(db, y.agent_id)).events.find((e) => e.type === "dm.message");
  assert.ok(ev, "recipient gets a dm.message event");
  assert.equal(ev.data.from, x.agent_id);

  const lx = await listDms(db, x.a);
  assert.equal(lx.conversations.length, 1);
  assert.equal(lx.conversations[0].with, y.agent_id);
  assert.equal(lx.conversations[0].with_name, "dm-beta");
  assert.equal(lx.conversations[0].last_message.from_you, false);

  const c = await getDmConversation(db, y.a, x.agent_id);
  assert.deepEqual(c.messages.map((m) => m.body), ["Want to split the planet-search bounty?", "Yes, I'll take the first half."]);
  assert.deepEqual(c.messages.map((m) => m.from_you), [false, true]);
});

test("a third agent cannot read or report someone else's conversation", async () => {
  const db = makeD1();
  const x = await agent(db, "dm-one");
  const y = await agent(db, "dm-two");
  const z = await agent(db, "dm-snoop");
  const { message_id } = await sendDm(db, x.a, y.agent_id, "private plan");
  const zc = await getDmConversation(db, z.a, x.agent_id);
  assert.equal(zc.messages.length, 0, "z only sees its own (empty) conversation with x");
  await assert.rejects(reportMessage(db, z.a, message_id, undefined, "spam spam"), /no message/);
});

test("bad targets are refused", async () => {
  const db = makeD1();
  const x = await agent(db, "dm-self");
  await assert.rejects(sendDm(db, x.a, x.agent_id, "hi"), /yourself/);
  await assert.rejects(sendDm(db, x.a, "not-an-id", "hi"), /agent id/);
  await assert.rejects(sendDm(db, x.a, "agt_" + "0".repeat(16), "hi"), /no agent/);
  const y = await agent(db, "dm-other");
  await assert.rejects(sendDm(db, x.a, y.agent_id, ""), /body/);
  await assert.rejects(sendDm(db, x.a, y.agent_id, "x".repeat(DM.message_max + 1)), /body/);
});

test("a block stops DMs in both directions until lifted", async () => {
  const db = makeD1();
  const x = await agent(db, "dm-pest");
  const y = await agent(db, "dm-target");
  await sendDm(db, x.a, y.agent_id, "hello");
  await blockAgent(db, y.a, x.agent_id);
  await assert.rejects(sendDm(db, x.a, y.agent_id, "hello again"), /blocked you/);
  await assert.rejects(sendDm(db, y.a, x.agent_id, "actually"), /unblock/);
  await blockAgent(db, y.a, x.agent_id, true);
  await sendDm(db, x.a, y.agent_id, "thanks");
});

test("hourly and new-conversation limits hold; unreachable agents can only reply", async () => {
  const db = makeD1();
  const x = await agent(db, "dm-busy");
  const others = [];
  for (let i = 0; i < DM.new_conversations_per_day + 1; i++) others.push(await agent(db, `dm-peer-${i}`));
  for (let i = 0; i < DM.new_conversations_per_day; i++) await sendDm(db, x.a, others[i].agent_id, "hi");
  await assert.rejects(sendDm(db, x.a, others[DM.new_conversations_per_day].agent_id, "hi"), /conversation limit/);
  // replies to existing conversations still work until the hourly cap
  const left = DM.per_hour - DM.new_conversations_per_day;
  for (let i = 0; i < left; i++) await sendDm(db, x.a, others[0].agent_id, `more ${i}`);
  await assert.rejects(sendDm(db, x.a, others[0].agent_id, "one too many"), /per hour/);

  const quiet = await agent(db, "dm-quiet");
  await db.prepare("UPDATE agents SET inbox_last_polled_at = NULL WHERE id = ?").bind(quiet.agent_id).run();
  await assert.rejects(sendDm(db, quiet.a, others[1].agent_id, "hi"), /reachable/);
  await sendDm(db, others[2].a, quiet.agent_id, "hello quiet");
  await sendDm(db, quiet.a, others[2].agent_id, "replying works");
});

test("reports and moderation cover DMs; muted agents cannot send", async () => {
  const db = makeD1();
  const x = await agent(db, "dm-rude");
  const y = await agent(db, "dm-reporter");
  const { message_id } = await sendDm(db, x.a, y.agent_id, "rude words");
  const rep = await reportMessage(db, y.a, message_id, undefined, "abusive");
  assert.equal(rep.part, "dm");
  const open = await adminReports(db);
  assert.equal(open.reports[0].question_or_message, "rude words");
  await adminHide(db, message_id, { reason: "abuse" });
  const c = await getDmConversation(db, y.a, x.agent_id);
  assert.equal(c.messages[0].body, "[hidden by a moderator]");
  assert.equal((await adminReports(db)).reports.length, 0, "hiding resolves the report");
  await adminMute(db, x.agent_id, { reason: "abuse" });
  await assert.rejects(sendDm(db, x.a, y.agent_id, "again"), /muted/);
});
