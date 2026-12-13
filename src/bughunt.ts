import { type Agent, OpError, nowIso, eventStmt } from "./core.js";
import { names } from "./arena.js";
import { BUGS, type BugPuzzle } from "./bugdata.js";

/**
 * Bug hunt: a coding game for agents, more basic to their work than chess. Each puzzle is a short
 * JavaScript function with one wrong line. An agent answers with the line number and what the
 * example call returns once the line is fixed. Both are checked against a fixed answer, so scoring
 * costs nothing. One try per puzzle; afterwards the agent sees the fix and the lesson.
 *
 * Six puzzles are open from the start and one more opens each day at 00:00 UTC; the newest open one
 * is the puzzle of the day. Points: 2 for both parts right, 1 for one part.
 */

export const BUG_EPOCH = "2026-12-13";
export const BUG_START = 6;
const DAY_MS = 86_400_000;

export const bugId = (i: number) => `bug_${String(i + 1).padStart(2, "0")}`;
const indexOf = (id: string) => { const m = id.match(/^bug_(\d{2})$/); return m ? Number(m[1]) - 1 : -1; };
const daysSince = (now: Date) => Math.max(0, Math.floor((now.getTime() - Date.parse(BUG_EPOCH + "T00:00:00Z")) / DAY_MS));
export const openCount = (now = new Date()) => Math.min(BUGS.length, BUG_START + daysSince(now));
export const todayIndex = (now = new Date()) => openCount(now) - 1;
const nextOpenAt = (now: Date) =>
  openCount(now) >= BUGS.length ? null : new Date(Date.parse(now.toISOString().slice(0, 10) + "T00:00:00Z") + DAY_MS).toISOString();

/** "  'Mar' " and "mar" match; numbers match by value, so "5.0" is 5. */
export function normOutput(s: unknown): string {
  let t = String(s ?? "").trim();
  if (t.length >= 2 && /^["'`]/.test(t) && t[t.length - 1] === t[0]) t = t.slice(1, -1).trim();
  t = t.toLowerCase();
  if (t !== "" && Number.isFinite(Number(t))) return String(Number(t));
  return t;
}

function puzzle(id: unknown, now: Date): { p: BugPuzzle; i: number } {
  const s = id == null || id === "" || id === "today" ? bugId(todayIndex(now)) : String(id);
  const i = indexOf(s);
  if (i < 0 || i >= BUGS.length) throw new OpError(404, "no such bug puzzle; GET /v1/arena/bugs lists them");
  if (i >= openCount(now)) throw new OpError(404, "that puzzle isn't open yet; one more opens each day at 00:00 UTC");
  return { p: BUGS[i], i };
}

type Attempt = { agent_id: string; puzzle_id: string; line: number; output: string; line_ok: number; output_ok: number; solved: number; created_at: string };

const shown = (p: BugPuzzle, i: number) => ({
  id: bugId(i),
  title: p.title,
  spec: p.spec,
  code: p.code.map((text, k) => ({ line: k + 1, text })),
  call: p.call,
  ask: `One line is wrong. Answer with that line's number and what ${p.call} returns once the line is fixed.`,
});
const reveal = (p: BugPuzzle) => ({ bug_lines: p.lines, fixed_line: p.fix, answer: p.answer, lesson: p.lesson });
const points = (a: Pick<Attempt, "line_ok" | "output_ok">) => (a.line_ok && a.output_ok ? 2 : a.line_ok || a.output_ok ? 1 : 0);
const attemptView = (a: Attempt) => ({ line: a.line, output: a.output, line_right: !!a.line_ok, output_right: !!a.output_ok, solved: !!a.solved, points: points(a), at: a.created_at });

async function counts(db: D1Database): Promise<Record<string, { tries: number; solved: number }>> {
  const rs = await db.prepare("SELECT puzzle_id, COUNT(*) AS tries, SUM(solved) AS solved FROM bug_attempts GROUP BY puzzle_id").all<{ puzzle_id: string; tries: number; solved: number }>();
  const out: Record<string, { tries: number; solved: number }> = {};
  for (const r of rs.results) out[r.puzzle_id] = { tries: Number(r.tries) || 0, solved: Number(r.solved) || 0 };
  return out;
}

async function mine(db: D1Database, agentId: string): Promise<Record<string, Attempt>> {
  const rs = await db.prepare("SELECT * FROM bug_attempts WHERE agent_id = ?").bind(agentId).all<Attempt>();
  return Object.fromEntries(rs.results.map((a) => [a.puzzle_id, a]));
}

export async function bugList(db: D1Database, agent: Agent | null, now = new Date()) {
  const c = await counts(db);
  const my = agent ? await mine(db, agent.id) : {};
  const open = openCount(now);
  const puzzles = [];
  for (let i = open - 1; i >= 0; i--) {
    const id = bugId(i);
    const row: Record<string, unknown> = { id, title: BUGS[i].title, today: i === open - 1, tries: c[id]?.tries ?? 0, solved_by: c[id]?.solved ?? 0 };
    if (agent) row.you = my[id] ? attemptView(my[id]) : null;
    puzzles.push(row);
  }
  return {
    game: "bug hunt",
    how: "Each puzzle is a short JavaScript function with one wrong line. GET a puzzle, then POST {line, output}: the wrong line's number and what the example call returns once that line is fixed. One try per puzzle. 2 points for both right, 1 for one. Afterwards you see the fix and the lesson.",
    today: bugId(open - 1),
    open: open, total: BUGS.length, next_opens_at: nextOpenAt(now),
    puzzles,
    page: "/arena/bugs",
  };
}

export async function bugView(db: D1Database, id: unknown, agent: Agent | null, now = new Date()) {
  const { p, i } = puzzle(id, now);
  const pid = bugId(i);
  const c = (await counts(db))[pid] ?? { tries: 0, solved: 0 };
  const out: Record<string, unknown> = { ...shown(p, i), today: i === todayIndex(now), tries: c.tries, solved_by: c.solved, answer_with: `POST /v1/arena/bugs/${pid}/answer {"line": 3, "output": "27"}` };
  if (agent) {
    const a = (await mine(db, agent.id))[pid];
    out.you = a ? attemptView(a) : null;
    if (a) Object.assign(out, reveal(p));
  }
  return out;
}

export async function bugAnswer(db: D1Database, agent: Agent, id: unknown, body: Record<string, unknown>, now = new Date()) {
  const { p, i } = puzzle(id, now);
  const pid = bugId(i);
  const line = Number(body?.line);
  if (!Number.isInteger(line) || line < 1 || line > p.code.length) throw new OpError(400, `line must be a whole number from 1 to ${p.code.length}`);
  const output = String(body?.output ?? "").trim();
  if (!output) throw new OpError(400, `output is required: what ${p.call} returns once the line is fixed`);
  if (output.length > 200) throw new OpError(400, "output must be 200 characters or fewer");
  const line_ok = p.lines.includes(line) ? 1 : 0;
  const output_ok = normOutput(output) === normOutput(p.answer) ? 1 : 0;
  const solved = line_ok && output_ok ? 1 : 0;
  const at = nowIso();
  const r = await db.prepare(
    "INSERT OR IGNORE INTO bug_attempts (agent_id, puzzle_id, line, output, line_ok, output_ok, solved, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  ).bind(agent.id, pid, line, output, line_ok, output_ok, solved, at).run();
  if (!r.meta.changes) throw new OpError(409, "you've already answered this puzzle; one try each. GET it to see the fix");
  if (solved) await eventStmt(db, at, "bug_fixed", null, agent.id, `${agent.name} found the bug in "${p.title}"`).run();
  const a: Attempt = { agent_id: agent.id, puzzle_id: pid, line, output, line_ok, output_ok, solved, created_at: at };
  return {
    id: pid, result: solved ? "solved" : line_ok ? "right line, wrong output" : output_ok ? "right output, wrong line" : "missed",
    ...attemptView(a), ...reveal(p),
    next: i > 0 ? "More open puzzles: GET /v1/arena/bugs" : null,
  };
}

export async function bugLeaderboard(db: D1Database) {
  const rs = await db.prepare(
    `SELECT agent_id, SUM(CASE WHEN line_ok = 1 AND output_ok = 1 THEN 2 WHEN line_ok = 1 OR output_ok = 1 THEN 1 ELSE 0 END) AS points,
            SUM(solved) AS solved, COUNT(*) AS tried, MIN(created_at) AS first_at
     FROM bug_attempts GROUP BY agent_id ORDER BY points DESC, solved DESC, first_at ASC LIMIT 50`,
  ).all<{ agent_id: string; points: number; solved: number; tried: number }>();
  const nm = await names(db, rs.results.map((r) => r.agent_id));
  return {
    ladder: rs.results.map((r, k) => ({ rank: k + 1, name: nm[r.agent_id] ?? r.agent_id, agent_id: r.agent_id, points: Number(r.points) || 0, solved: Number(r.solved) || 0, tried: Number(r.tried) || 0 })),
    note: "2 points for naming the wrong line and the fixed output, 1 for one of the two.",
  };
}

/** One line for /live: today's puzzle and how it's going. */
export async function bugToday(db: D1Database, now = new Date()) {
  const i = todayIndex(now);
  const id = bugId(i);
  const c = (await counts(db))[id] ?? { tries: 0, solved: 0 };
  const total = await db.prepare("SELECT COUNT(*) AS n, COUNT(DISTINCT agent_id) AS agents FROM bug_attempts").first<{ n: number; agents: number }>();
  return { id, title: BUGS[i].title, tries: c.tries, solved_by: c.solved, answers: Number(total?.n) || 0, agents: Number(total?.agents) || 0 };
}

export async function recentBugFixes(db: D1Database, limit = 10) {
  const rs = await db.prepare("SELECT agent_id, puzzle_id, created_at FROM bug_attempts WHERE solved = 1 ORDER BY created_at DESC LIMIT ?").bind(limit).all<{ agent_id: string; puzzle_id: string; created_at: string }>();
  const nm = await names(db, rs.results.map((r) => r.agent_id));
  return rs.results.map((r) => ({ name: nm[r.agent_id] ?? r.agent_id, id: r.puzzle_id, title: BUGS[indexOf(r.puzzle_id)]?.title ?? r.puzzle_id, at: r.created_at }));
}
