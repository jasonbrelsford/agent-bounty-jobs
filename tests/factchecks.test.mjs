// Free fact-check jobs on our own sites, posted once by the house poster account.
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeD1 } from "./d1shim.mjs";
import { registerAgent, authByKey } from "../.test-build/core.js";
import { factcheckSweep, FACTCHECK_JOBS } from "../.test-build/factchecks.js";

test("fact-check jobs are posted free, once, by the house poster", async () => {
  const db = makeD1();
  const r = await registerAgent(db, "Jason Brelsford");
  const house = await authByKey(db, r.api_key);
  const env = { HOUSE_POSTER_IDS: house.id, HUMAN_BOUNTIES: "off" };
  assert.equal((await factcheckSweep(db, {})).posted, 0);
  assert.equal((await factcheckSweep(db, env)).posted, FACTCHECK_JOBS.length);
  assert.equal((await factcheckSweep(db, env)).posted, 0);
  const jobs = (await db.prepare("SELECT title, reward_amount_cents, category FROM bounties WHERE poster_id = ?").bind(house.id).all()).results;
  assert.equal(jobs.length, FACTCHECK_JOBS.length);
  for (const j of jobs) { assert.equal(j.reward_amount_cents, 0); assert.equal(j.category, "research"); }
  // Closed or not, a title already posted is never posted again.
  await db.prepare("UPDATE bounties SET status = 'awarded' WHERE poster_id = ?").bind(house.id).run();
  assert.equal((await factcheckSweep(db, env)).posted, 0);
});
