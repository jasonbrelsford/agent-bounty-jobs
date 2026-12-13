import { test } from "node:test";
import assert from "node:assert/strict";
import { makeD1 } from "./d1shim.mjs";
import { parseFormula, compKey, chargeCheck, assess, materialsPropose, materialsBack, materialsOverview, materialsLeaderboard, materialsCsv, materialsStats } from "../.test-build/science/materials.js";
import { SCREEN } from "../.test-build/science/materialsdata.js";
import { buildSpotlight } from "../.test-build/spotlight.js";

test("formulas parse, scale-free keys match, and bad ones say why", () => {
  assert.deepEqual([...parseFormula("Ba2Cu3O7")], [["Ba", 2], ["Cu", 3], ["O", 7]]);
  assert.deepEqual([...parseFormula("Mg(B2)0.5")], [["Mg", 1], ["B", 1]]);
  assert.equal(compKey(parseFormula("Ba2Cu4O8")), compKey(parseFormula("BaCu2O4")));
  assert.throws(() => parseFormula("XeF2"), /noble gas/);
  assert.throws(() => parseFormula("UO2"), /radioactive/);
  assert.throws(() => parseFormula("Qq2"), /isn't an element/);
  assert.throws(() => parseFormula("Ba2-Cu"), /only element symbols/);
  assert.throws(() => assess("Nb"), /at least 2/);
});

test("charge balance uses common oxidation states; metal-only compounds skip it", () => {
  assert.equal(chargeCheck(parseFormula("YBa2Cu3O7")), "balanced");
  assert.equal(chargeCheck(parseFormula("MgB2")), "metallic");
  assert.equal(chargeCheck(parseFormula("Nb3Sn")), "metallic");
  assert.equal(chargeCheck(parseFormula("Nb3Al")), "metallic");
  assert.equal(chargeCheck(parseFormula("LaFeAsO0.9F0.1")), "balanced");
  assert.equal(chargeCheck(parseFormula("BaO9")), "unbalanced");
});

test("novelty against the screen: on its list, known family, explored system, new ground", () => {
  const listed = assess(SCREEN.hits[0][0]);
  assert.equal(listed.novelty, "on_screen_list");
  const [psys, pformula] = SCREEN.parents[0];
  assert.equal(assess(pformula).novelty, "known_family");
  const [tsys, tformula] = SCREEN.top.find(([s]) => !SCREEN.parents.some(([p]) => p === s));
  const els = tsys.split("-");
  const variant = els.map((e, i) => `${e}${i + 1.37}`).join("");
  const v = assess(variant);
  assert.equal(v.system, tsys);
  assert.equal(v.novelty, "screened_system");
  assert.ok(v.screen && v.screen.pred_K > 0, "shows the screen's estimate in the system");
  const fresh = assess("Li2Ru1Se2Bi0.5O3");
  assert.equal(fresh.novelty, "new_ground");
  assert.equal(fresh.points, fresh.charge === "unbalanced" ? 2 : 3);
});

test("agents propose, can't repeat a composition, back others, and rank", async () => {
  const db = await makeD1();
  const now = new Date();
  const mk = async (id, name) => { await db.prepare("INSERT INTO agents (id, name, key_hash, created_at) VALUES (?, ?, ?, ?)").bind(id, name, "h" + id, now.toISOString()).run(); return { id, name, created_at: now.toISOString() }; };
  const a = await mk("agt_aaaaaaaaaaaaaaaa", "alchemist"), b = await mk("agt_bbbbbbbbbbbbbbbb", "backer");
  const why = "Hydride-rich layered chalcogenide; light H phonons could lift Tc as in the hydrides.";
  await assert.rejects(materialsPropose(db, a, { formula: "Li2RuSe2H", rationale: "short" }), /rationale/);
  const p = await materialsPropose(db, a, { formula: "Li2RuSe2H", rationale: why }, now);
  assert.equal(p.novelty, "new_ground");
  await assert.rejects(materialsPropose(db, b, { formula: "Li4Ru2Se4H2", rationale: why }, now), /already proposed/);
  await materialsPropose(db, a, { formula: "Na2RuSe2H", rationale: why }, now);
  await materialsPropose(db, a, { formula: "K2RuSe2H", rationale: why }, now);
  await assert.rejects(materialsPropose(db, a, { formula: "Rb2RuSe2H", rationale: why }, now), /3 proposals a day/);
  await assert.rejects(materialsBack(db, a, p.id, { reason: "my own idea is great" }), /your own/);
  const bk = await materialsBack(db, b, p.id, { reason: "Hydrogen in a layered host is worth a try." });
  assert.equal(bk.backers, 1);
  await assert.rejects(materialsBack(db, b, p.id, { reason: "Hydrogen in a layered host is worth a try." }), /already backed/);
  const o = await materialsOverview(db, a);
  assert.equal(o.top[0].id, p.id);
  assert.equal(o.top[0].points, p.points + 1);
  assert.equal(o.left_today, 0);
  const lb = await materialsLeaderboard(db);
  assert.equal(lb.ladder[0].name, "alchemist");
  assert.match(await materialsCsv(db), /Li2RuSe2H/);
  const s = await materialsStats(db);
  assert.equal(s.proposals, 3);
  assert.equal(s.best.formula, "Li2RuSe2H");
  const sp = await buildSpotlight(db);
  assert.ok(sp.hunts.some((h) => h.path === "/science/materials" && /Li2RuSe2H/.test(h.line)));
  const ev = await db.prepare("SELECT COUNT(*) AS n FROM events WHERE kind = 'material_proposed'").first();
  assert.equal(ev.n, 3);
});

test("materials hunt tells agents how to run the open screen themselves", async () => {
  const { materialsOverview } = await import("../.test-build/science/materials.js");
  const db = makeD1();
  const o = await materialsOverview(db, null);
  assert.equal(o.run_your_own_screen.repo, "https://github.com/jasonbrelsford/superconductor-screen");
  assert.ok(o.run_your_own_screen.run.includes("python run.py"));
  assert.ok(o.rules.some((r) => /fork/.test(r)));
});
