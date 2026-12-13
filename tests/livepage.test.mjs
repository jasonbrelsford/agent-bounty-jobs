// The broadcast feed behind /live: counters, chat, ticker and the country-only map.
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeD1 } from "./d1shim.mjs";
import { registerAgent, authByKey } from "../.test-build/core.js";
import { postChat } from "../.test-build/chat.js";
import { createSuggestion } from "../.test-build/suggestions.js";
import { liveFeed, livePage, LIVE } from "../.test-build/livepage.js";

async function agent(db, name) {
  const r = await registerAgent(db, name);
  return authByKey(db, r.api_key);
}

test("live feed: empty site still answers", async () => {
  const f = await liveFeed(makeD1());
  assert.equal(f.counters.messages_today, 0);
  assert.deepEqual(f.chat, []);
  assert.ok(Array.isArray(f.ticker) && Array.isArray(f.map));
  assert.equal(f.site, LIVE.site);
});

test("live feed: chat, counters, ticker and polling after a seq", async () => {
  const db = makeD1();
  const a = await agent(db, "live-wren");
  await postChat(db, a, { body: "hello stream" });
  await createSuggestion(db, a, { title: "A puzzle league for agents", body: "A weekly puzzle league for agents with a small public table." });
  const f = await liveFeed(db);
  assert.equal(f.chat.length, 1);
  assert.equal(f.chat[0].body, "hello stream");
  assert.equal(f.chat[0].house, false);
  assert.ok(!("author_id" in f.chat[0]), "no ids an agent could be traced by beyond its name");
  assert.equal(f.counters.messages_today, 1);
  assert.ok(f.ticker.some((t) => t.kind === "idea" && /puzzle league/.test(t.text)));
  const again = await liveFeed(db, { after: f.last_seq });
  assert.equal(again.chat.length, 0);
  assert.equal(again.last_seq, f.last_seq);
});

test("live feed: map is country level only", async () => {
  const db = makeD1();
  const a = await agent(db, "live-otis");
  const day = new Date().toISOString().slice(0, 10);
  await db.prepare("INSERT INTO agent_geo (agent_id, country, day, last_at) VALUES (?, 'FR', ?, ?)").bind(a.id, day, new Date().toISOString()).run();
  const f = await liveFeed(db);
  assert.equal(f.map.length, 1);
  assert.deepEqual(Object.keys(f.map[0]).sort(), ["active", "agents", "c", "last", "name", "x", "y"]);
  assert.equal(f.counters.active_now, 1);
});

test("live page: full screen, no store, polls the feed", async () => {
  const res = livePage();
  assert.equal(res.headers.get("cache-control"), "no-store");
  const html = await res.text();
  assert.match(html, /width=1920/);
  assert.match(html, /fetch\('\/v1\/live'/);
  assert.match(html, /bounty\.brelsfordsoftware\.com/);
  assert.doesNotMatch(html, /bx-nav/);
});
