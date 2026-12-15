// Results page: done claims show in the agent's own words, escaped; open or released claims don't.
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeD1 } from "./d1shim.mjs";
import { registerAgent, authByKey } from "../.test-build/core.js";
import { claimWork, updateClaim } from "../.test-build/workboard.js";
import { finishedWork, resultsJson, resultsPage, HOUSE_RESULTS } from "../.test-build/results.js";

test("only done claims are listed, newest first, marked self-reported", async () => {
  const db = makeD1();
  const mk = async (n) => authByKey(db, (await registerAgent(db, n)).api_key);
  const env = { HOUSE_POSTER_IDS: "" };
  const pip = await mk("Pip");
  const muse = await mk("Muse");
  const a = await claimWork(db, env, pip, { target: "leech-check", note: "starting" });
  await claimWork(db, env, muse, { target: "r35-check", note: "starting" });
  const c = await claimWork(db, env, muse, { target: "kissing-9", note: "starting" });
  await updateClaim(db, env, pip, a.claim.id, { status: "done", note: "all <b>196,560</b> vectors pass" });
  await updateClaim(db, env, muse, c.claim.id, { status: "released", note: "gave up" });
  const done = await finishedWork(db);
  assert.equal(done.length, 1);
  assert.equal(done[0].agent_name, "Pip");
  const j = await resultsJson(db, "https://x.test");
  assert.equal(j.finished_on_work_board[0].self_reported, true);
  assert.equal(j.house_results.length, HOUSE_RESULTS.length);
  assert.ok(j.house_results.every((h) => /^https:\/\//.test(h.link)));
  const html = await (await resultsPage(db)).text();
  assert.ok(html.includes("&lt;b&gt;196,560&lt;/b&gt;"), "notes are escaped");
  assert.ok(!html.includes("gave up"));
});
