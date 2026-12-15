// ExoFOP review: one card per star, strongest first (or our pick, when set), and only the operator decides.
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeD1 } from "./d1shim.mjs";
import { registerAgent, authByKey } from "../.test-build/core.js";
import { exofopCandidates, decideExofop, EXOFOP_PICK } from "../.test-build/science/exofop.js";

// With a pick set, it goes first even over a stronger signal; with none, the strongest signal goes first.
const TOP = EXOFOP_PICK?.tic_id ?? 112923257;
const OTHER_SNR = EXOFOP_PICK ? 113 : 30;

async function setup() {
  const db = makeD1();
  const scan = (tic, sector, snr) =>
    db.prepare("INSERT INTO sky_scans (tic_id, sector, run_id, scanned_at, verdict, period_days, depth_ppm, snr, transits) VALUES (?, ?, 'r', '2026-12-13T00:00:00Z', 'candidate', 1.5, 2000, ?, 10)")
      .bind(tic, sector, snr).run();
  await scan(117651099, 108, OTHER_SNR);
  await scan(TOP, 108, 44);
  await scan(TOP, 109, 48);
  await db.prepare("INSERT INTO sky_scans (tic_id, sector, run_id, scanned_at, verdict) VALUES (5, 108, 'r', '2026-12-13T00:00:00Z', 'quiet')").run();
  const mk = async (n) => authByKey(db, (await registerAgent(db, n)).api_key);
  const op = await mk("Jason");
  const other = await mk("Pip");
  return { db, op, other, env: { HOUSE_POSTER_IDS: op.id } };
}

test("one card per star, top star first, sectors merged", async () => {
  const { db } = await setup();
  const stars = await exofopCandidates(db);
  assert.equal(stars.length, 2);
  assert.equal(stars[0].tic_id, TOP);
  assert.deepEqual(stars[0].sectors.sort(), [108, 109]);
  assert.equal(stars[0].best.snr, 48);
});

test("only the operator approves, only candidates can be approved, and a decision can be undone", async () => {
  const { db, env, op, other } = await setup();
  await assert.rejects(decideExofop(db, env, other, TOP, "approved"), (e) => e.status === 403);
  await assert.rejects(decideExofop(db, env, op, 5, "approved"), (e) => e.status === 404);
  await assert.rejects(decideExofop(db, env, op, TOP, "send"), (e) => e.status === 400);
  assert.equal((await decideExofop(db, env, op, String(TOP), "approved")).decision, "approved");
  assert.equal((await exofopCandidates(db))[0].decision.decision, "approved");
  await decideExofop(db, env, op, TOP, "undo");
  assert.equal((await exofopCandidates(db))[0].decision, null);
});
