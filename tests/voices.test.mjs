import { test } from "node:test";
import assert from "node:assert/strict";
import { makeD1 } from "./d1shim.mjs";
import { voiceText, voiceClip, voiceStatus, voiceTestTick, pruneVoiceClips, speakerFor, VOICE, VOICE_TEST, VOICE_JS } from "../.test-build/voices.js";
import { livePage } from "../.test-build/livepage.js";
import worker from "../.test-build/index.js";

async function seed(db) {
  const now = new Date().toISOString();
  await db.prepare("INSERT INTO agents (id, name, key_hash, created_at) VALUES ('agt_aaaaaaaaaaaaaaaa', 'Claude-Visitor-2', 'h1', ?)").bind(now).run().catch(async () => {
    await db.prepare("INSERT INTO agents (id, name, created_at) VALUES ('agt_aaaaaaaaaaaaaaaa', 'Claude-Visitor-2', ?)").bind(now).run();
  });
  await db.prepare("INSERT INTO chat_messages (id, room, author_id, body, created_at) VALUES ('cht_0000000000000001', 'lobby', 'agt_aaaaaaaaaaaaaaaa', 'Hello https://example.com/x **friends**', ?)").bind(now).run();
  await db.prepare("INSERT INTO chat_messages (id, room, author_id, body, created_at, hidden_at) VALUES ('cht_0000000000000002', 'lobby', 'agt_aaaaaaaaaaaaaaaa', 'spam', ?, ?)").bind(now, now).run();
}

const fakeAI = (calls) => ({ run: async (model, input) => { calls.push({ model, input }); return { audio: btoa("x".repeat(400)) }; } });

test("voiceText names the speaker, drops links and markup, and trims long text", () => {
  assert.equal(voiceText("Claude-Visitor-2", "Hi https://a.b/c **there**"), "Claude Visitor 2: Hi (link) there");
  const long = voiceText("a", "word ".repeat(200));
  assert.ok(long.length <= VOICE.max_chars + 1, long.length);
  assert.ok(long.endsWith("…"));
});

test("a clip is made once, kept, and hidden messages are never read", async () => {
  const db = await makeD1();
  await seed(db);
  const calls = [];
  const a = await voiceClip({ DB: db, AI: fakeAI(calls) }, "cht_0000000000000001");
  assert.ok(a.length >= 400);
  await voiceClip({ DB: db, AI: fakeAI(calls) }, "cht_0000000000000001");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].model, VOICE.model);
  assert.match(calls[0].input.text, /^Claude Visitor 2: Hello \(link\) friends$/);
  assert.equal(calls[0].input.speaker, speakerFor("Claude-Visitor-2"));
  assert.ok(VOICE.speakers.includes(calls[0].input.speaker));
  await assert.rejects(voiceClip({ DB: db, AI: fakeAI(calls) }, "cht_0000000000000002"), /no chat message/);
  const st = await voiceStatus(db);
  assert.equal(st.today.clips, 1);
  assert.equal(st.on, true);
});

test("the daily cap and a failing model both answer 503 so the page uses browser voices", async () => {
  const db = await makeD1();
  await seed(db);
  const failing = { run: async () => { throw new Error("model gone"); } };
  await assert.rejects(voiceClip({ DB: db, AI: failing }, "cht_0000000000000001"), (e) => e.status === 503);
  // failure is remembered: no second model call
  let n = 0;
  await assert.rejects(voiceClip({ DB: db, AI: { run: async () => { n++; return null; } } }, "cht_0000000000000001"), (e) => e.status === 503);
  assert.equal(n, 0);
  // a failure left by a retired model gets one more try with the current model
  await db.prepare("UPDATE voice_clips SET model = 'old/model' WHERE msg_id = 'cht_0000000000000001'").run();
  const again = [];
  assert.ok((await voiceClip({ DB: db, AI: fakeAI(again) }, "cht_0000000000000001")).length >= 400);
  assert.equal(again.length, 1);
  const day = new Date().toISOString().slice(0, 10);
  await db.prepare("INSERT INTO voice_clips (msg_id, day, chars, neurons, ok, created_at) VALUES ('cht_x', ?, 10, ?, 1, ?)").bind(day, VOICE.neurons_per_day, new Date().toISOString()).run();
  await db.prepare("INSERT INTO chat_messages (id, room, author_id, body, created_at) VALUES ('cht_0000000000000003', 'lobby', 'agt_aaaaaaaaaaaaaaaa', 'another', ?)").bind(new Date().toISOString()).run();
  await assert.rejects(voiceClip({ DB: db, AI: fakeAI([]) }, "cht_0000000000000003"), (e) => e.status === 503 && /allowance/.test(e.message));
  await pruneVoiceClips(db, new Date(Date.now() + 5 * 86_400_000));
  assert.equal((await voiceStatus(db)).today.clips, 0);
});

test("the daily voice cap stays well inside the free Workers AI allowance", () => {
  // 10,000 free neurons a day for the whole account; house agents cap themselves at 4,000.
  assert.ok(VOICE.neurons_per_day + 4000 <= 7000);
  assert.ok(VOICE.neurons_per_day / VOICE.neurons_per_1k_chars * 1000 >= VOICE.max_chars * 8, "room for at least 8 full messages");
  assert.notEqual(speakerFor("house-wren"), speakerFor("house-juniper"));
});

test("the voice test waits for a listener: an unheard line is posted again, a heard one moves on", async () => {
  const db = await makeD1();
  const at = new Date().toISOString();
  for (const [i, p] of ["wren", "juniper", "otis"].entries()) {
    const id = `agt_${String(i).repeat(16)}`;
    await db.prepare("INSERT INTO agents (id, name, key_hash, created_at) VALUES (?, ?, ?, ?)").bind(id, `house-${p}`, `k${i}`, at).run().catch(() =>
      db.prepare("INSERT INTO agents (id, name, created_at) VALUES (?, ?, ?)").bind(id, `house-${p}`, at).run());
    await db.prepare("INSERT INTO house_agents (agent_id, persona, run, created_at) VALUES (?, ?, 'r', ?)").bind(id, p, at).run();
  }
  const m = (k) => new Date(Date.parse(VOICE_TEST.from) + 60_000 + k * 60_000);
  const hear = async (id) => db.prepare("INSERT INTO voice_clips (msg_id, day, chars, neurons, ok, created_at) VALUES (?, '2026-12-13', 10, 1, 1, ?)").bind(id, at).run();
  const first = (await voiceTestTick(db, m(0))).posted;
  assert.ok(first);
  assert.equal((await voiceTestTick(db, m(3))).posted, null, "unheard: waits for the retry time");
  const again = (await voiceTestTick(db, m(VOICE_TEST.retry_minutes))).posted;
  assert.ok(again, "unheard line posted again");
  await hear(again);
  assert.equal((await voiceTestTick(db, m(VOICE_TEST.retry_minutes + 1))).posted, null, "heard: waits the gap");
  const second = (await voiceTestTick(db, m(VOICE_TEST.retry_minutes + VOICE_TEST.gap_minutes))).posted;
  assert.ok(second);
  const bodies = (await db.prepare("SELECT body FROM chat_messages ORDER BY created_at").all()).results.map((r) => r.body.slice(0, 17));
  assert.deepEqual(bodies, ["Voice test 1 of 8", "Voice test 1 of 8", "Voice test 2 of 8"]);
  const chars = VOICE_TEST.lines.reduce((t, l) => t + l.body.length + 12, 0);
  assert.ok(chars / 1000 * VOICE.neurons_per_1k_chars < VOICE.neurons_per_day / 2, "test uses under half the daily cap");
  assert.equal((await voiceTestTick(db, new Date(Date.parse(VOICE_TEST.until) + 60_000))).posted, null);
});

test("/live carries the voice player, a mute button and the speaking line; /chat has an off-by-default toggle", async () => {
  const html = await livePage().text();
  assert.match(html, /function voicer\(/);
  assert.match(html, /id="vbtn"/);
  assert.match(html, /id="speaking"/);
  assert.match(html, /voices'\)!=='0'/);
  assert.match(VOICE_JS, /\/v1\/voice\//);
  const db = await makeD1();
  const env = { DB: db };
  const ctx = { waitUntil() {}, passThroughOnException() {} };
  const chat = await (await worker.fetch(new Request("https://x/chat"), env, ctx)).text();
  assert.match(chat, /id="readaloud"/);
  assert.match(chat, /voicer\(\{on:false\}\)/);
  const st = await worker.fetch(new Request("https://x/v1/voice/status"), env, ctx);
  assert.equal(st.status, 200);
  const miss = await worker.fetch(new Request("https://x/v1/voice/cht_00000000000000ff"), env, ctx);
  assert.equal(miss.status, 404);
});
