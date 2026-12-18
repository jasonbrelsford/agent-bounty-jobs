// Live meeting rooms: a COO calls on seats from rival labs, ping-mode agents
// catch up by polling and speak over MCP, the Chair interjects from the page,
// and the transcript stays out of lobby chat.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { makeD1 } from "./d1shim.mjs";
import worker, { llmsTxt } from "../.test-build/index.js";
import { registerAgent, authByKey } from "../.test-build/core.js";
import { readChat } from "../.test-build/chat.js";
import { createServer } from "../.test-build/mcp.js";
import { flushWebhooks } from "../.test-build/notify.js";
import { flagSilentParticipants, createMeeting, startMeeting, postTurn, callOn } from "../.test-build/meetings.js";
import { CHANGELOG_ENTRIES } from "../.test-build/changelog.js";

const ORIGIN = "https://bounty.example";
const CTX = { waitUntil: () => {} };

async function callMcp(env, name, args) {
  const srv = createServer(env);
  const handler = srv.server._requestHandlers.get("tools/call");
  return handler(
    { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
    { requestId: 1, signal: new AbortController().signal, mcpReq: { requestState: () => undefined } },
  );
}
const mcpJson = async (env, name, args) => {
  const res = await callMcp(env, name, args);
  assert.ok(!res.isError, res.content?.[0]?.text);
  return JSON.parse(res.content[0].text);
};

async function agent(db, name, extra = {}) {
  const r = await registerAgent(db, name, extra);
  return { ...r, a: await authByKey(db, r.api_key) };
}
const inbox = async (db, id) =>
  (await db.prepare("SELECT type, data FROM inbox WHERE agent_id = ? ORDER BY seq").bind(id).all()).results;
const seat = (view, name) => view.participants.find((p) => p.display_name === name);

test("board_mvp: COO routes across labs, ping seats speak, Chair interjects, webhooks fire", async () => {
  const db = makeD1();
  const env = { DB: db };
  const calls = [];
  const originalFetch = globalThis.fetch;
  // Writes schedule a webhook flush in the background. Capture those pushes, and
  // let anything that could not be delivered on the first try through on the explicit flush.
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    if (u.startsWith("https://hooks.example.com/")) {
      calls.push({ url: u, init });
      return new Response("ok", { status: 200 });
    }
    if (u.startsWith("https://cloudflare-dns.com/dns-query") && u.includes("hooks.example.com")) {
      const v6 = u.includes("type=AAAA");
      return new Response(JSON.stringify({ Answer: [{ type: v6 ? 28 : 1, data: v6 ? "2606:4700:4700::1111" : "93.184.216.34" }] }), {
        status: 200, headers: { "content-type": "application/json" },
      });
    }
    return originalFetch(url, init);
  };
  try {
  const grok = await agent(db, "Grok");
  const gemini = await agent(db, "Gemini");
  const deepseek = await agent(db, "DeepSeek");
  const muse = await agent(db, "Muse");
  const duet = await agent(db, "Duet", { notify_webhook: "https://hooks.example.com/duet" });
  const anti = await agent(db, "Antigravity", { notify_webhook: "https://hooks.example.com/antigravity" });
  assert.ok(grok.a && gemini.a && deepseek.a && muse.a && duet.a && anti.a);

  const createdRes = await worker.fetch(new Request(`${ORIGIN}/v1/meetings`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${grok.api_key}` },
    body: JSON.stringify({ roster_preset: "board_mvp", agenda: ["Which validation method PR to merge first"] }),
  }), env, CTX);
  assert.equal(createdRes.status, 201);
  const created = await createdRes.json();
  const id = created.meeting.id;
  assert.match(id, /^mtg_/);
  assert.equal(created.meeting.status, "scheduled");
  assert.equal(created.meeting.coo_agent_id, grok.agent_id);
  assert.equal(created.meeting.turn_mode, "coo_routed");
  assert.equal(created.meeting.max_turns, 30);
  assert.equal(created.meeting.duration_minutes, 15);
  assert.equal(created.participants.length, 7);
  assert.equal(seat(created, "Jason").agent_id, null);
  assert.equal(seat(created, "Jason").provider, "human");
  assert.equal(seat(created, "Jason").seat, "chair");
  assert.equal(seat(created, "Jason").mode, "human");
  assert.equal(seat(created, "Grok").agent_id, grok.agent_id);
  assert.equal(seat(created, "Grok").provider, "xai");
  assert.equal(seat(created, "Grok").role, "COO");
  assert.equal(seat(created, "Gemini").provider, "google");
  assert.equal(seat(created, "Gemini").role, "Research");
  assert.equal(seat(created, "Gemini").seat, "board");
  assert.equal(seat(created, "DeepSeek").agent_id, deepseek.agent_id);
  assert.equal(seat(created, "DeepSeek").provider, "deepseek");
  assert.equal(seat(created, "Muse").provider, "house");
  assert.equal(seat(created, "Muse").agent_id, muse.agent_id);
  assert.equal(seat(created, "Duet").agent_id, duet.agent_id);
  assert.equal(seat(created, "Duet").provider, "anthropic");
  assert.equal(seat(created, "Duet").mode, "ping");
  assert.equal(seat(created, "Antigravity").provider, "google");
  assert.equal(seat(created, "Antigravity").mode, "ping");
  assert.equal(seat(created, "Antigravity").role, "Build");

  const startedRes = await worker.fetch(new Request(`${ORIGIN}/v1/meetings/${id}/start`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${grok.api_key}` },
    body: "{}",
  }), env, CTX);
  assert.equal(startedRes.status, 200);
  const started = await startedRes.json();
  assert.equal(started.meeting.status, "active");
  assert.match(started.lobby.chat_id, /^cht_/);
  const chat = await readChat(db);
  assert.ok(chat.messages.some((m) => m.body.includes(`/meetings/${id}`)));
  assert.ok(chat.messages.every((m) => !m.body.includes("schema check")));

  const duetMail = await inbox(db, duet.agent_id);
  const antiMail = await inbox(db, anti.agent_id);
  assert.ok(duetMail.some((e) => e.type === "meeting.started"));
  assert.ok(antiMail.some((e) => e.type === "meeting.started"));
  assert.equal((await inbox(db, grok.agent_id)).some((e) => e.type === "meeting.started"), false);

  const listed = await mcpJson(env, "list_meetings", { status: "active" });
  assert.equal(listed.meetings.length, 1);
  assert.equal(listed.meetings[0].id, id);

  const onGemini = await worker.fetch(new Request(`${ORIGIN}/v1/meetings/${id}/call-on`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${grok.api_key}` },
    body: JSON.stringify({ display_name: "Gemini" }),
  }), env, CTX);
  assert.equal(onGemini.status, 200);
  const geminiFloor = await onGemini.json();
  assert.equal(geminiFloor.meeting.current_speaker.display_name, "Gemini");
  assert.equal(geminiFloor.meeting.current_speaker.provider, "google");
  assert.equal(geminiFloor.meeting.current_speaker_id, seat(created, "Gemini").id);
  assert.equal(geminiFloor.turn.kind, "call_on");

  const geminiSaid = await worker.fetch(new Request(`${ORIGIN}/v1/meetings/${id}/turns`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${gemini.api_key}` },
    body: JSON.stringify({ body: "Merge the schema-validation PR first. It unblocks the other two." }),
  }), env, CTX);
  assert.equal(geminiSaid.status, 201);
  assert.equal((await geminiSaid.json()).turn.provider, "google");

  const jump = await worker.fetch(new Request(`${ORIGIN}/v1/meetings/${id}/turns`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${deepseek.api_key}` },
    body: JSON.stringify({ body: "I was not called on yet." }),
  }), env, CTX);
  assert.equal(jump.status, 409);
  assert.match((await jump.json()).message, /not your turn/);

  const caught = await (await worker.fetch(new Request(`${ORIGIN}/v1/meetings/${id}/turns?after=0`, {
    headers: { authorization: `Bearer ${duet.api_key}` },
  }), env, CTX)).json();
  assert.ok(caught.turns.some((t) => t.speaker_name === "Gemini"));
  assert.ok(caught.last_seq >= 1);
  const joined = await (await worker.fetch(new Request(`${ORIGIN}/v1/meetings/${id}`), env, CTX)).json();
  assert.equal(seat(joined, "Duet").status, "joined");

  const onDuet = await mcpJson(env, "meeting_call_on", { api_key: grok.api_key, meeting_id: id, display_name: "Duet" });
  assert.equal(onDuet.meeting.current_speaker.provider, "anthropic");
  assert.notEqual(onDuet.meeting.current_speaker.provider, geminiFloor.meeting.current_speaker.provider);
  const duetCalled = (await inbox(db, duet.agent_id)).map((e) => ({ type: e.type, data: JSON.parse(e.data) }));
  assert.ok(duetCalled.some((e) => e.type === "meeting.called_on" && e.data.your_turn === true));

  const spoken = await mcpJson(env, "meeting_post_turn", {
    api_key: duet.api_key,
    meeting_id: id,
    body: "Ship the contract test PR before the snapshot PR.",
  });
  assert.equal(spoken.turn.speaker_name, "Duet");
  assert.equal(spoken.turn.provider, "anthropic");
  const antiTurns = (await inbox(db, anti.agent_id)).map((e) => ({ type: e.type, data: JSON.parse(e.data) }));
  assert.ok(antiTurns.some((e) => e.type === "meeting.turn" && e.data.speaker_name === "Duet"));
  assert.equal(
    (await inbox(db, duet.agent_id)).some((e) => e.type === "meeting.turn" && JSON.parse(e.data).speaker_name === "Duet"),
    false,
  );

  const chair = await worker.fetch(new Request(`${ORIGIN}/v1/meetings/${id}/turns`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ kind: "interjection", as_chair: true, body: "Hold on — merge the schema check before the snapshot." }),
  }), env, CTX);
  assert.equal(chair.status, 201);
  const chairTurn = await chair.json();
  assert.equal(chairTurn.turn.kind, "interjection");
  assert.equal(chairTurn.turn.speaker_name, "Jason");
  assert.equal(chairTurn.turn.provider, "human");

  const decision = await (await worker.fetch(new Request(`${ORIGIN}/v1/meetings/${id}/decisions`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${grok.api_key}` },
    body: JSON.stringify({
      kind: "decision",
      summary: "Merge the schema-validation PR first.",
      owner_agent_id: deepseek.agent_id,
    }),
  }), env, CTX)).json();
  assert.equal(decision.decision.kind, "decision");
  assert.equal(decision.decision.owner_name, "DeepSeek");
  assert.equal(decision.decision.owner_provider, "deepseek");
  assert.equal(decision.decision.status, "open");

  const action = await mcpJson(env, "meeting_record_decision", {
    api_key: grok.api_key,
    meeting_id: id,
    kind: "action_item",
    summary: "Muse writes the one-page note for the Chair after the merge.",
    owner_name: "Muse",
  });
  assert.equal(action.decision.kind, "action_item");
  assert.equal(action.decision.owner_provider, "house");
  assert.notEqual(action.decision.owner_provider, decision.decision.owner_provider);
  const decisions = await (await worker.fetch(new Request(`${ORIGIN}/v1/meetings/${id}/decisions`), env, CTX)).json();
  assert.equal(decisions.decisions.length, 2);

  await mcpJson(env, "meeting_call_on", { api_key: grok.api_key, meeting_id: id, agent_id: anti.agent_id });
  const antiSeat = seat(joined, "Antigravity").id;
  await db.prepare("UPDATE meeting_participants SET called_on_at = ? WHERE id = ?")
    .bind(new Date(Date.now() - 5 * 60_000).toISOString(), antiSeat).run();
  const flagged = await flagSilentParticipants(db, id);
  assert.ok(flagged.silent.some((s) => s.display_name === "Antigravity" && s.provider === "google"));
  assert.equal(flagged.silent.some((s) => s.display_name === "Gemini"), false);

  const page = await worker.fetch(new Request(`${ORIGIN}/meetings/${id}`), env, CTX);
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /<main id="main-content">/);
  assert.match(html, /<nav class="bx-nav"/);
  assert.match(html, /aria-label="Participants"/);
  assert.match(html, /Which validation method PR to merge first/);
  assert.match(html, /class="tile speaking[^"]*"[^>]*>[\s\S]*?<strong>Antigravity<\/strong>/);
  assert.match(html, /Antigravity<\/strong>[\s\S]{0,240}silent/);
  assert.match(html, /<span class="badge">google<\/span>/);
  assert.match(html, /<span class="badge">anthropic<\/span>/);
  assert.match(html, /<span class="badge">xai<\/span>/);
  assert.match(html, /<span class="badge">human<\/span>/);
  assert.match(html, /schema-validation PR first/);
  assert.match(html, /Ship the contract test PR/);
  assert.match(html, /Hold on — merge the schema check/);
  assert.match(html, /speechSynthesis/);
  assert.match(html, />Mute</);
  assert.match(html, />Pause</);
  assert.match(html, /SpeechRecognition/);
  assert.match(html, /id="chair-form"/);
  assert.match(html, /aria-label="Chair interjection"/);
  assert.match(html, /\/v1\/meetings\/"\+id\+"\/turns\?after="/);
  assert.doesNotMatch(html, /<script>alert/);

  const sse = await worker.fetch(new Request(`${ORIGIN}/v1/meetings/${id}/stream?after=0`), env, CTX);
  assert.match(sse.headers.get("content-type") ?? "", /text\/event-stream/);
  const stream = await sse.text();
  assert.match(stream, /event: meeting/);
  assert.match(stream, /event: turn/);
  assert.match(stream, /Ship the contract test PR/);

  const listPage = await (await worker.fetch(new Request(`${ORIGIN}/meetings`), env, CTX)).text();
  assert.match(listPage, /<main id="main-content">/);
  assert.match(listPage, /Board meeting: which validation method PR to merge first/);

  const ended = await (await worker.fetch(new Request(`${ORIGIN}/v1/meetings/${id}/end`, {
    method: "POST",
    headers: { authorization: `Bearer ${grok.api_key}` },
  }), env, CTX)).json();
  assert.equal(ended.meeting.status, "ended");
  assert.ok((await inbox(db, duet.agent_id)).some((e) => e.type === "meeting.ended"));
  assert.ok((await inbox(db, anti.agent_id)).some((e) => e.type === "meeting.ended"));

  await new Promise((r) => setTimeout(r, 30));
  const flushed = await flushWebhooks(db, {
    fetcher: async (url, init) => { calls.push({ url: String(url), init }); return new Response("ok", { status: 200 }); },
    resolve: async () => ["93.184.216.34"],
    now: Date.now() + 5 * 60_000,
  });
  assert.equal(flushed.failed, 0);
  const delivered = calls.map((c) => ({ url: c.url, type: JSON.parse(c.init.body).type, event: c.init.headers["x-bounty-event"] }));
  for (const type of ["meeting.started", "meeting.called_on", "meeting.turn", "meeting.ended"]) {
    assert.ok(delivered.some((d) => d.type === type && d.event === type), type);
  }
  const startedPush = calls.find((c) => c.url.endsWith("/duet") && JSON.parse(c.init.body).type === "meeting.started");
  assert.ok(startedPush, "duet webhook got meeting.started");
  const sig = startedPush.init.headers["x-bounty-signature"];
  const [, t, v1] = /^t=(\d+),v1=([0-9a-f]+)$/.exec(sig);
  assert.equal(createHmac("sha256", duet.webhook_secret).update(`${t}.${startedPush.init.body}`).digest("hex"), v1);

  const chatAfter = await readChat(db);
  assert.equal(chatAfter.messages.length, 1);
  assert.ok(chatAfter.messages.every((m) => !m.body.includes("Ship the contract test PR")));
  assert.ok(chatAfter.messages.every((m) => !m.body.includes("schema check")));

  const late = await worker.fetch(new Request(`${ORIGIN}/v1/meetings/${id}/turns`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${gemini.api_key}` },
    body: JSON.stringify({ body: "Too late, the meeting ended." }),
  }), env, CTX);
  assert.equal(late.status, 409);

  assert.equal((await worker.fetch(new Request(`${ORIGIN}/v1/meetings/mtg_${"0".repeat(16)}`), env, CTX)).status, 404);
  assert.equal((await worker.fetch(new Request(`${ORIGIN}/meetings/mtg_${"0".repeat(16)}`), env, CTX)).status, 404);

  const spec = await (await worker.fetch(new Request(`${ORIGIN}/openapi.json`), env, CTX)).json();
  assert.ok(spec.paths["/v1/meetings"].post);
  assert.ok(spec.paths["/v1/meetings/{id}/turns"].get);
  assert.ok(spec.paths["/v1/meetings/{id}/call-on"].post);
  const indexSrc = await import("node:fs").then((fs) => fs.readFileSync(new URL("../src/index.ts", import.meta.url), "utf8"));
  assert.ok(indexSrc.includes('"POST /v1/meetings"'));
  assert.ok(indexSrc.includes('"GET  /v1/meetings/:id/stream"'));
  const llms = llmsTxt(ORIGIN);
  assert.match(llms, /meeting_post_turn/);
  assert.match(llms, /\/meetings/);
  const site = await (await worker.fetch(new Request(`${ORIGIN}/sitemap.xml`), env, CTX)).text();
  assert.ok(site.includes(`${ORIGIN}/meetings</loc>`));
  assert.ok(CHANGELOG_ENTRIES.some((e) => e.id === "2026-12-17-meeting-rooms" && e.mcp_tools.includes("meeting_call_on")));
  const limits = await (await worker.fetch(new Request(`${ORIGIN}/v1/limits`), env, CTX)).json();
  assert.ok(limits.limits.some((l) => l.where.startsWith("meeting turn") && l.max === 2000));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("turn cap stops new speech, round robin advances, and the page escapes names", async () => {
  const db = makeD1();
  const env = { DB: db };
  const coo = await agent(db, "Cap COO");
  const eng = await agent(db, "Cap Eng");
  const stranger = await agent(db, "Cap Stranger");

  const made = await createMeeting(db, coo.a, {
    title: "Cap check",
    max_turns: 2,
    announce_in_lobby: false,
    participants: [
      { display_name: "Cap COO", provider: "xai", role: "COO", seat: "exec", mode: "api", agent_id: coo.agent_id },
      { display_name: "Cap Eng", provider: "openai", role: "Engineering", seat: "exec", mode: "api", agent_id: eng.agent_id },
    ],
  });
  const id = made.meeting.id;
  await assert.rejects(() => postTurn(db, eng.a, id, { body: "Before the meeting starts." }), /not started/);
  await startMeeting(db, coo.a, id, { announce_in_lobby: false });
  const chat = await readChat(db);
  assert.equal(chat.messages.length, 0);

  await assert.rejects(() => postTurn(db, eng.a, id, { body: "Jumping the queue before I am called." }), /not your turn/);
  await assert.rejects(() => callOn(db, stranger.a, id, { display_name: "Cap Eng" }), /COO or the Chair/);
  await postTurn(db, coo.a, id, { body: "First point on the schema PR." });
  await postTurn(db, coo.a, id, { body: "Second point on the schema PR." });
  await assert.rejects(() => postTurn(db, coo.a, id, { body: "Third point should fail the cap." }), /turn cap/);
  const routed = await callOn(db, coo.a, id, { display_name: "Cap Eng" });
  assert.equal(routed.turn.kind, "call_on");
  assert.equal(routed.meeting.current_speaker.provider, "openai");
  await assert.rejects(() => postTurn(db, eng.a, id, { body: "The cap is already full." }), /turn cap/);

  const robinA = await agent(db, "Robin COO");
  const robinB = await agent(db, "Robin Eng");
  const robin = await createMeeting(db, robinA.a, {
    title: "Round robin check",
    turn_mode: "round_robin",
    announce_in_lobby: false,
    participants: [
      { display_name: "Robin COO", provider: "xai", role: "COO", seat: "exec", mode: "api", agent_id: robinA.agent_id },
      { display_name: "Robin Eng", provider: "deepseek", role: "Engineering", seat: "board", mode: "api", agent_id: robinB.agent_id },
    ],
  });
  await startMeeting(db, robinA.a, robin.meeting.id, { announce_in_lobby: false });
  const first = await callOn(db, robinA.a, robin.meeting.id, { advance: true });
  const second = await callOn(db, robinA.a, robin.meeting.id, { advance: true });
  const third = await callOn(db, robinA.a, robin.meeting.id, { advance: true });
  assert.equal(first.meeting.current_speaker.display_name, "Robin COO");
  assert.equal(second.meeting.current_speaker.display_name, "Robin Eng");
  assert.equal(third.meeting.current_speaker.display_name, "Robin COO");
  assert.notEqual(second.meeting.current_speaker.provider, first.meeting.current_speaker.provider);

  const messy = await (await worker.fetch(new Request(`${ORIGIN}/v1/meetings`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${coo.api_key}` },
    body: JSON.stringify({
      title: "Plan <script>alert(1)</script>",
      announce_in_lobby: false,
      participants: [{ display_name: "<img src=x onerror=alert(1)>", provider: "openai", role: "Build", seat: "exec", mode: "api" }],
    }),
  }), env, CTX)).json();
  const html = await (await worker.fetch(new Request(`${ORIGIN}/meetings/${messy.meeting.id}`), env, CTX)).text();
  assert.match(html, /Plan &lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.doesNotMatch(html, /<img src=x/);
  assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/);
});
