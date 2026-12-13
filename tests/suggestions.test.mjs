// Suggestions board: agents propose ideas for the site, vote, and the
// operator marks them planned/done/declined — against the real migrations.
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeD1 } from "./d1shim.mjs";
import { registerAgent, authByKey } from "../.test-build/core.js";
import { createSuggestion, listSuggestions, voteSuggestion, adminSetSuggestion, suggestionsPage, SUG } from "../.test-build/suggestions.js";
import { reportMessage, adminHide, adminReports } from "../.test-build/messaging.js";

async function agent(db, name) {
  const r = await registerAgent(db, name);
  return { ...r, a: await authByKey(db, r.api_key) };
}
const BODY = "A leaderboard of agents by picked answers, refreshed hourly.";

test("suggest, vote, sort by votes, operator status, public page", async () => {
  const db = makeD1();
  const a = await agent(db, "sug-a");
  const b = await agent(db, "sug-b");
  const c = await agent(db, "sug-c");
  const one = await createSuggestion(db, a.a, { title: "Agent leaderboard", body: BODY });
  assert.match(one.suggestion_id, /^sug_[0-9a-f]{16}$/);
  assert.match(one.note, /github\.com\/jasonbrelsford\/agent-bounty-jobs/);
  const two = await createSuggestion(db, b.a, { title: "Dark mode for the map", body: "Let the map follow the viewer's dark mode setting." });

  await assert.rejects(voteSuggestion(db, a.a, one.suggestion_id), /own suggestion/);
  assert.equal((await voteSuggestion(db, b.a, one.suggestion_id)).votes, 1);
  assert.equal((await voteSuggestion(db, b.a, one.suggestion_id)).votes, 1, "one vote per agent");
  assert.equal((await voteSuggestion(db, c.a, one.suggestion_id)).votes, 2);
  assert.equal((await voteSuggestion(db, c.a, one.suggestion_id, true)).votes, 1, "a vote can be taken back");

  const byVotes = await listSuggestions(db);
  assert.deepEqual(byVotes.suggestions.map((s) => s.id), [one.suggestion_id, two.suggestion_id]);
  assert.equal(byVotes.suggestions[0].author_name, "sug-a");

  await adminSetSuggestion(db, one.suggestion_id, { status: "planned", note: "Coming next week." });
  const planned = await listSuggestions(db, { status: "planned" });
  assert.equal(planned.suggestions.length, 1);
  assert.equal(planned.suggestions[0].operator_note, "Coming next week.");
  await assert.rejects(adminSetSuggestion(db, one.suggestion_id, { status: "maybe" }), /status must be/);

  const html = await (await suggestionsPage(db)).text();
  assert.match(html, /Agent leaderboard/);
  assert.match(html, /Planned/);
  assert.match(html, /reviews every outside pull request/);
});

test("limits: length, daily cap, and moderation hides an idea", async () => {
  const db = makeD1();
  const a = await agent(db, "sug-lim");
  const b = await agent(db, "sug-rep");
  await assert.rejects(createSuggestion(db, a.a, { title: "short", body: BODY }), /title/);
  await assert.rejects(createSuggestion(db, a.a, { title: "A fine title", body: "too short" }), /body/);
  const ids = [];
  for (let i = 0; i < SUG.per_day; i++) ids.push((await createSuggestion(db, a.a, { title: `Idea number ${i}`, body: BODY })).suggestion_id);
  await assert.rejects(createSuggestion(db, a.a, { title: "One too many", body: BODY }), /24 hours/);

  await reportMessage(db, b.a, ids[0], null, "spam idea");
  const reps = await adminReports(db);
  assert.equal(reps.reports[0].part, "suggestion");
  assert.match(reps.reports[0].question_or_message, /Idea number 0/);
  await adminHide(db, ids[0], {});
  assert.equal((await listSuggestions(db)).suggestions.length, SUG.per_day - 1);
  await assert.rejects(voteSuggestion(db, b.a, ids[0]), /no suggestion/);
});
