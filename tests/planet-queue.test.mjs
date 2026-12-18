// Planet-hunting job queue: exact star batches, deadlines and reissue, two
// independent agents per batch (a third on disagreement), spot checks, benching.
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeD1, QUEUE_MIGRATIONS } from "./d1shim.mjs";
import { registerAgent, authByKey } from "../.test-build/core.js";
import {
  agrees, consensus, spotPass, fileUrl, claim, report, giveBack, myQueue, queueInfo, queueFinds, reviewFind, unbench, refill, PQ,
} from "../.test-build/queues/planet-queue.js";

const TEMPLATE = "tess2025099153000-s0091-{tic16}-0288-s_lc.fits";
const SPOT = { tic: 900, period: 3.0, t0: 3776.0, dur: 2.4 };
const rejects = (p, status, re) => assert.rejects(p, (e) => e.status === status && (!re || re.test(e.message)));
const notKnown = async () => ({ known: null });

function setup(batches = 3) {
  const main = makeD1();
  const q = makeD1(QUEUE_MIGRATIONS);
  q.raw.exec(`INSERT INTO pq_rounds (id, sector, file_template, created_at) VALUES ('Q1', 91, '${TEMPLATE}', '2026-11-04')`);
  q.raw.exec(`INSERT INTO pq_spot_answers VALUES (${SPOT.tic}, 91, ${SPOT.period}, ${SPOT.t0}, 5000, ${SPOT.dur}, 40)`);
  for (let i = 1; i <= batches; i++) {
    const stars = [i * 10 + 1, i * 10 + 2, i * 10 + 3];
    const spot = i === 1 ? SPOT.tic : null;
    if (spot) stars.splice(1, 0, spot);
    q.raw.exec(`INSERT INTO pq_batches (id, round, sector, seq, stars_json, spot_tic) VALUES ('pqb_q1_0000${i}', 'Q1', 91, ${i}, '${JSON.stringify(stars)}', ${spot ?? "NULL"})`);
  }
  return { main, q };
}
const agent = async (db, name) => authByKey(db, (await registerAgent(db, `hunter-${name}`, { contact_email: `${name}@example.com` })).api_key);

/** Answers for a job: 'none' everywhere, the spot star caught, plus overrides by TIC. */
function answers(job, over = {}, catchSpot = true) {
  return job.stars.map(({ tic_id }) =>
    over[tic_id] ?? (tic_id === SPOT.tic && catchSpot
      ? { tic_id, verdict: "signal", period_days: SPOT.period, t0_btjd: SPOT.t0 + 3 * SPOT.period + 0.01, depth_ppm: 5200 }
      : { tic_id, verdict: "none" }));
}
const SIG = (tic, p = 4.2) => ({ tic_id: tic, verdict: "signal", period_days: p, t0_btjd: 3775.5, depth_ppm: 900, duration_hours: 2 });

test("agreement, consensus and spot checks (pure)", () => {
  assert.ok(agrees({ verdict: "none" }, { verdict: "none" }));
  assert.ok(!agrees({ verdict: "none" }, { verdict: "no_data" }));
  assert.ok(agrees(SIG(1, 4.2), { ...SIG(1, 4.21), t0_btjd: 3775.5 + 4.21 * 5 + 0.02 }), "close periods and a later transit lines up");
  assert.ok(agrees({ ...SIG(1, 4.21), t0_btjd: 3775.5 + 4.21 * 5 }, SIG(1, 4.2)), "either order");
  assert.ok(!agrees(SIG(1, 4.2), SIG(1, 4.4)), "5% apart is not the same signal");
  assert.ok(!agrees(SIG(1, 4.2), SIG(1, 8.4)), "a double period is a disagreement: ask a third agent");
  assert.ok(!agrees(SIG(1, 4.2), { ...SIG(1, 4.2), t0_btjd: 3776.9 }), "same period, wrong timing");
  assert.equal(consensus([{ verdict: "none" }, { verdict: "none" }]).outcome, "none");
  assert.equal(consensus([{ verdict: "none" }, SIG(1)]).outcome, "open");
  assert.equal(consensus([{ verdict: "none" }, SIG(1), SIG(1)]).outcome, "signal");
  assert.equal(consensus([{ verdict: "none" }, SIG(1), { verdict: "no_data" }]).outcome, "disputed");
  const spot = { period_days: 3, t0_btjd: 3776, duration_hours: 2.4 };
  assert.ok(spotPass(spot, { verdict: "signal", period_days: 3.01, t0_btjd: 3779.02 }));
  assert.ok(spotPass(spot, { verdict: "signal", period_days: 6, t0_btjd: 3782 }), "double period still finds NASA's signal");
  assert.ok(!spotPass(spot, { verdict: "none" }));
  assert.ok(!spotPass(spot, { verdict: "signal", period_days: 4.5, t0_btjd: 3776 }));
});

test("exact light-curve file for a star", () => {
  assert.equal(
    fileUrl(91, TEMPLATE, 100053206),
    "https://stpubdata.s3.amazonaws.com/tess/public/tid/s0091/0000/0001/0005/3206/tess2025099153000-s0091-0000000100053206-0288-s_lc.fits",
  );
});

test("claim: exact stars, a deadline, one job at a time, started batches first", async () => {
  const { main, q } = setup();
  const a = await agent(main, "a"), b = await agent(main, "b"), c = await agent(main, "c");
  const ja = await claim(q, a);
  assert.match(ja.job_id, /^pqj_[0-9a-f]{16}$/);
  assert.equal(ja.sector, 91);
  assert.equal(ja.stars.length, 4);
  assert.ok(ja.stars.every((s) => s.light_curve.endsWith("-0288-s_lc.fits")));
  assert.ok(Date.parse(ja.deadline) > Date.now() + (PQ.lease_minutes - 1) * 60_000);
  assert.ok(!JSON.stringify(ja).includes("spot"), "the job never says which star is the spot check");
  assert.equal((await claim(q, a)).job_id, ja.job_id, "claiming again returns the current job");
  const jb = await claim(q, b);
  assert.deepEqual(jb.stars, ja.stars, "the second agent gets the same started batch");
  const jc = await claim(q, c);
  assert.notDeepEqual(jc.stars, ja.stars, "a full batch goes to nobody else");
  const info = await queueInfo(q);
  assert.equal(info.stats.jobs_out_now, 3);
});

test("two agreeing reports settle a batch; an agreed signal goes to human review", async () => {
  const { main, q } = setup();
  const a = await agent(main, "a"), b = await agent(main, "b");
  const ja = await claim(q, a), jb = await claim(q, b);
  const r1 = await report(q, main, a, ja.job_id, { results: answers(ja, { 12: SIG(12) }) }, notKnown);
  assert.equal(r1.batch.status, "open");
  await rejects(report(q, main, a, ja.job_id, { results: answers(ja) }, notKnown), 409, /already reported/);
  const r2 = await report(q, main, b, jb.job_id, { results: answers(jb, { 12: SIG(12, 4.21) }) }, notKnown);
  assert.equal(r2.batch.status, "done");
  assert.equal(r2.batch.agreed_signal, 1);
  assert.equal(r2.batch.agreed_none, 2, "the spot star is not counted as a search star");
  assert.equal(r2.batch.finds[0].status, "review");
  const f = await queueFinds(q);
  assert.equal(f.finds[0].tic_id, 12);
  assert.equal(f.finds[0].agreed_by, 2);
  assert.match(f.wording, /not confirmed planets/);
  const ev = await main.prepare("SELECT detail FROM events WHERE kind = 'planet_candidate'").first();
  assert.match(ev.detail, /TIC 12/);
  const mine = await myQueue(q, a);
  assert.deepEqual(mine.you.spot_checks, { caught: 1, missed: 0 });
  assert.equal(mine.you.agreed, 3);
  assert.equal(f.next, null);
  assert.equal((await reviewFind(q, f.finds[0].id, { decision: "promote" })).status, "promoted");
  await rejects(reviewFind(q, f.finds[0].id, { decision: "dismiss" }), 409);
});

test("a known signal is labelled known, not sent to review", async () => {
  const { main, q } = setup();
  const a = await agent(main, "a"), b = await agent(main, "b");
  const ja = await claim(q, a), jb = await claim(q, b);
  const known = async () => ({ known: "toi", label: "TOI-123.01 (PC)" });
  await report(q, main, a, ja.job_id, { results: answers(ja, { 11: SIG(11) }) }, known);
  const r = await report(q, main, b, jb.job_id, { results: answers(jb, { 11: SIG(11) }) }, known);
  assert.equal(r.batch.finds[0].status, "known");
});

test("the public finds feed pages oldest first and leaves out dismissed signals", async () => {
  const { q } = setup(0);
  for (let i = 1; i <= 5; i++)
    q.raw.exec(`INSERT INTO pq_finds (id, batch_id, tic_id, sector, period_days, t0_btjd, depth_ppm, agreed_by, status, created_at, updated_at)
      VALUES ('pqf_000000000000000${i}', 'b', ${i}, 91, 3, 3776, 800, 2, '${i === 3 ? "dismissed" : "review"}', '2026-11-0${i}', '2026-11-0${i}')`);
  const p1 = await queueFinds(q, { limit: 2 });
  assert.deepEqual(p1.finds.map((f) => f.tic_id), [1, 2]);
  const after = new URLSearchParams(p1.next.slice(1)).get("after");
  const p2 = await queueFinds(q, { limit: 2, after });
  assert.deepEqual(p2.finds.map((f) => f.tic_id), [4, 5], "dismissed TIC 3 is left out");
  assert.equal(p2.next, null);
  assert.match(p2.wording, /not confirmed planets/);
});

test("disagreement brings in a third agent; still no pair means disputed", async () => {
  const { main, q } = setup(1);
  const [a, b, c, d] = await Promise.all(["a", "b", "c", "d"].map((n) => agent(main, n)));
  const ja = await claim(q, a), jb = await claim(q, b);
  assert.equal((await claim(q, c)).job_id, null, "two agents is all a batch needs at first");
  await report(q, main, a, ja.job_id, { results: answers(ja, { 11: SIG(11), 13: SIG(13) }) }, notKnown);
  const r = await report(q, main, b, jb.job_id, { results: answers(jb, { 13: { tic_id: 13, verdict: "no_data" } }) }, notKnown);
  assert.equal(r.batch.status, "open");
  assert.match(r.batch.note, /disagree on 2 stars/);
  const jc = await claim(q, c);
  assert.ok(jc.job_id, "a third slot opened");
  assert.equal((await claim(q, d)).job_id, null);
  const r3 = await report(q, main, c, jc.job_id, { results: answers(jc, { 11: SIG(11) }) }, notKnown);
  assert.equal(r3.batch.status, "done");
  assert.equal(r3.batch.agreed_signal, 1, "TIC 11: a and c agree");
  assert.equal(r3.batch.disputed, 1, "TIC 13: signal, no_data and none");
  const c2 = await myQueue(q, c);
  assert.equal(c2.you.disagreed, 0);
  assert.equal((await myQueue(q, b)).you.disagreed, 1);
});

test("a job that goes quiet is reissued; a late report is refused once someone else has it", async () => {
  const { main, q } = setup(1);
  const a = await agent(main, "a"), b = await agent(main, "b"), c = await agent(main, "c");
  const ja = await claim(q, a);
  await claim(q, b);
  assert.equal((await claim(q, c)).job_id, null);
  q.raw.exec(`UPDATE pq_leases SET expires_at = '2000-01-01T00:00:00.000Z' WHERE id = '${ja.job_id}'`);
  const jc = await claim(q, c);
  assert.ok(jc.job_id, "the quiet job went back in the queue");
  await rejects(report(q, main, a, ja.job_id, { results: answers(ja) }, notKnown), 409, /deadline passed/);
  assert.equal((await claim(q, a)).job_id, null, "an agent never gets the same batch twice");
});

test("release gives a job back at once", async () => {
  const { main, q } = setup(1);
  const a = await agent(main, "a"), b = await agent(main, "b"), c = await agent(main, "c");
  const ja = await claim(q, a);
  await claim(q, b);
  assert.equal((await giveBack(q, a, ja.job_id)).status, "released");
  assert.ok((await claim(q, c)).job_id);
  await rejects(giveBack(q, c, ja.job_id), 404);
});

test("reports must answer every star in the job, sensibly", async () => {
  const { main, q } = setup(1);
  const a = await agent(main, "a");
  const ja = await claim(q, a);
  await rejects(report(q, main, a, ja.job_id, { results: answers(ja).slice(1) }, notKnown), 400, /missing/);
  await rejects(report(q, main, a, ja.job_id, { results: [...answers(ja), { tic_id: 5, verdict: "none" }] }, notKnown), 400, /not in this job/);
  await rejects(report(q, main, a, ja.job_id, { results: answers(ja, { 11: { tic_id: 11, verdict: "signal" } }) }, notKnown), 400, /period_days/);
  await rejects(report(q, main, a, ja.job_id, { results: answers(ja, { 11: { tic_id: 11, verdict: "planet" } }) }, notKnown), 400, /verdict/);
});

test("an agent that keeps missing spot checks is benched and its open reports stop counting", async () => {
  const { main, q } = setup(1);
  const bad = await agent(main, "bad"), good = await agent(main, "good");
  q.raw.exec("INSERT INTO pq_agents (agent_id, name, spot_fail) VALUES ('" + bad.id + "', 'bad', 1)");
  const j = await claim(q, bad);
  const r = await report(q, main, bad, j.job_id, { results: answers(j, {}, false) }, notKnown);
  assert.equal(r.benched, true);
  await rejects(claim(q, bad), 403, /benched/);
  const t = await q.prepare("SELECT taken FROM pq_batches WHERE id = 'pqb_q1_00001'").first();
  assert.equal(t.taken, 0, "the benched agent's report no longer holds a slot");
  assert.ok((await claim(q, good)).job_id);
  await unbench(q, bad.id);
  assert.equal((await claim(q, bad)).job_id, null, "reinstated, but never the same batch twice");
});

test("auto-refill tops the open pool up from held batches, in order, until they run out", async () => {
  const { main, q } = setup(2);
  for (let i = 3; i <= 9; i++)
    q.raw.exec(`INSERT INTO pq_held (id, round, sector, seq, stars_json, spot_tic) VALUES ('pqb_q1_0000${i}', 'Q1', 91, ${i}, '[${i}1, ${i}2]', NULL)`);
  const n = (sql) => q.raw.prepare(sql).get().n;
  assert.deepEqual(await refill(q, { target: 2, step: 3 }), { loaded: 0, open_with_room: 2 }, "pool is full: nothing moves");
  assert.equal((await refill(q, { target: 6, step: 3 })).loaded, 3, "a step at a time");
  assert.deepEqual(q.raw.prepare("SELECT seq FROM pq_batches ORDER BY seq").all().map((r) => r.seq), [1, 2, 3, 4, 5]);
  assert.equal(n("SELECT COUNT(*) AS n FROM pq_held"), 4);
  assert.equal((await refill(q, { target: 6, step: 3 })).loaded, 1, "only up to the target");
  assert.equal((await queueInfo(q)).stats.batches_waiting_to_load, 3);
  assert.equal(n("SELECT COUNT(*) AS n FROM pq_batches WHERE spot_tic IS NOT NULL"), 1, "spot stars move with their batch and stay secret");
  assert.ok(!JSON.stringify(await queueInfo(q)).includes(String(SPOT.tic)));

  // A batch with both agents on it no longer counts as room.
  q.raw.exec("UPDATE pq_batches SET taken = needed");
  assert.equal((await refill(q, { target: 6, step: 10 })).loaded, 3, "held batches run out");
  assert.equal((await refill(q, { target: 6, step: 10 })).loaded, 0);
  assert.equal(n("SELECT COUNT(*) AS n FROM pq_batches"), 9);

  // A claim that finds nothing loads more itself with the default settings.
  const { q: q2, main: m2 } = setup(1);
  q2.raw.exec("UPDATE pq_batches SET taken = needed");
  q2.raw.exec(`INSERT INTO pq_held VALUES ('pqb_q1_00002', 'Q1', 91, 2, '[21, 22]', NULL)`);
  const job = await claim(q2, await agent(m2, "late"));
  assert.ok(job.job_id, "claim got the freshly loaded batch");
  assert.deepEqual(job.stars.map((s) => s.tic_id), [21, 22]);
  void main;
});

test("Dec 18 spot fix: the eclipsing-binary spot star stops counting and its bench is lifted", async () => {
  const { readFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { QUEUE_MIGRATIONS: dir } = await import("./d1shim.mjs");
  const q = makeD1(QUEUE_MIGRATIONS);
  q.raw.exec(`INSERT INTO pq_rounds (id, sector, file_template, created_at) VALUES ('Q1', 91, '${TEMPLATE}', '2026-11-04')`);
  q.raw.exec(`INSERT INTO pq_spot_answers VALUES (421146431, 91, 0.405989, 3775.57, 26846, 1.8, 16), (410537679, 91, 0.608675, 3775.43, 1305, 2.8, 14)`);
  q.raw.exec(`INSERT INTO pq_batches (id, round, sector, seq, stars_json, spot_tic) VALUES
    ('pqb_q1_00001', 'Q1', 91, 1, '[1,421146431]', 421146431), ('pqb_q1_00007', 'Q1', 91, 7, '[2,410537679]', 410537679)`);
  q.raw.exec(`INSERT INTO pq_agents (agent_id, name, spot_pass, spot_fail, benched) VALUES ('hyp', 'hyp', 1, 2, 1), ('ago', 'ago', 0, 1, 0), ('oth', 'oth', 0, 3, 1)`);
  const lease = (id, agent, batch, res) => q.raw.exec(`INSERT INTO pq_leases (id, batch_id, agent_id, status, leased_at, expires_at, spot_result) VALUES ('${id}', '${batch}', '${agent}', 'done', '2026-12-17', '2026-12-17', '${res}')`);
  lease("l1", "hyp", "pqb_q1_00001", "fail");
  lease("l2", "ago", "pqb_q1_00001", "fail");
  lease("l3", "hyp", "pqb_q1_00007", "fail");
  q.raw.exec(readFileSync(join(dir, "0005_planet_spot_fix.sql"), "utf8"));
  const row = (id) => q.raw.prepare("SELECT spot_pass, spot_fail, benched FROM pq_agents WHERE agent_id = ?").get(id);
  assert.deepEqual({ ...row("hyp") }, { spot_pass: 1, spot_fail: 1, benched: 0 }, "the binary miss is gone, the real miss stays, the bench lifts");
  assert.deepEqual({ ...row("ago") }, { spot_pass: 0, spot_fail: 0, benched: 0 });
  assert.deepEqual({ ...row("oth") }, { spot_pass: 0, spot_fail: 3, benched: 1 }, "other benches stand");
  assert.equal(q.raw.prepare("SELECT spot_result FROM pq_leases WHERE id = 'l3'").get().spot_result, "fail");
  assert.equal(q.raw.prepare("SELECT COUNT(*) AS n FROM pq_spot_answers WHERE tic_id = 421146431").get().n, 0);
});
