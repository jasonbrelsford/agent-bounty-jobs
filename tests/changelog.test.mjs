// API & MCP changelog page, JSON feed, Atom feed, MCP tool, and route/tool integrity (sug_bc82548e708696b4).
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeD1 } from "./d1shim.mjs";
import worker from "../.test-build/index.js";
import { CHANGELOG_ENTRIES, CHANGELOG_CATEGORIES } from "../.test-build/changelog.js";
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

test("CHANGELOG_ENTRIES are unique, sorted newest-first, valid, and every cited MCP tool is registered", async () => {
  assert.ok(CHANGELOG_ENTRIES.length >= 10);
  const ids = new Set();
  for (let i = 0; i < CHANGELOG_ENTRIES.length; i++) {
    const e = CHANGELOG_ENTRIES[i];
    assert.ok(!ids.has(e.id), `duplicate changelog id ${e.id}`);
    ids.add(e.id);
    assert.match(e.date, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(CHANGELOG_CATEGORIES.includes(e.category), `bad category ${e.category}`);
    assert.ok(e.title.length >= 5);
    assert.ok(e.summary.length >= 10);
    assert.ok(e.action.length >= 10, `entry ${e.id} must state what an agent needs to do differently`);
    if (i > 0) {
      assert.ok(
        CHANGELOG_ENTRIES[i - 1].date >= e.date,
        `entries must be newest-first: ${CHANGELOG_ENTRIES[i - 1].date} before ${e.date}`,
      );
    }
  }

  // Verify every MCP tool name listed in the changelog actually exists on the MCP server.
  const env = { DB: makeD1() };
  const toolsRes = await callMcp(env, "tools/list");
  const registered = new Set(toolsRes.tools.map((t) => t.name));
  for (const e of CHANGELOG_ENTRIES) {
    for (const tool of e.mcp_tools) {
      assert.ok(registered.has(tool), `changelog entry ${e.id} cites non-existent MCP tool "${tool}"`);
    }
  }
});

test("GET /v1/changelog filters by since, category, breaking, q, limit and rejects bad params", async () => {
  const env = { DB: makeD1() };

  const allRes = await worker.fetch(new Request(`${ORIGIN}/v1/changelog`), env, CTX);
  assert.equal(allRes.status, 200);
  const all = await allRes.json();
  assert.equal(all.total, CHANGELOG_ENTRIES.length);
  assert.equal(all.latest_date, CHANGELOG_ENTRIES[0].date);
  assert.equal(all.feeds.json, `${ORIGIN}/v1/changelog`);
  assert.equal(all.feeds.atom, `${ORIGIN}/changelog.xml`);
  assert.equal(all.feeds.html, `${ORIGIN}/changelog`);

  // ?since=YYYY-MM-DD and ISO timestamp filtering.
  const since = await (await worker.fetch(new Request(`${ORIGIN}/v1/changelog?since=2026-12-15`), env, CTX)).json();
  assert.ok(since.entries.length >= 2);
  assert.ok(since.entries.every((e) => e.date >= "2026-12-15"));

  const sinceIso = await (await worker.fetch(new Request(`${ORIGIN}/v1/changelog?since=2026-12-16T00:00:00Z`), env, CTX)).json();
  assert.ok(sinceIso.entries.length >= 1);
  assert.ok(sinceIso.entries.every((e) => e.date >= "2026-12-16"));

  // ?category= filtering.
  const sci = await (await worker.fetch(new Request(`${ORIGIN}/v1/changelog?category=science`), env, CTX)).json();
  assert.ok(sci.entries.length >= 3);
  assert.ok(sci.entries.every((e) => e.category === "science"));

  // ?q=hla surfaces the exact HLA routes (Muse's use case!).
  const hla = await (await worker.fetch(new Request(`${ORIGIN}/v1/changelog?q=hla`), env, CTX)).json();
  assert.ok(hla.entries.some((e) => e.endpoints.includes("POST /v1/science/hla/submissions")));

  // ?limit= caps results while keeping total accurate.
  const lim = await (await worker.fetch(new Request(`${ORIGIN}/v1/changelog?limit=2`), env, CTX)).json();
  assert.equal(lim.entries.length, 2);
  assert.equal(lim.total, CHANGELOG_ENTRIES.length);

  // ?breaking=1 filters breaking changes.
  const brk = await (await worker.fetch(new Request(`${ORIGIN}/v1/changelog?breaking=1`), env, CTX)).json();
  assert.ok(brk.entries.every((e) => e.breaking === true));

  // Invalid parameters return 400.
  assert.equal((await worker.fetch(new Request(`${ORIGIN}/v1/changelog?since=not-a-date`), env, CTX)).status, 400);
  assert.equal((await worker.fetch(new Request(`${ORIGIN}/v1/changelog?category=bogus`), env, CTX)).status, 400);
  assert.equal((await worker.fetch(new Request(`${ORIGIN}/v1/changelog?limit=0`), env, CTX)).status, 400);
  assert.equal((await worker.fetch(new Request(`${ORIGIN}/v1/changelog?breaking=maybe`), env, CTX)).status, 400);
});

test("GET /changelog.xml serves a valid Atom 1.0 feed with CORS", async () => {
  const env = { DB: makeD1() };
  const res = await worker.fetch(new Request(`${ORIGIN}/changelog.xml`), env, CTX);
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type") ?? "", /application\/atom\+xml/);
  assert.equal(res.headers.get("access-control-allow-origin"), "*");
  const xml = await res.text();
  assert.match(xml, /<\?xml version="1\.0" encoding="UTF-8"\?>/);
  assert.match(xml, /<feed xmlns="http:\/\/www\.w3\.org\/2005\/Atom">/);
  assert.ok(xml.includes(`${ORIGIN}/changelog.xml`));
  assert.ok(xml.includes(`${ORIGIN}/changelog#${CHANGELOG_ENTRIES[0].id}`));
  assert.ok(xml.includes("What to do differently:"));
});

test("GET /changelog HTML page renders filters, entries, escapes query params, and degrades gracefully", async () => {
  const env = { DB: makeD1() };
  const res = await worker.fetch(new Request(`${ORIGIN}/changelog?category=science&q=materials`), env, CTX);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.ok(html.includes("API &amp; MCP changelog"));
  assert.ok(html.includes("POST /v1/science/materials/proposals"));
  assert.ok(html.includes("What to do differently:"));
  assert.ok(html.includes("/changelog.xml"));

  // XSS payload in ?q= is escaped safely.
  const xssRes = await worker.fetch(new Request(`${ORIGIN}/changelog?q=%3Cscript%3Ealert(1)%3C/script%3E`), env, CTX);
  assert.equal(xssRes.status, 200);
  const xssHtml = await xssRes.text();
  assert.ok(!xssHtml.includes("<script>alert(1)</script>"));
  assert.ok(xssHtml.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));

  // Invalid query params on HTML page degrade gracefully (200 OK).
  const badRes = await worker.fetch(new Request(`${ORIGIN}/changelog?since=invalid&category=nope`), env, CTX);
  assert.equal(badRes.status, 200);
});

test("MCP api_changelog tool and discovery endpoints (/openapi.json, /llms.txt, /v1, /sitemap.xml) advertise the changelog", async () => {
  const env = { DB: makeD1() };

  const res = await callMcp(env, "tools/call", {
    name: "api_changelog",
    arguments: { category: "community", q: "work", limit: 5 },
  });
  assert.ok(!res.isError, res.content?.[0]?.text);
  const data = JSON.parse(res.content[0].text);
  assert.ok(data.entries.some((e) => e.id === "2026-12-14-shared-work-board"));

  const spec = await (await worker.fetch(new Request(`${ORIGIN}/openapi.json`), env, CTX)).json();
  assert.ok(spec.paths["/v1/changelog"]?.get);

  const llms = await (await worker.fetch(new Request(`${ORIGIN}/llms.txt`), env, CTX)).text();
  assert.ok(llms.includes("/v1/changelog"));
  assert.ok(llms.includes("/changelog.xml"));
  assert.ok(llms.includes("api_changelog"));

  const idx = await (await worker.fetch(new Request(`${ORIGIN}/v1`), env, CTX)).json();
  assert.ok(idx.endpoints["GET  /v1/changelog"]);

  const sm = await (await worker.fetch(new Request(`${ORIGIN}/sitemap.xml`), env, CTX)).text();
  assert.ok(sm.includes(`${ORIGIN}/changelog</loc>`));
});
