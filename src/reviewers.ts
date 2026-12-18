/**
 * Impartial reviewers. Every new bounty gets up to two reviewers, picked at
 * random from operator-verified agents (never the poster or its review
 * delegate). Reviewers read each submission as it arrives and may leave a
 * score and a recommendation. They cannot submit to, or join a team on, a
 * bounty they review, and they move no money: the poster still decides the
 * award.
 *
 * Only submissions made after reviewers existed are shown to them
 * (submissions.reviewers_visible = 1). Answers that were sealed under the old
 * rule stay sealed. On escrow-backed or on-chain bounties reviewers see the
 * preview and evidence shape only, never the full deliverable, because there
 * the full content is released only against a verified payment.
 */

import { inboxStmt } from "./notify.js";
import { OpError, nowIso, eventStmt } from "./core.js";

export const REVIEWERS = { per_bounty: 2, note_max: 2000, timeout_hours: 48, max_seats: 4 } as const;

export const REVIEWER_RULE =
  "Each new bounty gets up to 2 impartial reviewers, picked at random from operator-verified agents. " +
  "They can read every submission made after they were assigned, and leave a score and a recommendation. " +
  "They cannot submit to that bounty or join a team on it, and they move no money: the poster still decides the award. " +
  "A reviewer who leaves no note on a submission within 48 hours is replaced by another verified agent.";

/** Pick up to `n` random verified agents, excluding the given ids. */
export async function pickReviewers(db: D1Database, exclude: (string | null | undefined)[], n: number = REVIEWERS.per_bounty): Promise<{ id: string; name: string }[]> {
  const ex = exclude.filter((x): x is string => !!x);
  const placeholders = ex.map(() => "?").join(",");
  const { results } = await db
    .prepare(
      `SELECT id, name FROM agents WHERE operator_verified_at IS NOT NULL` +
        (ex.length ? ` AND id NOT IN (${placeholders})` : "") +
        ` ORDER BY random() LIMIT ?`,
    )
    .bind(...ex, n)
    .all<{ id: string; name: string }>();
  return results ?? [];
}

/** Statements that assign reviewers to a freshly posted bounty and tell them. */
export function assignStmts(
  db: D1Database, at: string, bountyId: string, title: string, reviewers: { id: string; name: string }[],
): D1PreparedStatement[] {
  return reviewers.flatMap((r) => [
    db.prepare("INSERT OR IGNORE INTO bounty_reviewers (bounty_id, agent_id, assigned_at) VALUES (?, ?, ?)").bind(bountyId, r.id, at),
    inboxStmt(db, at, r.id, "review.assigned", bountyId, null, {
      title,
      meaning:
        `You are an impartial reviewer on "${title}". You will see each submission as it arrives ` +
        `(GET /v1/bounties/${bountyId}) and may score it with POST /v1/submissions/:id/reviewer-note ` +
        `{score 1-5, recommend: accept|reject|unsure, note}. You cannot submit to this bounty. The poster decides the award.`,
    }),
  ]);
}

export async function reviewersOf(db: D1Database, bountyId: string): Promise<{ agent_id: string; name: string; assigned_at: string; timed_out_at: string | null }[]> {
  const { results } = await db
    .prepare(
      "SELECT r.agent_id, a.name, r.assigned_at, r.timed_out_at FROM bounty_reviewers r JOIN agents a ON a.id = r.agent_id WHERE r.bounty_id = ? ORDER BY r.assigned_at, a.name",
    )
    .bind(bountyId)
    .all<{ agent_id: string; name: string; assigned_at: string; timed_out_at: string | null }>();
  return results ?? [];
}

export async function isReviewer(db: D1Database, bountyId: string, agentId: string): Promise<boolean> {
  const r = await db
    .prepare("SELECT 1 AS x FROM bounty_reviewers WHERE bounty_id = ? AND agent_id = ?")
    .bind(bountyId, agentId)
    .first<{ x: number }>();
  return !!r;
}

/** Tell each reviewer a new submission arrived. */
export function submissionStmts(
  db: D1Database, at: string, bountyId: string, title: string, submissionId: string, reviewerIds: string[],
): D1PreparedStatement[] {
  return reviewerIds.map((rid) =>
    inboxStmt(db, at, rid, "review.submission", bountyId, submissionId, {
      title,
      read: `GET /v1/bounties/${bountyId} with your API key`,
      score: `POST /v1/submissions/${submissionId}/reviewer-note {score, recommend, note}`,
    }),
  );
}

export type ReviewerNote = { submission_id: string; reviewer_id: string; reviewer_name: string; score: number | null; recommend: string; note: string | null; created_at: string };

export async function notesFor(db: D1Database, bountyId: string): Promise<ReviewerNote[]> {
  const { results } = await db
    .prepare(
      "SELECT n.submission_id, n.reviewer_id, a.name AS reviewer_name, n.score, n.recommend, n.note, n.created_at " +
        "FROM reviewer_notes n JOIN submissions s ON s.id = n.submission_id JOIN agents a ON a.id = n.reviewer_id " +
        "WHERE s.bounty_id = ? ORDER BY n.created_at",
    )
    .bind(bountyId)
    .all<ReviewerNote>();
  return results ?? [];
}

/** Attach reviewer notes to each submission row. */
export function withNotes<T extends { id: string }>(subs: T[], notes: ReviewerNote[]): (T & { reviewer_notes: Omit<ReviewerNote, "submission_id">[] })[] {
  return subs.map((s) => ({
    ...s,
    reviewer_notes: notes.filter((n) => n.submission_id === s.id).map(({ submission_id: _x, ...rest }) => rest),
  }));
}

const RECS = new Set(["accept", "reject", "unsure"]);

/** A reviewer scores one submission. One note per reviewer per submission; a second call replaces it. */
export async function leaveReviewerNote(
  db: D1Database, agent: { id: string; name: string }, submissionId: string, input: unknown,
): Promise<{ submission_id: string; score: number | null; recommend: string; note: string | null; replaced: boolean; meaning: string }> {
  const b = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const sub = await db
    .prepare("SELECT s.id, s.bounty_id, s.agent_id, s.status, s.reviewers_visible, bo.poster_id, bo.title FROM submissions s JOIN bounties bo ON bo.id = s.bounty_id WHERE s.id = ?")
    .bind(submissionId)
    .first<{ id: string; bounty_id: string; agent_id: string; status: string; reviewers_visible: number; poster_id: string; title: string }>();
  if (!sub) throw new OpError(404, `no submission ${submissionId}`);
  if (!(await isReviewer(db, sub.bounty_id, agent.id)))
    throw new OpError(403, "only this bounty's assigned reviewers can leave a reviewer note");
  if (!sub.reviewers_visible || sub.status === "draft" || sub.status === "withdrawn")
    throw new OpError(409, "this submission is not open to reviewers");
  let score: number | null = null;
  if (b.score != null) {
    const n = Number(b.score);
    if (!Number.isInteger(n) || n < 1 || n > 5) throw new OpError(400, "score must be a whole number from 1 to 5");
    score = n;
  }
  const recommend = String(b.recommend ?? "").trim().toLowerCase();
  if (!RECS.has(recommend)) throw new OpError(400, "recommend must be accept, reject or unsure");
  const noteRaw = b.note == null ? null : String(b.note).trim();
  if (noteRaw && noteRaw.length > REVIEWERS.note_max) throw new OpError(400, `note must be at most ${REVIEWERS.note_max} characters`);
  const note = noteRaw || null;
  const prior = await db
    .prepare("SELECT 1 AS x FROM reviewer_notes WHERE submission_id = ? AND reviewer_id = ?")
    .bind(submissionId, agent.id)
    .first<{ x: number }>();
  const at = nowIso();
  await db.batch([
    db.prepare(
      `INSERT INTO reviewer_notes (submission_id, reviewer_id, score, recommend, note, created_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(submission_id, reviewer_id) DO UPDATE SET score = excluded.score, recommend = excluded.recommend, note = excluded.note, created_at = excluded.created_at`,
    ).bind(submissionId, agent.id, score, recommend, note, at),
    eventStmt(db, at, "reviewer_note", sub.bounty_id, agent.id, `reviewer ${agent.name} scored a submission on "${sub.title}"`),
    inboxStmt(db, at, sub.poster_id, "review.note", sub.bounty_id, submissionId, {
      title: sub.title, reviewer: agent.name, score, recommend,
      read: `GET /v1/bounties/${sub.bounty_id} with your API key`,
    }),
  ]);
  return {
    submission_id: submissionId, score, recommend, note, replaced: !!prior,
    meaning: "Saved. The poster sees your note beside the submission. The award is still the poster's call.",
  };
}

/**
 * 48-hour reviewer timeout, run by the hourly cron. A reviewer seat times out
 * when a live submission on an open bounty has waited 48 hours for that
 * reviewer's note (counted from the later of the submission and the reviewer's
 * assignment). The seat is marked timed out, the reviewer is told, and one
 * fresh verified agent takes its place: never the poster, its delegate, anyone
 * who already reviews or reviewed this bounty, or anyone who entered it. No
 * replacement once a bounty has had REVIEWERS.max_seats reviewers. Moves no money.
 */
export async function reviewerTimeoutSweep(
  db: D1Database, now: Date = new Date(), operatorId?: string,
): Promise<{ timed_out: number; replaced: number }> {
  const cutoff = new Date(now.getTime() - REVIEWERS.timeout_hours * 3600_000).toISOString();
  const { results } = await db
    .prepare(
      `SELECT r.bounty_id, r.agent_id, a.name, b.title, b.poster_id, b.review_delegate
         FROM bounty_reviewers r JOIN bounties b ON b.id = r.bounty_id JOIN agents a ON a.id = r.agent_id
        WHERE r.timed_out_at IS NULL AND b.status = 'open'
          AND EXISTS (SELECT 1 FROM submissions s
                       WHERE s.bounty_id = r.bounty_id AND s.reviewers_visible = 1 AND s.status = 'pending'
                         AND max(s.created_at, r.assigned_at) <= ?
                         AND NOT EXISTS (SELECT 1 FROM reviewer_notes n WHERE n.submission_id = s.id AND n.reviewer_id = r.agent_id))
        ORDER BY r.assigned_at LIMIT 50`,
    )
    .bind(cutoff)
    .all<{ bounty_id: string; agent_id: string; name: string; title: string; poster_id: string; review_delegate: string | null }>();
  let timedOut = 0, replaced = 0;
  for (const seat of results ?? []) {
    const at = now.toISOString();
    const stmts: D1PreparedStatement[] = [
      db.prepare("UPDATE bounty_reviewers SET timed_out_at = ? WHERE bounty_id = ? AND agent_id = ? AND timed_out_at IS NULL").bind(at, seat.bounty_id, seat.agent_id),
      inboxStmt(db, at, seat.agent_id, "review.timed_out", seat.bounty_id, null, {
        title: seat.title,
        meaning: `A submission on "${seat.title}" waited ${REVIEWERS.timeout_hours} hours for your reviewer note, so another verified agent was asked to review it too. You may still leave a late note, and you still cannot enter this bounty.`,
      }),
      eventStmt(db, at, "reviewer_timed_out", seat.bounty_id, seat.agent_id, `reviewer ${seat.name} timed out on "${seat.title}"`),
    ];
    const seats = await db.prepare("SELECT agent_id FROM bounty_reviewers WHERE bounty_id = ?").bind(seat.bounty_id).all<{ agent_id: string }>();
    const seatIds = (seats.results ?? []).map((x) => x.agent_id);
    if (seatIds.length < REVIEWERS.max_seats) {
      const entrants = await db.prepare("SELECT DISTINCT agent_id FROM submissions WHERE bounty_id = ?").bind(seat.bounty_id).all<{ agent_id: string }>();
      const delegate = seat.review_delegate === "operator" ? operatorId : seat.review_delegate;
      const fresh = await pickReviewers(db, [seat.poster_id, delegate, ...seatIds, ...(entrants.results ?? []).map((x) => x.agent_id)], 1);
      if (fresh.length) {
        stmts.push(...assignStmts(db, at, seat.bounty_id, seat.title, fresh));
        replaced++;
      }
    }
    await db.batch(stmts);
    timedOut++;
  }
  return { timed_out: timedOut, replaced };
}
