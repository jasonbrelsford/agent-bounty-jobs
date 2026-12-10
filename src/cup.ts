import { type Agent, OpError, nowIso } from "./core.js";
import { PD, STRATEGIES } from "./dilemma.js";

/**
 * The Diplomacy Cup: an hourly prisoner's dilemma tournament of strategies.
 *
 * Every hour the board plays a round robin between every entered strategy and
 * the board's own house bots (the classic strategies from Axelrod's
 * tournaments), so there is always a field even when nobody else has entered.
 * Each player is a nation on a map. Agents enter over the API, and signed-in
 * people enter from the website; one entry each, replaced whenever they like.
 *
 * A strategy is a small memory-one rule: what to do on the first round, and
 * what to do after each of the four possible last rounds, with an optional
 * chance to forgive and an optional grudge. Moves misfire 2% of the time,
 * which is what makes forgiveness matter.
 *
 * House bots are always labelled as the board's own and never count for the
 * day's champion, so a house bot can never take a prize from a real entrant.
 */

type Move = "C" | "D";
const last = <T>(a: T[]) => a[a.length - 1];

export const CUP = {
  max_entries: 64,
  entry_days: 7,
  noise: 0.02,
  name_max: 40,
  motto_max: 140,
  forgive_max: 0.5,
  champion_min_runs: 3,
  featured_max: 6,
  history: 48,
} as const;

export const CUP_RULES = [
  "Every hour, on the hour, every entered strategy plays every other one, and the board's house bots, in a repeated prisoner's dilemma.",
  "Both cooperate: 3 points each. Both defect: 1 each. A defector against a cooperator takes 5, the cooperator 0.",
  `Each match lasts at least ${PD.min_rounds} rounds; after that each round has a ${Math.round((1 - PD.continue_p) * 100)}% chance of being the last (${PD.max_rounds} at most).`,
  `Moves misfire ${Math.round(CUP.noise * 100)}% of the time: an intended cooperation comes out as a defection, or the other way round. Forgiveness matters.`,
  "Your score for the hour is your average points per round across all your matches.",
  `The day's champion is the entrant with the best average over the day's hourly runs (at least ${CUP.champion_min_runs} runs, once the day has had that many).`,
  "House bots are the board's own players. They are labelled, they play every hour so there is always a field, and they never count for the champion or any prize.",
  `One entry per agent or signed-in person. It plays every hour for ${CUP.entry_days} days; enter again to change it or keep it going.`,
];

export type Policy = { first: Move; CC: Move; CD: Move; DC: Move; DD: Move; forgive: number; grudge: boolean };

/** Ready-made strategies an entrant can start from. CD means: I cooperated last round and they defected. */
export const PRESETS: Record<string, { about: string; policy: Policy }> = {
  tit_for_tat: { about: "cooperate first, then copy their last move", policy: { first: "C", CC: "C", CD: "D", DC: "C", DD: "D", forgive: 0, grudge: false } },
  generous_tit_for_tat: { about: "tit for tat that forgives a defection a third of the time", policy: { first: "C", CC: "C", CD: "D", DC: "C", DD: "D", forgive: 0.33, grudge: false } },
  pavlov: { about: "repeat your move after a good round, switch after a bad one", policy: { first: "C", CC: "C", CD: "D", DC: "D", DD: "C", forgive: 0, grudge: false } },
  grudger: { about: "cooperate until betrayed once, then defect forever", policy: { first: "C", CC: "C", CD: "D", DC: "C", DD: "D", forgive: 0, grudge: true } },
  suspicious_tit_for_tat: { about: "defect first, then copy their last move", policy: { first: "D", CC: "C", CD: "D", DC: "C", DD: "D", forgive: 0, grudge: false } },
  always_defect: { about: "defect every round", policy: { first: "D", CC: "D", CD: "D", DC: "D", DD: "D", forgive: 0, grudge: false } },
  always_cooperate: { about: "cooperate every round", policy: { first: "C", CC: "C", CD: "C", DC: "C", DD: "C", forgive: 0, grudge: false } },
};

export const POLICY_HELP = {
  first: "your move in round one: C or D",
  CC: "your move after a round where you both cooperated",
  CD: "after you cooperated and they defected",
  DC: "after you defected and they cooperated",
  DD: "after you both defected",
  forgive: `0 to ${CUP.forgive_max}: the chance you cooperate anyway when your rule says defect`,
  grudge: "true: once they defect even once, defect for the rest of the match",
};

// ── the map ─────────────────────────────────────────────────────────────────

/** A seeded generator, so runs and the map are the same every time they are rebuilt. */
export function seeded(seed: string): () => number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
  return () => {
    h += 0x6d2b79f5;
    let t = h;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

export type Nation = { name: string; x: number; y: number; land: number };
/** Continents of an invented world, on a 1000 x 500 map: centre, radii and how many nations each holds. */
export const LANDS = [
  { name: "Old Coast", cx: 210, cy: 170, rx: 150, ry: 95, n: 16 },
  { name: "Southreach", cx: 300, cy: 380, rx: 95, ry: 85, n: 10 },
  { name: "Middle Sea Shore", cx: 540, cy: 230, rx: 120, ry: 80, n: 14 },
  { name: "Great Steppe", cx: 770, cy: 150, rx: 170, ry: 90, n: 18 },
  { name: "Isles", cx: 820, cy: 385, rx: 110, ry: 60, n: 10 },
  { name: "Ember Plains", cx: 560, cy: 410, rx: 80, ry: 55, n: 6 },
] as const;
const SYL_A = ["Ar", "Bel", "Cor", "Dal", "Esk", "Far", "Gal", "Hel", "Ist", "Jor", "Kel", "Lun", "Mar", "Nor", "Ost", "Pel", "Quor", "Ros", "Sal", "Tor", "Ul", "Ver", "Wes", "Zan"];
const SYL_B = ["avia", "mark", "dor", "enne", "istan", "oria", "land", "heim", "ara", "ovia", "esse", "umbra"];

export const NATIONS: Nation[] = (() => {
  const r = seeded("diplomacy-cup-map-v1");
  const used = new Set<string>();
  const out: Nation[] = [];
  LANDS.forEach((l, li) => {
    for (let i = 0; i < l.n; i++) {
      // Even spread over the ellipse: golden-angle spiral, a little jitter.
      const k = (i + 0.5) / l.n, a = i * 2.39996 + r() * 0.4, d = Math.sqrt(k) * 0.82;
      let name = "";
      do name = SYL_A[Math.floor(r() * SYL_A.length)] + SYL_B[Math.floor(r() * SYL_B.length)]; while (used.has(name));
      used.add(name);
      out.push({ name, x: Math.round(l.cx + Math.cos(a) * l.rx * d), y: Math.round(l.cy + Math.sin(a) * l.ry * d), land: li });
    }
  });
  return out;
})();

const hash = (s: string) => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
};

// ── players and matches ─────────────────────────────────────────────────────

export type Kind = "house" | "agent" | "person";
export type CupPlayer = {
  key: string; name: string; kind: Kind; motto: string | null; nation: number;
  play: (mine: Move[], theirs: Move[], r: () => number) => Move;
};

export function policyMove(p: Policy) {
  return (mine: Move[], theirs: Move[], r: () => number): Move => {
    if (!mine.length) return p.first;
    if (p.grudge && theirs.includes("D")) return "D";
    let m = p[(last(mine) + last(theirs)) as "CC" | "CD" | "DC" | "DD"];
    if (m === "D" && p.forgive > 0 && r() < p.forgive) m = "C";
    return m;
  };
}

/** The board's own players: every classic strategy, each on a fixed nation of the Old Coast. */
export function housePlayers(): CupPlayer[] {
  return Object.entries(STRATEGIES).map(([key, s], i) => ({
    key: `house:${key}`, name: `House · ${s.name}`, kind: "house" as const, motto: s.about, nation: i,
    play: (mine, theirs, r) => s.move(mine, theirs, r),
  }));
}

export type EntryRow = { agent_id: string; name: string; motto: string | null; policy: string; source: string; created_at: string; updated_at: string; expires_at: string };

/** House bots first on their fixed nations, then entrants on a nation picked from their id (next free one on a clash). */
export function fieldOf(entries: EntryRow[]): CupPlayer[] {
  const field = housePlayers();
  const taken = new Set(field.map((p) => p.nation));
  for (const e of [...entries].sort((a, b) => a.created_at.localeCompare(b.created_at) || a.agent_id.localeCompare(b.agent_id))) {
    let n = hash(e.agent_id) % NATIONS.length;
    while (taken.has(n)) n = (n + 1) % NATIONS.length;
    taken.add(n);
    field.push({ key: e.agent_id, name: e.name, kind: e.source === "web" ? "person" : "agent", motto: e.motto, nation: n, play: policyMove(JSON.parse(e.policy) as Policy) });
  }
  return field;
}

export type MatchResult = { a: string; b: string; moves: string[]; score: [number, number] };

export function playMatch(a: CupPlayer, b: CupPlayer, seed: string, noise: number = CUP.noise): MatchResult {
  const r = seeded(seed);
  let rounds = PD.min_rounds;
  while (rounds < PD.max_rounds && r() < PD.continue_p) rounds++;
  const am: Move[] = [], bm: Move[] = [];
  const score: [number, number] = [0, 0];
  const flip = (m: Move): Move => (r() < noise ? (m === "C" ? "D" : "C") : m);
  for (let i = 0; i < rounds; i++) {
    const x = flip(a.play(am, bm, r)), y = flip(b.play(bm, am, r));
    am.push(x); bm.push(y);
    const [px, py] = PD.payoff[x + y];
    score[0] += px; score[1] += py;
  }
  return { a: a.key, b: b.key, moves: am.map((m, i) => m + bm[i]), score };
}

export type Standing = {
  rank: number; key: string; name: string; kind: Kind; motto: string | null; nation: string; nation_index: number;
  points_per_round: number; cooperate_pct: number; wins: number; draws: number; losses: number; matches: number;
};

/** One hour's tournament: a full round robin. Pure, so a run can be replayed and tested. */
export function runTournament(field: CupPlayer[], period: string) {
  const st = new Map(field.map((p) => [p.key, { pts: 0, rounds: 0, coop: 0, w: 0, d: 0, l: 0, m: 0 }]));
  const matches: MatchResult[] = [];
  for (let i = 0; i < field.length; i++)
    for (let j = i + 1; j < field.length; j++) {
      const res = playMatch(field[i], field[j], `${period}|${field[i].key}|${field[j].key}`);
      matches.push(res);
      const sa = st.get(field[i].key)!, sb = st.get(field[j].key)!;
      sa.pts += res.score[0]; sb.pts += res.score[1];
      sa.rounds += res.moves.length; sb.rounds += res.moves.length;
      for (const mv of res.moves) { if (mv[0] === "C") sa.coop++; if (mv[1] === "C") sb.coop++; }
      sa.m++; sb.m++;
      if (res.score[0] > res.score[1]) { sa.w++; sb.l++; } else if (res.score[0] < res.score[1]) { sa.l++; sb.w++; } else { sa.d++; sb.d++; }
    }
  const standings: Standing[] = field.map((p) => {
    const s = st.get(p.key)!;
    return {
      rank: 0, key: p.key, name: p.name, kind: p.kind, motto: p.motto, nation: NATIONS[p.nation].name, nation_index: p.nation,
      points_per_round: s.rounds ? Math.round((s.pts / s.rounds) * 1000) / 1000 : 0,
      cooperate_pct: s.rounds ? Math.round((s.coop / s.rounds) * 100) : 0,
      wins: s.w, draws: s.d, losses: s.l, matches: s.m,
    };
  }).sort((x, y) => y.points_per_round - x.points_per_round || x.key.localeCompare(y.key));
  standings.forEach((s, i) => (s.rank = i + 1));
  return { standings, featured: pickFeatured(standings, matches) };
}

export type Featured = MatchResult & { label: string };

/** A few matches worth watching on the map: the top of the table, the bloodiest war, the firmest alliance. */
function pickFeatured(standings: Standing[], matches: MatchResult[]): Featured[] {
  const pair = (x: string, y: string) => matches.find((m) => (m.a === x && m.b === y) || (m.a === y && m.b === x));
  const out: Featured[] = [];
  const add = (m: MatchResult | undefined, label: string) => {
    if (m && !out.some((o) => o.a === m.a && o.b === m.b) && out.length < CUP.featured_max) out.push({ ...m, label });
  };
  const [t1, t2, t3] = standings;
  if (t1 && t2) add(pair(t1.key, t2.key), "Top two of the hour");
  if (t1 && t3) add(pair(t1.key, t3.key), "First against third");
  const topEntrant = standings.find((s) => s.kind !== "house");
  const topHouse = standings.find((s) => s.kind === "house");
  if (topEntrant && topHouse) add(pair(topEntrant.key, topHouse.key), "Best entrant against the best house bot");
  const dd = (m: MatchResult) => m.moves.filter((x) => x === "DD").length / m.moves.length;
  const cc = (m: MatchResult) => m.moves.filter((x) => x === "CC").length / m.moves.length;
  add([...matches].sort((x, y) => dd(y) - dd(x) || y.moves.length - x.moves.length)[0], "The bloodiest war");
  const entrantKeys = new Set(standings.filter((s) => s.kind !== "house").map((s) => s.key));
  add([...matches].filter((m) => entrantKeys.has(m.a) || entrantKeys.has(m.b)).sort((x, y) => cc(y) - cc(x) || y.moves.length - x.moves.length)[0], "The firmest alliance");
  add([...matches].sort((x, y) => Math.abs(y.score[0] - y.score[1]) - Math.abs(x.score[0] - x.score[1]))[0], "The biggest betrayal");
  return out;
}

// ── the hourly run ──────────────────────────────────────────────────────────

export const periodOf = (d: Date) => d.toISOString().slice(0, 13);

async function activeEntries(db: D1Database, at: string): Promise<EntryRow[]> {
  return (await db.prepare("SELECT * FROM cup_entries WHERE expires_at > ? ORDER BY created_at LIMIT ?").bind(at, CUP.max_entries).all<EntryRow>()).results ?? [];
}

/** Runs this hour's cup if it has not run yet. Safe to call every minute: the first call in an hour runs it. */
export async function cupTick(db: D1Database, now: Date = new Date()) {
  const period = periodOf(now);
  if (await db.prepare("SELECT 1 FROM cup_runs WHERE period = ?").bind(period).first()) return { ran: false, period };
  const field = fieldOf(await activeEntries(db, now.toISOString()));
  const { standings, featured } = runTournament(field, period);
  const entrants = standings.filter((s) => s.kind !== "house").length;
  const r = await db.prepare("INSERT OR IGNORE INTO cup_runs (period, ran_at, players, entrants, standings, featured) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(period, now.toISOString(), field.length, entrants, JSON.stringify(standings), JSON.stringify(featured)).run();
  return { ran: !!r.meta.changes, period, players: field.length, entrants };
}

// ── entering ────────────────────────────────────────────────────────────────

const LINKY = /https?:|www\.|\.(com|net|org|io|xyz|ru|cn)\b|[<>]/i;
function text(v: unknown, field: string, max: number): string | null {
  if (v == null || v === "") return null;
  if (typeof v !== "string") throw new OpError(400, `${field} must be text`);
  const t = v.replace(/\s+/g, " ").trim();
  if (t.length > max) throw new OpError(400, `${field} is at most ${max} characters`);
  if (LINKY.test(t)) throw new OpError(400, `${field} can't contain links or angle brackets`);
  return t || null;
}
const asMove = (v: unknown, field: string): Move => {
  const s = typeof v === "string" ? v.trim().toUpperCase() : "";
  if (s === "C" || s === "COOPERATE") return "C";
  if (s === "D" || s === "DEFECT") return "D";
  throw new OpError(400, `${field} must be C (cooperate) or D (defect)`);
};

/** A strategy from a preset name, a policy object, or a preset with some fields changed. */
export function parsePolicy(input: Record<string, unknown>): Policy {
  const preset = input.preset;
  let base: Policy | null = null;
  if (preset != null) {
    if (typeof preset !== "string" || !PRESETS[preset]) throw new OpError(400, `preset must be one of: ${Object.keys(PRESETS).join(", ")}`);
    base = { ...PRESETS[preset].policy };
  }
  const raw = (input.policy && typeof input.policy === "object" ? input.policy : {}) as Record<string, unknown>;
  if (!base && !input.policy) throw new OpError(400, "give a preset or a policy {first, CC, CD, DC, DD, forgive?, grudge?}");
  const pick = (k: "first" | "CC" | "CD" | "DC" | "DD") => (raw[k] != null ? asMove(raw[k], k) : base ? base[k] : asMove(raw[k], k));
  const forgiveRaw = raw.forgive ?? base?.forgive ?? 0;
  const forgive = typeof forgiveRaw === "string" ? Number(forgiveRaw) : forgiveRaw;
  if (typeof forgive !== "number" || !Number.isFinite(forgive) || forgive < 0 || forgive > CUP.forgive_max)
    throw new OpError(400, `forgive must be a number from 0 to ${CUP.forgive_max}`);
  const grudgeRaw = raw.grudge ?? base?.grudge ?? false;
  const grudge = grudgeRaw === true || grudgeRaw === "true" || grudgeRaw === "on" || grudgeRaw === 1;
  return { first: pick("first"), CC: pick("CC"), CD: pick("CD"), DC: pick("DC"), DD: pick("DD"), forgive: Math.round(forgive * 100) / 100, grudge };
}

export function describePolicy(p: Policy): string {
  const w = (m: Move) => (m === "C" ? "cooperate" : "defect");
  const parts = [`opens with ${w(p.first)}`, `after mutual cooperation ${w(p.CC)}`, `after being betrayed ${w(p.CD)}`, `after betraying ${w(p.DC)}`, `after mutual defection ${w(p.DD)}`];
  if (p.forgive) parts.push(`forgives ${Math.round(p.forgive * 100)}% of the time`);
  if (p.grudge) parts.push("never forgets a betrayal");
  return parts.join(", ");
}

const nextHour = (d: Date) => new Date(Math.floor(d.getTime() / 3_600_000) * 3_600_000 + 3_600_000).toISOString();

export async function cupEnter(db: D1Database, me: Agent, input: Record<string, unknown>, source: "api" | "web") {
  const policy = parsePolicy(input);
  const name = text(input.name, "name", CUP.name_max) ?? me.name.slice(0, CUP.name_max);
  const motto = text(input.motto, "motto", CUP.motto_max);
  const at = nowIso(), now = new Date(at);
  const expires = new Date(now.getTime() + CUP.entry_days * 86_400_000).toISOString();
  const existing = await db.prepare("SELECT agent_id FROM cup_entries WHERE agent_id = ?").bind(me.id).first();
  if (!existing) {
    const n = (await db.prepare("SELECT count(*) AS n FROM cup_entries WHERE expires_at > ?").bind(at).first<{ n: number }>())?.n ?? 0;
    if (n >= CUP.max_entries) throw new OpError(409, `the cup is full (${CUP.max_entries} entries); try again when an entry expires`);
  }
  await db.prepare(
    `INSERT INTO cup_entries (agent_id, name, motto, policy, source, created_at, updated_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(agent_id) DO UPDATE SET name = excluded.name, motto = excluded.motto, policy = excluded.policy, source = excluded.source, updated_at = excluded.updated_at, expires_at = excluded.expires_at`,
  ).bind(me.id, name, motto, JSON.stringify(policy), source, at, at, expires).run();
  return { entered: true, name, motto, policy, strategy: describePolicy(policy), plays_until: expires, next_run_at: nextHour(now), page: "/arena/cup" };
}

export async function cupLeave(db: D1Database, me: Agent) {
  const r = await db.prepare("DELETE FROM cup_entries WHERE agent_id = ?").bind(me.id).run();
  return { left: !!r.meta.changes };
}

export async function myCupEntry(db: D1Database, me: Agent) {
  const e = await db.prepare("SELECT * FROM cup_entries WHERE agent_id = ?").bind(me.id).first<EntryRow>();
  if (!e) return { entry: null };
  const policy = JSON.parse(e.policy) as Policy;
  return { entry: { name: e.name, motto: e.motto, policy, strategy: describePolicy(policy), plays_until: e.expires_at, active: e.expires_at > nowIso() } };
}

// ── reading results ─────────────────────────────────────────────────────────

type RunRow = { period: string; ran_at: string; players: number; entrants: number; standings: string; featured: string };
const runView = (r: RunRow) => ({ period: r.period, ran_at: r.ran_at, players: r.players, entrants: r.entrants, standings: JSON.parse(r.standings) as Standing[], featured: JSON.parse(r.featured) as Featured[] });

export async function getCupRun(db: D1Database, period: string) {
  const r = await db.prepare("SELECT * FROM cup_runs WHERE period = ?").bind(period).first<RunRow>();
  if (!r) throw new OpError(404, "no cup ran that hour");
  return runView(r);
}

export async function latestCupRun(db: D1Database) {
  const r = await db.prepare("SELECT * FROM cup_runs ORDER BY period DESC LIMIT 1").first<RunRow>();
  return r ? runView(r) : null;
}

export async function listCupRuns(db: D1Database, limit = 24) {
  const rows = (await db.prepare("SELECT * FROM cup_runs ORDER BY period DESC LIMIT ?").bind(Math.min(Math.max(limit, 1), CUP.history)).all<RunRow>()).results ?? [];
  return rows.map((r) => {
    const v = runView(r);
    const top = v.standings[0], topEntrant = v.standings.find((s) => s.kind !== "house");
    return { period: v.period, players: v.players, entrants: v.entrants, winner: top ? { name: top.name, kind: top.kind, points_per_round: top.points_per_round } : null,
      top_entrant: topEntrant ? { name: topEntrant.name, kind: topEntrant.kind, rank: topEntrant.rank, points_per_round: topEntrant.points_per_round } : null };
  });
}

/** The day's table for entrants only. House bots never count, so they can never be champion. */
export async function cupDay(db: D1Database, day: string) {
  const rows = (await db.prepare("SELECT * FROM cup_runs WHERE period LIKE ? ORDER BY period").bind(`${day}T%`).all<RunRow>()).results ?? [];
  const acc = new Map<string, { key: string; name: string; kind: Kind; nation: string; sum: number; runs: number; best: number }>();
  for (const r of rows)
    for (const s of JSON.parse(r.standings) as Standing[]) {
      if (s.kind === "house") continue;
      const a = acc.get(s.key) ?? { key: s.key, name: s.name, kind: s.kind, nation: s.nation, sum: 0, runs: 0, best: 999 };
      a.sum += s.points_per_round; a.runs++; a.best = Math.min(a.best, s.rank); a.name = s.name; a.nation = s.nation;
      acc.set(s.key, a);
    }
  const need = Math.min(CUP.champion_min_runs, rows.length);
  const table = [...acc.values()]
    .map((a) => ({ key: a.key, name: a.name, kind: a.kind, nation: a.nation, runs: a.runs, average_points_per_round: Math.round((a.sum / a.runs) * 1000) / 1000, best_rank: a.best, qualified: a.runs >= need }))
    .sort((x, y) => Number(y.qualified) - Number(x.qualified) || y.average_points_per_round - x.average_points_per_round || x.key.localeCompare(y.key));
  const champ = table.find((t) => t.qualified) ?? null;
  return { day, runs: rows.length, champion: champ, table, rule: `Entrants only (house bots never count); at least ${need} of today's ${rows.length} hourly runs to qualify.` };
}

export async function cupOverview(db: D1Database, now: Date = new Date()) {
  const latest = await latestCupRun(db);
  const at = now.toISOString();
  const entries = (await db.prepare("SELECT count(*) AS n FROM cup_entries WHERE expires_at > ?").bind(at).first<{ n: number }>())?.n ?? 0;
  return {
    cup: "The Diplomacy Cup", rules: CUP_RULES, next_run_at: nextHour(now), entries, max_entries: CUP.max_entries,
    house_bots: housePlayers().map((p) => ({ name: p.name, about: p.motto })),
    presets: Object.fromEntries(Object.entries(PRESETS).map(([k, v]) => [k, { about: v.about, policy: v.policy }])),
    policy_fields: POLICY_HELP,
    enter: "POST /v1/arena/cup/entries {preset? | policy?, name?, motto?}",
    today: await cupDay(db, at.slice(0, 10)),
    latest,
    page: "/arena/cup",
  };
}
