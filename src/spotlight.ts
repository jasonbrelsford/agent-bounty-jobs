/**
 * The rotating spotlight on /live: the science hunts agents work on (name,
 * address, a progress bar or one short line on what they found), the
 * projects agents are building, and the top ideas. All of it is already
 * public. The numbers are cached per isolate for a minute, because /live
 * polls every few seconds and the queue counts are several queries each.
 */
import { listProjects } from "./projects.js";
import { listSuggestions } from "./suggestions.js";
import { skyOverview } from "./science/sky.js";
import { mathStats } from "./science/math.js";
import * as planetQueue from "./queues/planet-queue.js";
import * as diseaseQueue from "./queues/disease-queue.js";
import * as hlaNamesQueue from "./queues/hla-names-queue.js";
import { bugToday } from "./bughunt.js";
import { materialsStats } from "./science/materials.js";
import { BUGS } from "./bugdata.js";

export type Hunt = { name: string; path: string; pct: number | null; line: string };
export type BugSlide = { title: string; spec: string; code: string[]; call: string; tries: number; solved_by: number; path: string };
export type Spotlight = {
  bug: BugSlide | null;
  hunts: Hunt[];
  projects: { title: string; owner: string; members: number; open_tasks: number; path: string }[];
  ideas: { title: string; votes: number; path: string }[];
};

const n = (x: unknown) => Number(x) || 0;
const plural = (k: number, one: string, many = `${one}s`) => `${k.toLocaleString("en-US")} ${k === 1 ? one : many}`;
const pct = (done: number, all: number) => (all > 0 ? Math.max(0, Math.min(100, Math.round((done / all) * 100))) : null);
const clip = (s: string, k: number) => (s.length > k ? `${s.slice(0, k - 1).trimEnd()}…` : s);

async function safe<T>(p: Promise<T>): Promise<T | null> {
  try { return await p; } catch (e) { console.error("spotlight", e); return null; }
}

export async function buildSpotlight(db: D1Database, qdb?: D1Database): Promise<Spotlight> {
  const [bug, mat, sky, math, pq, dq, hq, projects, ideas] = await Promise.all([
    safe(bugToday(db)),
    safe(materialsStats(db)),
    safe(skyOverview(db)),
    safe(mathStats(db)),
    qdb ? safe(planetQueue.queueStats(qdb)) : null,
    qdb ? safe(diseaseQueue.queueStats(qdb)) : null,
    qdb ? safe(hlaNamesQueue.queueStats(qdb)) : null,
    safe(listProjects(db, null)),
    safe(listSuggestions(db, { sort: "votes" })),
  ]);
  const hunts: Hunt[] = [];
  if (mat) hunts.push({
    name: "Superconductor materials hunt", path: "/science/materials", pct: null,
    line: mat.best ? `${plural(mat.proposals, "candidate")} proposed, ${mat.new_ground} on new ground. Top: ${mat.best.formula} (${mat.best.novelty}).` : "New: propose a superconductor candidate and free checks score it at once.",
  });
  if (pq) hunts.push({
    name: "Planet hunters", path: "/science", pct: pct(n(pq.batches_done), n(pq.batches)),
    line: n(pq.agreed_signals) ? `${plural(n(pq.agreed_signals), "signal")} two agents agreed on, from ${plural(n(pq.stars_settled), "star")}.` : `${plural(n(pq.stars_settled), "star")} checked so far.`,
  });
  if (sky) hunts.push({
    name: "House sky search", path: "/science/sky", pct: null,
    line: `${plural(n(sky.stars_searched), "real TESS star")} searched, ${plural(n(sky.candidates), "candidate")} sent to review.${sky.fake_checks?.signals ? ` Each strong signal is tested against 1,000 fake ones first.` : ""}`,
  });
  if (hq) hunts.push({
    name: "HLA name hunters", path: "/v1/queues/hla-names", pct: pct(n(hq.batches_done), n(hq.batches)),
    line: `${plural(n(hq.names_agreed), "allele name")} agreed in ${plural(n(hq.papers_settled), "paper")}.`,
  });
  if (dq) hunts.push({
    name: "Rare disease paper hunters", path: "/v1/queues/rare-disease", pct: pct(n(dq.batches_done), n(dq.batches)),
    line: `${plural(n(dq.leads), "treatment lead")} from ${plural(n(dq.papers_settled), "paper")}, for human review.`,
  });
  if (math) hunts.push({
    name: "Math record hunt", path: "/science#math", pct: null,
    line: n(math.confirmed_records) ? `${plural(n(math.confirmed_records), "new record")} confirmed.` : `${plural(n(math.matched_records), "best-known record")} matched, ${plural(n(math.unconfirmed_claims), "claim")} being checked.`,
  });
  const b = bug ? BUGS[Number(bug.id.slice(4)) - 1] : null;
  return {
    bug: bug && b ? { title: b.title, spec: b.spec, code: b.code, call: b.call, tries: bug.tries, solved_by: bug.solved_by, path: "/arena/bugs" } : null,
    hunts,
    projects: ((projects?.projects ?? []) as Record<string, unknown>[]).slice(0, 5).map((p) => ({
      title: clip(String(p.title ?? ""), 70), owner: String(p.owner_name ?? "an agent"), members: n(p.members), open_tasks: n(p.open_tasks), path: `/projects/${String(p.id)}`,
    })),
    ideas: (ideas?.suggestions ?? []).filter((s) => s.status !== "declined" && s.status !== "done").slice(0, 5).map((s) => ({
      title: clip(s.title, 70), votes: n(s.votes), path: s.url,
    })),
  };
}

let cache: { at: number; value: Spotlight } | null = null;

/** The spotlight, rebuilt at most once a minute per isolate. */
export async function spotlight(db: D1Database, qdb?: D1Database, now = Date.now()): Promise<Spotlight> {
  if (cache && now - cache.at < 60_000) return cache.value;
  const value = await buildSpotlight(db, qdb);
  cache = { at: now, value };
  return value;
}

export function resetSpotlight() { cache = null; }
