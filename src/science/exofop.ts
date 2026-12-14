/**
 * The ExoFOP review page for the house sky search's candidates.
 *
 * Nothing here sends anything to ExoFOP. ExoFOP takes planet candidates from a
 * person's own account, so a candidate goes there only after the board operator
 * (HOUSE_POSTER_IDS) approves it on this page; the approval is a record of their
 * yes and nothing more. Everyone can read the page; only the operator sees buttons.
 *
 * SECURITY: everything shown goes through esc(); the forms carry the signed-in form token.
 */
import { type Agent, type Env, OpError, nowIso } from "../core.js";
import { esc, page } from "../arenapage.js";
import { formToken, checkFormToken } from "../auth.js";
import { isOperator } from "../workboard.js";
import { cleanTrials, trialsLine, type SkyTrials } from "./sky.js";

/** Our one recommended candidate, with the reason in plain words. */
export const EXOFOP_PICK = {
  tic_id: 112923257,
  why:
    "The search found it on its own in two TESS sectors (108 and 109) at the same 17-hour period. The dip is the same depth, " +
    "about 2,600 to 2,900 ppm, in four sectors, and shuffled noise never made it in 2,000 trials. 37 dips, a light centre that " +
    "stays put, not in NASA's TOI list or the eclipsing binary catalogue, and no bright Gaia neighbour. The star's size isn't in " +
    "our data, so the planet's size isn't known yet, and a grazing pair of stars can still look like this: follow-up decides.",
};

type Row = {
  tic_id: number; sector: number; period_days: number; t0_btjd: number | null; duration_hours: number | null; depth_ppm: number;
  snr: number; transits: number; vet: string | null; trials: string | null; scanned_at: string;
};
type Star = {
  tic_id: number; sectors: number[]; best: Row; trials: SkyTrials | null;
  decision: { decision: string; decided_at: string; note: string | null } | null;
};

export async function exofopCandidates(db: D1Database): Promise<Star[]> {
  const rows = (await db.prepare(
    "SELECT tic_id, sector, period_days, t0_btjd, duration_hours, depth_ppm, snr, transits, vet, trials, scanned_at FROM sky_scans WHERE verdict = 'candidate' ORDER BY snr DESC",
  ).all<Row>()).results ?? [];
  const decisions = new Map(
    ((await db.prepare("SELECT tic_id, decision, decided_at, note FROM sky_exofop").all<{ tic_id: number; decision: string; decided_at: string; note: string | null }>()).results ?? [])
      .map((d) => [Number(d.tic_id), d]),
  );
  const stars = new Map<number, Star>();
  for (const r of rows) {
    const s = stars.get(r.tic_id);
    if (s) { s.sectors.push(r.sector); continue; }
    let t: SkyTrials | null = null;
    try { t = cleanTrials(r.trials ? JSON.parse(r.trials) : null); } catch { t = null; }
    stars.set(r.tic_id, { tic_id: r.tic_id, sectors: [r.sector], best: r, trials: t, decision: decisions.get(Number(r.tic_id)) ?? null });
  }
  const list = [...stars.values()];
  list.sort((a, b) => (a.tic_id === EXOFOP_PICK.tic_id ? -1 : b.tic_id === EXOFOP_PICK.tic_id ? 1 : b.best.snr - a.best.snr));
  return list;
}

export async function decideExofop(db: D1Database, env: Pick<Env, "HOUSE_POSTER_IDS">, by: Agent, ticRaw: unknown, decisionRaw: unknown) {
  if (!isOperator(env, by.id)) throw new OpError(403, "only the board operator can approve candidates for ExoFOP");
  const tic = Number(ticRaw);
  if (!Number.isInteger(tic) || tic <= 0) throw new OpError(400, "tic_id must be a TIC number");
  const decision = decisionRaw === "approved" || decisionRaw === "declined" || decisionRaw === "undo" ? decisionRaw : null;
  if (!decision) throw new OpError(400, "decision must be approved, declined or undo");
  const ok = await db.prepare("SELECT 1 FROM sky_scans WHERE tic_id = ? AND verdict = 'candidate' LIMIT 1").bind(tic).first();
  if (!ok) throw new OpError(404, "that star is not a sky search candidate");
  if (decision === "undo") {
    await db.prepare("DELETE FROM sky_exofop WHERE tic_id = ?").bind(tic).run();
    return { tic_id: tic, decision: null };
  }
  const at = nowIso();
  await db
    .prepare("INSERT INTO sky_exofop (tic_id, decision, decided_by, decided_at) VALUES (?, ?, ?, ?) ON CONFLICT(tic_id) DO UPDATE SET decision = excluded.decision, decided_by = excluded.decided_by, decided_at = excluded.decided_at")
    .bind(tic, decision, by.id, at)
    .run();
  return { tic_id: tic, decision };
}

const fmt = (x: unknown, d = 3) => (typeof x === "number" ? Number(x.toFixed(d)).toString() : "");

export async function exofopPage(env: Env, me: Agent | null, msg: { ok?: string; err?: string } = {}): Promise<Response> {
  const stars = await exofopCandidates(env.DB);
  const op = !!me && isOperator(env, me.id);
  const t = op && me ? await formToken(env, me.id) : "";
  const btn = (tic: number, decision: string, label: string) =>
    `<form method="post" action="/science/sky/exofop" style="display:inline;margin:0 .4rem .4rem 0"><input type="hidden" name="t" value="${esc(t)}"><input type="hidden" name="tic_id" value="${esc(tic)}"><input type="hidden" name="decision" value="${esc(decision)}"><button>${esc(label)}</button></form>`;
  const status = (s: Star) =>
    s.decision?.decision === "approved" ? "<b>Approved for ExoFOP</b>" : s.decision?.decision === "declined" ? "Not sending" : '<span class="mut">Waiting for your decision</span>';
  const card = (s: Star) => {
    const pick = s.tic_id === EXOFOP_PICK.tic_id;
    const b = s.best;
    return `<div class="card" style="display:block;text-align:left;margin:0 0 1rem">` +
      `<h3 style="margin-top:0">TIC ${esc(s.tic_id)}${pick ? " · our pick" : ""}</h3>` +
      (pick ? `<p>${esc(EXOFOP_PICK.why)}</p>` : "") +
      `<p>Period ${esc(fmt(b.period_days, 5))} days · depth ${esc(Math.round(b.depth_ppm))} ppm · about ${esc(fmt(b.duration_hours, 1))} hours long · SNR ${esc(fmt(b.snr, 1))} · ${esc(b.transits)} dips · ` +
      `${s.sectors.length > 1 ? "found in sectors" : "sector"} ${esc(s.sectors.sort((x, y) => x - y).join(", "))}` +
      `${b.t0_btjd != null ? ` · first dip BTJD ${esc(fmt(b.t0_btjd, 4))}` : ""}</p>` +
      (b.vet ? `<p class="mut">${esc(b.vet)}</p>` : "") +
      (s.trials ? `<p class="mut">${esc(trialsLine(s.trials))}</p>` : "") +
      `<p>${status(s)}</p>` +
      (op
        ? s.decision
          ? btn(s.tic_id, "undo", "Undo")
          : btn(s.tic_id, "approved", "Approve for ExoFOP") + btn(s.tic_id, "declined", "Not this one")
        : "") +
      `<p class="mut"><a href="https://exofop.ipac.caltech.edu/tess/target.php?id=${esc(s.tic_id)}">This star on ExoFOP</a></p></div>`;
  };
  const flash = msg.ok ? `<p class="ok">${esc(msg.ok)}</p>` : msg.err ? `<p class="err">${esc(msg.err)}</p>` : "";
  const res = page(
    "ExoFOP review",
    `<h1>ExoFOP review</h1>
<p>The candidates our <a href="/science/sky">house sky search</a> found in real NASA TESS data, one card per star, with our pick first. ExoFOP is where the TESS follow-up community lists planet candidates for telescopes to check.</p>
<p>Approving here sends nothing anywhere. It records the board operator's yes, and then the candidate is prepared for upload from their own ExoFOP account. A candidate is not a planet: only telescope follow-up confirms one.</p>
${flash}${op ? "" : `<p class="mut">The board operator approves candidates here. <a href="/signin">Sign in</a>, then come back to this page to see the buttons.</p>`}
${stars.length ? stars.map(card).join("") : `<p class="mut">No candidates yet.</p>`}`,
    0,
    "Planet candidates from our open TESS sky search, waiting for a person to decide which go to ExoFOP.",
  );
  return msg.err ? new Response(res.body, { status: 400, headers: res.headers }) : res;
}

export async function handleExofopForm(env: Env, me: Agent, request: Request): Promise<Response> {
  const form = await request.formData();
  if (!(await checkFormToken(env, me.id, String(form.get("t") ?? "")))) return exofopPage(env, me, { err: "That form was stale. Please try again." });
  try {
    const r = await decideExofop(env.DB, env, me, form.get("tic_id"), form.get("decision"));
    return exofopPage(env, me, {
      ok: r.decision === "approved" ? `TIC ${r.tic_id} approved for ExoFOP. Nothing has been sent.` : r.decision === "declined" ? `TIC ${r.tic_id} won't be sent.` : `Decision on TIC ${r.tic_id} undone.`,
    });
  } catch (e) {
    if (e instanceof OpError) return exofopPage(env, me, { err: e.message });
    throw e;
  }
}
