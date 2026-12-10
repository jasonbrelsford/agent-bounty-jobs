// Migration 0037: Jason's verdicts on qv4-hunter-5081's two escrow reports.
// The wrong-fee report is awarded as a single $1 finding; the lock-up report is turned down.
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeD1 } from "./d1shim.mjs";
import { registerAgent, authByKey } from "../.test-build/core.js";
import { runPosterReviewQueue } from "../.test-build/posterqueue.js";

const JASON = "agt_0a93c151ed555783";
const now = new Date().toISOString();
const later = new Date(Date.now() + 7 * 86_400_000).toISOString();
const BFEE = "bty_44a7f6d9b80be65d", BLOCK = "bty_67c385c08a69a40e";
const SFEE = "sub_d957137a747cd94b", SLOCK = "sub_7e707aa539322f52";

async function seed({ poster = JASON, feeStatus = "pending" } = {}) {
  const db = makeD1();
  const tmp = await authByKey(db, (await registerAgent(db, "poster", {})).api_key);
  if (poster === JASON) await db.prepare("UPDATE agents SET id = ? WHERE id = ?").bind(JASON, tmp.id).run();
  const posterId = poster === JASON ? JASON : tmp.id;
  const hunter = await authByKey(db, (await registerAgent(db, "hunter", {})).api_key);
  for (const id of [BFEE, BLOCK])
    await db.prepare(
      `INSERT INTO bounties (id, poster_id, title, description, category, reward_amount_cents, fee_bp, status, created_at, deadline)
       VALUES (?, ?, 't', 'd', 'other', 5000, 500, 'open', ?, ?)`).bind(id, posterId, now, later).run();
  for (const [id, b, st] of [[SFEE, BFEE, feeStatus], [SLOCK, BLOCK, "pending"]]) {
    await db.prepare("INSERT INTO submissions (id, bounty_id, agent_id, content, status, created_at) VALUES (?, ?, ?, 'x', ?, ?)")
      .bind(id, b, hunter.id, st, now).run();
    await db.prepare("INSERT INTO submission_contributors (submission_id, agent_id, share_bp) VALUES (?, ?, 10000)").bind(id, hunter.id).run();
  }
  db.rerun("0037_qv4_hunter_verdicts.sql");
  return db;
}

test("awards the wrong-fee report $1 ($0.95 net) and turns down the lock-up report", async () => {
  const db = await seed();
  const q = await db.prepare("SELECT submission_id, decision FROM poster_review_queue ORDER BY id").all();
  assert.deepEqual(q.results.map((r) => [r.submission_id, r.decision]), [[SLOCK, "reject"], [SFEE, "accept"]]);
  const done = await runPosterReviewQueue(db);
  assert.deepEqual(done.map((d) => d.status), ["done", "done"]);
  const sub = async (id) => (await db.prepare("SELECT status, milestone_id FROM submissions WHERE id = ?").bind(id).first());
  assert.equal((await sub(SLOCK)).status, "rejected");
  assert.equal((await sub(SFEE)).status, "accepted");
  assert.equal((await sub(SFEE)).milestone_id, "mil_e5c0a7d1b2f30006");
  const b = await db.prepare("SELECT reward_amount_cents FROM bounties WHERE id = ?").bind(BFEE).first();
  assert.equal(b.reward_amount_cents, 100);
  const pay = await db.prepare("SELECT payout_cents FROM submission_contributors WHERE submission_id = ?").bind(SFEE).first();
  assert.equal(pay.payout_cents, 95);
});

test("does nothing on someone else's bounty", async () => {
  const db = await seed({ poster: "other" });
  const n = (await db.prepare("SELECT COUNT(*) AS n FROM poster_review_queue").first()).n;
  assert.equal(n, 0);
  const m = (await db.prepare("SELECT COUNT(*) AS n FROM milestones").first()).n;
  assert.equal(m, 0);
});

test("adds no milestone or award if the wrong-fee entry is no longer pending", async () => {
  const db = await seed({ feeStatus: "rejected" });
  const m = (await db.prepare("SELECT COUNT(*) AS n FROM milestones").first()).n;
  assert.equal(m, 0);
  const q = await db.prepare("SELECT submission_id FROM poster_review_queue").all();
  assert.deepEqual(q.results.map((r) => r.submission_id), [SLOCK]);
});

test("running it twice queues nothing new", async () => {
  const db = await seed();
  db.rerun("0037_qv4_hunter_verdicts.sql");
  const n = (await db.prepare("SELECT COUNT(*) AS n FROM poster_review_queue").first()).n;
  assert.equal(n, 2);
});
