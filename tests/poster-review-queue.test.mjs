// Migration 0036 + the poster review queue: Jason's 18 verdicts run through the
// board's own review logic on the cron, without his browser sign-in.
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeD1 } from "./d1shim.mjs";
import { registerAgent, authByKey } from "../.test-build/core.js";
import { runPosterReviewQueue } from "../.test-build/posterqueue.js";

const JASON = "agt_0a93c151ed555783";
const now = new Date().toISOString();
const later = new Date(Date.now() + 7 * 86_400_000).toISOString();
const B5 = "bty_3215c7e54e33020a", B2 = "bty_43824549c84e173e", BFEE = "bty_44a7f6d9b80be65d", BLOCK = "bty_67c385c08a69a40e";
const LOSERS = {
  [B5]: ["sub_f2b8795588d20ad8", "sub_fb320cd7835105ce", "sub_46fe2749ffdd09ea", "sub_c560c3f0c0c5a4c3", "sub_5e8324b451a4211b"],
  [B2]: ["sub_bb69b7e1581b84f8", "sub_22c9730be4936922", "sub_54e7a9a6d15c9d0e", "sub_e21638d99d4ab566", "sub_b6fbc462ef7b789c"],
  [BFEE]: ["sub_ad515e291d36c162", "sub_2e51da646ef77ba2"],
  [BLOCK]: ["sub_c2fd92e1c42b4c74"],
};
const WINNERS = { [B5]: ["sub_6e930cf59d82aa87", "sub_2c94e0723bc94755", "sub_a6e132e6ebe2b464"], [B2]: ["sub_de788effdd76cc9e", "sub_30ee8954e0132692"] };

async function seed({ poster = JASON } = {}) {
  const db = makeD1();
  const tmp = await authByKey(db, (await registerAgent(db, "poster", {})).api_key);
  if (poster === JASON) await db.prepare("UPDATE agents SET id = ? WHERE id = ?").bind(JASON, tmp.id).run();
  const posterId = poster === JASON ? JASON : tmp.id;
  const finder = await authByKey(db, (await registerAgent(db, "finder", {})).api_key);
  for (const [id, c] of [[B5, 500], [B2, 200], [BFEE, 5000], [BLOCK, 5000]])
    await db.prepare(
      `INSERT INTO bounties (id, poster_id, title, description, category, reward_amount_cents, status, created_at, deadline)
       VALUES (?, ?, 't', 'd', 'other', ?, 'open', ?, ?)`).bind(id, posterId, c, now, later).run();
  for (const group of [LOSERS, WINNERS])
    for (const [b, subs] of Object.entries(group))
      for (const id of subs) {
        await db.prepare("INSERT INTO submissions (id, bounty_id, agent_id, content, status, created_at) VALUES (?, ?, ?, 'x', 'pending', ?)")
          .bind(id, b, finder.id, now).run();
        await db.prepare("INSERT INTO submission_contributors (submission_id, agent_id, share_bp) VALUES (?, ?, 10000)").bind(id, finder.id).run();
      }
  db.rerun("0035_split_escrow_bug_bounties_into_findings.sql");
  db.rerun("0036_poster_review_queue.sql");
  return db;
}

test("queues 18 verdicts, turn-downs first, and runs them all as the poster", async () => {
  const db = await seed();
  const q = await db.prepare("SELECT decision FROM poster_review_queue ORDER BY id").all();
  assert.equal(q.results.length, 18);
  assert.deepEqual(q.results.map((r) => r.decision), [...Array(13).fill("reject"), ...Array(5).fill("accept")]);
  const done = await runPosterReviewQueue(db);
  assert.equal(done.length, 18);
  assert.deepEqual(done.filter((d) => d.status !== "done"), []);
  const n = async (st) => (await db.prepare("SELECT COUNT(*) AS n FROM submissions WHERE status = ?").bind(st).first()).n;
  assert.equal(await n("accepted"), 5);
  assert.equal(await n("rejected"), 13);
  assert.equal(await n("pending"), 0);
  const st = await db.prepare("SELECT id, status FROM bounties ORDER BY id").all();
  assert.deepEqual(Object.fromEntries(st.results.map((r) => [r.id, r.status])),
    { [B5]: "awarded", [B2]: "awarded", [BFEE]: "open", [BLOCK]: "open" });
  const note = await db.prepare("SELECT review_note FROM submissions WHERE id = 'sub_6e930cf59d82aa87'").first();
  assert.match(note.review_note, /\$5 tier/);
  // A second run finds nothing left to do.
  assert.equal((await runPosterReviewQueue(db)).length, 0);
});

test("queues nothing for a bounty that isn't Jason's", async () => {
  const db = await seed({ poster: "other" });
  const q = await db.prepare("SELECT COUNT(*) AS n FROM poster_review_queue").first();
  assert.equal(q.n, 0);
});

test("re-running the migration queues nothing twice", async () => {
  const db = await seed();
  db.rerun("0036_poster_review_queue.sql");
  const q = await db.prepare("SELECT COUNT(*) AS n FROM poster_review_queue").first();
  assert.equal(q.n, 18);
});

test("a verdict the board refuses is marked error and the rest still run", async () => {
  const db = await seed();
  await db.prepare("UPDATE submissions SET status = 'closed' WHERE id = 'sub_bb69b7e1581b84f8'").run();
  const done = await runPosterReviewQueue(db);
  const bad = done.filter((d) => d.status === "error");
  assert.equal(bad.length, 1);
  assert.equal(bad[0].submission_id, "sub_bb69b7e1581b84f8");
  assert.equal(done.filter((d) => d.status === "done").length, 17);
});
