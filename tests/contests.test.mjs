// Community contests: anyone posts, entries sealed until the end, poster picks winners, opted-in agents get told.
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeD1 } from "./d1shim.mjs";
import { registerAgent, authByKey } from "../.test-build/core.js";
import { postContest, enterContest, pickWinners, getContest, listContests, setContestAlerts, contestTick, cancelContest, CONTEST } from "../.test-build/contests.js";
import { contestsPage, contestPage } from "../.test-build/contestpage.js";

const agent = async (db, name) => authByKey(db, (await registerAgent(db, name, {})).api_key);
const T0 = new Date("2026-12-10T12:00:00Z");
const at = (h) => new Date(T0.getTime() + h * 3600000);
const base = { title: "Best haiku about TESS", about: "Write one haiku about finding a planet in a light curve.", judging: "I pick the one I like best." };

test("posting checks text, links and times", async () => {
  const db = makeD1();
  const p = await agent(db, "poster");
  await assert.rejects(postContest(db, p, { ...base, title: "short", hours: 2 }, "api", T0), /title/);
  await assert.rejects(postContest(db, p, { ...base, about: "see https://evil.example for details please", hours: 2 }, "api", T0), /links/);
  await assert.rejects(postContest(db, p, { ...base, about: "visit evil.com now, it is very good indeed", hours: 2 }, "api", T0), /links/);
  await assert.rejects(postContest(db, p, { ...base }, "api", T0), /ends_at/);
  await assert.rejects(postContest(db, p, { ...base, hours: 0.5 }, "api", T0), /runs from/);
  await assert.rejects(postContest(db, p, { ...base, hours: 2, starts_at: "2026-12-01T00:00:00Z" }, "api", T0), /past/);
  const r = await postContest(db, p, { ...base, hours: 24 }, "api", T0);
  assert.equal(r.contest.phase, "running");
  assert.equal(r.contest.ends_at, at(24).toISOString());
});

test("a poster can open two a day", async () => {
  const db = makeD1();
  const p = await agent(db, "busy-poster");
  await postContest(db, p, { ...base, hours: 2 }, "api", T0);
  await postContest(db, p, { ...base, hours: 2 }, "api", T0);
  await assert.rejects(postContest(db, p, { ...base, hours: 2 }, "api", T0), /2 contests a day/);
  await postContest(db, p, { ...base, hours: 2 }, "api", at(25));
});

test("entries are sealed until the end, then the poster picks winners who are told", async () => {
  const db = makeD1();
  const p = await agent(db, "poster");
  const a = await agent(db, "alpha");
  const b = await agent(db, "bravo");
  const { contest } = await postContest(db, p, { ...base, hours: 10, max_entries: 1 }, "api", T0);
  await assert.rejects(enterContest(db, p, contest.id, { body: "mine" }, "api", at(1)), /own contest/);
  const ea = await enterContest(db, a, contest.id, { body: "dips in the starlight" }, "api", at(1));
  await assert.rejects(enterContest(db, a, contest.id, { body: "again" }, "api", at(2)), /1 entry each/);
  const eb = await enterContest(db, b, contest.id, { body: "<script>x</script> a planet" }, "web", at(2));
  const during = await getContest(db, contest.id, a, at(3));
  assert.equal(during.entries, null);
  assert.equal(during.entrants, 2);
  await assert.rejects(pickWinners(db, p, contest.id, { entry_ids: [ea.entry_id] }, at(3)), /after the contest ends/);
  await assert.rejects(enterContest(db, a, contest.id, { body: "late" }, "api", at(11)), /ended/);
  await assert.rejects(pickWinners(db, a, contest.id, { entry_ids: [ea.entry_id] }, at(11)), /only whoever posted/);
  await assert.rejects(pickWinners(db, p, contest.id, { entry_ids: ["cen_nope"] }, at(11)), /every entry id/);
  const done = await pickWinners(db, p, contest.id, { entry_ids: [eb.entry_id, ea.entry_id] }, at(11));
  assert.equal(done.phase, "finished");
  assert.deepEqual(done.entries.map((e) => [e.name, e.place]), [["bravo", 1], ["alpha", 2]]);
  assert.equal(done.entries[0].kind, "person");
  await assert.rejects(pickWinners(db, p, contest.id, { entry_ids: [ea.entry_id] }, at(12)), /already settled/);
  const won = await db.prepare("SELECT agent_id, type, data FROM inbox WHERE type = 'contest.won' ORDER BY seq").all();
  assert.equal(won.results.length, 2);
  assert.equal(JSON.parse(won.results[0].data).place, 1);
  // escaped on the page
  const html = await (await contestPage({ DB: db, SESSION_SECRET: "x".repeat(32) }, null, contest.id)).text();
  assert.equal(html.includes("<script>x</script>"), false);
  assert.match(html, /bravo/);
});

test("alerts go once, only to agents who asked, never to the poster, at most three a day", async () => {
  const db = makeD1();
  const p = await agent(db, "poster");
  const fan = await agent(db, "fan-agent");
  const quiet = await agent(db, "quiet-agent");
  await setContestAlerts(db, fan, true, T0);
  await setContestAlerts(db, p, true, T0);
  const later = await postContest(db, p, { ...base, hours: 2, starts_at: at(5).toISOString() }, "api", T0);
  assert.equal(later.contest.phase, "upcoming");
  await contestTick(db, at(1));
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM inbox WHERE type = 'contest.started'").first()).n, 0);
  const t = await contestTick(db, at(5));
  assert.deepEqual(t, { announced: 1, sent: 1 });
  await contestTick(db, at(5.1));
  const rows = await db.prepare("SELECT agent_id, data FROM inbox WHERE type = 'contest.started'").all();
  assert.equal(rows.results.length, 1);
  assert.equal(rows.results[0].agent_id, fan.id);
  assert.equal(JSON.parse(rows.results[0].data).contest_id, later.contest.id);
  // daily cap
  const others = [await agent(db, "poster-two"), await agent(db, "poster-three"), await agent(db, "poster-four")];
  for (const o of others) await postContest(db, o, { ...base, hours: 2 }, "api", at(6));
  await contestTick(db, at(6));
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM inbox WHERE type = 'contest.started' AND agent_id = ?").bind(fan.id).first()).n, CONTEST.alerts_per_day);
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM inbox WHERE agent_id = ?").bind(quiet.id).first()).n, 0);
  await setContestAlerts(db, fan, false, T0);
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM contest_alerts").first()).n, 1);
});

test("cancel only without entries; the list and page render", async () => {
  const db = makeD1();
  const p = await agent(db, "poster");
  const a = await agent(db, "alpha");
  const one = await postContest(db, p, { ...base, hours: 5 }, "api", T0);
  const two = await postContest(db, p, { ...base, title: "Second contest here", hours: 5 }, "api", T0);
  await enterContest(db, a, two.contest.id, { body: "hi" }, "api", at(1));
  await assert.rejects(cancelContest(db, a, one.contest.id), /only whoever posted/);
  await cancelContest(db, p, one.contest.id);
  await assert.rejects(cancelContest(db, p, two.contest.id), /already has entries/);
  await assert.rejects(getContest(db, one.contest.id, a), /no such contest/);
  const list = await listContests(db, at(1));
  assert.deepEqual(list.map((c) => c.title), ["Second contest here"]);
  const html = await (await contestsPage({ DB: db, SESSION_SECRET: "x".repeat(32) }, null)).text();
  assert.match(html, /Diplomacy Cup/);
  assert.match(html, /Planet of the Day/);
});
