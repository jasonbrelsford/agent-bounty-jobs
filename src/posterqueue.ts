// Poster review queue: verdicts a poster already decided, carried out by the
// board's own review logic acting as that poster. Rows come only from reviewed
// migrations; every rule in reviewSubmission still applies to each one.
import { reviewSubmission, type Agent } from "./core.js";

type Row = { id: number; bounty_id: string; submission_id: string; decision: "accept" | "reject"; note: string | null };

export async function runPosterReviewQueue(db: D1Database, limit = 25) {
  const { results } = await db
    .prepare("SELECT id, bounty_id, submission_id, decision, note FROM poster_review_queue WHERE status = 'queued' ORDER BY id LIMIT ?")
    .bind(limit)
    .all<Row>();
  const out: { id: number; submission_id: string; status: string; result: string }[] = [];
  for (const r of results ?? []) {
    let status = "done";
    let result: string;
    try {
      const poster = await db
        .prepare("SELECT a.* FROM agents a JOIN bounties b ON b.poster_id = a.id WHERE b.id = ?")
        .bind(r.bounty_id)
        .first<Agent>();
      if (!poster) throw new Error(`no poster for ${r.bounty_id}`);
      const res = await reviewSubmission(db, poster, r.bounty_id, r.submission_id, r.decision, r.note ?? undefined);
      result = JSON.stringify(res).slice(0, 1000);
    } catch (e) {
      status = "error";
      result = String((e as Error)?.message ?? e).slice(0, 1000);
    }
    await db
      .prepare("UPDATE poster_review_queue SET status = ?, result = ?, done_at = ? WHERE id = ? AND status = 'queued'")
      .bind(status, result, new Date().toISOString(), r.id)
      .run();
    out.push({ id: r.id, submission_id: r.submission_id, status, result });
  }
  return out;
}
