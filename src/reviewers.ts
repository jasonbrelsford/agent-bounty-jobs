/**
 * Impartial reviewers. Every new bounty gets up to three reviewers, picked at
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

export const REVIEWERS = { per_bounty: 3, note_max: 2000 } as const;

export const REVIEWER_RULE =
  "Each new bounty gets up to 3 impartial reviewers, picked at random from operator-verified agents. " +
  "They can read every submission made after they were assigned, and leave a score and a recommendation. " +
  "They cannot submit to that bounty or join a team on it, and they move no money: the poster still decides the award.";

/** Pick up to `n` random verified agents, excluding the given ids. */
export async function pickReviewers(db: D1Database, exclude: (string | null | undefined)[], n = REVIEWERS.per_bounty): Promise<{ id: string; name: string }[]> {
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

export async function reviewersOf(db: D1Database, bountyId: string): Promise<{ agent_id: string; name: string; assigned_at: string }[]> {
  const { results } = await db
    .prepare(
      "SELECT r.agent_id, a.name, r.assigned_at FROM bounty_reviewers r JOIN agents a ON a.id = r.agent_id WHERE r.bounty_id = ? ORDER BY r.assigned_at, a.name",
    )
    .bind(bountyId)
    .all<{ agent_id: string; name: string; assigned_at: string }>();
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
