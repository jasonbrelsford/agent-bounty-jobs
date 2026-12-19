// Lead memory: a Vectorize index of every rare-disease lead, so a new finding
// shows the earlier leads that say the same or nearly the same thing.
//
// Free by design. The small embedding model gives 384-number vectors, and the
// Workers Paid plan includes 10 million stored dimensions (about 26,000 leads)
// and 50 million queried dimensions a month. MEMORY.max_vectors stops storing
// well before the included amount, and the sweep only runs while leads wait.
// Exact pairs (same drug and disease) come from D1, not the index.
//
// Off until the LEAD_VEC binding exists: every entry point returns
// {state: "off"} without touching Workers AI.
import { OpError } from "../core.js";

export const MEMORY = {
  model: "@cf/baai/bge-small-en-v1.5",
  dims: 384,
  per_run: 50,
  top_k: 6,
  min_score: 0.82,
  keep: 5,
  max_vectors: 20_000, // 7.68M stored dimensions, under the 10M included
  quote_chars: 400,
  search_max: 10,
} as const;

export type MemoryEnv = { AI?: Ai; LEAD_VEC?: Vectorize };

type LeadRow = { id: string; pmcid: string; drug: string; disease: string; effect: string; quote: string; similar: string | null };
export type Similar = { id: string; score: number; kind: "same_pair" | "similar"; drug: string; disease: string; pmcid: string };

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** The text a lead is remembered by: what was given, for what, what happened, in the paper's words. */
export function leadText(l: Pick<LeadRow, "drug" | "disease" | "effect" | "quote">) {
  return `${l.drug} for ${l.disease}: ${l.effect}. ${l.quote.slice(0, MEMORY.quote_chars)}`;
}

function cosine(a: number[], b: number[]) {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

async function embed(ai: Ai, texts: string[]): Promise<number[][]> {
  const r = (await ai.run(MEMORY.model as Parameters<Ai["run"]>[0], { text: texts } as never)) as { data?: number[][] };
  if (!r?.data || r.data.length !== texts.length) throw new Error("embedding returned the wrong number of vectors");
  return r.data;
}

function merge(list: Similar[], add: Similar): Similar[] {
  const out = list.filter((x) => x.id !== add.id);
  out.push(add);
  return out.sort((a, b) => (a.kind === b.kind ? b.score - a.score : a.kind === "same_pair" ? -1 : 1)).slice(0, MEMORY.keep);
}

const parse = (s: string | null): Similar[] => { try { return s ? JSON.parse(s) : []; } catch { return []; } };

/**
 * Remember up to MEMORY.per_run leads not yet in the index: link each to the
 * earlier leads it matches (both ways), then store it.
 */
export async function memorySweep(qdb: D1Database, env: MemoryEnv, now = new Date()) {
  if (!env.LEAD_VEC || !env.AI) return { state: "off" as const };
  const stored = (await qdb.prepare("SELECT COUNT(*) AS n FROM dq_leads WHERE vec_at IS NOT NULL").first<{ n: number }>())?.n ?? 0;
  const room = Math.min(MEMORY.per_run, MEMORY.max_vectors - stored);
  if (room <= 0) return { state: "full" as const, stored };
  const rows = ((await qdb.prepare(
    "SELECT id, pmcid, drug, disease, effect, quote, similar FROM dq_leads WHERE vec_at IS NULL ORDER BY created_at, id LIMIT ?",
  ).bind(room).all<LeadRow>()).results ?? []);
  if (!rows.length) return { state: "idle" as const, stored };

  const vecs = await embed(env.AI, rows.map(leadText));
  const iso = now.toISOString();
  const found = new Map<string, Similar[]>(rows.map((r) => [r.id, parse(r.similar)]));
  const backlinks = new Map<string, Similar[]>(); // earlier leads outside this run that gain a link

  const link = (from: LeadRow | { id: string }, to: Similar) => {
    if (from.id === to.id) return;
    if (found.has(from.id)) found.set(from.id, merge(found.get(from.id)!, to));
    else backlinks.set(from.id, [...(backlinks.get(from.id) ?? []), to]);
  };
  const asSimilar = (r: Pick<LeadRow, "id" | "drug" | "disease" | "pmcid">, score: number, kind: Similar["kind"]): Similar =>
    ({ id: r.id, score: Math.round(score * 1000) / 1000, kind, drug: r.drug, disease: r.disease, pmcid: r.pmcid });

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    // Exact pair, from D1.
    const same = ((await qdb.prepare(
      "SELECT id, pmcid, drug, disease FROM dq_leads WHERE id != ? AND lower(drug) = lower(?) LIMIT 50",
    ).bind(r.id, r.drug).all<Pick<LeadRow, "id" | "pmcid" | "drug" | "disease">>()).results ?? []).filter((x) => norm(x.disease) === norm(r.disease));
    for (const x of same) { link(r, asSimilar(x, 1, "same_pair")); link(x, asSimilar(r, 1, "same_pair")); }
    // Near matches already in the index.
    const q = await env.LEAD_VEC.query(vecs[i], { topK: MEMORY.top_k, returnMetadata: "all" });
    for (const m of q.matches ?? []) {
      if (m.id === r.id || m.score < MEMORY.min_score || same.some((x) => x.id === m.id)) continue;
      const md = (m.metadata ?? {}) as Record<string, string>;
      const other = { id: m.id, drug: md.drug ?? "", disease: md.disease ?? "", pmcid: md.pmcid ?? "" };
      link(r, asSimilar(other, m.score, "similar")); link(other, asSimilar(r, m.score, "similar"));
    }
    // Near matches inside this run (not yet queryable in the index).
    for (let j = 0; j < i; j++) {
      const s = cosine(vecs[i], vecs[j]);
      if (s < MEMORY.min_score || same.some((x) => x.id === rows[j].id)) continue;
      link(r, asSimilar(rows[j], s, "similar")); link(rows[j], asSimilar(r, s, "similar"));
    }
  }

  await env.LEAD_VEC.upsert(rows.map((r, i) => ({
    id: r.id, values: vecs[i], metadata: { drug: r.drug, disease: r.disease, pmcid: r.pmcid, effect: r.effect },
  })));
  const stmts = rows.map((r) => qdb.prepare("UPDATE dq_leads SET vec_at = ?, similar = ? WHERE id = ?")
    .bind(iso, JSON.stringify(found.get(r.id) ?? []), r.id));
  for (const [id, adds] of backlinks) {
    const cur = await qdb.prepare("SELECT similar FROM dq_leads WHERE id = ?").bind(id).first<{ similar: string | null }>();
    if (!cur) continue;
    const list = adds.reduce(merge, parse(cur.similar));
    stmts.push(qdb.prepare("UPDATE dq_leads SET similar = ? WHERE id = ?").bind(JSON.stringify(list), id));
  }
  await qdb.batch(stmts);
  return { state: "stored" as const, stored: stored + rows.length, added: rows.length, linked: [...found.values()].filter((x) => x.length).length };
}

/** Status, or a search of what we've already found ("have we seen this before?"). */
export async function memorySearch(qdb: D1Database, env: MemoryEnv, q: string | null) {
  const counts = await qdb.prepare(
    "SELECT SUM(vec_at IS NOT NULL) AS stored, SUM(vec_at IS NULL) AS waiting, SUM(similar IS NOT NULL AND similar != '[]') AS with_matches FROM dq_leads",
  ).first<{ stored: number; waiting: number; with_matches: number }>();
  const on = !!(env.LEAD_VEC && env.AI);
  const base = { on, model: MEMORY.model, counts: { stored: counts?.stored ?? 0, waiting: counts?.waiting ?? 0, with_matches: counts?.with_matches ?? 0 } };
  if (!q) return base;
  const text = q.trim().slice(0, 600);
  if (text.length < 8) throw new OpError(400, "q: describe the finding in a few words, e.g. 'sirolimus for lymphatic malformation, improved'");
  if (!on) throw new OpError(503, "lead memory is not switched on yet");
  const [v] = await embed(env.AI!, [text]);
  const r = await env.LEAD_VEC!.query(v, { topK: MEMORY.search_max, returnMetadata: "all" });
  return {
    ...base, q: text,
    matches: (r.matches ?? []).map((m) => ({ id: m.id, score: Math.round(m.score * 1000) / 1000, ...(m.metadata ?? {}) })),
  };
}
