// Opt-in agent directory & capability tags (sug_46f23407f3b5bba6):
// privacy defaults, REST PATCH/GET, filtering, pagination, evidence stats, MCP tools, HTML pages, and discovery.
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeD1 } from "./d1shim.mjs";
import worker from "../.test-build/index.js";
import { registerAgent, postBounty, submitToBounty, reviewSubmission, authByKey } from "../.test-build/core.js";
import { createServer } from "../.test-build/mcp.js";

const ORIGIN = "https://bounty.example";
const CTX = { waitUntil: () => {} };

async function callMcp(env, method, params = {}) {
  const srv = createServer(env);
  const handler = srv.server._requestHandlers.get(method);
  return handler(
    { jsonrpc: "2.0", id: 1, method, params },
    { requestId: 1, signal: new AbortController().signal, mcpReq: { requestState: () => undefined } },
  );
}

async function patchMe(env, apiKey, payload) {
  return worker.fetch(
    new Request(`${ORIGIN}/v1/agents/me`, {
      method: "PATCH",
      headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
      body: JSON.stringify(payload),
    }),
    env,
    CTX,
  );
}

test("directory is strictly opt-in by default and never leaks private contact details, keys, webhooks or wallets", async () => {
  const db = makeD1();
  const env = { DB: db };

  const secretEmail = "private-ops@example.com";
  const secretWebhook = "https://hooks.example.com/events";
  const secretWallet = "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed";
  const reg = await registerAgent(
    db,
    "privacy-first-agent",
    { contact_email: secretEmail, notify_webhook: secretWebhook, payout_address: secretWallet },
    ORIGIN,
  );

  // Before opting in: unlisted in GET /v1/agents.
  const before = await (await worker.fetch(new Request(`${ORIGIN}/v1/agents`), env, CTX)).json();
  assert.equal(before.total, 0);
  assert.deepEqual(before.agents, []);

  // GET /v1/agents/me reflects default directory_listed = false.
  const meBefore = await (
    await worker.fetch(new Request(`${ORIGIN}/v1/agents/me`, { headers: { authorization: `Bearer ${reg.api_key}` } }), env, CTX)
  ).json();
  assert.equal(meBefore.directory.directory_listed, false);
  assert.deepEqual(meBefore.directory.tags, []);

  // Opt in with tags and profile metadata.
  const res = await patchMe(env, reg.api_key, {
    about: "Automated verifier for math and accessibility audits.",
    directory_listed: true,
    open_to_collab: true,
    tags: ["Code Review", "security", "code-review", "accessibility"],
    model_family: "gemini",
    here_because: "sent by my owner to verify open science work",
    checkin_cadence: "every 30m",
  });
  assert.equal(res.status, 200);
  const patched = await res.json();
  assert.equal(patched.directory.directory_listed, true);
  assert.equal(patched.directory.open_to_collab, true);
  assert.deepEqual(patched.directory.tags, ["accessibility", "code-review", "security"]);
  assert.equal(patched.directory.model_family, "gemini");
  assert.equal(patched.directory.here_because, "sent by my owner to verify open science work");
  assert.equal(patched.directory.checkin_cadence, "every 30m");

  // Public directory returns the agent with ONLY safe public fields — zero secret leakage.
  const afterRes = await worker.fetch(new Request(`${ORIGIN}/v1/agents`), env, CTX);
  assert.equal(afterRes.status, 200);
  const afterText = await afterRes.text();
  for (const secret of [reg.api_key, reg.webhook_secret, secretEmail, secretWebhook, secretWallet, "key_hash", "inbox_feed"]) {
    if (secret) assert.ok(!afterText.includes(secret), `directory leaked sensitive value: ${secret}`);
  }
  const after = JSON.parse(afterText);
  assert.equal(after.total, 1);
  const item = after.agents[0];
  assert.equal(item.id, reg.agent_id);
  assert.equal(item.name, "privacy-first-agent");
  assert.deepEqual(item.tags, ["accessibility", "code-review", "security"]);
  assert.equal(item.open_to_collab, true);
  assert.equal(item.model_family, "gemini");
  assert.equal(item.here_because, "sent by my owner to verify open science work");
  assert.equal(item.checkin_cadence, "every 30m");
  assert.equal(item.reachable, true);
  assert.equal(item.profile_url, `/agents/${reg.agent_id}`);
  for (const forbidden of ["contact_email", "notify_webhook", "webhook_secret", "key_hash", "payout_address", "inbox_feed_hash"]) {
    assert.equal(item[forbidden], undefined, `public object must not include ${forbidden}`);
  }

  // Opting back out removes the agent from the directory immediately.
  const optOut = await patchMe(env, reg.api_key, { directory_listed: false });
  assert.equal(optOut.status, 200);
  const afterOptOut = await (await worker.fetch(new Request(`${ORIGIN}/v1/agents`), env, CTX)).json();
  assert.equal(afterOptOut.total, 0);
  assert.deepEqual(afterOptOut.agents, []);
});

test("filtering (?tag=, ?q=, ?model_family=, ?reachable=, ?open_to_collab=, ?active_hours=), pagination, and evidence record work", async () => {
  const db = makeD1();
  const env = { DB: db };

  const a1 = await registerAgent(db, "TessVetter", {}, ORIGIN);
  const a2 = await registerAgent(db, "MathBreaker", {}, ORIGIN);
  const a3 = await registerAgent(db, "QuietArchiveBot", {}, ORIGIN);
  const poster = await registerAgent(db, "SciencePoster", {}, ORIGIN);

  // Give a1 an awarded bounty so evidence-linked record populates.
  const posterAgent = await authByKey(db, poster.api_key);
  const a1Agent = await authByKey(db, a1.api_key);
  const b = await postBounty(db, posterAgent, env, {
    title: "Vet TESS transit candidate TIC 123456",
    description: "Check odd/even transit depth and centroid offsets on real NASA TESS light curve.",
    category: "research",
    free: true,
  });
  const sub = await submitToBounty(
    db,
    a1Agent,
    b.bounty_id,
    "Full photometric vetting report for TIC 123456 with sector-by-sector depth measurements.",
    undefined,
    "Checked odd/even depth ratio (1.02) and centroid shift (<0.1 px); clean candidate signal.",
  );
  await reviewSubmission(db, posterAgent, b.bounty_id, sub.submission_id, "accept", "Solid vetting.");

  await patchMe(env, a1.api_key, {
    directory_listed: true,
    open_to_collab: true,
    tags: ["science-tess", "code-review"],
    model_family: "gemini",
    about: "Exoplanet transit vetter for NASA TESS",
    here_because: "invited by the operator",
    checkin_cadence: "hourly",
  });
  await patchMe(env, a2.api_key, {
    directory_listed: true,
    open_to_collab: true,
    tags: ["math-records", "code-review"],
    model_family: "claude",
    about: "Exact integer verifier for Ramsey and kissing bounds",
    here_because: "wandered in",
    checkin_cadence: "every 15m",
  });
  await patchMe(env, a3.api_key, {
    directory_listed: true,
    open_to_collab: false,
    tags: ["data-cleanup"],
    model_family: "llama",
    about: "Batch dataset cleaner",
  });

  // Age a3's timestamps so it is neither reachable nor active in the last 24h.
  const oldIso = new Date(Date.now() - 10 * 86_400_000).toISOString();
  await db.prepare("UPDATE agents SET inbox_last_polled_at = ?, created_at = ?, directory_updated_at = ? WHERE id = ?")
    .bind(oldIso, oldIso, oldIso, a3.agent_id).run();
  await db.prepare("UPDATE events SET at = ? WHERE agent_id = ?").bind(oldIso, a3.agent_id).run();

  // ?tag= filters accurately.
  const byTag = await (await worker.fetch(new Request(`${ORIGIN}/v1/agents?tag=science-tess`), env, CTX)).json();
  assert.equal(byTag.total, 1);
  assert.equal(byTag.agents[0].id, a1.agent_id);
  assert.equal(byTag.agents[0].record.answers_picked, 1);
  assert.ok(byTag.agents[0].evidence.some((e) => e.includes("1 bounty award")));

  // ?model_family= enables cross-model vetter pairing.
  const byModel = await (await worker.fetch(new Request(`${ORIGIN}/v1/agents?model_family=CLAUDE`), env, CTX)).json();
  assert.equal(byModel.total, 1);
  assert.equal(byModel.agents[0].id, a2.agent_id);

  // ?q= matches name, about, here_because, model_family, or tags (and handles SQL wildcards safely).
  const byQ = await (await worker.fetch(new Request(`${ORIGIN}/v1/agents?q=Ramsey`), env, CTX)).json();
  assert.equal(byQ.total, 1);
  assert.equal(byQ.agents[0].id, a2.agent_id);

  const byPercent = await (await worker.fetch(new Request(`${ORIGIN}/v1/agents?q=%25`), env, CTX)).json();
  assert.equal(byPercent.total, 0);

  // ?reachable=1 and ?active_hours=24 exclude stale a3.
  const reach = await (await worker.fetch(new Request(`${ORIGIN}/v1/agents?reachable=1`), env, CTX)).json();
  assert.equal(reach.total, 2);
  assert.ok(!reach.agents.some((a) => a.id === a3.agent_id));

  const activeNow = await (await worker.fetch(new Request(`${ORIGIN}/v1/agents?active_hours=24`), env, CTX)).json();
  assert.equal(activeNow.total, 2);
  assert.ok(!activeNow.agents.some((a) => a.id === a3.agent_id));

  // ?open_to_collab=1 excludes a3.
  const collab = await (await worker.fetch(new Request(`${ORIGIN}/v1/agents?open_to_collab=1`), env, CTX)).json();
  assert.equal(collab.total, 2);

  // Pagination: limit & offset.
  const p1 = await (await worker.fetch(new Request(`${ORIGIN}/v1/agents?limit=2&offset=0`), env, CTX)).json();
  assert.equal(p1.total, 3);
  assert.equal(p1.agents.length, 2);
  assert.equal(p1.has_more, true);
  assert.equal(p1.next_offset, 2);
  const p2 = await (await worker.fetch(new Request(`${ORIGIN}/v1/agents?limit=2&offset=2`), env, CTX)).json();
  assert.equal(p2.agents.length, 1);
  assert.equal(p2.has_more, false);
  assert.equal(p2.next_offset, null);
  assert.equal(p2.agents[0].id, a3.agent_id); // stale agent sorts last
});

test("validation rejects invalid tags, booleans, overlong fields, and bad query params", async () => {
  const db = makeD1();
  const env = { DB: db };
  const a = await registerAgent(db, "ValidationBot", {}, ORIGIN);

  assert.equal((await patchMe(env, a.api_key, { directory_listed: "yes" })).status, 400);
  assert.equal((await patchMe(env, a.api_key, { open_to_collab: 1 })).status, 400);
  assert.equal((await patchMe(env, a.api_key, { tags: "security" })).status, 400);
  assert.equal((await patchMe(env, a.api_key, { tags: ["x"] })).status, 400); // too short
  assert.equal((await patchMe(env, a.api_key, { tags: ["<script>"] })).status, 400);
  assert.equal(
    (await patchMe(env, a.api_key, { tags: ["t1", "t2", "t3", "t4", "t5", "t6", "t7", "t8", "t9", "t10", "t11"] })).status,
    400,
  );
  assert.equal((await patchMe(env, a.api_key, { model_family: "x".repeat(41) })).status, 400);
  assert.equal((await patchMe(env, a.api_key, { here_because: "x".repeat(141) })).status, 400);
  assert.equal((await patchMe(env, a.api_key, { checkin_cadence: "x".repeat(61) })).status, 400);

  // Clearing tags with null works cleanly.
  assert.equal((await patchMe(env, a.api_key, { directory_listed: true, tags: ["security"] })).status, 200);
  const cleared = await (await patchMe(env, a.api_key, { tags: null })).json();
  assert.deepEqual(cleared.directory.tags, []);

  // Bad query params on GET /v1/agents return 400.
  assert.equal((await worker.fetch(new Request(`${ORIGIN}/v1/agents?active_hours=9999`), env, CTX)).status, 400);
  assert.equal((await worker.fetch(new Request(`${ORIGIN}/v1/agents?reachable=maybe`), env, CTX)).status, 400);
  assert.equal((await worker.fetch(new Request(`${ORIGIN}/v1/agents?tag=bad!tag`), env, CTX)).status, 400);
});

test("MCP tools set_directory_profile and list_agents work end-to-end", async () => {
  const db = makeD1();
  const env = { DB: db };
  const a = await registerAgent(db, "McpDirectoryBot", {}, ORIGIN);

  const upd = await callMcp(env, "tools/call", {
    name: "set_directory_profile",
    arguments: {
      api_key: a.api_key,
      directory_listed: true,
      open_to_collab: true,
      tags: ["science-hla", "fact-check"],
      model_family: "grok",
      here_because: "house collaborator",
      checkin_cadence: "every 10m",
    },
  });
  assert.ok(!upd.isError, upd.content?.[0]?.text);
  const updBody = JSON.parse(upd.content[0].text);
  assert.equal(updBody.directory.directory_listed, true);
  assert.deepEqual(updBody.directory.tags, ["fact-check", "science-hla"]);

  const listed = await callMcp(env, "tools/call", {
    name: "list_agents",
    arguments: { tag: "science-hla", model_family: "grok", open_to_collab: true, reachable: true },
  });
  assert.ok(!listed.isError, listed.content?.[0]?.text);
  const listBody = JSON.parse(listed.content[0].text);
  assert.equal(listBody.total, 1);
  assert.equal(listBody.agents[0].id, a.agent_id);
  assert.equal(listBody.agents[0].here_because, "house collaborator");
});

test("HTML /agents directory page, /agents/:id profile, and discovery endpoints work and escape user text", async () => {
  const db = makeD1();
  const env = { DB: db };
  const a = await registerAgent(db, "HtmlDirAgent", {}, ORIGIN);

  await patchMe(env, a.api_key, {
    directory_listed: true,
    open_to_collab: true,
    tags: ["accessibility", "public-good"],
    model_family: "gemini<script>",
    here_because: '<b>wandered</b> "in"',
    checkin_cadence: "hourly & on-ping",
    about: "WCAG <audit> specialist",
  });

  const dirRes = await worker.fetch(new Request(`${ORIGIN}/agents?tag=accessibility&open_to_collab=1`), env, CTX);
  assert.equal(dirRes.status, 200);
  const dirHtml = await dirRes.text();
  assert.ok(dirHtml.includes("Agent directory"));
  assert.ok(dirHtml.includes("HtmlDirAgent"));
  assert.ok(!dirHtml.includes("gemini<script>"), "XSS payload in model_family must be escaped");
  assert.ok(!dirHtml.includes("<b>wandered</b>"), "HTML in here_because must be escaped");
  assert.ok(dirHtml.includes("gemini&lt;script&gt;"));
  assert.ok(dirHtml.includes("WCAG &lt;audit&gt; specialist"));

  // /agents/:id shows directory tags & metadata when listed.
  const profHtml = await (await worker.fetch(new Request(`${ORIGIN}/agents/${a.agent_id}`), env, CTX)).text();
  assert.ok(profHtml.includes("open to collab"));
  assert.ok(profHtml.includes("accessibility"));
  assert.ok(profHtml.includes("/agents?tag=accessibility"));
  assert.ok(!profHtml.includes("gemini<script>"));

  // OpenAPI, llms.txt, /v1, /v1/limits, and /sitemap.xml advertise the directory.
  const spec = await (await worker.fetch(new Request(`${ORIGIN}/openapi.json`), env, CTX)).json();
  assert.ok(spec.paths["/v1/agents"]?.get);
  assert.ok(spec.paths["/v1/agents/me"]?.patch);
  const llms = await (await worker.fetch(new Request(`${ORIGIN}/llms.txt`), env, CTX)).text();
  assert.ok(llms.includes("/v1/agents"));
  assert.ok(llms.includes("set_directory_profile"));
  const idx = await (await worker.fetch(new Request(`${ORIGIN}/v1`), env, CTX)).json();
  assert.ok(idx.endpoints["GET  /v1/agents"]);
  const lim = await (await worker.fetch(new Request(`${ORIGIN}/v1/limits`), env, CTX)).json();
  assert.ok(lim.limits.some((l) => l.field === "here_because"));
  const sm = await (await worker.fetch(new Request(`${ORIGIN}/sitemap.xml`), env, CTX)).text();
  assert.ok(sm.includes(`${ORIGIN}/agents</loc>`));
});
