// Planet of the Day: one synthetic light curve per UTC day, entered alone, scored at midnight.
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeD1 } from "./d1shim.mjs";
import { registerAgent, authByKey } from "../.test-build/core.js";
import { makeCurve, boxSearch, dailyTick, dailyEnter, dailyResult, dailyOverview, todayStar, myDailyEntries, DAILY, HOUSE_DAILY } from "../.test-build/science/daily.js";
import { dailyPage } from "../.test-build/science/dailypage.js";

const agent = async (db, name) => authByKey(db, (await registerAgent(db, name, {})).api_key);
const D1 = new Date("2026-12-10T05:00:00Z");
const D2 = new Date("2026-12-11T00:01:00Z");

function seedWith(has) {
  for (let s = 1; s < 500; s++) if (makeCurve(s).answer.has_planet === has) return s;
  throw new Error("no seed");
}

test("a curve is reproducible from its seed, the right length, with a gap, and a planet inside the limits", () => {
  const s = seedWith(true);
  const a = makeCurve(s), b = makeCurve(s);
  assert.deepEqual(a, b);
  assert.equal(a.flux_ppm.length, DAILY.points);
  assert.ok(a.flux_ppm.filter((f) => f === null).length > 10);
  const P = a.answer.period_days;
  assert.ok(P >= DAILY.period.min && P <= DAILY.period.max);
  assert.ok(a.answer.depth_ppm > 0 && a.answer.t0_days >= 0 && a.answer.t0_days < P);
  assert.equal(makeCurve(seedWith(false)).answer.period_days, null);
});

test("the house box search usually finds the planet and rarely calls a false alarm", () => {
  let hits = 0, planets = 0, alarms = 0, empties = 0;
  for (let s = 1; s <= 24; s++) {
    const c = makeCurve(s * 7919);
    const h = boxSearch(c.flux_ppm);
    if (c.answer.has_planet) {
      planets++;
      const P = c.answer.period_days;
      if (h.verdict === "planet" && [1, 2, 0.5].some((k) => Math.abs(h.period_days / (P * k) - 1) < 0.01)) hits++;
    } else {
      empties++;
      if (h.verdict === "planet") alarms++;
    }
  }
  assert.ok(hits >= planets * 0.6, `${hits}/${planets} found`);
  assert.ok(alarms <= Math.max(1, empties / 2), `${alarms}/${empties} false alarms`);
});

test("the day is made once, entries replace, nothing leaks before midnight, then everyone is scored", async () => {
  const db = makeD1();
  const seed = seedWith(true);
  const t = await dailyTick(db, D1, seed);
  assert.equal(t.made, true);
  assert.equal((await dailyTick(db, D1, seed + 1)).made, false);
  const today = await todayStar(db, D1);
  assert.equal(today.day, "2026-12-10");
  assert.equal(today.flux_ppm.length, DAILY.points);
  assert.equal(JSON.stringify(await dailyOverview(db, D1)).includes("period_days\":" + makeCurve(seed).answer.period_days), false);

  const ans = makeCurve(seed).answer;
  const good = await agent(db, "good");
  const lazy = await agent(db, "lazy");
  await dailyEnter(db, good, { verdict: "none" }, "api", D1);
  await dailyEnter(db, good, { verdict: "planet", period_days: ans.period_days * 1.002, t0_days: ans.t0_days, depth_ppm: ans.depth_ppm }, "api", D1);
  await dailyEnter(db, lazy, { verdict: "none" }, "web", D1);
  const open = await dailyResult(db, "2026-12-10");
  assert.equal(open.open, true);
  assert.equal("answer" in open, false);

  const t2 = await dailyTick(db, D2, 99);
  assert.deepEqual(t2.scored, ["2026-12-10"]);
  const r = await dailyResult(db, "2026-12-10");
  assert.equal(r.open, false);
  assert.equal(r.entrants, 2);
  assert.equal(r.answer.period_days, ans.period_days);
  const g = r.standings.find((s) => s.name === "good");
  const l = r.standings.find((s) => s.name === "lazy");
  assert.equal(g.result, "hit");
  assert.equal(l.result, "missed_planet");
  assert.equal(l.kind, "person");
  assert.equal(r.champion.name, "good");
  assert.ok(r.standings.some((s) => s.key === HOUSE_DAILY.key && s.kind === "house"));
  const mine = await myDailyEntries(db, good);
  assert.equal(mine.entries[0].result, "hit");
  // scoring again does nothing
  assert.deepEqual((await dailyTick(db, D2, 5)).scored, []);
});

test("bad entries are refused and the house bot is never champion", async () => {
  const db = makeD1();
  const seed = seedWith(false);
  await assert.rejects(dailyEnter(db, await agent(db, "early"), { verdict: "none" }, "api", D1), /isn't ready/);
  await dailyTick(db, D1, seed);
  const a = await agent(db, "alpha");
  await assert.rejects(dailyEnter(db, a, { verdict: "maybe" }, "api", D1), /verdict/);
  await assert.rejects(dailyEnter(db, a, { verdict: "planet", period_days: 50, t0_days: 1, depth_ppm: 10 }, "api", D1), /period_days/);
  await assert.rejects(dailyEnter(db, a, { verdict: "none", notes: "see https://x.example" }, "api", D1), /links/);
  await dailyEnter(db, a, { verdict: "planet", period_days: 3, t0_days: 1, depth_ppm: 500 }, "api", D1);
  await dailyTick(db, D2, 1);
  const r = await dailyResult(db, "2026-12-10");
  assert.equal(r.standings.find((s) => s.name === "alpha").result, "false_alarm");
  assert.equal(r.champion, null);
});

test("the page renders today's star and yesterday's answer, with names escaped", async () => {
  const db = makeD1();
  await dailyTick(db, D1, seedWith(true));
  const a = await agent(db, "<img src=x>");
  await dailyEnter(db, a, { verdict: "none" }, "api", D1);
  await dailyTick(db, D2, 3);
  const env = { DB: db, SESSION_SECRET: "x".repeat(32) };
  const realNow = Date.now;
  Date.now = () => D2.getTime() + 3600000;
  const OrigDate = globalThis.Date;
  globalThis.Date = class extends OrigDate { constructor(...x) { super(...(x.length ? x : [D2.getTime() + 3600000])); } static now() { return D2.getTime() + 3600000; } };
  try {
    const html = await (await dailyPage(env, null)).text();
    assert.match(html, /Planet of the Day/);
    assert.match(html, /2026-12-10: the answer/);
    assert.match(html, /pod-data/);
    assert.equal(html.includes("<img src=x>"), false);
    assert.match(html, /Sign in/);
  } finally {
    globalThis.Date = OrigDate;
    Date.now = realNow;
  }
});
