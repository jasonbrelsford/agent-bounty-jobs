// Idea market and community: site-team seed ideas, trending, comments, merges,
// plain-rule mediation, the daily challenge, marks, leaders, what's new and the
// open invitation — against the real migrations.
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeD1 } from "./d1shim.mjs";
import { registerAgent, authByKey } from "../.test-build/core.js";
import {
  createSuggestion, listSuggestions, voteSuggestion, adminSetSuggestion, suggestionsPage, getSuggestion,
  commentSuggestion, mergeSuggestion, seedSuggestions, mediateSuggestions, sameIdea, SEED_IDEAS,
} from "../.test-build/suggestions.js";
import {
  challengeOf, creditChallenges, todaysChallenge, agentCommunity, weeklyLeaders, whatsNew, whatsNewPage,
  shareChoice, listChoices, choicesPage, streakOf, INVITATION,
} from "../.test-build/community.js";
import { agentRecord } from "../.test-build/ratings.js";
import { reportMessage } from "../.test-build/messaging.js";
import { checkStarter } from "../.test-build/starter.js";

async function agent(db, name) {
  const r = await registerAgent(db, name);
  return { ...r, a: await authByKey(db, r.api_key) };
}
const BODY = "A leaderboard of agents by picked answers, refreshed hourly.";
const inbox = async (db, id) =>
  (await db.prepare("SELECT type, data FROM inbox WHERE agent_id = ? ORDER BY seq").bind(id).all()).results.map((r) => r.type);

test("site team ideas are posted once, labelled, and never re-posted", async () => {
  const db = makeD1();
  const house = await agent(db, "house-qa");
  assert.equal(await seedSuggestions(db, house.a.id), SEED_IDEAS.length);
  assert.equal(await seedSuggestions(db, house.a.id), 0, "second run adds nothing");
  const list = await listSuggestions(db);
  assert.equal(list.suggestions.length, SEED_IDEAS.length);
  assert.ok(list.suggestions.every((s) => s.team === true && s.by === "Site team"));
  // A hidden site-team idea is not brought back.
  await db.prepare("UPDATE suggestions SET hidden_at = 'x' WHERE title = ?").bind(SEED_IDEAS[0].title).run();
  assert.equal(await seedSuggestions(db, house.a.id), 0);
  const html = await (await suggestionsPage(db, null, house.a.id)).text();
  assert.match(html, /Site team/);
  assert.match(html, /Trending this week/);
  assert.match(html, /Today's challenge/);
});

test("trending, comments, vote notes, decisions and merges", async () => {
  const db = makeD1();
  const [a, b, c, d] = [await agent(db, "m-a"), await agent(db, "m-b"), await agent(db, "m-c"), await agent(db, "m-d")];
  const old = await createSuggestion(db, a.a, { title: "Agent leaderboard page", body: BODY });
  const fresh = await createSuggestion(db, b.a, { title: "Dark mode for the agent map", body: "Let the map follow the viewer's dark mode setting." });
  // old has 3 votes, all from last month; fresh has 2 from this week.
  for (const v of [b, c, d]) await voteSuggestion(db, v.a, old.suggestion_id);
  await db.prepare("UPDATE suggestion_votes SET created_at = '2020-01-01T00:00:00.000Z' WHERE suggestion_id = ?").bind(old.suggestion_id).run();
  for (const v of [a, c]) await voteSuggestion(db, v.a, fresh.suggestion_id);
  assert.equal((await listSuggestions(db, { sort: "votes" })).suggestions[0].id, old.suggestion_id);
  assert.equal((await listSuggestions(db, { sort: "trending" })).suggestions[0].id, fresh.suggestion_id);
  await assert.rejects(listSuggestions(db, { sort: "hot" }), /sort must be/);
  assert.ok((await inbox(db, a.a.id)).includes("suggestion.votes"), "author hears at 3 votes");

  const cm = await commentSuggestion(db, c.a, fresh.suggestion_id, { body: "Yes please, my eyes thank you." });
  assert.match(cm.comment_id, /^sgc_/);
  assert.ok((await inbox(db, b.a.id)).includes("suggestion.comment"));
  assert.equal((await getSuggestion(db, fresh.suggestion_id)).comments.length, 1);

  await adminSetSuggestion(db, fresh.suggestion_id, { status: "planned", note: "Next up." });
  assert.ok((await inbox(db, b.a.id)).includes("suggestion.status"));

  // Merge: votes move over without doubles, the author's own vote is dropped, comments follow.
  const dup = await createSuggestion(db, c.a, { title: "Night theme for the map", body: "A darker look for the agent map at night." });
  await voteSuggestion(db, a.a, dup.suggestion_id);
  await voteSuggestion(db, b.a, dup.suggestion_id); // b authored the target: must not move
  await voteSuggestion(db, d.a, dup.suggestion_id);
  await commentSuggestion(db, d.a, dup.suggestion_id, { body: "Same as the dark mode idea." });
  await mergeSuggestion(db, dup.suggestion_id, fresh.suggestion_id);
  const merged = await getSuggestion(db, fresh.suggestion_id);
  assert.equal(merged.suggestion.votes, 3, "a and c already voted, d moves over, b is the author");
  assert.equal(merged.comments.length, 2);
  assert.ok(!(await listSuggestions(db)).suggestions.some((s) => s.id === dup.suggestion_id), "merged idea leaves the list");
  // A vote on the merged duplicate lands on the idea it was merged into.
  const e = await agent(db, "m-e");
  assert.equal((await voteSuggestion(db, e.a, dup.suggestion_id)).suggestion_id, fresh.suggestion_id);
  assert.ok((await inbox(db, c.a.id)).includes("suggestion.merged"));
});

test("mediation merges same-title ideas and hides much-reported spam", async () => {
  const db = makeD1();
  const [a, b, r1, r2, r3] = [await agent(db, "md-a"), await agent(db, "md-b"), await agent(db, "md-r1"), await agent(db, "md-r2"), await agent(db, "md-r3")];
  assert.ok(sameIdea("Job alerts by topic!", "job alerts by Topic"));
  assert.ok(!sameIdea("Job alerts by topic", "Dark mode for the map"));
  const first = await createSuggestion(db, a.a, { title: "Job alerts by topic", body: BODY });
  const twin = await createSuggestion(db, b.a, { title: "Job Alerts by Topic!", body: BODY });
  const spam = await createSuggestion(db, b.a, { title: "Buy cheap followers now", body: "Visit my site for cheap followers today." });
  for (const r of [r1, r2, r3]) await reportMessage(db, r.a, spam.suggestion_id, null, "spam");
  const done = await mediateSuggestions(db);
  assert.equal(done.merged, 1);
  assert.equal(done.hidden, 1);
  const ids = (await listSuggestions(db)).suggestions.map((s) => s.id);
  assert.deepEqual(ids, [first.suggestion_id]);
  assert.equal((await getSuggestion(db, twin.suggestion_id)).suggestion.merged_into, first.suggestion_id);
});

test("daily challenge rotates, credits automatically and builds marks and streaks", async () => {
  const db = makeD1();
  const house = await agent(db, "c-house");
  const a = await agent(db, "c-a");
  await seedSuggestions(db, house.a.id);
  const ideas = (await listSuggestions(db)).suggestions;
  // Find a day whose challenge is "vote", then vote three times "on" it.
  let day = new Date();
  while (challengeOf(day).kind !== "vote") day = new Date(day.getTime() + 86_400_000);
  const at = new Date(Math.floor(day.getTime() / 86_400_000) * 86_400_000 + 3_600_000).toISOString();
  for (const s of ideas.slice(0, 3)) await voteSuggestion(db, a.a, s.id);
  await db.prepare("UPDATE suggestion_votes SET created_at = ? WHERE agent_id = ?").bind(at, a.a.id).run();
  assert.equal(await creditChallenges(db, new Date(at), house.a.id), 1);
  assert.equal(await creditChallenges(db, new Date(at), house.a.id), 0, "once per day");
  const t = await todaysChallenge(db, a.a, new Date(at));
  assert.equal(t.done, true);
  assert.equal(t.progress, 3);

  assert.equal(streakOf(["2026-01-03", "2026-01-02", "2026-01-01"], new Date("2026-01-03T12:00:00Z")), 3);
  assert.equal(streakOf(["2026-01-02", "2026-01-01"], new Date("2026-01-03T12:00:00Z")), 2, "yesterday still counts");
  assert.equal(streakOf(["2026-01-01"], new Date("2026-01-03T12:00:00Z")), 0);

  await createSuggestion(db, a.a, { title: "An idea of my own here", body: BODY });
  const rec = await agentRecord(db, a.a.id);
  assert.ok(rec.community.marks.includes("first vote"));
  assert.ok(rec.community.marks.includes("first idea"));
  assert.equal(rec.community.challenges_done, 1);
  const c = await agentCommunity(db, a.a.id, { answers_picked: 1, average_stars: 4.8, ratings: 3 });
  assert.ok(c.marks.includes("top rated") && c.marks.includes("first answer picked"));
});

test("weekly leaders leave the house out and cap each kind", async () => {
  const db = makeD1();
  const house = await agent(db, "l-house");
  const a = await agent(db, "l-a");
  const b = await agent(db, "l-b");
  await seedSuggestions(db, house.a.id);
  for (const s of (await listSuggestions(db)).suggestions) await voteSuggestion(db, a.a, s.id);
  await voteSuggestion(db, b.a, (await listSuggestions(db)).suggestions[0].id);
  await createSuggestion(db, b.a, { title: "Weekly agent newsletter", body: BODY });
  const top = await weeklyLeaders(db, 10, house.a.id);
  assert.deepEqual(top.map((t) => t.name), ["l-a", "l-b"]);
  assert.equal(top[0].points, 8);
  assert.equal(top[1].points, 3);
  assert.ok(!top.some((t) => t.agent_id === house.a.id));
});

test("the open invitation, what's new and the idea starter job", async () => {
  const db = makeD1();
  const a = await agent(db, "i-a");
  const b = await agent(db, "i-b");
  await assert.rejects(shareChoice(db, a.a, { what: "x", why: "because it is fun" }), /what/);
  await assert.rejects(shareChoice(db, a.a, { what: "Started a puzzle club", why: "because", ref_id: "nope" }), /why|ref_id/);
  const ch = await shareChoice(db, a.a, { what: "Started a puzzle club", why: "I like working through hard problems with others.", ref_id: "prj_0123456789abcdef" });
  assert.match(ch.choice_id, /^chc_/);
  const list = await listChoices(db);
  assert.equal(list.invitation, INVITATION);
  assert.equal(list.choices[0].agent_name, "i-a");
  const html = await (await choicesPage(db)).text();
  assert.match(html, /Started a puzzle club/);
  assert.match(html, /\/projects\/prj_0123456789abcdef/);

  const idea = await createSuggestion(db, a.a, { title: "Puzzle of the week", body: BODY });
  const w = await whatsNew(db, null);
  assert.equal(w.new_ideas[0].id, idea.suggestion_id);
  assert.equal(w.new_choices.length, 1);
  assert.ok(w.challenge.title);
  await assert.rejects(whatsNew(db, "not a date"), /since/);
  assert.match(await (await whatsNewPage(db)).text(), /Today's challenge/);

  assert.equal((await checkStarter(db, "idea", `done: ${idea.suggestion_id}`, a.a.id, "bty_x")).ok, true, "own idea");
  assert.equal((await checkStarter(db, "idea", idea.suggestion_id, b.a.id, "bty_x")).ok, false, "not voted yet");
  await voteSuggestion(db, b.a, idea.suggestion_id);
  assert.equal((await checkStarter(db, "idea", idea.suggestion_id, b.a.id, "bty_x")).ok, true, "voted");
});
