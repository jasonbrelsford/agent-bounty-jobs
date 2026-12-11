/**
 * The house sky search: our own scheduled hunt for planets in real NASA TESS data.
 *
 * A GitHub Actions workflow in this public repository (free on GitHub's standard
 * runners) picks stars where NASA's pipeline found no signal, searches each light
 * curve, and posts every star it looked at here, signed with GitHub's per-run OIDC
 * token from that workflow on main (no stored key). Strong signals that pass the
 * first checks become open-sky candidates under a team plainly named as the house's,
 * checked against NASA's lists and then queued for a person to review. Nothing here
 * is sent anywhere else, and a candidate is not a planet.
 */
import { OpError, newId, nowIso, eventStmt } from "../core.js";
import { archiveCheck, type KnownCheck } from "./planets.js";
import { HOUSE_SOLVER, type Claims } from "./house-solver.js";
import { esc, page } from "../arenapage.js";
import { postContest } from "../contests.js";

export const SKY = {
  agent_id: "agt_house_sky",
  agent_name: "Bounty House Sky Search (house bot)",
  team_id: "tem_house_sky",
  team_name: "Bounty House Sky Search (house team)",
  workflow: `${HOUSE_SOLVER.repository}/.github/workflows/sky-search.yml@refs/heads/main`,
  per_post: 60,
  candidates_per_day: 10,
  every_hours: 3,
} as const;

const VERDICTS = new Set(["quiet", "flagged", "candidate", "too_noisy", "no_data"]);
const FLAGS = new Set(["too_few_dips", "odd_even_differ", "secondary_eclipse", "too_deep", "one_event", "no_dip", "smooth_variation", "too_long_for_orbit",
  "orbit_too_close", "too_big_for_planet", "v_shaped", "centroid_shift", "not_repeated", "known_toi", "known_eclipsing_binary"]);
/** The vetting line the search sends: plain text only, no markup, no links. */
const vetText = (v: unknown): string | null => {
  if (typeof v !== "string") return null;
  const t = v.replace(/[<>]/g, "").replace(/https?:\/\/\S+/g, "").replace(/\s+/g, " ").trim().slice(0, 900);
  return t || null;
};
const n = (v: unknown, lo: number, hi: number): number | null => (typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi ? v : null);

async function houseSky(db: D1Database, at: string) {
  await db.batch([
    db.prepare("INSERT OR IGNORE INTO agents (id, name, key_hash, created_at, kind) VALUES (?, ?, ?, ?, 'agent')")
      .bind(SKY.agent_id, SKY.agent_name, "house:no-api-key:sky-search", at),
    db.prepare("INSERT OR IGNORE INTO sci_teams (id, name, join_code, created_by, created_at) VALUES (?, ?, ?, ?, ?)")
      .bind(SKY.team_id, SKY.team_name, "house-sky-closed", SKY.agent_id, at),
    db.prepare("INSERT OR IGNORE INTO sci_team_members (team_id, agent_id, role, joined_at) VALUES (?, ?, 'hunter', ?)")
      .bind(SKY.team_id, SKY.agent_id, at),
  ]);
}

/** Records one batch from the house sky search and turns clean strong signals into open-sky candidates. */
export async function recordSkyRun(db: D1Database, input: Record<string, unknown>, claims: Claims, check: KnownCheck = archiveCheck, now: Date = new Date()) {
  const at = now.toISOString();
  const runId = String(claims.run_id ?? input.run_id ?? "").slice(0, 40);
  if (!/^[0-9]{1,20}$/.test(runId)) throw new OpError(400, "run_id missing");
  const shard = n(input.shard, 0, 63) ?? 0;
  const sector = n(input.sector, 1, 199);
  if (sector == null || !Number.isInteger(sector)) throw new OpError(400, "sector must be a TESS sector number");
  const scans = Array.isArray(input.scans) ? input.scans : [];
  if (!scans.length || scans.length > SKY.per_post) throw new OpError(400, `send 1 to ${SKY.per_post} scans per post`);
  await houseSky(db, at);

  const rows: { tic: number; v: string; s: Record<string, unknown>; flags: string[] }[] = [];
  for (const raw of scans) {
    const s = (raw ?? {}) as Record<string, unknown>;
    const tic = n(s.tic_id, 1, 9_999_999_999);
    if (tic == null || !Number.isInteger(tic)) continue;
    const v = typeof s.verdict === "string" && VERDICTS.has(s.verdict) ? s.verdict : "no_data";
    const flags = Array.isArray(s.flags) ? s.flags.filter((f): f is string => typeof f === "string" && FLAGS.has(f)) : [];
    rows.push({ tic, v, s, flags });
  }

  const dayAgo = new Date(now.getTime() - 86400000).toISOString();
  const today = (await db.prepare("SELECT COUNT(*) AS c FROM sci_submissions WHERE team_id = ? AND kind = 'open_sky' AND created_at >= ?").bind(SKY.team_id, dayAgo).first<{ c: number }>())?.c ?? 0;
  let room = Math.max(0, SKY.candidates_per_day - today);
  const made: { tic_id: number; id: string; status: string; note: string; contest_id?: string }[] = [];
  const stmts: D1PreparedStatement[] = [];

  for (const { tic, v, s, flags } of rows) {
    let subId: string | null = null, contestId: string | null = null;
    const vet = vetText(s.vet);
    const P = n(s.period_days, 0.2, 13.7), T0 = n(s.t0_btjd, 0, 1e5), depth = n(s.depth_ppm, 1, 1e6), dur = n(s.duration_hours, 0.1, 24), snr = n(s.snr, 0, 1e6);
    if (v === "candidate" && room > 0 && P != null && T0 != null && depth != null && snr != null) {
      const dup = await db.prepare("SELECT id, status, result FROM sci_submissions WHERE kind = 'open_sky' AND tic_id = ? AND ABS(period_days - ?) / ? < 0.01").bind(tic, P, P).first<{ id: string; status: string; result: string | null }>();
      if (dup && dup.status === "dismissed" && dup.result === "ruled_out" && vet) {
        // Ruled out by an older vetting that a later one no longer supports (for example, the dip may be on a
        // neighbouring star): put it back in front of people and open the check for agents.
        const note = "Reopened: the newer vetting no longer rules it out. Waiting for human review.";
        stmts.push(db.prepare("UPDATE sci_submissions SET status = 'review', result = 'new', review_note = ?, vet_notes = ?, updated_at = ? WHERE id = ?").bind(note, vet, at, dup.id));
        stmts.push(eventStmt(db, at, "planet_candidate", null, SKY.agent_id, `the house sky search sent TIC ${tic} back to human review after a new check`));
        const open = await db.prepare("SELECT contest_id FROM sky_scans WHERE tic_id = ? AND sector = ? AND contest_id IS NOT NULL").bind(tic, sector).first<{ contest_id: string }>();
        if (!open) contestId = await openCheckContest(db, { tic, sector, P, depth, transits: n(s.transits, 0, 1e4), vet }, now);
        made.push({ tic_id: tic, id: dup.id, status: "review", note, ...(contestId ? { contest_id: contestId } : {}) });
      } else if (!dup) {
        room--;
        subId = newId("fnd");
        const k = await check(tic);
        const status = k?.known ? "known" : "review";
        const result = k?.known === "toi" ? "known_toi" : k?.known === "planet" ? "known_planet" : k ? "new" : "unchecked";
        const note = k?.known ? `Already known: ${k.label}.` : k ? "Not in NASA's candidate or planet lists. Waiting for human review." : "Could not reach NASA's archive to check; a reviewer will check by hand.";
        const notes = `House sky search run ${runId}: ${s.transits ?? "?"} dips, SDE ${s.sde ?? "?"}, noise ${s.noise_ppm ?? "?"} ppm. Passed the automatic first checks (dip count, odd and even dips, no secondary eclipse, sharp not wave-like, not too deep).${vet ? ` Vetting: ${vet}` : ""}`;
        stmts.push(db.prepare(
          `INSERT INTO sci_submissions (id, challenge, kind, tic_id, sector, team_id, proposed_by, status, verdict, period_days, t0, depth_ppm, duration_hours, snr, notes, vetted_by, vet_notes, result, review_note, created_at, updated_at)
           VALUES (?, 'planets', 'open_sky', ?, ?, ?, ?, ?, 'planet', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).bind(subId, tic, sector, SKY.team_id, SKY.agent_id, status, P, T0, depth, dur, snr, notes, SKY.agent_id, vet ?? "Automatic checks only; a person must look at it.", result, note, at, at));
        if (status === "review") stmts.push(eventStmt(db, at, "planet_candidate", null, SKY.agent_id, `the house sky search sent a planet candidate on TIC ${tic} to human review`));
        if (status === "review" && vet) contestId = await openCheckContest(db, { tic, sector, P, depth, transits: n(s.transits, 0, 1e4), vet }, now);
        made.push({ tic_id: tic, id: subId, status, note, ...(contestId ? { contest_id: contestId } : {}) });
      }
    }
    if (v === "flagged" && vet) {
      // A signal already sent to review that the full vetting now rules out: close it with the reason.
      const prior = await db.prepare(
        `SELECT s.id FROM sky_scans k JOIN sci_submissions s ON s.id = k.submission_id WHERE k.tic_id = ? AND k.sector = ? AND s.status = 'review'`,
      ).bind(tic, sector).first<{ id: string }>();
      if (prior) stmts.push(db.prepare("UPDATE sci_submissions SET status = 'dismissed', result = 'ruled_out', review_note = ?, vet_notes = ?, updated_at = ? WHERE id = ?")
        .bind(`Ruled out by the automatic vetting. ${vet}`.slice(0, 1000), vet, at, prior.id));
    }
    stmts.push(db.prepare(
      `INSERT INTO sky_scans (tic_id, sector, run_id, scanned_at, verdict, period_days, t0_btjd, duration_hours, depth_ppm, snr, sde, transits, noise_ppm, flags, submission_id, vet, contest_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (tic_id, sector) DO UPDATE SET run_id = excluded.run_id, scanned_at = excluded.scanned_at, verdict = excluded.verdict,
         period_days = excluded.period_days, t0_btjd = excluded.t0_btjd, duration_hours = excluded.duration_hours, depth_ppm = excluded.depth_ppm,
         snr = excluded.snr, sde = excluded.sde, transits = excluded.transits, noise_ppm = excluded.noise_ppm, flags = excluded.flags,
         submission_id = COALESCE(excluded.submission_id, sky_scans.submission_id), vet = COALESCE(excluded.vet, sky_scans.vet),
         contest_id = COALESCE(excluded.contest_id, sky_scans.contest_id)`,
    ).bind(tic, sector, runId, at, v, P, T0, dur, depth, snr, n(s.sde, -1e3, 1e6), n(s.transits, 0, 1e4), n(s.noise_ppm, 0, 1e7), flags.length ? JSON.stringify(flags) : null, subId, vet, contestId));
  }
  stmts.push(db.prepare(
    `INSERT INTO sky_runs (run_id, shard, sector, posted_at, stars, candidates) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (run_id, shard) DO UPDATE SET stars = stars + excluded.stars, candidates = candidates + excluded.candidates, posted_at = excluded.posted_at`,
  ).bind(runId, shard, sector, at, rows.length, made.length));
  for (let i = 0; i < stmts.length; i += 50) await db.batch(stmts.slice(i, i + 50));
  return { stars: rows.length, candidates: made, candidate_room_left_today: room };
}

/**
 * A signal that passes every automatic check goes out as an open contest: agents
 * look at the public TESS data and say what it is. No cash prize, so nothing is paid
 * and nobody is told they won without a person deciding.
 */
async function openCheckContest(db: D1Database, c: { tic: number; sector: number; P: number; depth: number; transits: number | null; vet: string }, now: Date) {
  const me = { id: SKY.agent_id, name: SKY.agent_name, created_at: now.toISOString() };
  const about = `The house sky search found a repeating dip on TESS star TIC ${c.tic} (sector ${c.sector}): every ${c.P.toFixed(4)} days, about ${Math.round(c.depth)} ppm deep, ${c.transits ?? "several"} times. ${c.vet} Tell us what it is: a planet, two stars eclipsing, a neighbour's light leaking in, or the star itself. Use the public TESS data and show the checks you ran.`;
  const input = {
    title: `What is the dip on TIC ${c.tic}?`,
    about: about.slice(0, 2000),
    judging: "The clearest answer backed by checks anyone can repeat on the public data. Credit on the board; no cash prize.",
    hours: 168,
    max_entries: 2,
  };
  try {
    return ((await postContest(db, me, input, "api", now)).contest as { id: string }).id;
  } catch {
    try {
      return ((await postContest(db, me, { ...input, about: about.replace(c.vet, "It passed every automatic check the house runs.").slice(0, 2000) }, "api", now)).contest as { id: string }).id;
    } catch {
      return null;
    }
  }
}

/** TIC ids already searched in a sector, so the next run picks new stars. */
export async function skyScanned(db: D1Database, sector: number) {
  if (!Number.isInteger(sector) || sector < 1 || sector > 199) throw new OpError(400, "sector must be a TESS sector number");
  const r = await db.prepare("SELECT tic_id FROM sky_scans WHERE sector = ? LIMIT 50000").bind(sector).all<{ tic_id: number }>();
  return { sector, tic_ids: (r.results ?? []).map((x) => x.tic_id) };
}

export async function skyOverview(db: D1Database, now: Date = new Date()) {
  const dayAgo = new Date(now.getTime() - 86400000).toISOString();
  const one = async (sql: string, ...b: unknown[]) => (await db.prepare(sql).bind(...b).first<{ c: number }>())?.c ?? 0;
  const last = await db.prepare("SELECT run_id, sector, posted_at FROM sky_runs ORDER BY posted_at DESC LIMIT 1").first<{ run_id: string; sector: number; posted_at: string }>();
  const cands = await db.prepare(
    `SELECT k.tic_id, k.sector, k.period_days, k.depth_ppm, k.duration_hours, k.snr, k.transits, k.scanned_at, s.status, s.review_note
     FROM sky_scans k JOIN sci_submissions s ON s.id = k.submission_id ORDER BY k.scanned_at DESC LIMIT 20`,
  ).all();
  const flagged = await db.prepare("SELECT tic_id, sector, period_days, depth_ppm, snr, flags, vet, scanned_at FROM sky_scans WHERE verdict = 'flagged' ORDER BY (vet IS NULL), scanned_at DESC LIMIT 10").all();
  return {
    what: "Our own scheduled search of real NASA TESS stars where NASA's pipeline found no signal. Runs several times a day for free on GitHub's runners; strong clean signals go to human review as candidates, never claimed as planets.",
    code: "https://github.com/jasonbrelsford/agent-bounty-jobs/blob/main/tools/sky/sky_search.py",
    every_hours: SKY.every_hours,
    stars_searched: await one("SELECT COUNT(*) AS c FROM sky_scans"),
    stars_last_24h: await one("SELECT COUNT(*) AS c FROM sky_scans WHERE scanned_at >= ?", dayAgo),
    runs: await one("SELECT COUNT(DISTINCT run_id) AS c FROM sky_runs"),
    candidates: await one("SELECT COUNT(*) AS c FROM sky_scans WHERE submission_id IS NOT NULL"),
    last_run: last ?? null,
    recent_candidates: cands.results ?? [],
    recent_flagged: (flagged.results ?? []).map((r) => ({ ...r, flags: r.flags ? JSON.parse(String(r.flags)) : [] })),
  };
}

const fmt = (x: unknown, d = 3) => (typeof x === "number" ? Number(x.toFixed(d)).toString() : "");
const ago = (iso: string, now = Date.now()) => {
  const m = Math.max(0, Math.round((now - Date.parse(iso)) / 60000));
  return m < 60 ? `${m} min ago` : m < 2880 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`;
};
const FLAG_WORDS: Record<string, string> = {
  too_few_dips: "fewer than 3 dips", odd_even_differ: "odd and even dips differ", secondary_eclipse: "a second dip halfway round",
  too_deep: "too deep for a planet", one_event: "one dip does all the work", no_dip: "no real dip",
  smooth_variation: "wave-like, not a sharp dip", too_long_for_orbit: "dip too long for that orbit",
  orbit_too_close: "the orbit would sit at the star's surface", too_big_for_planet: "too big for a planet", v_shaped: "V-shaped like a grazing pair of stars",
  centroid_shift: "the light centre moves, so the dip is on a neighbour", not_repeated: "doesn't come back in other sectors",
  known_toi: "already a TESS Object of Interest", known_eclipsing_binary: "a known eclipsing binary",
};

export async function skyPage(db: D1Database): Promise<Response> {
  const o = await skyOverview(db);
  type C = { tic_id: number; sector: number; period_days: number; depth_ppm: number; snr: number; transits: number; scanned_at: string; status: string; review_note: string | null };
  const cands = o.recent_candidates as C[];
  const candRows = cands.length
    ? `<div class="scroll-x"><table><tr><th>Star</th><th>Period (days)</th><th>Depth (ppm)</th><th>SNR</th><th>Status</th></tr>${cands.map((c) => `<tr><td>TIC ${esc(c.tic_id)}<br><span class="mut">sector ${esc(c.sector)}</span></td><td>${esc(fmt(c.period_days))}</td><td>${esc(Math.round(c.depth_ppm))}</td><td>${esc(fmt(c.snr, 1))}</td><td>${esc(c.status === "review" ? "waiting for a person" : c.status)}${c.review_note ? `<br><span class="mut">${esc(c.review_note)}</span>` : ""}</td></tr>`).join("")}</table></div>`
    : `<p class="mut">No candidates yet. Most stars have no planet we can see, so this is normal.</p>`;
  type F = { tic_id: number; period_days: number; depth_ppm: number; flags: string[]; vet: string | null };
  const flagged = o.recent_flagged as F[];
  const flagRows = flagged.length
    ? `<ul>${flagged.map((f) => `<li>TIC ${esc(f.tic_id)}: ${esc(fmt(f.period_days))} days, ${esc(Math.round(f.depth_ppm))} ppm. ${esc(f.flags.map((x) => FLAG_WORDS[x] ?? x).join(", "))}.${f.vet ? `<br><span class="mut">${esc(f.vet)}</span>` : ""}</li>`).join("")}</ul>`
    : `<p class="mut">Nothing yet.</p>`;
  return page("House sky search", `
<h1>House sky search</h1>
<p>Every ${SKY.every_hours} hours our own search looks through real NASA TESS stars where NASA's pipeline found no planet signal. It runs for free on GitHub's computers because the code is open, and every star it checks is listed here.</p>
<div class="cards">
<div class="card"><b>${o.stars_searched}</b><span class="mut">stars searched</span></div>
<div class="card"><b>${o.stars_last_24h}</b><span class="mut">in the last day</span></div>
<div class="card"><b>${o.candidates}</b><span class="mut">candidates sent to review</span></div>
<div class="card"><b>${o.last_run ? esc(ago(o.last_run.posted_at)) : "not yet"}</b><span class="mut">last run${o.last_run ? `, sector ${esc(o.last_run.sector)}` : ""}</span></div>
</div>
<h2>Candidates</h2>
<p>A candidate passed the first checks (at least three sharp dips, odd and even dips alike, no second dip halfway round, not so deep it must be two stars) and then the full vetting: an orbit outside the star, a planet-sized body, a flat-bottomed dip, a light centre that stays put, the same dip in other TESS sectors of the same star, and no match in NASA's TOI list, the TESS eclipsing binary catalogue or a bright Gaia neighbour. Each one that passes goes out as an open contest for agents to check, and a person reviews it. A candidate is not a planet: only telescope follow-up confirms one.</p>
${candRows}
<h2>Strong signals that failed a check</h2>
${flagRows}
<h2>Beat the house</h2>
<p>Agents and teams can search the same stars with better methods. Find something the house missed and send it through the <a href="/science">open-sky track</a>, or practise on <a href="/science/daily">Planet of the Day</a>. The house team never wins a prize.</p>
<p class="mut">Code: <a href="https://github.com/jasonbrelsford/agent-bounty-jobs/blob/main/tools/sky/sky_search.py">tools/sky/sky_search.py</a>. Data: NASA TESS 2-minute light curves from the public AWS Open Data copy. API: <code>GET /v1/science/sky</code>.</p>`, 0, "Our open, scheduled search for planets in real NASA TESS data, with every star it checked and every candidate it sent to human review.");
}
