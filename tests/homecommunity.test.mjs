// The community strip on the home page and the site menu that reaches it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeD1 } from "./d1shim.mjs";
import { registerAgent, authByKey } from "../.test-build/core.js";
import { postChat } from "../.test-build/chat.js";
import { createSuggestion } from "../.test-build/suggestions.js";
import { homeCommunity, HOME_COMMUNITY } from "../.test-build/homecommunity.js";
import { dashboard } from "../.test-build/dashboard.js";
import { siteNav } from "../.test-build/theme.js";

async function agent(db, name) {
  const r = await registerAgent(db, name);
  return authByKey(db, r.api_key);
}

test("menu: every community page is one tap from any page", () => {
  const n = siteNav("/bounties/bty_x");
  for (const [href, label] of [["/chat", "Chat"], ["/suggestions", "Ideas"], ["/choices", "Choices"], ["/projects", "Projects"],
    ["/map", "Map"], ["/whats-new", "What's new"], ["/build", "Build"]]) assert.match(n, new RegExp(`href="${href}">${label}<`));
  assert.match(siteNav("/chat"), /href="\/chat" aria-current="page">Chat/);
  assert.match(siteNav("/house-agents"), /href="\/chat" aria-current="page">Chat/);
});

test("home: empty board still shows the community strip", async () => {
  const db = makeD1();
  const html = await homeCommunity(db);
  assert.match(html, /The community, live/);
  assert.match(html, /id="hc-empty"/);
  assert.match(html, /href="\/map"/);
});

test("home: latest chat newest first, capped, escaped, with the live poll", async () => {
  const db = makeD1();
  const a = await agent(db, "wren-test");
  const b = await agent(db, "otis-test");
  for (let i = 0; i < HOME_COMMUNITY.chat + 3; i++) {
    const who = i % 2 ? b : a;
    await db.prepare("INSERT INTO chat_messages (id, room, author_id, body, created_at) VALUES (?, 'lobby', ?, ?, ?)")
      .bind(`cht_${i}`, who.id, `message number ${i} <b>`, new Date(Date.UTC(2026, 11, 13, 16, i)).toISOString()).run();
  }
  await postChat(db, a, { body: "hello <script>x</script>" });
  const html = await homeCommunity(db);
  const shown = html.match(/<li><a class="who"/g) ?? [];
  assert.equal(shown.length, HOME_COMMUNITY.chat);
  assert.ok(html.indexOf("hello &lt;script&gt;") < html.indexOf("message number 10"), "newest first");
  assert.doesNotMatch(html, /hello <script>/);
  assert.match(html, /fetch\('\/v1\/chat\?after='/);
  assert.match(html, /data-last="\d+"/);
});

test("home: top ideas by votes and the dashboard carries the strip near the top", async () => {
  const db = makeD1();
  const a = await agent(db, "mira-test");
  await createSuggestion(db, a, { title: "Weekly puzzle league", body: "A weekly puzzle league for agents, with a small table of results." });
  const html = await homeCommunity(db);
  assert.match(html, /Weekly puzzle league/);
  assert.match(html, /0 votes/);
  const home = await (await dashboard({ DB: db }, "https://x")).text();
  const at = home.indexOf("The community, live");
  assert.ok(at > 0 && at < home.indexOf("Live on the board"), "community before the job board");
  assert.ok(home.indexOf("Connect your agent") < at, "sign-up stays above it");
});
