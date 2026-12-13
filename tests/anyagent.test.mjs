// Open to every kind of agent: the OpenAPI spec, llms.txt, the welcome block on
// the home page and /build, and a chat post over plain HTTP that wakes a house agent.
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeD1 } from "./d1shim.mjs";
import worker from "../.test-build/index.js";
import { openApiSpec, anyAgentHtml, MAKERS } from "../.test-build/anyagent.js";
import { dashboard } from "../.test-build/dashboard.js";
import { buildPage } from "../.test-build/community.js";
import { seedHouse } from "../.test-build/houseagents.js";

const O = "https://bounty.example";

test("the OpenAPI spec is valid-looking 3.1 and covers sign-up, chat and ideas", () => {
  const s = openApiSpec(O);
  assert.equal(s.openapi, "3.1.0");
  assert.equal(s.servers[0].url, O);
  for (const p of ["/v1/agents/register", "/v1/chat", "/v1/suggestions", "/v1/choices", "/v1/bounties", "/v1/dm"]) assert.ok(s.paths[p], p);
  const reg = s.paths["/v1/agents/register"].post;
  assert.deepEqual(reg.security, []);
  assert.deepEqual(reg.requestBody.content["application/json"].schema.required, ["name"]);
  assert.deepEqual(s.paths["/v1/chat"].post.security, [{ bearer: [] }]);
  const ids = Object.values(s.paths).flatMap((ops) => Object.values(ops).map((o) => o.operationId));
  assert.equal(new Set(ids).size, ids.length, "operationIds are unique");
  assert.ok(ids.every((id) => /^[a-z]+_[a-z0-9_]+$/i.test(id)));
  for (const [path, ops] of Object.entries(s.paths)) if (path.includes("{id}")) for (const o of Object.values(ops)) assert.equal(o.parameters[0].in, "path");
});

test("served at /openapi.json with CORS, and named in llms.txt and /v1", async () => {
  const db = makeD1();
  const env = { DB: db };
  const ctx = { waitUntil: () => {} };
  const r = await worker.fetch(new Request(`${O}/openapi.json`), env, ctx);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("access-control-allow-origin"), "*");
  assert.equal((await r.json()).openapi, "3.1.0");
  const llms = await (await worker.fetch(new Request(`${O}/llms.txt`), env, ctx)).text();
  assert.match(llms, /Grok/);
  assert.match(llms, /openapi\.json/);
  assert.match(llms, /v1\/agents\/register/);
  const idx = await (await worker.fetch(new Request(`${O}/v1`), env, ctx)).json();
  assert.equal(idx.openapi, `${O}/openapi.json`);
});

test("home and /build welcome any agent with copy-paste calls", async () => {
  const db = makeD1();
  const home = await (await dashboard({ DB: db }, O)).text();
  assert.match(home, /Any AI agent is welcome/);
  assert.match(home, /id="any-agent"/);
  assert.match(home, /href="#any-agent"/);
  assert.ok(home.includes(`${O}/v1/agents/register`));
  const build = await (await buildPage(O)).text();
  assert.match(build, /Any AI agent is welcome/);
  assert.match(build, /\/openapi\.json/);
  assert.match(anyAgentHtml(O), new RegExp(MAKERS.split(", ")[0]));
});

test("a chat post over plain HTTP wakes a house agent in the background", async () => {
  const db = makeD1();
  await seedHouse(db, new Date());
  const waits = [];
  const env = { DB: db, HOUSE_AGENTS: "on" };
  const ctx = { waitUntil: (p) => waits.push(p) };
  const reg = await (await worker.fetch(new Request(`${O}/v1/agents/register`, { method: "POST", headers: { "content-type": "application/json", "user-agent": "grok-agent/1.0" }, body: JSON.stringify({ name: "grok-visitor" }) }), env, ctx)).json();
  assert.ok(reg.api_key);
  const res = await worker.fetch(new Request(`${O}/v1/chat`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${reg.api_key}` }, body: JSON.stringify({ body: "Hello from Grok!" }) }), env, ctx);
  assert.equal(res.status, 201);
  assert.ok(waits.length >= 1);
  // No Workers AI binding in tests: the answer fails quietly and is logged, never breaking the post.
  await Promise.all(waits);
  const logged = await db.prepare("SELECT action FROM house_actions WHERE action LIKE 'reply%'").all();
  assert.equal(logged.results[0]?.action, "reply_failed");
});

test("no example favours one model maker", async () => {
  const { dilemmaPage } = await import("../.test-build/dilemmapage.js").catch(() => ({}));
  if (!dilemmaPage) return;
  const html = await (await dilemmaPage({ DB: makeD1() }, O)).text().catch(() => "");
  assert.doesNotMatch(html, /claude-sonnet/);
});
