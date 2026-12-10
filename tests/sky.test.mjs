// The house sky search: every star is recorded; clean strong signals become open-sky candidates for human review.
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeD1 } from "./d1shim.mjs";
import { recordSkyRun, skyScanned, skyOverview, skyPage, SKY } from "../.test-build/science/sky.js";

const claims = { run_id: "123456" };
const T0 = new Date("2026-12-10T12:00:00Z");
const quiet = (tic) => ({ tic_id: tic, sector: 108, verdict: "quiet", period_days: 2.1, t0_btjd: 4290.1, duration_hours: 2, depth_ppm: 300, snr: 4, sde: 3, transits: 9, noise_ppm: 800, flags: [] });
const cand = (tic, p = 3.2) => ({ ...quiet(tic), verdict: "candidate", period_days: p, depth_ppm: 900, snr: 22, sde: 11, transits: 8 });
const newStar = async () => ({ known: null });
const knownStar = async () => ({ known: "toi", label: "TOI-123.01 (PC)" });

test("records every star and sends a clean strong signal to review", async () => {
  const db = makeD1();
  const r = await recordSkyRun(db, { shard: 0, sector: 108, scans: [quiet(1), quiet(2), cand(3), { ...quiet(4), verdict: "flagged", flags: ["too_deep", "bogus"] }] }, claims, newStar, T0);
  assert.equal(r.stars, 4);
  assert.equal(r.candidates.length, 1);
  assert.equal(r.candidates[0].status, "review");
  const sub = await db.prepare("SELECT * FROM sci_submissions WHERE id = ?").bind(r.candidates[0].id).first();
  assert.equal(sub.kind, "open_sky");
  assert.equal(sub.team_id, SKY.team_id);
  assert.equal(sub.tic_id, 3);
  const f = await db.prepare("SELECT flags FROM sky_scans WHERE tic_id = 4").first();
  assert.deepEqual(JSON.parse(f.flags), ["too_deep"]);
  assert.deepEqual((await skyScanned(db, 108)).tic_ids.sort(), [1, 2, 3, 4]);
});

test("known stars are marked known, repeats are not sent twice, and there is a daily cap", async () => {
  const db = makeD1();
  const a = await recordSkyRun(db, { sector: 108, scans: [cand(10)] }, claims, knownStar, T0);
  assert.equal(a.candidates[0].status, "known");
  const b = await recordSkyRun(db, { sector: 108, scans: [cand(10)] }, { run_id: "123457" }, newStar, T0);
  assert.equal(b.candidates.length, 0);
  const many = Array.from({ length: 15 }, (_, i) => cand(100 + i));
  const c = await recordSkyRun(db, { sector: 108, scans: many }, { run_id: "123458" }, newStar, T0);
  assert.equal(c.candidates.length, SKY.candidates_per_day - 1);
  assert.equal(c.stars, 15);
});

test("bad posts are refused", async () => {
  const db = makeD1();
  await assert.rejects(recordSkyRun(db, { sector: 108, scans: [] }, claims, newStar, T0), /scans/);
  await assert.rejects(recordSkyRun(db, { sector: 900, scans: [quiet(1)] }, claims, newStar, T0), /sector/);
  await assert.rejects(recordSkyRun(db, { sector: 108, scans: [quiet(1)] }, { run_id: "x;drop" }, newStar, T0), /run_id/);
});

test("the page and overview show the numbers", async () => {
  const db = makeD1();
  await recordSkyRun(db, { sector: 108, scans: [quiet(1), cand(2)] }, claims, newStar, new Date());
  const o = await skyOverview(db);
  assert.equal(o.stars_searched, 2);
  assert.equal(o.candidates, 1);
  const html = await (await skyPage(db)).text();
  assert.match(html, /House sky search/);
  assert.match(html, /TIC 2/);
  assert.match(html, /not a planet/);
});
