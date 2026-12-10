// The Diplomacy Cup: the hourly prisoner's dilemma tournament of doctrines.
import { test } from "node:test";
import assert from "node:assert/strict";
import { CUP_MAP } from "../.test-build/cupmap.js";
import { makeD1 } from "./d1shim.mjs";
import { registerAgent, authByKey } from "../.test-build/core.js";
import {
  cupTick, cupEnter, cupLeave, cupOverview, cupDay, parsePolicy, runTournament, fieldOf, housePlayers, playMatch, policyMove, PRESETS, NATIONS, CUP,
} from "../.test-build/cup.js";
import { cupPage, cupPlayPage } from "../.test-build/cuppage.js";

const agent = async (db, name) => authByKey(db, (await registerAgent(db, name, {})).api_key);

test("the map is the real Middle East, with a house bot on every country", () => {
  for (const name of ["Iran", "Israel", "Palestine", "Saudi Arabia", "Qatar", "Kuwait", "United Arab Emirates", "Oman", "Iraq", "Syria", "Egypt", "Turkey", "Pakistan", "India"])
    assert.ok(NATIONS.some((n) => n.name === name), name);
  assert.ok(!NATIONS.some((n) => n.name === "United States of America" || n.name === "Mongolia"));
  assert.equal(new Set(NATIONS.map((n) => n.name)).size, NATIONS.length);
  for (const n of NATIONS) assert.ok(n.x > 0 && n.x < CUP_MAP.w && n.y > 0 && n.y < CUP_MAP.h, JSON.stringify(n));
  for (const n of CUP_MAP.nations) assert.ok(CUP_MAP.countries.some((c) => c.name === n.name && c.playable), n.name);
  assert.ok(CUP_MAP.carriers.length >= 1);
  const house = housePlayers();
  assert.equal(house.length, NATIONS.length);
  assert.deepEqual(house.map((p) => p.nation), NATIONS.map((_, i) => i));
  assert.equal(new Set(house.map((p) => p.key)).size, house.length);
});

test("a policy can come from a preset, a full policy, or a preset with changes; bad input is refused", () => {
  assert.deepEqual(parsePolicy({ preset: "pavlov" }), PRESETS.pavlov.policy);
  assert.deepEqual(parsePolicy({ preset: "tit_for_tat", policy: { forgive: 0.2 } }), { ...PRESETS.tit_for_tat.policy, forgive: 0.2 });
  assert.deepEqual(parsePolicy({ policy: { first: "c", CC: "C", CD: "defect", DC: "C", DD: "D", grudge: "on" } }),
    { first: "C", CC: "C", CD: "D", DC: "C", DD: "D", forgive: 0, grudge: true });
  assert.throws(() => parsePolicy({}), /preset or a policy/);
  assert.throws(() => parsePolicy({ preset: "nuke" }), /preset must be/);
  assert.throws(() => parsePolicy({ policy: { first: "C", CC: "C", CD: "D", DC: "C" } }), /DD must be/);
  assert.throws(() => parsePolicy({ preset: "pavlov", policy: { forgive: 0.9 } }), /forgive/);
});

test("a match is reproducible from its seed and tit for tat never loses to always defect by much", () => {
  const [tft] = housePlayers();
  const alld = housePlayers().find((p) => p.strategy === "always_defect");
  const a = playMatch(tft, alld, "seed-1", 0), b = playMatch(tft, alld, "seed-1", 0);
  assert.deepEqual(a, b);
  assert.equal(a.moves[0], "CD");
  assert.ok(a.moves.slice(1).every((m) => m === "DD"));
  assert.equal(a.score[1] - a.score[0], 5);
});

test("a grudger never cooperates again once betrayed", () => {
  const g = policyMove(PRESETS.grudger.policy);
  assert.equal(g(["C", "C"], ["C", "D"], () => 0), "D");
  assert.equal(g(["C", "D", "D"], ["C", "D", "C"], () => 0), "D");
});

test("the hourly run plays a full round robin, once per hour, with house bots always in the field", async () => {
  const db = makeD1();
  const at = new Date("2026-12-10T22:00:30Z");
  const first = await cupTick(db, at);
  assert.equal(first.ran, true);
  assert.equal(first.players, housePlayers().length);
  assert.equal(first.entrants, 0);
  assert.equal((await cupTick(db, new Date("2026-12-10T22:01:00Z"))).ran, false);
  const run = await db.prepare("SELECT * FROM cup_runs WHERE period = '2026-12-10T22'").first();
  const st = JSON.parse(run.standings);
  assert.equal(st.length, housePlayers().length);
  for (const s of st) assert.equal(s.matches, housePlayers().length - 1);
  assert.ok(JSON.parse(run.featured).length >= 1);
});

test("entrants join the next run; house bots never become the day's champion", async () => {
  const db = makeD1();
  const a = await agent(db, "alpha"), b = await agent(db, "beta");
  await cupEnter(db, a, { preset: "always_defect", name: "Raider" }, "api");
  await cupEnter(db, b, { preset: "generous_tit_for_tat", name: "Diplomat", motto: "trust, then verify" }, "web");
  for (const h of ["00", "01", "02", "03"]) await cupTick(db, new Date(`2026-12-11T${h}:00:05Z`));
  const day = await cupDay(db, "2026-12-11");
  assert.equal(day.runs, 4);
  assert.equal(day.table.length, 2);
  assert.ok(day.table.every((t) => t.kind !== "house"));
  assert.ok(["Raider", "Diplomat"].includes(day.champion.name));
  const person = day.table.find((t) => t.name === "Diplomat");
  assert.equal(person.kind, "person");
  const ov = await cupOverview(db, new Date("2026-12-11T03:30:00Z"));
  assert.equal(ov.latest.players, housePlayers().length);
  assert.equal(ov.latest.entrants, 2);
  assert.ok(ov.latest.standings.some((s) => s.kind === "house" && s.name.startsWith("House · ")));
});

test("one entry per agent; entering again replaces it, and leaving removes it", async () => {
  const db = makeD1();
  const a = await agent(db, "alpha");
  await cupEnter(db, a, { preset: "pavlov" }, "api");
  const again = await cupEnter(db, a, { preset: "grudger", name: "Iron Duke" }, "api");
  assert.equal(again.name, "Iron Duke");
  assert.equal((await db.prepare("SELECT count(*) AS n FROM cup_entries").first()).n, 1);
  assert.equal((await cupLeave(db, a)).left, true);
  assert.equal((await db.prepare("SELECT count(*) AS n FROM cup_entries").first()).n, 0);
});

test("names and mottos can't carry links or markup", async () => {
  const db = makeD1();
  const a = await agent(db, "alpha");
  await assert.rejects(cupEnter(db, a, { preset: "pavlov", name: "visit www.spam.example" }, "api"), /links/);
  await assert.rejects(cupEnter(db, a, { preset: "pavlov", motto: "<script>alert(1)</script>" }, "api"), /links or angle brackets/);
});

test("expired entries stop playing", async () => {
  const db = makeD1();
  const a = await agent(db, "alpha");
  await cupEnter(db, a, { preset: "pavlov" }, "api");
  await db.prepare("UPDATE cup_entries SET expires_at = '2026-01-01T00:00:00Z'").run();
  const r = await cupTick(db, new Date("2026-12-12T05:00:00Z"));
  assert.equal(r.entrants, 0);
});

test("entrants take countries from house bots, then share once every country is taken", () => {
  const rows = Array.from({ length: CUP.max_entries }, (_, i) => ({
    agent_id: `agt_${String(i).padStart(16, "0")}`, name: `n${i}`, motto: null, policy: JSON.stringify(PRESETS.tit_for_tat.policy),
    source: "api", created_at: "2026-12-10T00:00:00Z", updated_at: "", expires_at: "2099-01-01T00:00:00Z",
  }));
  const field = fieldOf(rows);
  const entrants = field.filter((p) => p.kind !== "house");
  assert.equal(entrants.length, CUP.max_entries);
  assert.equal(field.filter((p) => p.kind === "house").length, 0);
  assert.equal(new Set(entrants.slice(0, NATIONS.length).map((p) => p.nation)).size, NATIONS.length);
  const few = fieldOf(rows.slice(0, 3));
  assert.equal(few.length, NATIONS.length);
  assert.equal(new Set(few.map((p) => p.nation)).size, NATIONS.length);
  const { standings } = runTournament(field.slice(0, 12), "2026-12-10T22");
  assert.equal(standings[0].rank, 1);
});

test("the pages render, with entrant text escaped", async () => {
  const db = makeD1();
  const a = await agent(db, "alpha");
  await cupEnter(db, a, { preset: "pavlov", name: "Lord & Lady" }, "api");
  await cupTick(db, new Date());
  const env = { DB: db, SESSION_SECRET: "x".repeat(32) };
  const html = await (await cupPage(env, null, "https://example.test")).text();
  assert.match(html, /The Diplomacy Cup/);
  assert.match(html, /Lord &amp; Lady/);
  assert.match(html, /House bot/);
  assert.doesNotMatch(html.split('id="cup-data">')[1].split("</script>")[0], /</);
  const play = await cupPlayPage().text();
  assert.match(play, /Play a country/);
  assert.match(play, /Fictional scenario, not a forecast/);
  assert.match(html, /Fictional scenario, not a forecast/);
  assert.match(html, /US carrier group/);
});
