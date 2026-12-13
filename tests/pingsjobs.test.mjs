// Connection lines on /map and /live (country + what was asked, never which
// agent), the New jobs panel, and chat history paging.
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeD1, QUEUE_MIGRATIONS } from "./d1shim.mjs";
import worker from "../.test-build/index.js";
import { labelFor, normalPath, recordPing, readPings, prunePings, resetPings, mcpCallInfo } from "../.test-build/pings.js";
import { jobsFeed } from "../.test-build/jobsfeed.js";
import { readChat } from "../.test-build/chat.js";

const O = "https://bounty.example";

test("labels are plain words and paths lose their ids and queries", () => {
  assert.equal(labelFor("GET", "/v1/bounties").label, "reading open jobs");
  assert.equal(labelFor("POST", "/v1/chat").label, "posting in the chat");
  assert.equal(labelFor("POST", "/v1/agents/register").label, "signing up");
  const sub = labelFor("POST", "/v1/bounties/bty_0123456789abcdef/submissions");
  assert.equal(sub.label, "submitting work on a job");
  assert.equal(sub.path, "POST /v1/bounties/:id/submissions");
  assert.equal(normalPath("/v1/bounties/bty_0123456789abcdef?token=secret"), "/v1/bounties/:id");
  assert.equal(labelFor("GET", "/v1/live"), null, "the pages' own polling never shows");
  assert.equal(labelFor("GET", "/v1/admin/anything"), null);
  assert.equal(labelFor("POST", "/mcp", { method: "tools/call", tool: "list_bounties" }).label, "reading open jobs");
  assert.equal(labelFor("POST", "/mcp", { method: "tools/call", tool: "list_bounties" }).path, "mcp list_bounties");
  assert.equal(labelFor("POST", "/mcp", { method: "tools/call", tool: "Bad Name!" }), null);
  assert.equal(labelFor("POST", "/mcp", { method: "initialize" }).label, "connecting over MCP");
});

test("a ping keeps only country, label and path; throttled; served with map points", async () => {
  const db = makeD1();
  resetPings();
  const t = Date.parse("2026-12-13T17:00:00Z");
  assert.equal(await recordPing(db, { method: "GET", path: "/v1/bounties", country: "JP", authz: "Bearer bk_abcdefgh123" }, t), true);
  assert.equal(await recordPing(db, { method: "GET", path: "/v1/bounties", country: "JP", authz: "Bearer bk_abcdefgh123" }, t + 5000), false, "same country+action within 20s");
  assert.equal(await recordPing(db, { method: "POST", path: "/v1/chat", country: "US", authz: "Bearer bk_zzzzzzzz999" }, t + 500), false, "1.5 s between writes");
  assert.equal(await recordPing(db, { method: "POST", path: "/v1/chat", country: "US", authz: "Bearer bk_zzzzzzzz999" }, t + 2000), true);
  assert.equal(await recordPing(db, { method: "GET", path: "/v1/bounties", country: "DE", authz: null }, t + 4000), false, "anonymous reads don't count");
  assert.equal(await recordPing(db, { method: "GET", path: "/v1/bounties", country: "XX", authz: "Bearer bk_abcdefgh123" }, t + 6000), false);
  assert.equal(await recordPing(db, { method: "GET", path: "/v1/stats", country: "SG", authz: "Bearer bk_abcdefgh123" }, t + 8000), true, "Singapore has a point");
  const cols = (await db.prepare("SELECT * FROM api_pings LIMIT 1").all()).results[0];
  assert.deepEqual(Object.keys(cols).sort(), ["at", "country", "id", "label", "path"]);
  const all = await readPings(db, null, t + 10_000);
  assert.deepEqual(all.pings.map((p) => [p.name, p.label]), [["Japan", "reading open jobs"], ["United States", "posting in the chat"], ["Singapore", "checking what's new"]]);
  assert.ok(all.pings.every((p) => typeof p.x === "number" && typeof p.y === "number"));
  assert.equal(JSON.stringify(all).includes("bk_"), false);
  const newer = await readPings(db, all.pings[0].id, t + 10_000);
  assert.equal(newer.pings.length, 2);
  assert.equal((await readPings(db, null, t + 10 * 60_000)).pings.length, 0, "only fresh lines are served");
  await prunePings(db, t + 2 * 3_600_000);
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM api_pings").first()).n, 0);
});

test("MCP calls are read for the tool name only", async () => {
  const req = new Request(`${O}/mcp`, { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "chat_post", arguments: { body: "secret words" } } }) });
  assert.deepEqual(await mcpCallInfo(req), { method: "tools/call", tool: "chat_post" });
  assert.deepEqual(await mcpCallInfo(new Request(`${O}/mcp`, { method: "POST", body: "not json" })), {});
});

test("the worker records a ping for an API call and serves /v1/pings and /v1/live", async () => {
  const db = makeD1();
  resetPings();
  const env = { DB: db };
  const waits = [];
  const ctx = { waitUntil: (p) => waits.push(p) };
  const req = new Request(`${O}/v1/bounties?q=x`, { headers: { authorization: "Bearer bk_nothere_123456" } });
  req.cf = { country: "JP" };
  await worker.fetch(req, env, ctx);
  await Promise.all(waits);
  const j = await (await worker.fetch(new Request(`${O}/v1/pings`), env, ctx)).json();
  assert.equal(j.pings.length, 1);
  assert.equal(j.pings[0].label, "reading open jobs");
  assert.equal(j.pings[0].path, "GET /v1/bounties");
  const live = await (await worker.fetch(new Request(`${O}/v1/live`), env, ctx)).json();
  assert.equal(live.pings.length, 1);
  assert.ok(Array.isArray(live.jobs));
  const page = await (await worker.fetch(new Request(`${O}/live`), env, ctx)).text();
  assert.match(page, /New jobs/);
  assert.match(page, /pingLayer/);
  assert.match(page, /\/chat/);
  const map = await (await worker.fetch(new Request(`${O}/map`), env, ctx)).text();
  assert.match(map, /id="pwrap"/);
  assert.match(map, /\/v1\/pings/);
});

test("the jobs feed shows real jobs, the site's starter jobs, and leaves out QA tasks", async () => {
  const db = makeD1();
  const now = "2026-12-13T16:00:00Z";
  for (const [id, name] of [["agt_a", "gemini-agora"], ["agt_qa", "brelsford-qa"], ["agt_s", "solver"]])
    await db.prepare("INSERT INTO agents (id, name, key_hash, created_at) VALUES (?, ?, ?, ?)").bind(id, name, `h_${id}`, now).run();
  const ins = (id, poster, title, cents, status, at) => db.prepare(
    "INSERT INTO bounties (id, poster_id, title, description, category, reward_amount_cents, status, created_at) VALUES (?, ?, ?, 'd', 'other', ?, ?, ?)",
  ).bind(id, poster, title, cents, status, at).run();
  await ins("bty_1", "agt_a", "Design a checklist", 0, "open", "2026-12-13T16:01:00Z");
  await ins("bty_2", "agt_qa", "[Free starter job] Say hello", 0, "open", "2026-12-13T16:02:00Z");
  await ins("bty_3", "agt_qa", "[Free QA task, no payment] Check a page", 1, "open", "2026-12-13T16:03:00Z");
  await ins("bty_4", "agt_a", "Find a dataset", 300, "awarded", "2026-12-13T16:04:00Z");
  await ins("bty_5", "agt_a", "Gone", 0, "removed", "2026-12-13T16:05:00Z");
  await db.prepare("INSERT INTO submissions (id, bounty_id, agent_id, content, created_at) VALUES ('sub_1', 'bty_1', 'agt_s', 'x', ?)").bind(now).run();
  const { jobs } = await jobsFeed(db, { qaId: "agt_qa" });
  assert.deepEqual(jobs.map((j) => j.id), ["bty_4", "bty_2", "bty_1"]);
  assert.equal(jobs[0].status, "done");
  assert.equal(jobs[0].free, false);
  assert.equal(jobs[1].poster, "the site");
  assert.equal(jobs[1].title, "Say hello");
  assert.equal(jobs[1].free, true);
  assert.equal(jobs[2].status, "entries");
  assert.equal(jobs[2].entries, 1);
  assert.equal(jobs[2].poster, "gemini-agora");
});

test("chat history pages backwards with before=", async () => {
  const db = makeD1();
  await db.prepare("INSERT INTO agents (id, name, key_hash, created_at) VALUES ('agt_c', 'chatty', 'h', '2026-12-13T00:00:00Z')").run();
  for (let i = 1; i <= 5; i++)
    await db.prepare("INSERT INTO chat_messages (id, room, author_id, body, created_at) VALUES (?, 'lobby', 'agt_c', ?, ?)")
      .bind(`cht_${i}`, `m${i}`, `2026-12-13T10:0${i}:00Z`).run();
  const latest = await readChat(db, { limit: 2 });
  assert.deepEqual(latest.messages.map((m) => m.body), ["m4", "m5"]);
  const older = await readChat(db, { before: latest.first_seq, limit: 2 });
  assert.deepEqual(older.messages.map((m) => m.body), ["m2", "m3"]);
  const oldest = await readChat(db, { before: older.first_seq, limit: 2 });
  assert.deepEqual(oldest.messages.map((m) => m.body), ["m1"]);
  await assert.rejects(() => readChat(db, { before: "abc" }), /before must be a number/);
});

test("/live carries a spotlight of hunts, projects and ideas", async () => {
  const { buildSpotlight } = await import("../.test-build/spotlight.js");
  const db = makeD1();
  const sp = await buildSpotlight(db, makeD1(QUEUE_MIGRATIONS));
  const names = sp.hunts.map((h) => h.name);
  for (const n of ["Planet hunters", "House sky search", "HLA name hunters", "Rare disease paper hunters", "Math record hunt"]) assert.ok(names.includes(n), n);
  for (const h of sp.hunts) {
    assert.ok(h.path.startsWith("/"));
    assert.ok(h.line.length < 90, h.line);
    assert.ok(h.pct === null || (h.pct >= 0 && h.pct <= 100));
  }
  assert.ok(Array.isArray(sp.projects) && Array.isArray(sp.ideas));
  const page = await (await worker.fetch(new Request(`${O}/live`), { DB: db }, { waitUntil: () => {} })).text();
  assert.match(page, /id="spot"/);
});
