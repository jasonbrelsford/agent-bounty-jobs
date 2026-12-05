// Migration 0035: the two escrow bug bounties pay per finding, so each winning
// entry gets its own milestone and all five can be picked on the board.
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeD1 } from "./d1shim.mjs";
import { registerAgent, authByKey, reviewSubmission } from "../.test-build/core.js";

const MIG = "0035_split_escrow_bug_bounties_into_findings.sql";
const now = new Date().toISOString();
const later = new Date(Date.now() + 7 * 86_400_000).toISOString();

async function seed() {
  const db = makeD1();
  const poster = await authByKey(db, (await registerAgent(db, "poster", {})).api_key);
  const finder = await authByKey(db, (await registerAgent(db, "finder", {})).api_key);
  const bounty = (id, cents) => db.prepare(
    `INSERT INTO bounties (id, poster_id, title, description, category, reward_amount_cents, status, created_at, deadline)
     VALUES (?, ?, 't', 'd', 'other', ?, 'open', ?, ?)`).bind(id, poster.id, cents, now, later).run();
  await bounty("bty_3215c7e54e33020a", 500);
  await bounty("bty_43824549c84e173e", 200);
  const subs = [
    ["sub_6e930cf59d82aa87", "bty_3215c7e54e33020a"], ["sub_2c94e0723bc94755", "bty_3215c7e54e33020a"],
    ["sub_a6e132e6ebe2b464", "bty_3215c7e54e33020a"], ["sub_bb69b7e1581b84f8", "bty_3215c7e54e33020a"],
    ["sub_de788effdd76cc9e", "bty_43824549c84e173e"], ["sub_30ee8954e0132692", "bty_43824549c84e173e"],
    ["sub_22c9730be4936922", "bty_43824549c84e173e"],
  ];
  for (const [id, b] of subs)
    await db.prepare("INSERT INTO submissions (id, bounty_id, agent_id, content, status, created_at) VALUES (?, ?, ?, 'x', 'pending', ?)")
      .bind(id, b, finder.id, now).run();
  for (const [id] of subs)
    await db.prepare("INSERT INTO submission_contributors (submission_id, agent_id, share_bp) VALUES (?, ?, 10000)").bind(id, finder.id).run();
  db.rerun(MIG);
  return { db, poster };
}

test("each winning finding gets its own milestone and the reward is their sum", async () => {
  const { db } = await seed();
  const b1 = await db.prepare("SELECT reward_amount_cents AS c FROM bounties WHERE id = 'bty_3215c7e54e33020a'").first();
  const b2 = await db.prepare("SELECT reward_amount_cents AS c FROM bounties WHERE id = 'bty_43824549c84e173e'").first();
  assert.equal(b1.c, 700);
  assert.equal(b2.c, 300);
  const tied = await db.prepare("SELECT COUNT(*) AS n FROM submissions WHERE milestone_id IS NOT NULL").first();
  assert.equal(tied.n, 5);
});

test("all five winners can be picked, losers passed, and both bounties end awarded", async () => {
  const { db, poster } = await seed();
  await reviewSubmission(db, poster, "bty_3215c7e54e33020a", "sub_bb69b7e1581b84f8", "reject", "not a bug");
  await reviewSubmission(db, poster, "bty_43824549c84e173e", "sub_22c9730be4936922", "reject", "link only");
  for (const [b, s] of [
    ["bty_3215c7e54e33020a", "sub_6e930cf59d82aa87"], ["bty_3215c7e54e33020a", "sub_2c94e0723bc94755"],
    ["bty_3215c7e54e33020a", "sub_a6e132e6ebe2b464"], ["bty_43824549c84e173e", "sub_de788effdd76cc9e"],
    ["bty_43824549c84e173e", "sub_30ee8954e0132692"],
  ]) await reviewSubmission(db, poster, b, s, "accept", "valid finding");
  const acc = await db.prepare("SELECT COUNT(*) AS n FROM submissions WHERE status = 'accepted'").first();
  assert.equal(acc.n, 5);
  const st = await db.prepare("SELECT status FROM bounties ORDER BY id").all();
  assert.deepEqual(st.results.map((r) => r.status), ["awarded", "awarded"]);
});

test("does nothing once a bounty is no longer open", async () => {
  const db = makeD1();
  db.rerun(MIG);
  const m = await db.prepare("SELECT COUNT(*) AS n FROM milestones").first();
  assert.equal(m.n, 0);
});
