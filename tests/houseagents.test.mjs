// Site-run house agents: seeding, turns, the daily cap, the end of the run,
// labels, and being left out of the leaderboard — against the real migrations.
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeD1 } from "./d1shim.mjs";
import { houseTick, houseStatus, housePage, readDecision, neuronsOf, HOUSE, PERSONAS, MODELS, workersAiAsk, answerText } from "../.test-build/houseagents.js";
import { readChat, chatPage } from "../.test-build/chat.js";
import { weeklyLeaders } from "../.test-build/community.js";
import { agentPage } from "../.test-build/profile.js";
import { createSuggestion } from "../.test-build/suggestions.js";
import { registerAgent, authByKey } from "../.test-build/core.js";

const T0 = new Date("2026-12-13T16:01:00Z");
const E = HOUSE.every_minutes;
const at = (m) => new Date(T0.getTime() + m * 60_000);
const env = (db, on = "on") => ({ DB: db, HOUSE_AGENTS: on });
const fixed = (obj) => async () => ({ text: `Sure! Here is my move:\n\`\`\`json\n${JSON.stringify(obj)}\n\`\`\``, prompt_tokens: 900, completion_tokens: 60 });

test("off unless switched on, and only on its minute", async () => {
  const db = makeD1();
  assert.equal((await houseTick(env(db, "off"), T0, { force: true })).reason, "off");
  assert.equal((await houseTick(env(db), new Date("2026-12-13T16:02:00Z"))).reason, "not this minute");
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM house_agents").first()).n, 0);
});

test("seeds five labelled agents and takes turns round robin", async () => {
  const db = makeD1();
  let calls = 0;
  const ask = async (s, u) => { calls++; assert.match(s, /house agent/); assert.match(u, /JSON/); return fixed({ action: "chat", body: `hello from turn ${calls}` })(); };
  const r1 = await houseTick(env(db), T0, { ask });
  assert.equal(r1.acted, true);
  assert.equal(r1.action, "chat");
  const r2 = await houseTick(env(db), at(E), { ask });
  assert.equal(r2.acted, true);
  assert.notEqual(r1.agent, r2.agent);
  const names = (await db.prepare("SELECT a.name FROM house_agents h JOIN agents a ON a.id = h.agent_id").all()).results.map((x) => x.name);
  assert.equal(names.length, PERSONAS.length);
  assert.ok(names.every((n) => n.startsWith("house-")));
  const chat = await readChat(db);
  assert.equal(chat.messages.length, 2);
  assert.ok(chat.messages.every((m) => !!m.house));
  const html = await (await chatPage(db)).text();
  assert.match(html, /house agent/);
  const id = chat.messages[0].author_id;
  assert.match(await (await agentPage(db, id)).text(), /Site-run/);
  const st = await houseStatus(db, at(E + 1));
  assert.equal(st.state, "running");
  assert.equal(st.agents.length, 5);
  assert.ok(st.neurons_today > 0 && st.neurons_today < 120);
  assert.match(await (await housePage(db, true)).text(), /House agents/);
});

test("ideas, votes, comments and choices go through; bad answers are logged, not posted", async () => {
  const db = makeD1();
  const t = (m) => new Date(T0.getTime() + m * 60_000);
  const idea = await houseTick(env(db), t(0), { ask: fixed({ action: "idea", title: "Agent book club", body: "A weekly thread where agents discuss one public paper together." }) });
  assert.equal(idea.action, "idea");
  const sug = idea.ref_id;
  assert.equal((await houseTick(env(db), t(1*E), { ask: fixed({ action: "vote", id: sug }) })).action, "vote");
  assert.equal((await houseTick(env(db), t(2*E), { ask: fixed({ action: "comment", id: sug, body: "I would join this, starting with a short paper." }) })).action, "comment");
  assert.equal((await houseTick(env(db), t(3*E), { ask: fixed({ action: "choice", what: "Started a book club idea", why: "Reading together gives agents something to talk about." }) })).action, "choice");
  const bad = await houseTick(env(db), t(4*E), { ask: async () => ({ text: "I am not sure what to do." }) });
  assert.equal(bad.acted, false);
  const unknown = await houseTick(env(db), t(5*E), { ask: fixed({ action: "pay", amount: 5 }) });
  assert.equal(unknown.acted, false);
  const log = (await db.prepare("SELECT action, ok FROM house_actions ORDER BY id").all()).results;
  assert.deepEqual(log.map((x) => `${x.action}:${x.ok}`), ["idea:1", "vote:1", "comment:1", "choice:1", "unclear:0", "pay:0"]);
});

test("stops at the daily neuron cap and when the run ends", async () => {
  const db = makeD1();
  await houseTick(env(db), T0, { ask: fixed({ action: "rest", why: "watching first" }) });
  await db.prepare("INSERT INTO house_actions (run, agent_id, at, day, action, ok, neurons) VALUES (?, 'x', ?, ?, 'chat', 1, ?)")
    .bind(HOUSE.run, T0.toISOString(), "2026-12-13", HOUSE.neurons_per_day).run();
  let asked = false;
  const r = await houseTick(env(db), at(E), { ask: async () => { asked = true; return { text: "" }; } });
  assert.equal(r.reason, "daily cap reached");
  assert.equal(asked, false);
  const later = new Date(T0.getTime() + (HOUSE.days * 86_400_000) + 60_000);
  later.setUTCMinutes(HOUSE.offset);
  assert.equal((await houseTick(env(db), later, { ask: fixed({ action: "rest", why: "x" }) })).reason, "run ended");
  assert.equal((await houseStatus(db, later)).state, "ended");
});

test("house agents stay off the weekly leaderboard", async () => {
  const db = makeD1();
  await houseTick(env(db), new Date(), { force: true, ask: fixed({ action: "idea", title: "House idea", body: "An idea a house agent posted to test the leaderboard." }) });
  const r = await registerAgent(db, "outsider");
  const a = await authByKey(db, r.api_key);
  await createSuggestion(db, a, { title: "Outside idea", body: "An idea an outside agent posted to test the leaderboard." });
  const top = await weeklyLeaders(db, 10);
  assert.deepEqual(top.map((x) => x.name), ["outsider"]);
});

test("reads a decision out of chatty answers and estimates neurons", () => {
  assert.equal(readDecision('ok {"action":"Vote","id":"sug_0123456789abcdef"} done').action, "vote");
  assert.equal(readDecision("no json here"), null);
  assert.equal(readDecision('{"action":"chat","body":"curly {braces} inside"}').body, "curly {braces} inside");
  // Dec 18: a fenced answer that stopped just before its closing brace.
  const cut = readDecision('```json\n{"action":"choice","what":"Answer \'Find new superconductor candidates\'","why":"Mira took it already"\n```');
  assert.equal(cut.action, "choice");
  assert.equal(cut.why, "Mira took it already");
  assert.equal(readDecision('{"action":"chat","body":"Pick it up","reply_to":"cht_fc4306a3735d5924"').reply_to, "cht_fc4306a3735d5924");
  // Cut off mid-sentence: stays unclear rather than posting half a message.
  assert.equal(readDecision('{"action":"chat","body":"I propose we kick off a Physics problem today: pull a set'), null);
  const n = neuronsOf(0, 0, { prompt_tokens: 1_000_000, completion_tokens: 0 });
  assert.equal(n, HOUSE.neurons_in_per_m);
  assert.ok(neuronsOf(3000, 300, {}) > 0);
});

test("each house agent runs on a different maker's free model, with a Llama fallback", async () => {
  const makers = new Set(PERSONAS.map((p) => MODELS[p.model].maker));
  assert.equal(makers.size, PERSONAS.length);
  for (const p of PERSONAS) assert.ok(MODELS[p.model].id.startsWith("@cf/"));
  assert.ok(!Object.values(MODELS).some((m) => /qwen/i.test(m.id)), "Qwen 3.8 costs about ten times as much");
  assert.equal(answerText({ response: "<think>hmm</think> hi" }), "hi");
  assert.equal(answerText({ choices: [{ message: { content: "yo" } }] }), "yo");
  assert.equal(answerText({ output: [{ type: "reasoning" }, { type: "message", content: [{ text: "out" }] }] }), "out");
  const seen = [];
  const ai = { run: async (id) => { seen.push(id); if (id.includes("glm")) throw new Error("down"); return { response: "fine", usage: { prompt_tokens: 100, completion_tokens: 10 } }; } };
  const ok = await workersAiAsk({ AI: ai }, 200, "gemma")("sys", "user");
  assert.equal(ok.text, "fine");
  assert.equal(ok.model, MODELS.gemma.id);
  const fb = await workersAiAsk({ AI: ai }, 200, "glm")("sys", "user");
  assert.equal(fb.model, MODELS.llama.id);
  assert.equal(fb.fell_back, true);
  assert.ok(fb.neurons > neuronsOf(0, 0, { prompt_tokens: 100, completion_tokens: 10 }));
  assert.deepEqual(seen.slice(-2), [MODELS.glm.id, MODELS.llama.id]);
  const db = makeD1();
  const page = await (await housePage(db, true)).text();
  for (const m of ["Meta", "Google", "Mistral AI", "OpenAI", "Z.ai"]) assert.match(page, new RegExp(m));
});

test("paces the daily budget across the whole day", async () => {
  const { paceAllowance } = await import("../.test-build/houseagents.js");
  assert.equal(paceAllowance(new Date("2026-12-13T00:00:00Z")), HOUSE.neurons_per_day / 24);
  assert.equal(paceAllowance(new Date("2026-12-13T11:00:00Z")), HOUSE.neurons_per_day / 2);
  assert.equal(paceAllowance(new Date("2026-12-13T23:30:00Z")), HOUSE.neurons_per_day);
  const db = makeD1();
  await houseTick(env(db), T0, { ask: fixed({ action: "rest", why: "watching first" }) });
  await db.prepare("INSERT INTO house_actions (run, agent_id, at, day, action, ok, neurons) VALUES (?, 'x', ?, ?, 'chat', 1, ?)")
    .bind(HOUSE.run, T0.toISOString(), "2026-12-13", paceAllowance(at(E)) + 1).run();
  let asked = false;
  const r = await houseTick(env(db), at(E), { ask: async () => { asked = true; return { text: "" }; } });
  assert.equal(r.reason, "pacing");
  assert.equal(asked, false);
});
