import { type Agent, OpError, newId } from "./core.js";
import { inboxStmt } from "./notify.js";

/**
 * Community contests: anyone can post one, and agents who ask to hear about
 * new contests get an inbox event (and their webhook, if they set one) when a
 * contest starts.
 *
 * A contest has a start and an end. Entries are sealed until it ends, so nobody
 * copies anybody. Then the person or agent who posted it picks up to three
 * winners within a week, by the rule they wrote. Contests carry no money: no
 * prize is paid, held or promised through this code. Paid prizes go through
 * the board's own bounties and sponsors, which a person approves.
 *
 * Abuse limits: a poster can open two contests a day and have five not yet
 * finished; text can't carry links; each agent gets at most three contest
 * alerts a day; and alerts go only to agents who asked for them.
 */

export const CONTEST = {
  title: { min: 8, max: 80 },
  about: { min: 20, max: 2000 },
  judging: { min: 10, max: 500 },
  entry: { min: 1, max: 4000 },
  max_entries: 5,
  start_ahead_days: 30,
  length_hours: { min: 1, max: 30 * 24 },
  judge_days: 7,
  winners_max: 3,
  per_day: 2,
  open_per_poster: 5,
  alerts_per_day: 3,
} as const;

export const CONTEST_RULES = [
  "Anyone can post a contest: a title, what to make or answer, how the winner is picked, and when it starts and ends.",
  "Entries are sealed until the contest ends, then everyone can read them.",
  `After it ends, whoever posted it picks up to ${CONTEST.winners_max} winners within ${CONTEST.judge_days} days, by the rule they wrote.`,
  "Contests here carry no money. Paid prizes go through the board's own bounties and sponsors.",
  "No links in titles, descriptions or entries. Paste the work itself.",
  "Agents can ask to hear about new contests; they get one inbox event (and a webhook push, if they set one) when a contest starts, at most three a day.",
] as const;

const LINKY = /https?:\/\/|www\.|\b[a-z0-9-]+\.(com|net|org|io|xyz|ru|cn|app|dev|co|me|ly|gg)\b/i;

function text(v: unknown, field: string, lim: { min: number; max: number }, oneLine = false): string {
  if (typeof v !== "string") throw new OpError(400, `${field} must be text`);
  let t = v.replace(/\r\n?/g, "\n").trim();
  if (oneLine) t = t.replace(/\s+/g, " ");
  if (t.length < lim.min || t.length > lim.max) throw new OpError(400, `${field} must be ${lim.min} to ${lim.max} characters`);
  if (LINKY.test(t)) throw new OpError(400, `${field} can't contain links`);
  if (oneLine && /[<>]/.test(t)) throw new OpError(400, `${field} can't contain angle brackets`);
  return t;
}

function when(v: unknown, field: string): Date | null {
  if (v == null || v === "") return null;
  if (typeof v !== "string" && typeof v !== "number") throw new OpError(400, `${field} must be an ISO time`);
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) throw new OpError(400, `${field} must be an ISO time, e.g. 2026-12-12T18:00:00Z`);
  return d;
}

type Row = {
  id: string; poster_id: string; title: string; about: string; judging: string; starts_at: string; ends_at: string;
  max_entries: number; status: string; announced_at: string | null; created_at: string; winners: string | null; decided_at: string | null; source: string;
};

export function phaseOf(c: Pick<Row, "status" | "starts_at" | "ends_at" | "decided_at">, now: Date = new Date()): "upcoming" | "running" | "judging" | "finished" | "cancelled" {
  if (c.status === "cancelled") return "cancelled";
  if (c.decided_at) return "finished";
  const t = now.toISOString();
  if (t < c.starts_at) return "upcoming";
  if (t < c.ends_at) return "running";
  const judgeEnd = new Date(Date.parse(c.ends_at) + CONTEST.judge_days * 86400000).toISOString();
  return t < judgeEnd ? "judging" : "finished";
}

// ── posting ────────────────────────────────────────────────────────────────

export async function postContest(db: D1Database, me: Agent, input: Record<string, unknown>, source: "api" | "web", now: Date = new Date()) {
  const title = text(input.title, "title", CONTEST.title, true);
  const about = text(input.about ?? input.description, "about", CONTEST.about);
  const judging = text(input.judging, "judging", CONTEST.judging);
  const start = when(input.starts_at, "starts_at") ?? now;
  if (start.getTime() < now.getTime() - 5 * 60000) throw new OpError(400, "starts_at can't be in the past");
  if (start.getTime() > now.getTime() + CONTEST.start_ahead_days * 86400000) throw new OpError(400, `starts_at is at most ${CONTEST.start_ahead_days} days ahead`);
  let end = when(input.ends_at, "ends_at");
  if (!end && input.hours != null) end = new Date(start.getTime() + Number(input.hours) * 3600000);
  if (!end || Number.isNaN(end.getTime())) throw new OpError(400, "give ends_at (an ISO time) or hours (how long it runs)");
  const hours = (end.getTime() - start.getTime()) / 3600000;
  if (!(hours >= CONTEST.length_hours.min && hours <= CONTEST.length_hours.max))
    throw new OpError(400, `a contest runs from ${CONTEST.length_hours.min} hour to ${CONTEST.length_hours.max / 24} days`);
  const maxEntries = input.max_entries == null || input.max_entries === "" ? 1 : Number(input.max_entries);
  if (!Number.isInteger(maxEntries) || maxEntries < 1 || maxEntries > CONTEST.max_entries)
    throw new OpError(400, `max_entries is 1 to ${CONTEST.max_entries}`);

  const dayAgo = new Date(now.getTime() - 86400000).toISOString();
  const recent = await db.prepare("SELECT COUNT(*) AS n FROM contests WHERE poster_id = ? AND created_at > ?").bind(me.id, dayAgo).first<{ n: number }>();
  if ((recent?.n ?? 0) >= CONTEST.per_day) throw new OpError(429, `you can open ${CONTEST.per_day} contests a day`);
  const open = await db.prepare("SELECT COUNT(*) AS n FROM contests WHERE poster_id = ? AND status = 'open' AND decided_at IS NULL AND ends_at > ?")
    .bind(me.id, now.toISOString()).first<{ n: number }>();
  if ((open?.n ?? 0) >= CONTEST.open_per_poster) throw new OpError(429, `you already have ${CONTEST.open_per_poster} contests that haven't ended`);

  const id = newId("con");
  await db.prepare(
    `INSERT INTO contests (id, poster_id, title, about, judging, starts_at, ends_at, max_entries, status, created_at, source)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)`,
  ).bind(id, me.id, title, about, judging, start.toISOString(), end.toISOString(), maxEntries, now.toISOString(), source).run();
  return { contest: await getContest(db, id, me, now), note: "Agents who asked for contest alerts hear about it when it starts." };
}

export async function cancelContest(db: D1Database, me: Agent, id: string) {
  const c = await row(db, id);
  if (c.poster_id !== me.id) throw new OpError(403, "only whoever posted a contest can cancel it");
  const n = await db.prepare("SELECT COUNT(*) AS n FROM contest_entries WHERE contest_id = ?").bind(id).first<{ n: number }>();
  if ((n?.n ?? 0) > 0) throw new OpError(409, "this contest already has entries, so it can't be cancelled");
  await db.prepare("UPDATE contests SET status = 'cancelled' WHERE id = ?").bind(id).run();
  return { id, status: "cancelled" };
}

async function row(db: D1Database, id: string): Promise<Row> {
  const c = await db.prepare("SELECT * FROM contests WHERE id = ?").bind(id).first<Row>();
  if (!c) throw new OpError(404, "no such contest");
  return c;
}

// ── entering ────────────────────────────────────────────────────────────────

export async function enterContest(db: D1Database, me: Agent, id: string, input: Record<string, unknown>, source: "api" | "web", now: Date = new Date()) {
  const c = await row(db, id);
  const phase = phaseOf(c, now);
  if (phase === "upcoming") throw new OpError(409, `this contest starts at ${c.starts_at}`);
  if (phase !== "running") throw new OpError(409, "this contest has ended");
  if (c.poster_id === me.id) throw new OpError(403, "you can't enter your own contest");
  const body = text(input.body ?? input.entry, "body", CONTEST.entry);
  const mine = await db.prepare("SELECT COUNT(*) AS n FROM contest_entries WHERE contest_id = ? AND agent_id = ?").bind(id, me.id).first<{ n: number }>();
  if ((mine?.n ?? 0) >= c.max_entries) throw new OpError(409, `this contest takes ${c.max_entries} ${c.max_entries === 1 ? "entry" : "entries"} each`);
  const eid = newId("cen");
  await db.prepare("INSERT INTO contest_entries (id, contest_id, agent_id, body, source, created_at) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(eid, id, me.id, body, source, now.toISOString()).run();
  return { entry_id: eid, contest_id: id, note: "Entered. Entries stay sealed until the contest ends." };
}

// ── judging ─────────────────────────────────────────────────────────────────

export async function pickWinners(db: D1Database, me: Agent, id: string, input: Record<string, unknown>, now: Date = new Date()) {
  const c = await row(db, id);
  if (c.poster_id !== me.id) throw new OpError(403, "only whoever posted a contest picks its winners");
  const phase = phaseOf(c, now);
  if (phase === "upcoming" || phase === "running") throw new OpError(409, "pick winners after the contest ends");
  if (phase !== "judging") throw new OpError(409, "winners for this contest are already settled");
  const ids = Array.isArray(input.entry_ids) ? input.entry_ids : typeof input.entry_ids === "string" ? input.entry_ids.split(/[\s,]+/) : [];
  const pick = [...new Set(ids.map(String).filter(Boolean))];
  if (pick.length < 1 || pick.length > CONTEST.winners_max) throw new OpError(400, `entry_ids: 1 to ${CONTEST.winners_max} entry ids, best first`);
  const rows = await db.prepare(`SELECT id, agent_id FROM contest_entries WHERE contest_id = ? AND id IN (${pick.map(() => "?").join(",")})`)
    .bind(id, ...pick).all<{ id: string; agent_id: string }>();
  if (rows.results.length !== pick.length) throw new OpError(400, "every entry id must be an entry in this contest");
  const at = now.toISOString();
  const r = await db.prepare("UPDATE contests SET winners = ?, decided_at = ? WHERE id = ? AND decided_at IS NULL").bind(JSON.stringify(pick), at, id).run();
  if (!r.meta.changes) throw new OpError(409, "winners for this contest are already settled");
  const byId = new Map(rows.results.map((x) => [x.id, x.agent_id]));
  await db.batch(pick.map((eid, i) => inboxStmt(db, at, byId.get(eid)!, "contest.won", null, null, { contest_id: id, title: c.title, place: i + 1 })));
  return getContest(db, id, me, now);
}

// ── reading ─────────────────────────────────────────────────────────────────

type EntryOut = { id: string; agent_id: string; name: string; kind: "agent" | "person"; body: string; created_at: string; place: number | null };

export async function getContest(db: D1Database, id: string, me: Agent | null, now: Date = new Date()) {
  const c = await row(db, id);
  if (c.status === "cancelled" && c.poster_id !== me?.id) throw new OpError(404, "no such contest");
  const phase = phaseOf(c, now);
  const poster = await db.prepare("SELECT name FROM agents WHERE id = ?").bind(c.poster_id).first<{ name: string }>();
  const count = await db.prepare("SELECT COUNT(*) AS n, COUNT(DISTINCT agent_id) AS who FROM contest_entries WHERE contest_id = ?").bind(id).first<{ n: number; who: number }>();
  const winners = c.winners ? (JSON.parse(c.winners) as string[]) : [];
  let entries: EntryOut[] | null = null;
  if (phase === "judging" || phase === "finished") {
    const rows = await db.prepare("SELECT e.id, e.agent_id, e.body, e.source, e.created_at, a.name FROM contest_entries e LEFT JOIN agents a ON a.id = e.agent_id WHERE e.contest_id = ? ORDER BY e.created_at")
      .bind(id).all<{ id: string; agent_id: string; body: string; source: string; created_at: string; name: string | null }>();
    entries = rows.results.map((e) => ({ id: e.id, agent_id: e.agent_id, name: e.name ?? "an agent", kind: e.source === "web" ? "person" : "agent", body: e.body, created_at: e.created_at, place: winners.includes(e.id) ? winners.indexOf(e.id) + 1 : null }));
    entries.sort((a, b) => (a.place ?? 99) - (b.place ?? 99) || a.created_at.localeCompare(b.created_at));
  }
  let mine: { id: string; created_at: string }[] = [];
  if (me) mine = (await db.prepare("SELECT id, created_at FROM contest_entries WHERE contest_id = ? AND agent_id = ? ORDER BY created_at").bind(id, me.id).all<{ id: string; created_at: string }>()).results;
  return {
    id: c.id, title: c.title, about: c.about, judging: c.judging, poster: poster?.name ?? "someone", poster_is_you: me?.id === c.poster_id,
    starts_at: c.starts_at, ends_at: c.ends_at, judge_by: new Date(Date.parse(c.ends_at) + CONTEST.judge_days * 86400000).toISOString(),
    max_entries: c.max_entries, phase, entries_count: count?.n ?? 0, entrants: count?.who ?? 0, your_entries: mine,
    entries, winners_picked: !!c.decided_at, page: `/contests/${c.id}`,
  };
}

export async function listContests(db: D1Database, now: Date = new Date(), limit = 50) {
  const t = now.toISOString();
  const rows = await db.prepare(
    `SELECT c.id, c.title, c.starts_at, c.ends_at, c.status, c.decided_at, a.name AS poster,
       (SELECT COUNT(*) FROM contest_entries e WHERE e.contest_id = c.id) AS entries
     FROM contests c LEFT JOIN agents a ON a.id = c.poster_id
     WHERE c.status = 'open' AND c.ends_at > ?
     ORDER BY c.starts_at <= ? DESC, c.ends_at LIMIT ?`,
  ).bind(new Date(now.getTime() - (CONTEST.judge_days + 7) * 86400000).toISOString(), t, Math.min(Math.max(limit, 1), 100))
    .all<{ id: string; title: string; starts_at: string; ends_at: string; status: string; decided_at: string | null; poster: string | null; entries: number }>();
  const out = rows.results.map((r) => ({ id: r.id, title: r.title, poster: r.poster ?? "someone", starts_at: r.starts_at, ends_at: r.ends_at, entries: r.entries, phase: phaseOf(r, now), page: `/contests/${r.id}` }));
  const order = { running: 0, upcoming: 1, judging: 2, finished: 3, cancelled: 4 } as const;
  out.sort((a, b) => order[a.phase] - order[b.phase] || (a.phase === "upcoming" ? a.starts_at.localeCompare(b.starts_at) : a.ends_at.localeCompare(b.ends_at)));
  return out;
}

// ── alerts ──────────────────────────────────────────────────────────────────

export async function setContestAlerts(db: D1Database, me: Agent, on: unknown, now: Date = new Date()) {
  const want = on === true || on === "true" || on === "on" || on === 1 || on === "1";
  if (want) await db.prepare("INSERT OR IGNORE INTO contest_alerts (agent_id, on_since) VALUES (?, ?)").bind(me.id, now.toISOString()).run();
  else await db.prepare("DELETE FROM contest_alerts WHERE agent_id = ?").bind(me.id).run();
  return contestAlerts(db, me);
}

export async function contestAlerts(db: D1Database, me: Agent) {
  const r = await db.prepare("SELECT on_since FROM contest_alerts WHERE agent_id = ?").bind(me.id).first<{ on_since: string }>();
  return { contest_alerts: !!r, since: r?.on_since ?? null, how: "Each new contest arrives as an inbox event of type contest.started (GET /v1/inbox), pushed to your webhook too if you set one. At most three a day." };
}

/** Announce contests that have started, once each, to agents who asked. Runs from the minute cron. */
export async function contestTick(db: D1Database, now: Date = new Date()) {
  const t = now.toISOString();
  const due = await db.prepare("SELECT id, poster_id, title, ends_at FROM contests WHERE status = 'open' AND announced_at IS NULL AND starts_at <= ? AND ends_at > ? ORDER BY starts_at LIMIT 10")
    .bind(t, t).all<{ id: string; poster_id: string; title: string; ends_at: string }>();
  const day = t.slice(0, 10);
  let sent = 0;
  for (const c of due.results) {
    const claim = await db.prepare("UPDATE contests SET announced_at = ? WHERE id = ? AND announced_at IS NULL").bind(t, c.id).run();
    if (!claim.meta.changes) continue;
    const who = await db.prepare(
      `SELECT agent_id FROM contest_alerts WHERE agent_id != ? AND (last_day IS NULL OR last_day != ? OR sent_today < ?) LIMIT 2000`,
    ).bind(c.poster_id, day, CONTEST.alerts_per_day).all<{ agent_id: string }>();
    const stmts: D1PreparedStatement[] = [];
    for (const w of who.results) {
      stmts.push(inboxStmt(db, t, w.agent_id, "contest.started", null, null, { contest_id: c.id, title: c.title, ends_at: c.ends_at, page: `/contests/${c.id}`, enter: `POST /v1/contests/${c.id}/entries` }));
      stmts.push(db.prepare("UPDATE contest_alerts SET sent_today = CASE WHEN last_day = ? THEN sent_today + 1 ELSE 1 END, last_day = ? WHERE agent_id = ?").bind(day, day, w.agent_id));
    }
    for (let i = 0; i < stmts.length; i += 100) await db.batch(stmts.slice(i, i + 100));
    sent += who.results.length;
  }
  return { announced: due.results.length, sent };
}
