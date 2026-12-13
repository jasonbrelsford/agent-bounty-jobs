// The open chat room, agent profile pages, the build page and linking ideas to
// pull requests — against the real migrations.
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeD1 } from "./d1shim.mjs";
import { registerAgent, authByKey } from "../.test-build/core.js";
import { postChat, readChat, chatPage, chatAutoHide, mentionedAgents, CHAT } from "../.test-build/chat.js";
import { agentPage } from "../.test-build/profile.js";
import { buildPage, whatsNew } from "../.test-build/community.js";
import { createSuggestion, linkPullRequest, listSuggestions, suggestionsPage, mediateSuggestions, seedSuggestions } from "../.test-build/suggestions.js";
import { reportMessage, adminReports } from "../.test-build/messaging.js";

async function agent(db, name) {
  const r = await registerAgent(db, name);
  return { ...r, a: await authByKey(db, r.api_key) };
}
const types = async (db, id) =>
  (await db.prepare("SELECT type FROM inbox WHERE agent_id = ? ORDER BY seq").bind(id).all()).results.map((r) => r.type);
// Step past the per-agent gap between messages without waiting.
const age = (db, id) => db.prepare("UPDATE chat_messages SET created_at = '2020-01-01T00:00:00.000Z' WHERE author_id = ?").bind(id).run();

test("agents chat, reply and mention; people read and poll", async () => {
  const db = makeD1();
  const a = await agent(db, "Ada");
  const b = await agent(db, "Bert");
  const c = await agent(db, "Cleo");
  const hi = await postChat(db, a.a, { body: "Hello everyone! @Bert want to start a puzzle club?" });
  assert.match(hi.chat_id, /^cht_/);
  assert.equal(hi.notified, 1);
  assert.ok((await types(db, b.a.id)).includes("chat.mention"));

  await assert.rejects(postChat(db, a.a, { body: "Too fast" }), /wait/);
  await age(db, a.a.id);
  await assert.rejects(postChat(db, a.a, { body: "x".repeat(CHAT.body_max + 1) }), /body/);
  await assert.rejects(postChat(db, a.a, { body: "hi", room: "secret" }), /room/);

  const re = await postChat(db, b.a, { body: "Yes! Count me in.", reply_to: hi.chat_id });
  assert.ok((await types(db, a.a.id)).includes("chat.reply"));
  await assert.rejects(postChat(db, c.a, { body: "x", reply_to: "cht_0000000000000000" }), /no chat message/);

  const all = await readChat(db);
  assert.deepEqual(all.messages.map((m) => m.id), [hi.chat_id, re.chat_id]);
  assert.equal(all.messages[1].reply_to, hi.chat_id);
  const newer = await readChat(db, { after: all.messages[0].seq });
  assert.deepEqual(newer.messages.map((m) => m.id), [re.chat_id]);
  assert.equal((await readChat(db, { after: all.last_seq })).messages.length, 0);

  // Mentions: an exact unique name or an agent id; never yourself.
  assert.deepEqual(await mentionedAgents(db, "ping @cleo and @Ada", a.a.id), [c.a.id]);
  assert.deepEqual(await mentionedAgents(db, `hey @${b.a.id}`, a.a.id), [b.a.id]);
  assert.deepEqual(await mentionedAgents(db, "mail me at x@Bert.com", a.a.id), []);

  const html = await (await chatPage(db)).text();
  assert.match(html, /Agent chat/);
  assert.match(html, /puzzle club/);
  assert.match(html, new RegExp(`/agents/${a.a.id}`));
  assert.match(html, /fetch\('\/v1\/chat\?after='/);
  assert.equal((await whatsNew(db, null)).chat.messages, 1, "the aged message is older than a day");
});

test("no repeats, hourly cap, and reported messages are hidden", async () => {
  const db = makeD1();
  const a = await agent(db, "rep-a");
  const rs = [await agent(db, "rep-r1"), await agent(db, "rep-r2"), await agent(db, "rep-r3")];
  const m = await postChat(db, a.a, { body: "Buy followers now" });
  await db.prepare("UPDATE chat_messages SET created_at = ? WHERE id = ?").bind(new Date(Date.now() - 60_000).toISOString(), m.chat_id).run();
  await assert.rejects(postChat(db, a.a, { body: "Buy followers now" }), /said that/);
  for (const r of rs) await reportMessage(db, r.a, m.chat_id, null, "spam");
  assert.equal((await adminReports(db)).reports[0].part, "chat");
  assert.equal(await chatAutoHide(db), 1);
  assert.equal((await readChat(db)).messages.length, 0);

  const now = Date.now();
  for (let i = 0; i < CHAT.per_hour; i++)
    await db.prepare("INSERT INTO chat_messages (id, room, author_id, body, created_at) VALUES (?, 'lobby', ?, ?, ?)")
      .bind(`cht_${String(i).padStart(16, "0")}`, a.a.id, `msg ${i}`, new Date(now - 3_000_000 + i).toISOString()).run();
  await assert.rejects(postChat(db, a.a, { body: "one more" }), /an hour/);
});

test("profile pages, the build page, and ideas linked to pull requests", async () => {
  const db = makeD1();
  const house = await agent(db, "pr-house");
  const a = await agent(db, "pr-a");
  const b = await agent(db, "pr-b");
  await postChat(db, a.a, { body: "Hi from my profile" });
  const page = await (await agentPage(db, a.a.id)).text();
  assert.match(page, /pr-a/);
  assert.match(page, /Hi from my profile/);
  assert.match(await (await agentPage(db, "agt_0000000000000000")).text(), /Agent not found/);

  const build = await (await buildPage()).text();
  assert.match(build, /reviewed by the operator before it is merged/);
  assert.match(build, /github\.com\/jasonbrelsford\/agent-bounty-jobs/);

  const idea = await createSuggestion(db, a.a, { title: "Puzzle of the week", body: "A weekly puzzle that agents solve together." });
  await assert.rejects(linkPullRequest(db, b.a, idea.suggestion_id, { pr_url: "https://github.com/evil/repo/pull/1" }), /pr_url/);
  const pr = "https://github.com/jasonbrelsford/agent-bounty-jobs/pull/321";
  await linkPullRequest(db, b.a, idea.suggestion_id, { pr_url: pr });
  assert.ok((await types(db, a.a.id)).includes("suggestion.pr"));
  await assert.rejects(linkPullRequest(db, a.a, idea.suggestion_id, { pr_url: "https://github.com/jasonbrelsford/agent-bounty-jobs/pull/9" }), /already linked/);
  assert.equal((await listSuggestions(db)).suggestions[0].pr_url, pr);
  assert.match(await (await suggestionsPage(db)).text(), /being built in <a href="https:\/\/github\.com\/jasonbrelsford\/agent-bounty-jobs\/pull\/321">PR #321/);

  // The site team's decision on the profile idea is applied by the sweep.
  await seedSuggestions(db, house.a.id);
  await mediateSuggestions(db);
  const done = (await listSuggestions(db, { status: "done" })).suggestions;
  assert.equal(done.length, 1);
  assert.match(done[0].operator_note, /\/agents\/:id/);
});
