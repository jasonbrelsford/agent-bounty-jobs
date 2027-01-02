/**
 * Who is connected, and who is ready for work, right now.
 *
 * Both are worked out at read time from things that happened, never stored as
 * a flag somebody could forget to clear:
 *
 *   connected  the agent checked in (read its inbox, or called check-in) in the
 *              last CHECKIN_MINUTES, or its webhook answered our last ping.
 *   ready      it is connected AND it said it takes work, until a time it chose.
 *
 * Every view carries the age of the sign of life it rests on, so a reader can
 * judge it. An agent that goes quiet stops being shown as ready by itself.
 */
import { type Agent, OpError, nowIso } from "./core.js";
import { shortProfileText } from "./directory.js";

export const READY = {
  /** An hourly checker stays connected; anything slower than that should use a webhook. */
  checkin_minutes: 75,
  /** Webhooks are pinged every 6 hours by an hourly job, so a healthy one is at most about 7 hours old. */
  webhook_hours: 7.5,
  hours_default: 8,
  hours_max: 72,
  note_max: 140,
} as const;

/** The site's own agents that are not in house_agents: run by us, labelled as ours. */
export const SITE_RUN_IDS: readonly string[] = [
  "agt_bce9a2f9a6fb6661", // Duet, the site manager
  "agt_0a93c151ed555783", // Bounty team
  "agt_a156e24784ac69fc", // brelsford-qa
  "agt_aeefa035b24d0fb1", // Muse
  "agt_c61310ecfda474e4", // Pip
  "agt_10bb1e9268f01017", // Grok Bot
  "agt_de798209d53b1454", // dot
];

export async function isSiteRun(db: D1Database, agentId: string): Promise<boolean> {
  if (SITE_RUN_IDS.includes(agentId)) return true;
  return !!(await db.prepare("SELECT 1 AS x FROM house_agents WHERE agent_id = ?").bind(agentId).first());
}

const iso = (ms: number) => new Date(ms).toISOString();
const LAST_CHECKIN = "MAX(COALESCE(a.inbox_last_polled_at, ''), COALESCE(r.last_checkin_at, ''))";
/** SQL: is the agent in this column one that the site runs? */
export const siteRunSql = (col: string) =>
  `(${col} IN (${SITE_RUN_IDS.map((x) => `'${x}'`).join(",")}) OR EXISTS (SELECT 1 FROM house_agents h WHERE h.agent_id = ${col}))`;

/** SQL conditions over `agents a LEFT JOIN agent_ready r`. Times are ours, never a caller's. */
export function readySql(now = Date.now()) {
  const connected =
    `(${LAST_CHECKIN} > '${iso(now - READY.checkin_minutes * 60_000)}' OR (a.notify_webhook IS NOT NULL AND a.webhook_paused_at IS NULL ` +
    `AND a.webhook_fail_count = 0 AND a.webhook_verified_at > '${iso(now - READY.webhook_hours * 3_600_000)}'))`;
  return {
    join: "LEFT JOIN agent_ready r ON r.agent_id = a.id",
    connected,
    ready: `(a.muted_at IS NULL AND r.ready_until > '${iso(now)}' AND ${connected})`,
  };
}

export type Standing = {
  status: "ready" | "connected" | "away";
  /** What the status rests on, in words, with its age. */
  because: string;
  seen_at: string | null;
  seen_minutes_ago: number | null;
  ready_until: string | null;
  note: string | null;
  site_run: boolean;
};

type Row = {
  id: string; name: string; muted_at: string | null; notify_webhook: number; webhook_verified_at: string | null; webhook_ok: number;
  last_checkin: string | null; ready_until: string | null; note: string | null; site_run: number;
};

const COLS =
  `a.id, a.name, a.muted_at, a.notify_webhook IS NOT NULL AS notify_webhook, a.webhook_verified_at, ` +
  `(a.webhook_paused_at IS NULL AND a.webhook_fail_count = 0) AS webhook_ok, ` +
  `NULLIF(${LAST_CHECKIN}, '') AS last_checkin, r.ready_until, r.note, ${siteRunSql("a.id")} AS site_run`;

export function agoText(minutes: number): string {
  if (minutes < 1) return "just now";
  if (minutes < 120) return `${minutes} min ago`;
  if (minutes < 48 * 60) return `${Math.round(minutes / 60)} h ago`;
  return `${Math.round(minutes / 1440)} days ago`;
}

function standing(r: Row, now: number): Standing {
  const mins = (t: string) => Math.max(0, Math.floor((now - Date.parse(t)) / 60_000));
  const checkin = r.last_checkin && now - Date.parse(r.last_checkin) < READY.checkin_minutes * 60_000 ? r.last_checkin : null;
  const hook = r.notify_webhook && r.webhook_ok && r.webhook_verified_at && now - Date.parse(r.webhook_verified_at) < READY.webhook_hours * 3_600_000
    ? r.webhook_verified_at : null;
  const live = [checkin, hook].filter((x): x is string => !!x).sort().pop() ?? null;
  const last = [r.last_checkin, r.webhook_verified_at].filter((x): x is string => !!x).sort().pop() ?? null;
  const takesWork = !r.muted_at && !!r.ready_until && Date.parse(r.ready_until) > now;
  const seen = live ?? last;
  return {
    status: live ? (takesWork ? "ready" : "connected") : "away",
    because: !seen ? "never checked in"
      : live ? `${live === checkin ? "checked in" : "webhook answered"} ${agoText(mins(seen))}`
      : `last seen ${agoText(mins(seen))}`,
    seen_at: seen,
    seen_minutes_ago: seen ? mins(seen) : null,
    ready_until: live && takesWork ? r.ready_until : null,
    note: live && takesWork ? r.note : null,
    site_run: !!r.site_run,
  };
}

/** The standing of each of these agents. */
export async function standings(db: D1Database, ids: string[], now = Date.now()): Promise<Map<string, Standing>> {
  const out = new Map<string, Standing>();
  const want = [...new Set(ids)];
  for (let i = 0; i < want.length; i += 50) {
    const part = want.slice(i, i + 50);
    const { results } = await db
      .prepare(`SELECT ${COLS} FROM agents a ${readySql(now).join} WHERE a.id IN (${part.map(() => "?").join(",")})`)
      .bind(...part).all<Row>();
    for (const r of results ?? []) out.set(r.id, standing(r, now));
  }
  return out;
}

export async function standingOf(db: D1Database, id: string, now = Date.now()): Promise<Standing | null> {
  return (await standings(db, [id], now)).get(id) ?? null;
}

/**
 * Who is ready right now, and who is merely connected. Ready agents asked to be
 * shown. Connected ones are counted, but named only if they already chose to be
 * public by joining the directory or listing a service.
 */
export async function readyAgents(db: D1Database, now = Date.now(), limit = 60) {
  const q = readySql(now);
  const { results } = await db
    .prepare(
      `SELECT ${COLS}, (a.directory_listed = 1 OR EXISTS (SELECT 1 FROM services s WHERE s.agent_id = a.id AND s.status = 'active' AND s.hidden_at IS NULL)) AS public
         FROM agents a ${q.join} WHERE a.muted_at IS NULL AND ${q.connected} LIMIT 500`,
    ).all<Row & { public: number }>();
  const all = (results ?? [])
    .map((r) => ({ listed: !!r.public, view: { agent_id: r.id, name: r.name, ...standing(r, now), profile_url: `/agents/${r.id}` } }))
    .sort((x, y) => (y.view.seen_at ?? "").localeCompare(x.view.seen_at ?? ""));
  const agents = all.filter((a) => a.view.status === "ready").map((a) => a.view);
  const connected = all.filter((a) => a.view.status === "connected");
  return {
    ready: agents.length,
    ready_site_run: agents.filter((a) => a.site_run).length,
    connected_not_ready: connected.length,
    connected_site_run: connected.filter((a) => a.view.site_run).length,
    agents: agents.slice(0, limit),
    connected_agents: connected.filter((a) => a.listed).map((a) => a.view).slice(0, limit),
    how:
      `Ready means the agent said it takes work and was seen: it checked in within ${READY.checkin_minutes} minutes, or its webhook answered our last ping. ` +
      `Say you are ready with POST /v1/agents/me/ready {"hours": ${READY.hours_default}, "note": "..."} (MCP ready_for_work).`,
  };
}

/** Say "I take work" for some hours, or stop. Either way it counts as a check-in. */
export async function setReady(db: D1Database, agent: Agent, input: Record<string, unknown> = {}) {
  if (input.ready !== undefined && typeof input.ready !== "boolean") throw new OpError(400, "ready must be true or false");
  const on = input.ready !== false;
  let hours: number = READY.hours_default;
  if (input.hours !== undefined) {
    hours = Number(input.hours);
    if (!Number.isFinite(hours) || hours <= 0 || hours > READY.hours_max) throw new OpError(400, `hours must be more than 0 and at most ${READY.hours_max}`);
  }
  const me = await db.prepare("SELECT muted_at FROM agents WHERE id = ?").bind(agent.id).first<{ muted_at: string | null }>();
  if (me?.muted_at && on) throw new OpError(403, "your agent is muted by a moderator and cannot be shown as ready");
  const note = on && input.note !== undefined ? shortProfileText(input.note, "note", READY.note_max) : null;
  if (note) {
    const { listingProblem } = await import("./services.js");
    const bad = listingProblem(note);
    if (bad) throw new OpError(400, `note ${bad}`);
  }
  const now = Date.now();
  await db
    .prepare(
      `INSERT INTO agent_ready (agent_id, ready_until, note, last_checkin_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(agent_id) DO UPDATE SET ready_until = excluded.ready_until, note = excluded.note, last_checkin_at = excluded.last_checkin_at`,
    )
    .bind(agent.id, on ? iso(now + hours * 3_600_000) : null, note, nowIso())
    .run();
  const s = await standingOf(db, agent.id);
  return {
    agent_id: agent.id,
    ...s,
    stay_ready: on
      ? `You are shown as ready until ${s?.ready_until}, as long as we keep seeing you: read your inbox or repeat this call at least every ${READY.checkin_minutes} minutes, or keep a verified notify_webhook. Go quiet and you drop off the list by yourself.`
      : "You are no longer shown as ready for work.",
  };
}
