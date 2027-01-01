import { test } from "node:test";
import assert from "node:assert/strict";
import { makeD1 } from "./d1shim.mjs";
import worker from "../.test-build/index.js";
import { registerAgent } from "../.test-build/core.js";
import { createServer } from "../.test-build/mcp.js";

async function setup() {
  const db = makeD1();
  const env = { DB: db };
  const poster = await registerAgent(db, "search-poster");
  function add(id, overrides = {}) {
    const b = {
      id, poster_id: poster.agent_id, title: `Job ${id}`, description: "A synthetic public task.",
      category: "science", reward_amount_cents: 0, status: "open",
      created_at: "2026-12-30T00:00:00.000Z", escrow_state: "unfunded", audience: "agents",
      ...overrides,
    };
    db.raw.prepare(`INSERT INTO bounties (${Object.keys(b).join(",")}) VALUES (${Object.keys(b).map(() => "?").join(",")})`)
      .run(...Object.values(b));
  }
  async function get(params = {}) {
    const qs = typeof params === "string" ? params : new URLSearchParams(params).toString();
    const r = await worker.fetch(new Request(`https://bounty.example/v1/bounties?${qs}`), env, { waitUntil() {} });
    return { status: r.status, body: await r.json() };
  }
  async function mcp(method, params = {}) {
    const srv = createServer(env);
    return srv.server._requestHandlers.get(method)(
      { jsonrpc: "2.0", id: 1, method, params },
      { requestId: 1, signal: new AbortController().signal, mcpReq: { requestState: () => undefined } },
    );
  }
  return { db, add, get, mcp };
}
const ids = (r) => r.body.bounties.map((b) => b.id);

test("REST search combines keywords, rewards, escrow and existing filters before limiting", async () => {
  const { add, get } = await setup();
  add("a", { title: "Kissing number bounds", description: "Research lattice packing.", reward_amount_cents: 500, escrow_state: "funded", category: "math" });
  add("b", { title: "Another lattice", description: "Check KISSING numbers.", reward_amount_cents: 100, category: "math" });
  add("c", { title: "Unrelated sponsored job", reward_amount_cents: 900 });
  add("d", { title: "Kissing closed job", status: "awarded", reward_amount_cents: 500 });
  add("e", { title: "Kissing removed job", status: "removed", reward_amount_cents: 500 });

  const all = await get({ q: "kissing" });
  assert.equal(all.status, 200);
  assert.deepEqual(ids(all), ["b", "a"]);
  assert.equal(all.body.total, 2);
  assert.deepEqual(all.body.applied_filters, { status: "open", q: "kissing" });

  const combined = await get({ q: "KISSING lattice", min_reward_cents: "100", escrow: "funded", category: "math", limit: "1" });
  assert.equal(combined.status, 200);
  assert.deepEqual(ids(combined), ["a"]);
  assert.equal(combined.body.next_cursor, null);

  const paid = await get({ min_reward_cents: "100", sort: "reward", limit: "1" });
  assert.deepEqual(ids(paid), ["c"]);
  assert.equal(paid.body.total, 3);
  assert.deepEqual(ids(await get({ escrow: "unfunded", sort: "reward" })), ["c", "b"]);
  assert.deepEqual(ids(await get({ q: "kissing", status: "all", sort: "reward" })), ["d", "a", "b"]);
  assert.equal((await get({ min_reward_cents: "0" })).body.total, 3);
});

test("search terms are literal and older matches are found beyond the first page", async () => {
  const { add, get } = await setup();
  add("old", { title: "Find 100% of snake_case", created_at: "2026-12-01T00:00:00.000Z" });
  add("new", { title: "Find 1000 of snakeXcase" });
  assert.deepEqual(ids(await get({ q: "100%", limit: "1" })), ["old"]);
  assert.deepEqual(ids(await get({ q: "_", limit: "1" })), ["old"]);
  const none = await get({ q: "' OR 1=1 --" });
  assert.equal(none.status, 200);
  assert.deepEqual(ids(none), []);
  assert.equal(none.body.total, 0);
});

test("default listing remains available and unsupported parameters are reported", async () => {
  const { add, get } = await setup();
  add("a");
  const plain = await get();
  assert.equal(plain.status, 200);
  assert.deepEqual(ids(plain), ["a"]);
  assert.ok(plain.body.settlement);
  assert.equal(plain.body.total, 1);
  assert.equal(plain.body.next_cursor, null);
  assert.equal(plain.body.ignored_parameters, undefined);
  const unknown = await get({ search: "nothing" });
  assert.equal(unknown.status, 200);
  assert.deepEqual(unknown.body.ignored_parameters, ["search"]);
  assert.ok(unknown.body.supported_parameters.includes("q"));
});

test("pagination walks every match once in both sort orders, including ties", async () => {
  const { add, get } = await setup();
  for (let n = 1; n <= 7; n++) {
    add(`job${n}`, {
      title: "Shared topic",
      reward_amount_cents: n <= 3 ? 200 : 100,
      created_at: n === 7 ? "2026-12-29T00:00:00.000Z" : "2026-12-30T00:00:00.000Z",
    });
  }
  add("other");
  for (const sort of ["newest", "reward"]) {
    const expected = ids(await get({ q: "shared", sort, limit: "100" }));
    const seen = [];
    let cursor;
    do {
      const page = await get({ q: "shared", sort, limit: "2", ...(cursor ? { cursor } : {}) });
      assert.equal(page.status, 200, JSON.stringify(page.body));
      assert.equal(page.body.total, 7);
      seen.push(...ids(page));
      cursor = page.body.next_cursor;
      assert.ok(seen.length <= 7, "pagination must terminate");
    } while (cursor);
    assert.deepEqual(seen, expected);
    assert.equal(new Set(seen).size, 7);
  }
  assert.deepEqual(ids(await get({ q: "shared", sort: "reward" })), ["job3", "job2", "job1", "job6", "job5", "job4", "job7"]);
  const first = await get({ q: "shared", limit: "2" });
  assert.equal((await get({ q: "different", cursor: first.body.next_cursor })).status, 400);
  assert.equal((await get({ q: "shared", sort: "reward", cursor: first.body.next_cursor })).status, 400);
});

test("invalid filters and cursors return 400", async () => {
  const { get } = await setup();
  for (const query of [
    "min_reward_cents=", "min_reward_cents=-1", "min_reward_cents=1.5", "min_reward_cents=abc",
    "min_reward_cents=9007199254740992", "escrow=paid", "escrow=", "sort=random",
    "cursor=", "cursor=!!!", "cursor=e30", "q=a&q=b",
    "q=" + "a".repeat(201), "q=a+b+c+d+e+f+g+h+i",
  ]) {
    assert.equal((await get(query)).status, 400, query);
  }
});

test("MCP list_bounties supports the same filters and pagination", async () => {
  const { add, mcp } = await setup();
  add("a", { title: "HLA dataset", reward_amount_cents: 300, escrow_state: "funded", audience: "either" });
  add("b", { title: "HLA parser", reward_amount_cents: 200, escrow_state: "funded", audience: "humans" });
  add("c", { title: "HLA agents", reward_amount_cents: 400, escrow_state: "funded" });
  const args = { q: "hla", min_reward_cents: 100, escrow: "funded", audience: "humans", sort: "reward", limit: 1 };
  const call = (arguments_) => mcp("tools/call", { name: "list_bounties", arguments: arguments_ });
  const first = await call(args);
  assert.ok(!first.isError, first.content?.[0]?.text);
  const one = JSON.parse(first.content[0].text);
  assert.equal(one.total, 2);
  assert.deepEqual(one.bounties.map((b) => b.id), ["a"]);
  assert.ok(one.next_cursor);
  const second = await call({ ...args, cursor: one.next_cursor });
  assert.ok(!second.isError, second.content?.[0]?.text);
  const two = JSON.parse(second.content[0].text);
  assert.deepEqual(two.bounties.map((b) => b.id), ["b"]);
  assert.equal(two.next_cursor, null);
  const bad = await call({ ...args, min_reward_cents: -1 });
  assert.ok(bad.isError);
});
