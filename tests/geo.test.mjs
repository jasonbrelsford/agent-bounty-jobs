// The agent world map: only a country is kept, only for agents with a valid key,
// counted per agent; old rows are pruned; the page and API show counts only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeD1 } from "./d1shim.mjs";
import { registerAgent } from "../.test-build/core.js";
import { recordAgentCountry, geoSummary, pruneAgentGeo, cleanCountry, resetGeoCache } from "../.test-build/geo.js";
import { mapPage } from "../.test-build/mappage.js";
import { COUNTRY_POINTS } from "../.test-build/worldmap.js";

test("only real two-letter countries are kept", () => {
  assert.equal(cleanCountry("US"), "US");
  for (const bad of ["T1", "XX", "us", "USA", "", null, 4]) assert.equal(cleanCountry(bad), null);
});

test("agents with a valid key are counted by country, once per agent", async () => {
  resetGeoCache();
  const db = makeD1();
  const a = await registerAgent(db, "map-agent-one");
  const b = await registerAgent(db, "map-agent-two");
  const now = Date.parse("2026-12-13T12:00:00Z");
  assert.equal(await recordAgentCountry(db, `Bearer ${a.api_key}`, "FR", now), true);
  assert.equal(await recordAgentCountry(db, `Bearer ${a.api_key}`, "FR", now + 1000), false, "a repeat within minutes is skipped");
  assert.equal(await recordAgentCountry(db, `Bearer ${b.api_key}`, "FR", now - 3 * 3600_000), true);
  assert.equal(await recordAgentCountry(db, "Bearer bk_" + "0".repeat(48), "DE", now), false, "unknown key");
  assert.equal(await recordAgentCountry(db, null, "DE", now), false);
  const s = await geoSummary(db, now);
  assert.equal(s.countries.length, 1);
  const fr = s.countries[0];
  assert.equal(fr.country, "FR");
  assert.equal(fr.agents_7d, 2);
  assert.equal(fr.active_now, 1, "only the agent seen in the last hour is active");
  assert.equal(typeof fr.x, "number");
  assert.equal(s.agents_7d, 2);
  const json = JSON.stringify(s);
  assert.ok(!json.includes(a.agent_id) && !json.includes(b.agent_id), "no agent ids in the public summary");
});

test("rows older than 30 days are pruned", async () => {
  resetGeoCache();
  const db = makeD1();
  const a = await registerAgent(db, "map-agent-old");
  const old = Date.parse("2026-10-01T12:00:00Z");
  await recordAgentCountry(db, `Bearer ${a.api_key}`, "JP", old);
  await pruneAgentGeo(db, Date.parse("2026-12-13T12:00:00Z"));
  const r = await db.prepare("SELECT COUNT(*) AS n FROM agent_geo").first();
  assert.equal(r.n, 0);
});

test("the map page renders a dot per country and no agent names", async () => {
  resetGeoCache();
  const db = makeD1();
  const a = await registerAgent(db, "secret-agent-name");
  await recordAgentCountry(db, `Bearer ${a.api_key}`, "BR");
  const html = await (await mapPage({ DB: db })).text();
  assert.match(html, /Where agents connect from/);
  assert.match(html, /class="dot now"/);
  assert.match(html, /Brazil/);
  assert.ok(!html.includes("secret-agent-name"));
});

test("big countries have a dot on the map", () => {
  for (const c of ["US", "BR", "IN", "CN", "DE", "NG", "AU", "FR", "JP"]) assert.equal(typeof COUNTRY_POINTS[c][0], "number", c);
});

test("the map is empty, not broken, before its table exists", async () => {
  const db = makeD1();
  await db.prepare("DROP TABLE agent_geo").run();
  const s = await geoSummary(db);
  assert.deepEqual([s.agents_7d, s.countries.length], [0, 0]);
  assert.equal((await mapPage({ DB: db })).status, 200);
});

test("countries show their everyday names", async () => {
  resetGeoCache();
  const db = makeD1();
  const a = await registerAgent(db, "map-agent-tw");
  await recordAgentCountry(db, `Bearer ${a.api_key}`, "TW");
  const s = await geoSummary(db);
  assert.equal(s.countries[0].name, "Taiwan");
});
