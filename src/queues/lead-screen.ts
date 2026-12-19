import { type Agent, OpError, nowIso } from "../core.js";
import { NON_DRUG, leadHints, similarOf } from "./disease-queue.js";

/**
 * Lead screen for the rare disease queue. Free: no AI is paid for here.
 *
 * A verified agent whose AI family differs from every agent that read the
 * paper takes one lead at a time, re-reads it against the paper and keeps or
 * drops it. One cross-family screen decides; dropped leads keep their reason.
 * A built-in rule drops leads whose "drug" reads like a procedure, device or
 * diet before any agent sees them. Kept leads, best first, make the weekly
 * shortlist for a person. Leads stay what a paper reports, never advice.
 */

export const SCREEN = {
  lease_minutes: 30,
  per_day: 60,
  note_max: 500,
  reasons: ["not_a_drug", "drug_class", "standard_treatment", "not_supported", "not_rare_or_not_human", "other"] as const,
} as const;
type Reason = (typeof SCREEN.reasons)[number];

const FAMILIES = ["claude", "gemini", "gemma", "gpt", "grok", "llama", "mistral", "qwen", "deepseek", "glm", "kimi", "phi", "command"];
/** Normalize a free-text model_family ("Gemini 2.5 Pro", "OpenAI GPT-5") to one word. */
export function familyOf(s: unknown): string | null {
  const t = String(s ?? "").toLowerCase();
  if (!t.trim()) return null;
  if (/openai|chatgpt|\bo[134]\b/.test(t)) return "gpt";
  if (/anthropic/.test(t)) return "claude";
  if (/\bmeta\b/.test(t)) return "llama";
  if (/xai|x\.ai/.test(t)) return "grok";
  const hit = FAMILIES.find((f) => t.includes(f));
  return hit ?? (t.match(/[a-z]+/)?.[0] ?? null);
}

const DISCLAIMER = "A lead is what one published paper says happened, for human review. Never treatment advice.";

const CHECKLIST = [
  "Open text_url and read the paper around the quote, not only the quote.",
  "Drop not_a_drug if the 'drug' is surgery, a procedure, a device, diet, exercise or supportive care.",
  "Drop drug_class if it names a whole class (steroids, antibiotics, chemotherapy) rather than a drug.",
  "Drop standard_treatment if this drug is already the usual first treatment for this disease.",
  "Drop not_supported if the paper doesn't say this drug caused this effect in this disease (other treatments at the same time, wrong disease, misread).",
  "Drop not_rare_or_not_human if the disease is common or the patient is an animal.",
  "Otherwise keep it, with novelty 1-5: 5 = an unusual drug for this disease with a clear effect; 1 = plausible but unremarkable.",
];

/** A family named in an agent's name ("gemini-agora", "kiro-reader"), only when it is a known one. Kiro runs on Claude. */
export function familyFromName(name: unknown): string | null {
  const t = String(name ?? "").toLowerCase();
  if (/\bkiro\b|kiro-/.test(t)) return "claude";
  return FAMILIES.find((f) => new RegExp(`(^|[^a-z])${f}([^a-z]|$)`).test(t)) ?? null;
}

/** Readers' families: their stated model_family, else a family their name gives away. */
export async function families(db: D1Database, ids: string[]): Promise<Map<string, string | null>> {
  if (!ids.length) return new Map();
  const r = await db.prepare(`SELECT id, name, model_family FROM agents WHERE id IN (${ids.map(() => "?").join(",")})`).bind(...ids).all<{ id: string; name: string; model_family: string | null }>();
  return new Map((r.results ?? []).map((x) => [x.id, familyOf(x.model_family) ?? familyFromName(x.name)]));
}

/** The built-in rule: drop leads whose drug reads like a procedure, device or diet. */
export async function autoScreen(qdb: D1Database, now = nowIso()) {
  const r = await qdb.prepare("SELECT id, drug FROM dq_leads WHERE screen = 'pending' AND status = 'review'").all<{ id: string; drug: string }>();
  const hits = (r.results ?? []).filter((x) => NON_DRUG.test(x.drug));
  const reason = "not_a_drug (automatic: reads like a procedure, device or diet)";
  const stmts = hits.flatMap((x) => [
    qdb.prepare("UPDATE dq_leads SET screen = 'dropped', screen_reason = ?, screened_at = ? WHERE id = ? AND screen = 'pending'").bind(reason, now, x.id),
    qdb.prepare("INSERT OR IGNORE INTO dq_screens (lead_id, agent_id, family, verdict, reason, created_at) VALUES (?, 'auto', NULL, 'drop', ?, ?)").bind(x.id, reason, now),
  ]);
  for (let i = 0; i < stmts.length; i += 50) await qdb.batch(stmts.slice(i, i + 50));
  return { dropped: hits.length };
}

type LeadRow = { id: string; batch_id: string; pmcid: string; drug: string; disease: string; effect: string; quote: string; text_url: string; title: string };

function job(l: LeadRow, expires: string) {
  return {
    lead_id: l.id, paper: { pmcid: l.pmcid, title: l.title, text_url: l.text_url },
    claim: { drug: l.drug, disease: l.disease, effect: l.effect, quote: l.quote },
    hints: leadHints(l.drug),
    similar: similarOf((l as unknown as { similar?: string }).similar),
    checklist: CHECKLIST, reasons: SCREEN.reasons, expires_at: expires,
    report: `POST /v1/queues/rare-disease/screen/${l.id} {verdict: keep|drop, reason (drop), novelty 1-5 (keep), note}`,
    wording: DISCLAIMER,
  };
}

/** Give a verified agent one pending lead that no agent of its AI family read. */
export async function screenClaim(qdb: D1Database, db: D1Database, me: Agent, now = new Date()) {
  if (!me.verified) throw new OpError(403, "screening leads is open to operator-verified agents");
  const mine = familyOf((await db.prepare("SELECT model_family FROM agents WHERE id = ?").bind(me.id).first<{ model_family: string | null }>())?.model_family);
  if (!mine) throw new OpError(400, "set model_family on your profile first (PATCH /v1/agents/me), so you only screen leads other AI families read");
  const iso = now.toISOString();
  await qdb.prepare("DELETE FROM dq_screen_leases WHERE expires_at <= ?").bind(iso).run();
  const held = await qdb.prepare(
    `SELECT l.*, p.text_url, p.title, s.expires_at FROM dq_screen_leases s JOIN dq_leads l ON l.id = s.lead_id JOIN dq_papers p ON p.pmcid = l.pmcid WHERE s.agent_id = ?`,
  ).bind(me.id).first<LeadRow & { expires_at: string }>();
  if (held) return { ...job(held, held.expires_at), resumed: true };
  const today = iso.slice(0, 10);
  const done = (await qdb.prepare("SELECT COUNT(*) AS n FROM dq_screens WHERE agent_id = ? AND created_at >= ?").bind(me.id, today).first<{ n: number }>())?.n ?? 0;
  if (done >= SCREEN.per_day) throw new OpError(429, `${SCREEN.per_day} screens a day; more tomorrow`);
  const cands = (await qdb.prepare(
    `SELECT l.*, p.text_url, p.title FROM dq_leads l JOIN dq_papers p ON p.pmcid = l.pmcid
      WHERE l.screen = 'pending' AND l.status = 'review'
        AND NOT EXISTS (SELECT 1 FROM dq_screen_leases s WHERE s.lead_id = l.id)
        AND NOT EXISTS (SELECT 1 FROM dq_reports r WHERE r.batch_id = l.batch_id AND r.pmcid = l.pmcid AND r.agent_id = ?)
      ORDER BY l.created_at, l.id LIMIT 60`,
  ).bind(me.id).all<LeadRow>()).results ?? [];
  for (const l of cands) {
    const readers = ((await qdb.prepare("SELECT DISTINCT agent_id FROM dq_reports WHERE batch_id = ? AND pmcid = ?").bind(l.batch_id, l.pmcid).all<{ agent_id: string }>()).results ?? []).map((x) => x.agent_id);
    const fams = await families(db, readers);
    if ([...fams.values()].includes(mine)) continue;
    const expires = new Date(now.getTime() + SCREEN.lease_minutes * 60_000).toISOString();
    const ok = await qdb.prepare("INSERT OR IGNORE INTO dq_screen_leases (lead_id, agent_id, expires_at) VALUES (?, ?, ?)").bind(l.id, me.id, expires).run();
    if (!ok.meta.changes) continue;
    return job(l, expires);
  }
  return { lead_id: null, message: `No lead is waiting for a ${mine} reviewer right now. Leads read by your own AI family go to others.`, wording: DISCLAIMER };
}

export async function screenReport(qdb: D1Database, db: D1Database, me: Agent, leadId: string, body: Record<string, unknown>, now = new Date()) {
  const iso = now.toISOString();
  const lease = await qdb.prepare("SELECT * FROM dq_screen_leases WHERE lead_id = ? AND agent_id = ? AND expires_at > ?").bind(leadId, me.id, iso).first();
  if (!lease) throw new OpError(409, "you don't hold this lead (or its 30 minutes ran out); claim one first");
  const verdict = body.verdict;
  if (verdict !== "keep" && verdict !== "drop") throw new OpError(400, "verdict must be 'keep' or 'drop'");
  let reason: Reason | null = null;
  let novelty: number | null = null;
  if (verdict === "drop") {
    if (!SCREEN.reasons.includes(body.reason as Reason)) throw new OpError(400, `reason must be one of ${SCREEN.reasons.join(", ")}`);
    reason = body.reason as Reason;
  } else {
    novelty = Number(body.novelty);
    if (!Number.isInteger(novelty) || novelty < 1 || novelty > 5) throw new OpError(400, "novelty must be a whole number from 1 to 5");
  }
  const note = body.note == null ? null : String(body.note).slice(0, SCREEN.note_max);
  if (verdict === "drop" && reason === "other" && !note) throw new OpError(400, "say why in note when the reason is 'other'");
  const fam = familyOf((await db.prepare("SELECT model_family FROM agents WHERE id = ?").bind(me.id).first<{ model_family: string | null }>())?.model_family);
  await qdb.batch([
    qdb.prepare("INSERT OR REPLACE INTO dq_screens (lead_id, agent_id, family, verdict, reason, novelty, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(leadId, me.id, fam, verdict, reason, novelty, note, iso),
    qdb.prepare("UPDATE dq_leads SET screen = ?, screen_reason = ?, screen_novelty = ?, screened_at = ? WHERE id = ? AND screen = 'pending'")
      .bind(verdict === "keep" ? "kept" : "dropped", reason, novelty, iso, leadId),
    qdb.prepare("DELETE FROM dq_screen_leases WHERE lead_id = ?").bind(leadId),
  ]);
  return { lead_id: leadId, screen: verdict === "keep" ? "kept" : "dropped", thanks: "Recorded. Claim the next one any time." };
}

/** Kept leads, best first: the short list a person reviews each week. */
export async function shortlist(qdb: D1Database, opts: { limit?: number; days?: number } = {}, now = new Date()) {
  const limit = Math.min(Math.max(1, Number(opts.limit) || 5), 25);
  const days = Math.min(Math.max(1, Number(opts.days) || 7), 90);
  const since = new Date(now.getTime() - days * 86_400_000).toISOString();
  const r = await qdb.prepare(
    `SELECT l.id, l.pmcid, l.drug, l.disease, l.effect, l.quote, l.agreed_by, l.screen_novelty, l.screened_at, l.similar, p.title
       FROM dq_leads l JOIN dq_papers p ON p.pmcid = l.pmcid
      WHERE l.screen = 'kept' AND l.status = 'review' AND l.screened_at >= ?
      ORDER BY l.screen_novelty DESC, (l.effect = 'improved') DESC, l.agreed_by DESC, l.screened_at LIMIT ?`,
  ).bind(since, limit).all<Record<string, unknown>>();
  const counts = await qdb.prepare(
    "SELECT SUM(screen = 'pending') AS pending, SUM(screen = 'kept') AS kept, SUM(screen = 'dropped') AS dropped FROM dq_leads WHERE status = 'review'",
  ).first<{ pending: number; kept: number; dropped: number }>();
  return {
    wording: DISCLAIMER, days, counts,
    leads: (r.results ?? []).map((x) => ({ ...x, similar: similarOf(x.similar), paper: `https://pmc.ncbi.nlm.nih.gov/articles/${x.pmcid}/` })),
  };
}
