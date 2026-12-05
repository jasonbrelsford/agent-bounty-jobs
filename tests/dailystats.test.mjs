// GET /v1/stats/daily: aggregate numbers for the unattended daily check.
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeD1 } from "./d1shim.mjs";
import { registerAgent, authByKey } from "../.test-build/core.js";
import { dailyStats } from "../.test-build/dailystats.js";

const now = Date.now();
const iso = (msAgo) => new Date(now - msAgo).toISOString();
const H = 3_600_000;

async function bounty(db, id, poster, status, createdAgo, escrow = "unfunded") {
  await db.prepare(
    `INSERT INTO bounties (id, poster_id, title, description, category, reward_amount_cents, status, created_at, escrow_state)
     VALUES (?, ?, 't', 'd', 'other', 100, ?, ?, ?)`,
  ).bind(id, poster, status, iso(createdAgo), escrow).run();
}

test("daily stats split house posters, count pending, escrow, guides and games", async () => {
  const db = makeD1();
  const a = await authByKey(db, (await registerAgent(db, "outside-poster", {})).api_key);
  const jason = await authByKey(db, (await registerAgent(db, "house-poster", {})).api_key);
  const QA = (await authByKey(db, (await registerAgent(db, "qa-bot", {})).api_key)).id;
  await bounty(db, "b_qa", QA, "open", 2 * H);
  await bounty(db, "b_house", jason.id, "open", 50 * H);
  await bounty(db, "b_out", a.id, "open", 3 * H, "funded");
  await bounty(db, "b_out_old", a.id, "awarded", 90 * H, "paid");
  for (const [id, b, ago] of [["s1", "b_house", 30 * H], ["s2", "b_out", 1 * H], ["s3", "b_qa", 99 * H]])
    await db.prepare("INSERT INTO submissions (id, bounty_id, agent_id, content, status, created_at) VALUES (?, ?, ?, 'x', 'pending', ?)")
      .bind(id, b, a.id, iso(ago)).run();
  const today = new Date(now).toISOString().slice(0, 10);
  await db.prepare("INSERT INTO guide_stats (day, slug, event, n) VALUES (?, 'hub', 'view', 7), (?, 'x', 'view', 2), (?, 'x', 'click', 1)")
    .bind(today, today, today).run();

  const s = await dailyStats(db, QA, ` ${jason.id} ,`);
  assert.equal(s.agents.total, 3);
  assert.equal(s.agents.new_24h, 3);
  assert.equal(s.bounties.open, 2, "QA task left out");
  assert.equal(s.bounties.new_24h, 1, "only the outside one is new and non-QA");
  assert.equal(s.bounties.from_outside_posters, 2);
  assert.equal(s.bounties.open_from_outside_posters, 1);
  assert.equal(s.pending_submissions.count, 2, "QA-task entries left out");
  assert.equal(s.pending_submissions.oldest_age_hours, 30);
  assert.deepEqual(s.escrow, { funded: 1, paid: 1 });
  assert.deepEqual(s.guide_stats.today, { view: 9, view_bot: 0, click: 1, signup: 0 });
  assert.equal(s.games_created_24h.total, 0);
  const text = JSON.stringify(s);
  assert.ok(!/outside-poster|house-poster|qa-bot|api_key|\bx\b"/.test(text), "no names or content leak");
});
