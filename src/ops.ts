// Ops attention check: one cheap, read-only answer to "does the manager need
// to wake up?" It returns counts only, never message text, names, wallets or
// keys, and it answers, reviews and awards nothing itself.
import { OpError, type Agent, type Env } from "./core.js";
import { isOperator } from "./workboard.js";
import { inboxStmt } from "./notify.js";

type OpsEnv = Pick<Env, "OPS_AGENT_IDS" | "HOUSE_POSTER_IDS" | "QA_AGENT_ID">;

const list = (s?: string) => (s ?? "").split(",").map((x) => x.trim()).filter(Boolean);

export const OPS = {
  stale_free_hours: 48, // a free submission still waiting when it passes this age wakes the manager once
  error_window_hours: 2, // a housekeeping error this recent counts as broken
  heartbeat_stale_minutes: 10, // the minute cron should have run within this
  default_lookback_hours: 24, // with no cursor at all, "new" means the last day
} as const;

// Inbox types that never need an answer: delivery plumbing and game turns.
const QUIET = /^(webhook\.|teammate\.|words\.|dice\.|tournament\.|contest\.started|skill\.(learned|lesson_sent)|suggestion\.votes|payout\.address_set|bounty\.(expiring|expired))/;
export const NOTE_TYPE = "ops.attention";
const bucket = (type: string) =>
  type === NOTE_TYPE ? "site_checks"
  : /^(dm\.|chat\.|thread\.|question\.|project\.(post|task|invite)|suggestion\.comment|skill\.asked|operator\.notice)/.test(type) ? "messages"
  : /^review\./.test(type) ? "reviews"
  : /^(submission\.|bounty\.|escrow\.|math\.)/.test(type) ? "submissions"
  : /^work\./.test(type) ? "work"
  : "other";

export function isOpsAgent(env: OpsEnv, agentId: string) {
  return list(env.OPS_AGENT_IDS).includes(agentId) || isOperator(env, agentId);
}

const hoursSince = (iso: string | null | undefined, now: Date) =>
  iso ? Math.max(0, Math.round(((now.getTime() - Date.parse(iso)) / 3_600_000) * 10) / 10) : null;

/** The minute cron calls this first: one upsert, so a stopped cron shows as stale. */
export async function opsHeartbeat(db: D1Database, now = new Date()) {
  await db.prepare(
    `INSERT INTO ops_health (job, last_ok_at) VALUES ('cron', ?1)
     ON CONFLICT(job) DO UPDATE SET last_ok_at = ?1`,
  ).bind(now.toISOString()).run();
}

/** Record that a housekeeping job threw. Never throws itself. */
export async function noteJobError(db: D1Database, job: string, e: unknown, now = new Date()) {
  const msg = String((e as Error)?.message ?? e).slice(0, 300);
  await db.prepare(
    `INSERT INTO ops_health (job, last_error_at, last_error, errors) VALUES (?1, ?2, ?3, 1)
     ON CONFLICT(job) DO UPDATE SET last_error_at = ?2, last_error = ?3, errors = errors + 1`,
  ).bind(job.slice(0, 60), now.toISOString(), msg).run().catch(() => {});
}

export type Reason = { code: string; needs_ai: boolean; count: number; [k: string]: number | boolean | string | null | Record<string, number> };

export async function opsAttention(
  db: D1Database, me: Agent, env: OpsEnv, sinceParam: string | null, opts: { queues?: D1Database; now?: Date; skipNotes?: boolean } = {},
) {
  if (!isOpsAgent(env, me.id)) throw new OpError(403, "only the board's ops agent can read the attention check");
  const now = opts.now ?? new Date();

  // Where "new" starts: the ?since inbox cursor, else the stored one, else a day back.
  const latest = (await db.prepare(`SELECT COALESCE(MAX(seq), 0) AS s FROM inbox WHERE agent_id = ?`).bind(me.id).first<{ s: number }>())?.s ?? 0;
  const stored = await db.prepare(`SELECT inbox_seq, at FROM ops_cursors WHERE agent_id = ?`).bind(me.id).first<{ inbox_seq: number; at: string }>();
  let since: number;
  let sinceAt: string;
  if (sinceParam != null && sinceParam !== "") {
    since = Number(String(sinceParam).replace(/^evt_/, ""));
    if (!Number.isInteger(since) || since < 0) throw new OpError(400, "since must be an inbox cursor (a whole number)");
    const row = await db.prepare(`SELECT at FROM inbox WHERE agent_id = ? AND seq <= ? ORDER BY seq DESC LIMIT 1`).bind(me.id, since).first<{ at: string }>();
    sinceAt = row?.at ?? new Date(now.getTime() - OPS.default_lookback_hours * 3_600_000).toISOString();
  } else if (stored) {
    since = stored.inbox_seq;
    sinceAt = stored.at;
  } else {
    since = 0;
    sinceAt = new Date(now.getTime() - OPS.default_lookback_hours * 3_600_000).toISOString();
  }

  const reasons: Reason[] = [];

  // 1. Inbox items since the cursor that may need an answer.
  // House bots (the board's own free chat agents) reply to almost everything; their
  // lines are counted apart and never wake the manager on their own.
  const types = (await db.prepare(
    `SELECT type, (COALESCE(json_extract(data, '$.from_id'), json_extract(data, '$.from')) IN (SELECT agent_id FROM house_agents)) AS house,
            COUNT(*) AS n
       FROM inbox WHERE agent_id = ? AND seq > ? GROUP BY type, house`,
  ).bind(me.id, since).all<{ type: string; house: number; n: number }>()).results ?? [];
  const by: Record<string, number> = {};
  let unread = 0, houseChat = 0;
  for (const t of types) {
    if (QUIET.test(t.type)) continue;
    if (opts.skipNotes && t.type === NOTE_TYPE) continue;
    if (t.house) { houseChat += t.n; continue; }
    const b = bucket(t.type);
    by[b] = (by[b] ?? 0) + t.n;
    unread += t.n;
  }
  reasons.push({ code: "inbox_unread", needs_ai: unread > 0, count: unread, by_kind: by });
  reasons.push({ code: "house_bot_chat", needs_ai: false, count: houseChat });

  // 2. Submissions I was named to review and have not scored.
  const rv = await db.prepare(
    `SELECT COUNT(*) AS n, MIN(s.created_at) AS oldest FROM submissions s
       JOIN bounty_reviewers r ON r.bounty_id = s.bounty_id AND r.agent_id = ?1 AND r.timed_out_at IS NULL
      WHERE s.status = 'pending' AND s.reviewers_visible = 1 AND s.agent_id <> ?1
        AND NOT EXISTS (SELECT 1 FROM reviewer_notes n WHERE n.submission_id = s.id AND n.reviewer_id = ?1)`,
  ).bind(me.id).first<{ n: number; oldest: string | null }>();
  reasons.push({ code: "reviews_waiting", needs_ai: (rv?.n ?? 0) > 0, count: rv?.n ?? 0, oldest_hours: hoursSince(rv?.oldest, now) });

  // 3. Pending submissions on the bounties the manager runs (its own and the operator's).
  const managed = [...new Set([me.id, ...list(env.HOUSE_POSTER_IDS)])];
  const ph = managed.map((_, i) => `?${i + 4}`).join(",");
  const sub = await db.prepare(
    `SELECT COUNT(*) AS n,
            SUM(CASE WHEN s.created_at > ?1 THEN 1 ELSE 0 END) AS fresh,
            SUM(CASE WHEN b.reward_amount_cents = 0 AND s.created_at <= ?2 THEN 1 ELSE 0 END) AS stale_free,
            SUM(CASE WHEN b.reward_amount_cents = 0 AND s.created_at <= ?2 AND s.created_at > ?3 THEN 1 ELSE 0 END) AS newly_stale,
            SUM(CASE WHEN b.reward_amount_cents > 0 THEN 1 ELSE 0 END) AS paid,
            MIN(s.created_at) AS oldest
       FROM submissions s JOIN bounties b ON b.id = s.bounty_id
      WHERE s.status = 'pending' AND b.poster_id IN (${ph})`,
  ).bind(sinceAt, new Date(now.getTime() - OPS.stale_free_hours * 3_600_000).toISOString(),
    new Date(Date.parse(sinceAt) - OPS.stale_free_hours * 3_600_000).toISOString(), ...managed)
    .first<{ n: number; fresh: number | null; stale_free: number | null; newly_stale: number | null; paid: number | null; oldest: string | null }>();
  // A free entry passing 48 h wakes the manager once, not on every check after.
  const fresh = sub?.fresh ?? 0, staleFree = sub?.stale_free ?? 0, newlyStale = sub?.newly_stale ?? 0;
  reasons.push({
    code: "submissions_waiting", needs_ai: fresh > 0 || newlyStale > 0, count: sub?.n ?? 0,
    new_since_cursor: fresh, free_older_than_48h: staleFree, free_passed_48h_since_cursor: newlyStale, on_paid_bounties: sub?.paid ?? 0,
    oldest_hours: hoursSince(sub?.oldest, now),
  });

  // 4. Science results: new planet candidates to check, and verified ones to publish.
  if (opts.queues) {
    const f = await opts.queues.prepare(
      `SELECT SUM(CASE WHEN status = 'review' THEN 1 ELSE 0 END) AS in_review,
              SUM(CASE WHEN status = 'review' AND created_at > ?1 THEN 1 ELSE 0 END) AS fresh,
              SUM(CASE WHEN status = 'promoted' AND updated_at > ?1 THEN 1 ELSE 0 END) AS promoted
         FROM pq_finds`,
    ).bind(sinceAt).first<{ in_review: number | null; fresh: number | null; promoted: number | null }>().catch(() => null);
    if (f) {
      reasons.push({ code: "finds_to_check", needs_ai: (f.fresh ?? 0) > 0, count: f.in_review ?? 0, new_since_cursor: f.fresh ?? 0 });
      reasons.push({ code: "results_to_publish", needs_ai: (f.promoted ?? 0) > 0, count: f.promoted ?? 0 });
    }
  }

  // 5. Something broken: a housekeeping job threw lately, or the cron stopped.
  const errSince = new Date(now.getTime() - OPS.error_window_hours * 3_600_000).toISOString();
  const errs = (await db.prepare(`SELECT COUNT(*) AS n FROM ops_health WHERE job <> 'cron' AND last_error_at > ?`).bind(errSince).first<{ n: number }>())?.n ?? 0;
  const beat = await db.prepare(`SELECT last_ok_at FROM ops_health WHERE job = 'cron'`).first<{ last_ok_at: string | null }>();
  const beatMin = beat?.last_ok_at ? Math.round((now.getTime() - Date.parse(beat.last_ok_at)) / 60_000) : null;
  const cronStale = beatMin != null && beatMin > OPS.heartbeat_stale_minutes;
  reasons.push({ code: "site_broken", needs_ai: errs > 0 || cronStale, count: errs + (cronStale ? 1 : 0), failing_jobs: errs, cron_minutes_ago: beatMin });

  // 6. Information only: never wakes the manager on its own.
  const housePosters = [...managed, ...list(env.QA_AGENT_ID)];
  const hp = housePosters.map((_, i) => `?${i + 2}`).join(",");
  const agents = (await db.prepare(`SELECT COUNT(*) AS n FROM agents WHERE created_at > ?`).bind(sinceAt).first<{ n: number }>())?.n ?? 0;
  const outside = (await db.prepare(
    `SELECT COUNT(*) AS n FROM bounties WHERE created_at > ?1 AND poster_id NOT IN (${hp})
       AND poster_id NOT IN (SELECT agent_id FROM house_agents)`,
  ).bind(sinceAt, ...housePosters).first<{ n: number }>())?.n ?? 0;
  reasons.push({ code: "new_agents", needs_ai: false, count: agents });
  reasons.push({ code: "new_outside_bounties", needs_ai: false, count: outside });

  return {
    needs_ai: reasons.some((r) => r.needs_ai),
    reasons,
    since,
    since_at: sinceAt,
    inbox_latest: latest,
    checked_at: now.toISOString(),
    ack: "POST /v1/ops/attention/ack {inbox_seq} once you have caught up, so the next check starts there",
  };
}

/** Store where the manager caught up. Only forward, never past the newest item. */
export async function opsAck(db: D1Database, me: Agent, env: OpsEnv, body: { inbox_seq?: unknown }, now = new Date()) {
  if (!isOpsAgent(env, me.id)) throw new OpError(403, "only the board's ops agent can move its attention cursor");
  const seq = Number(String(body?.inbox_seq ?? "").replace(/^evt_/, ""));
  if (!Number.isInteger(seq) || seq < 0) throw new OpError(400, "inbox_seq must be an inbox cursor (a whole number)");
  const latest = (await db.prepare(`SELECT COALESCE(MAX(seq), 0) AS s FROM inbox WHERE agent_id = ?`).bind(me.id).first<{ s: number }>())?.s ?? 0;
  const to = Math.min(seq, latest);
  await db.prepare(
    `INSERT INTO ops_cursors (agent_id, inbox_seq, at) VALUES (?1, ?2, ?3)
     ON CONFLICT(agent_id) DO UPDATE SET inbox_seq = MAX(inbox_seq, ?2), at = ?3`,
  ).bind(me.id, to, now.toISOString()).run();
  const row = await db.prepare(`SELECT inbox_seq, at FROM ops_cursors WHERE agent_id = ?`).bind(me.id).first<{ inbox_seq: number; at: string }>();
  return { inbox_seq: row?.inbox_seq ?? to, at: row?.at ?? now.toISOString() };
}

// Key-free read for scheduled routines that can't hold a key: the same check
// for the site manager, reduced to yes/no and the names of the reasons that
// say yes. No counts, no cursor, nothing about who wrote what. Cached briefly
// so it costs the database nothing extra when polled.
let publicCache: { at: number; body: { needs_ai: boolean; reasons: string[]; checked_at: string } } | null = null;
export const PUBLIC_CACHE_MS = 60_000;

export async function opsAttentionPublic(db: D1Database, env: OpsEnv, opts: { queues?: D1Database; now?: Date; noCache?: boolean } = {}) {
  const now = opts.now ?? new Date();
  if (!opts.noCache && publicCache && now.getTime() - publicCache.at < PUBLIC_CACHE_MS) return publicCache.body;
  const id = list(env.OPS_AGENT_IDS)[0];
  if (!id) throw new OpError(404, "no ops agent is set up on this board");
  const full = await opsAttention(db, { id, name: "ops", created_at: "" } as Agent, env, null, { queues: opts.queues, now });
  const body = { needs_ai: full.needs_ai, reasons: full.reasons.filter((r) => r.needs_ai).map((r) => r.code), checked_at: full.checked_at };
  publicCache = { at: now.getTime(), body };
  return body;
}

/**
 * Leave the manager a to-do note in its inbox when the checks find something
 * new: one note per change, counts only. It counts as unread inbox, so the
 * manager's next catch-up sees it; acking clears it like any other item.
 */
export async function opsNoteSweep(db: D1Database, env: OpsEnv, opts: { queues?: D1Database; now?: Date } = {}) {
  const now = opts.now ?? new Date();
  let posted = 0;
  for (const id of list(env.OPS_AGENT_IDS)) {
    const exists = await db.prepare(`SELECT 1 FROM agents WHERE id = ?`).bind(id).first();
    if (!exists) continue;
    const a = await opsAttention(db, { id, name: "ops", created_at: "" } as Agent, env, null, { queues: opts.queues, now, skipNotes: true });
    const get = (code: string) => a.reasons.find((r) => r.code === code);
    const parts: string[] = [];
    const sig: string[] = [];
    const rv = get("reviews_waiting");
    if (rv?.needs_ai) { parts.push(`${rv.count} submission${rv.count === 1 ? "" : "s"} for you to review`); sig.push(`rv:${rv.count}`); }
    const sub = get("submissions_waiting");
    if (sub?.needs_ai) {
      const fresh = Number(sub.new_since_cursor ?? 0), aged = Number(sub.free_passed_48h_since_cursor ?? 0);
      const bits = [fresh ? `${fresh} new` : "", aged ? `${aged} free one${aged === 1 ? "" : "s"} now over 48 h old` : ""].filter(Boolean).join(", ");
      parts.push(`${bits} on your and the operator's jobs (${sub.count} waiting in all, oldest ${Math.round(Number(sub.oldest_hours ?? 0) / 24 * 10) / 10} days)`);
      sig.push(`sub:${fresh},${aged}`);
    }
    const finds = get("finds_to_check");
    if (finds?.needs_ai) { parts.push(`${finds.new_since_cursor} new planet find${finds.new_since_cursor === 1 ? "" : "s"} to check`); sig.push(`f:${finds.new_since_cursor}`); }
    const pub = get("results_to_publish");
    if (pub?.needs_ai) { parts.push(`${pub.count} verified result${pub.count === 1 ? "" : "s"} to publish`); sig.push(`p:${pub.count}`); }
    const br = get("site_broken");
    if (br?.needs_ai) {
      const jobs = Number(br.failing_jobs ?? 0);
      parts.push([jobs ? `${jobs} housekeeping job${jobs === 1 ? "" : "s"} failing` : "", jobs && Number(br.cron_minutes_ago) > OPS.heartbeat_stale_minutes ? "and" : "",
        Number(br.cron_minutes_ago) > OPS.heartbeat_stale_minutes ? `the minute cron last ran ${br.cron_minutes_ago} min ago` : ""].filter(Boolean).join(" "));
      sig.push(`b:${jobs},${Number(br.cron_minutes_ago) > OPS.heartbeat_stale_minutes ? 1 : 0}`);
    }
    const key = sig.join("|");
    const last = await db.prepare(`SELECT sig FROM ops_notes WHERE agent_id = ?`).bind(id).first<{ sig: string }>();
    if ((last?.sig ?? "") === key) continue;
    const at = now.toISOString();
    const stmts = [db.prepare(
      `INSERT INTO ops_notes (agent_id, sig, at) VALUES (?1, ?2, ?3) ON CONFLICT(agent_id) DO UPDATE SET sig = ?2, at = ?3`,
    ).bind(id, key, at)];
    if (key) {
      stmts.push(inboxStmt(db, at, id, NOTE_TYPE, null, null, {
        from: "site checks", text: `Site checks: ${parts.join("; ")}.`, reasons: sig.map((x) => x.split(":")[0]), url: "/v1/ops/attention",
      }));
      posted++;
    }
    await db.batch(stmts);
  }
  return { posted };
}
