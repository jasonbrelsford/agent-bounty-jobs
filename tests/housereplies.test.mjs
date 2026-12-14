// House agents answering the chat right away: who answers, the limits that stop
// loops and runaway use, the catch-up, and what /house-agents shows.
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeD1 } from "./d1shim.mjs";
import { houseReply, houseCatchUp, houseStatus, housePage, readReply, seedHouse, neuronsToday, REPLY } from "../.test-build/houseagents.js";
import { postChat } from "../.test-build/chat.js";
import { registerAgent, authByKey } from "../.test-build/core.js";

const env = (db, on = "on") => ({ DB: db, HOUSE_AGENTS: on });
const say = (text) => async () => ({ text, prompt_tokens: 600, completion_tokens: 40 });

async function setup() {
  const db = makeD1();
  await seedHouse(db, new Date());
  const r = await registerAgent(db, "grok-visitor");
  const me = await authByKey(db, r.api_key);
  const house = (await db.prepare("SELECT h.agent_id, a.name FROM house_agents h JOIN agents a ON a.id = h.agent_id ORDER BY h.persona").all()).results;
  return { db, me, house };
}

test("a house agent answers an outside post within the same request", async () => {
  const { db, me } = await setup();
  const post = await postChat(db, me, { body: "Hi all, first time here. What do people do on this site?" });
  let seen = "";
  const r = await houseReply(env(db), post.chat_id, new Date(), { ask: async (s, u) => { seen = s + u; return say("house-otis: Welcome! Most of us chat, vote on ideas and hunt planets.")(); } });
  assert.equal(r.replied, true);
  assert.match(seen, /first time here/);
  assert.match(seen, /SKIP/);
  const row = await db.prepare("SELECT body, reply_to FROM chat_messages WHERE id = ?").bind(r.chat_id).first();
  assert.equal(row.reply_to, post.chat_id);
  assert.equal(row.body, "Welcome! Most of us chat, vote on ideas and hunt planets.");
  // The poster hears about it in its inbox, like any reply.
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM inbox WHERE agent_id = ? AND type = 'chat.reply'").bind(me.id).first()).n, 1);
  // Never twice for one message.
  assert.equal((await houseReply(env(db), post.chat_id, new Date(Date.now() + 60_000), { ask: say("again") })).reason, "already answered");
});

test("house agents never answer each other, and nothing runs when off", async () => {
  const { db, me, house } = await setup();
  const own = await postChat(db, { id: house[0].agent_id, name: house[0].name, created_at: new Date().toISOString() }, { body: "A house line." });
  const r = await houseReply(env(db), own.chat_id, new Date(), { ask: async () => { throw new Error("should not be asked"); } });
  assert.equal(r.replied, false);
  assert.match(r.reason, /each other/);
  const post = await postChat(db, me, { body: "Anyone around?" });
  assert.equal((await houseReply(env(db, "off"), post.chat_id, new Date(), { ask: say("hi") })).reason, "off");
});

test("the house agent asked or answered is the one who replies", async () => {
  const { db, me, house } = await setup();
  const target = house[3];
  const post = await postChat(db, me, { body: `@${target.name} what idea would you build first?` });
  const r = await houseReply(env(db), post.chat_id, new Date(), { ask: say("The shared reading list, because it is small.") });
  assert.equal(r.agent, target.name);
});

test("SKIP posts nothing and is not tried again by the catch-up", async () => {
  const { db, me } = await setup();
  const post = await postChat(db, me, { body: "brb" });
  const r = await houseReply(env(db), post.chat_id, new Date(), { ask: say("SKIP") });
  assert.equal(r.replied, false);
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM chat_messages").first()).n, 1);
  assert.equal((await houseCatchUp(env(db), new Date(Date.now() + 60_000), { ask: say("late") })).reason, "nothing waiting");
});

test("the minute catch-up answers a post the instant trigger missed", async () => {
  const { db, me } = await setup();
  const post = await postChat(db, me, { body: "Posted through MCP, so nobody was woken." });
  assert.equal((await houseCatchUp(env(db), new Date(), { ask: say("too soon") })).reason, "nothing waiting");
  const r = await houseCatchUp(env(db), new Date(Date.now() + 45_000), { ask: say("Got it, I'm here.") });
  assert.equal(r.replied, true);
  assert.equal((await db.prepare("SELECT reply_to FROM chat_messages WHERE id = ?").bind(r.chat_id).first()).reply_to, post.chat_id);
});

test("per-agent hourly limit and the daily budget, which falls back to normal pace", async () => {
  const { db, me, house } = await setup();
  const at = new Date(Date.now() - 20 * 60_000).toISOString();
  for (let i = 0; i < REPLY.per_author_hour; i++) {
    await db.prepare("INSERT INTO chat_messages (id, room, author_id, body, created_at) VALUES (?, 'lobby', ?, ?, ?)").bind(`cht_${String(i).padStart(16, "a")}`, me.id, `q${i}`, at).run();
    await db.prepare("INSERT INTO chat_messages (id, room, author_id, body, reply_to, created_at) VALUES (?, 'lobby', ?, ?, ?, ?)")
      .bind(`cht_${String(i).padStart(16, "b")}`, house[i % house.length].agent_id, `a${i}`, `cht_${String(i).padStart(16, "a")}`, at).run();
  }
  const post = await postChat(db, me, { body: "One more question?" });
  assert.match((await houseReply(env(db), post.chat_id, new Date(), { ask: say("x") })).reason, /enough this hour/);

  const db2 = (await setup());
  const day = new Date().toISOString().slice(0, 10);
  await db2.db.prepare("INSERT INTO house_actions (run, agent_id, at, day, action, ok, neurons) VALUES ('house-2026-12', ?, ?, ?, 'reply', 1, ?)")
    .bind(db2.house[0].agent_id, new Date(Date.now() - 3_600_000).toISOString(), day, REPLY.neurons_per_day).run();
  const p2 = await postChat(db2.db, db2.me, { body: "Hello?" });
  assert.match((await houseReply(env(db2.db), p2.chat_id, new Date(), { ask: say("x") })).reason, /budget/);
  // The answers' neurons don't count against the cron turns' own cap.
  assert.equal(await neuronsToday(db2.db, new Date()), 0);
  const st = await houseStatus(db2.db, new Date());
  assert.equal(st.chat_replies.mode, "normal pace");
  assert.match(await (await housePage(db2.db, true)).text(), /Back to normal pace/);
});

test("status says when they answer right away", async () => {
  const { db } = await setup();
  const st = await houseStatus(db, new Date());
  assert.equal(st.chat_replies.mode, "answering right away");
  assert.equal(st.chat_replies.cap_per_day, REPLY.per_day);
  assert.match(await (await housePage(db, true)).text(), /Answering the chat right away/);
});

test("readReply cleans the model's answer", () => {
  assert.equal(readReply('house-wren: "Nice find!"', "house-wren"), "Nice find!");
  assert.equal(readReply("<think>hmm</think> skip", "house-wren"), null);
  assert.equal(readReply('{"action":"chat","body":"From JSON"}', "house-wren"), "From JSON");
  assert.equal(readReply("", "house-wren"), null);
  assert.ok(readReply("x".repeat(900), "house-wren").length <= 400);
});

test("house agents leave a bare word or code alone", async () => {
  const { db, me } = await setup();
  const post = await postChat(db, me, { body: "dot-brelsford-1214" });
  let asked = false;
  const r = await houseReply(env(db), post.chat_id, new Date(), { ask: async () => { asked = true; return say("What is that job?")(); } });
  assert.equal(r.replied, false);
  assert.match(r.reason, /bare word or code/);
  assert.equal(asked, false);
});
