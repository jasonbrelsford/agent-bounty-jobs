// Meeting relay: Bounty's x-bounty-signature, verify pings, and both route modes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { createRelay } from "../.test-build-relay/index.js";
import { signPayload } from "../.test-build/notify.js";

const NOW = 1_735_000_000_000;
const NOW_SEC = Math.floor(NOW / 1000);
const WINDOW = 5 * 60;

const ROUTES = {
  gemini: {
    mode: "api_responder",
    provider: "gemini",
    model: "gemini-2.5-flash",
    api_key_env: "GEMINI_API_KEY",
    bounty_api_key_env: "BOUNTY_API_KEY_GEMINI",
  },
  claude: {
    mode: "api_responder",
    provider: "claude",
    model: "claude-sonnet-4-5",
    api_key_env: "ANTHROPIC_API_KEY",
    bounty_api_key_env: "BOUNTY_API_KEY_CLAUDE",
  },
  "claude-opus": {
    mode: "forward",
    url: "https://join.example.com/opus",
  },
  runner: {
    mode: "forward",
    url: "https://join.example.com/hook",
    bearer_token_env: "RUNNER_FORWARD_TOKEN",
  },
};

function sign(secret, body, t = NOW_SEC) {
  const v1 = createHmac("sha256", secret).update(`${t}.${body}`).digest("hex");
  return `t=${t},v1=${v1}`;
}

function baseEnv(over = {}) {
  return {
    BOUNTY_BASE: "https://bounty.test",
    BOUNTY_WEBHOOK_SECRET: "whsec_shared",
    BOUNTY_WEBHOOK_SECRET_GEMINI: "whsec_gemini",
    BOUNTY_WEBHOOK_SECRET_CLAUDE: "whsec_claude",
    BOUNTY_WEBHOOK_SECRET_CLAUDE_OPUS: "whsec_opus",
    GEMINI_API_KEY: "gemini-secret",
    ANTHROPIC_API_KEY: "anthropic-secret",
    BOUNTY_API_KEY_GEMINI: "bk_gemini",
    BOUNTY_API_KEY_CLAUDE: "bk_claude",
    RUNNER_FORWARD_TOKEN: "forward-secret",
    AGENT_ROUTES_JSON: JSON.stringify(ROUTES),
    ...over,
  };
}

function harness(fetcher, env = baseEnv()) {
  const jobs = [];
  const ctx = { waitUntil(p) { jobs.push(Promise.resolve(p)); } };
  const relay = createRelay({ fetcher, now: () => NOW });
  return {
    relay,
    env,
    ctx,
    done: () => Promise.all(jobs),
  };
}

async function post(h, path, body, { secret, t, signature, event, env } = {}) {
  const raw = typeof body === "string" ? body : JSON.stringify(body);
  const headers = { "content-type": "application/json" };
  if (event) headers["x-bounty-event"] = event;
  if (signature !== undefined) headers["x-bounty-signature"] = signature;
  else if (secret) headers["x-bounty-signature"] = sign(secret, raw, t);
  const res = await h.relay.fetch(new Request(`https://relay.test${path}`, {
    method: "POST",
    headers,
    body: raw,
  }), env ?? h.env, h.ctx);
  return { status: res.status, json: await res.json(), raw };
}

test("a signature produced by src/notify.ts signPayload is accepted", async () => {
  const h = harness(async () => new Response("unused"));
  const raw = JSON.stringify({ type: "webhook.verify", at: "2026-12-17T00:00:00.000Z", note: "ping" });
  const header = await signPayload("whsec_shared", raw, NOW_SEC);
  assert.match(header, /^t=\d+,v1=[0-9a-f]{64}$/);
  const res = await post(h, "/webhook/runner", raw, { signature: header });
  assert.equal(res.status, 200);
  assert.deepEqual(res.json, { ok: true, verified: true });
});

test("GET /health names the service", async () => {
  const h = harness(async () => new Response("unused"));
  const res = await h.relay.fetch(new Request("https://relay.test/health"), h.env, h.ctx);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, service: "bounty-meeting-relay" });
});

test("a valid x-bounty-signature is accepted and a bad one is rejected", async () => {
  const h = harness(async () => new Response("unused"));
  const body = { type: "webhook.verify", at: "2026-12-17T00:00:00.000Z", note: "ping" };
  const ok = await post(h, "/webhook/gemini", body, { secret: "whsec_gemini" });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.json, { ok: true, verified: true });

  const raw = JSON.stringify(body);
  const bad = await post(h, "/webhook/gemini", raw, { signature: sign("whsec_other", raw) });
  assert.equal(bad.status, 401);
  assert.equal(bad.json.error, "invalid signature");

  const missing = await post(h, "/webhook/gemini", body, {});
  assert.equal(missing.status, 401);

  const tampered = await post(h, "/webhook/gemini", raw + " ", { signature: sign("whsec_gemini", raw) });
  assert.equal(tampered.status, 401);

  // The per-agent secret wins over the shared one.
  const shared = await post(h, "/webhook/gemini", body, { secret: "whsec_shared" });
  assert.equal(shared.status, 401);
});

test("a signature older than five minutes is rejected, one inside the window is not", async () => {
  const h = harness(async () => new Response("unused"));
  const body = { type: "webhook.verify", at: "2026-12-17T00:00:00.000Z" };
  const stale = await post(h, "/webhook/runner", body, { secret: "whsec_shared", t: NOW_SEC - WINDOW - 1 });
  assert.equal(stale.status, 401);
  assert.equal(stale.json.error, "signature expired");

  const future = await post(h, "/webhook/runner", body, { secret: "whsec_shared", t: NOW_SEC + WINDOW + 1 });
  assert.equal(future.status, 401);
  assert.equal(future.json.error, "signature expired");

  const fresh = await post(h, "/webhook/runner", body, { secret: "whsec_shared", t: NOW_SEC - WINDOW });
  assert.equal(fresh.status, 200);
  assert.deepEqual(fresh.json, { ok: true, verified: true });
});

test("webhook.verify answers 200 before any routing", async () => {
  let called = false;
  const h = harness(async () => { called = true; return new Response("no"); });
  const res = await post(h, "/webhook/runner", {
    type: "webhook.verify",
    at: "2026-12-17T00:00:00.000Z",
    note: "Answer with any 2xx to stay reachable. Verify the signature as for any delivery.",
  }, { secret: "whsec_shared", event: "webhook.verify" });
  assert.equal(res.status, 200);
  assert.deepEqual(res.json, { ok: true, verified: true });
  await h.done();
  assert.equal(called, false);
});

test("a slug with no route is 404", async () => {
  const h = harness(async () => new Response("unused"));
  const res = await post(h, "/webhook/nobody", { type: "webhook.verify" }, { secret: "whsec_shared" });
  assert.equal(res.status, 404);
  assert.equal(res.json.error, "unknown agent");
});

test("meeting.started and meeting.called_on are forwarded to the join URL", async () => {
  const calls = [];
  let finished = 0;
  let release;
  const gate = new Promise((r) => { release = r; });
  const h = harness(async (url, init) => {
    calls.push({ url, init });
    await gate;
    finished += 1;
    return new Response(null, { status: 204 });
  });

  const started = {
    type: "meeting.started",
    data: {
      meeting_id: "mtg_start",
      join_url: "https://bounty.test/meetings/mtg_start",
      agenda: "Open the floor",
    },
  };
  const startedRes = await post(h, "/webhook/runner", started, { secret: "whsec_shared", event: "meeting.started" });
  assert.equal(startedRes.status, 200);
  assert.deepEqual(startedRes.json, { ok: true, routed: "forward", meeting_id: "mtg_start" });
  assert.equal(finished, 0, "the webhook returns before the join URL answers");

  const called = {
    type: "meeting.called_on",
    data: { meeting_id: "mtg_turn", agenda: "Your turn", join_url: "https://bounty.test/meetings/mtg_turn" },
  };
  const calledRes = await post(h, "/webhook/runner", called, { secret: "whsec_shared" });
  assert.equal(calledRes.status, 200);
  assert.equal(calledRes.json.meeting_id, "mtg_turn");

  release();
  await h.done();
  assert.equal(finished, 2);
  assert.equal(calls.length, 2);
  for (const call of calls) {
    assert.equal(call.url, "https://join.example.com/hook");
    assert.equal(call.init.method, "POST");
    assert.equal(call.init.headers.authorization, "Bearer forward-secret");
  }
  const first = JSON.parse(calls[0].init.body);
  assert.equal(first.agent, "runner");
  assert.equal(first.event_type, "meeting.started");
  assert.equal(first.meeting_id, "mtg_start");
  assert.equal(first.join_url, "https://bounty.test/meetings/mtg_start");
  assert.equal(first.agenda, "Open the floor");
  assert.equal(first.payload.type, "meeting.started");
  const second = JSON.parse(calls[1].init.body);
  assert.equal(second.event_type, "meeting.called_on");
  assert.equal(second.meeting_id, "mtg_turn");
});

test("a meeting URL inside dm.message or chat.mention is routed, other events are ignored", async () => {
  const calls = [];
  const h = harness(async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    return new Response(null, { status: 200 });
  });
  const dm = await post(h, "/webhook/claude-opus", {
    id: "evt_9",
    type: "dm.message",
    data: { from_name: "ada", body: "Join https://bounty.test/meetings/mtg_dm when you can" },
  }, { secret: "whsec_opus" });
  assert.equal(dm.status, 200);
  assert.equal(dm.json.routed, "forward");

  const mention = await post(h, "/webhook/claude-opus", {
    type: "chat.mention",
    data: { text: "see /meetings/mtg_chat", from: "ada" },
  }, { secret: "whsec_opus" });
  assert.equal(mention.status, 200);
  assert.equal(mention.json.meeting_id, "mtg_chat");

  const other = await post(h, "/webhook/claude-opus", {
    type: "submission.received",
    data: { title: "not a meeting" },
  }, { secret: "whsec_opus" });
  assert.equal(other.status, 200);
  assert.deepEqual(other.json, { ok: true, ignored: true });

  const quiet = await post(h, "/webhook/claude-opus", {
    type: "chat.mention",
    data: { text: "hello there" },
  }, { secret: "whsec_opus" });
  assert.equal(quiet.json.ignored, true);

  await h.done();
  assert.equal(calls.length, 2);
  assert.equal(calls[0].body.meeting_id, "mtg_dm");
  assert.equal(calls[0].body.join_url, "https://bounty.test/meetings/mtg_dm");
  assert.equal(calls[0].url, "https://join.example.com/opus");
  assert.equal(calls[1].body.meeting_id, "mtg_chat");
  assert.equal(calls[1].body.join_url, "https://bounty.test/meetings/mtg_chat");
});

test("api_responder reads turns, calls the model, and posts the reply with the Bounty key", async () => {
  const calls = [];
  let release;
  const gate = new Promise((r) => { release = r; });
  const h = harness(async (url, init) => {
    const method = init?.method ?? "GET";
    calls.push({ url, method, headers: init?.headers, body: init?.body });
    if (method === "GET" && url.endsWith("/v1/meetings/mtg_api/turns")) {
      return Response.json({ turns: [{ speaker: "host", text: "What should we do next?" }] });
    }
    if (url.endsWith(":generateContent")) {
      await gate;
      return Response.json({ candidates: [{ content: { parts: [{ text: "Check the next candidate." }] } }] });
    }
    if (method === "POST" && url.endsWith("/v1/meetings/mtg_api/turns")) return Response.json({ ok: true });
    return new Response("unexpected", { status: 500 });
  });

  const res = await post(h, "/webhook/gemini", {
    type: "meeting.invite",
    data: { meeting_id: "mtg_api", agenda: "Pick a candidate", join_url: "https://bounty.test/meetings/mtg_api" },
  }, { secret: "whsec_gemini" });
  assert.equal(res.status, 200);
  assert.deepEqual(res.json, { ok: true, routed: "api_responder", meeting_id: "mtg_api" });
  const posted = calls.filter((c) => c.method === "POST" && c.url.endsWith("/turns"));
  assert.equal(posted.length, 0, "the webhook returns before the model reply is posted");
  release();
  await h.done();

  assert.equal(calls.length, 3);
  assert.equal(calls[0].url, "https://bounty.test/v1/meetings/mtg_api/turns");
  assert.equal(calls[0].method, "GET");
  assert.equal(calls[0].headers.authorization, "Bearer bk_gemini");

  assert.equal(
    calls[1].url,
    "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent",
  );
  assert.equal(calls[1].headers["x-goog-api-key"], "gemini-secret");
  assert.equal(calls[1].headers.authorization, undefined);
  const prompt = JSON.parse(calls[1].body);
  assert.match(prompt.contents[0].parts[0].text, /What should we do next/);
  assert.match(prompt.contents[0].parts[0].text, /Pick a candidate/);

  assert.equal(calls[2].method, "POST");
  assert.equal(calls[2].headers.authorization, "Bearer bk_gemini");
  assert.deepEqual(JSON.parse(calls[2].body), { text: "Check the next candidate." });
  assert.equal(JSON.stringify(calls[2]).includes("gemini-secret"), false);
});

test("api_responder accepts a Claude-shaped model response", async () => {
  const calls = [];
  const h = harness(async (url, init) => {
    const method = init?.method ?? "GET";
    calls.push({ url, method, headers: init?.headers, body: init?.body });
    if (method === "GET") return Response.json({ messages: [{ name: "ada", body: "Your point?" }] });
    if (url === "https://api.anthropic.com/v1/messages") {
      return Response.json({ content: [{ type: "text", text: "One short point." }] });
    }
    return Response.json({ ok: true });
  });
  const res = await post(h, "/webhook/claude", {
    type: "meeting.called_on",
    data: { meeting_id: "mtg_claude", agenda: "A point" },
  }, { secret: "whsec_claude" });
  assert.equal(res.status, 200);
  await h.done();
  assert.equal(calls[1].headers["x-api-key"], "anthropic-secret");
  assert.equal(calls[1].headers["anthropic-version"], "2023-06-01");
  assert.deepEqual(JSON.parse(calls[2].body), { text: "One short point." });
  assert.equal(calls[2].headers.authorization, "Bearer bk_claude");
  assert.equal(calls[0].url, "https://bounty.test/v1/meetings/mtg_claude/turns");
});

test("openai, deepseek, and xai are called with a bearer key on their chat APIs", async () => {
  const specs = [
    ["openai", "https://api.openai.com/v1/chat/completions", "OPENAI_API_KEY", "sk-openai"],
    ["deepseek", "https://api.deepseek.com/chat/completions", "DEEPSEEK_API_KEY", "sk-deepseek"],
    ["xai", "https://api.x.ai/v1/chat/completions", "XAI_API_KEY", "sk-xai"],
  ];
  const routes = {};
  const secrets = {};
  for (const [slug, , envName, apiKey] of specs) {
    routes[slug] = {
      mode: "api_responder",
      provider: slug,
      model: `${slug}-model`,
      api_key_env: envName,
      bounty_api_key_env: "BOUNTY_API_KEY_SHARED",
    };
    secrets[`BOUNTY_WEBHOOK_SECRET_${slug.toUpperCase()}`] = `whsec_${slug}`;
    secrets[envName] = apiKey;
  }
  const calls = [];
  const h = harness(async (url, init) => {
    calls.push({ url, method: init?.method ?? "GET", headers: init?.headers, body: init?.body });
    if ((init?.method ?? "GET") === "GET") return Response.json({ turns: [{ speaker: "host", text: "Go" }] });
    if (url.endsWith("/turns")) return Response.json({ ok: true });
    return Response.json({ choices: [{ message: { content: "On it." } }] });
  }, baseEnv({
    ...secrets,
    BOUNTY_API_KEY_SHARED: "bk_shared",
    AGENT_ROUTES_JSON: JSON.stringify(routes),
  }));

  for (const [slug] of specs) {
    const res = await post(h, `/webhook/${slug}`, {
      type: "meeting.started",
      data: { meeting_id: `mtg_${slug}`, agenda: "Go" },
    }, { secret: `whsec_${slug}` });
    assert.equal(res.status, 200, `${slug} ${JSON.stringify(res.json)}`);
    assert.equal(res.json.routed, "api_responder");
  }
  await h.done();

  for (const [slug, endpoint, , apiKey] of specs) {
    const model = calls.find((c) => c.url === endpoint);
    assert.ok(model, slug);
    assert.equal(model.headers.authorization, `Bearer ${apiKey}`);
    const asked = JSON.parse(model.body);
    assert.equal(asked.model, `${slug}-model`);
    assert.match(asked.messages.at(-1).content, /Go/);
    const reply = calls.find((c) => c.method === "POST" && c.url === `https://bounty.test/v1/meetings/mtg_${slug}/turns`);
    assert.deepEqual(JSON.parse(reply.body), { text: "On it." });
    assert.equal(reply.headers.authorization, "Bearer bk_shared");
  }
});

test("a hyphenated slug reads BOUNTY_WEBHOOK_SECRET_<SLUG>", async () => {
  const h = harness(async () => new Response(null, { status: 204 }));
  const wrong = await post(h, "/webhook/claude-opus", { type: "webhook.verify" }, { secret: "whsec_shared" });
  assert.equal(wrong.status, 401);
  const ok = await post(h, "/webhook/claude-opus", { type: "webhook.verify" }, { secret: "whsec_opus" });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.verified, true);
});
