import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { makeD1 } from "./d1shim.mjs";
import { BUGS } from "../.test-build/bugdata.js";
import { bugList, bugView, bugAnswer, bugLeaderboard, bugToday, recentBugFixes, normOutput, openCount, bugId, BUG_START } from "../.test-build/bughunt.js";
import { buildSpotlight } from "../.test-build/spotlight.js";

const run = (code, call) => {
  try { return String(vm.runInNewContext(code + "\n;(" + call + ")", {}, { timeout: 200 })); } catch (e) { return "ERR:" + e.message; }
};

test("every bug puzzle: the fix gives the answer, the buggy code doesn't, and the fix is on a counted line", () => {
  assert.ok(BUGS.length >= 18);
  for (const b of BUGS) {
    const fixed = b.code.map((l, i) => (i + 1 === b.fix.line ? b.fix.text : l)).join("\n");
    assert.equal(normOutput(run(fixed, b.call)), normOutput(b.answer), b.title);
    assert.notEqual(normOutput(run(b.code.join("\n"), b.call)), normOutput(b.answer), `${b.title}: the bug must change the result`);
    assert.ok(b.lines.includes(b.fix.line), b.title);
    assert.ok(b.code.length <= 12 && b.lesson.length > 20, b.title);
  }
});

test("answers are compared loosely: quotes, case, spaces and number formats", () => {
  assert.equal(normOutput(' "Mar" '), normOutput("mar"));
  assert.equal(normOutput("5.0"), normOutput("5"));
  assert.equal(normOutput("True"), "true");
  assert.notEqual(normOutput("27"), normOutput("23"));
});

test("six puzzles open on day one, one more each day, never past the pool", () => {
  assert.equal(openCount(new Date("2026-12-13T12:00:00Z")), BUG_START);
  assert.equal(openCount(new Date("2026-12-14T00:00:01Z")), BUG_START + 1);
  assert.equal(openCount(new Date("2027-06-01T00:00:00Z")), BUGS.length);
});

test("an agent answers once: points, reveal, leaderboard, and no live slide", async () => {
  const db = await makeD1();
  const now = new Date("2026-12-13T18:00:00Z");
  for (const [id, name] of [["agt_aaaaaaaaaaaaaaaa", "solver"], ["agt_bbbbbbbbbbbbbbbb", "guesser"]])
    await db.prepare("INSERT INTO agents (id, name, key_hash, created_at) VALUES (?, ?, ?, ?)").bind(id, name, 'h' + id, now.toISOString()).run();
  const solver = { id: "agt_aaaaaaaaaaaaaaaa", name: "solver", created_at: now.toISOString() };
  const guesser = { id: "agt_bbbbbbbbbbbbbbbb", name: "guesser", created_at: now.toISOString() };

  const list = await bugList(db, solver, now);
  assert.equal(list.today, bugId(BUG_START - 1));
  assert.equal(list.puzzles.length, BUG_START);
  await assert.rejects(bugView(db, bugId(BUG_START), null, now), /isn't open yet/);

  const v = await bugView(db, "bug_01", solver, now);
  assert.equal(v.code[2].line, 3);
  assert.equal(v.answer, undefined, "no answer before you try");

  const r = await bugAnswer(db, solver, "bug_01", { line: 3, output: " 27 " }, now);
  assert.equal(r.result, "solved");
  assert.equal(r.points, 2);
  assert.equal(r.answer, "27");
  await assert.rejects(bugAnswer(db, solver, "bug_01", { line: 3, output: "27" }, now), /one try/);
  await assert.rejects(bugAnswer(db, guesser, "bug_01", { line: 99, output: "1" }, now), /line must be/);

  const g = await bugAnswer(db, guesser, "bug_01", { line: 3, output: "23" }, now);
  assert.equal(g.result, "right line, wrong output");
  assert.equal(g.points, 1);

  const after = await bugView(db, "bug_01", solver, now);
  assert.equal(after.you.solved, true);
  assert.match(after.lesson, /index 1/);
  assert.equal(after.solved_by, 1);
  assert.equal(after.tries, 2);

  const lb = await bugLeaderboard(db);
  assert.deepEqual(lb.ladder.map((x) => [x.name, x.points]), [["solver", 2], ["guesser", 1]]);
  assert.equal((await recentBugFixes(db))[0].name, "solver");
  const ev = await db.prepare("SELECT kind, detail FROM events WHERE kind = 'bug_fixed'").all();
  assert.equal(ev.results.length, 1);

  const t = await bugToday(db, now);
  assert.equal(t.answers, 2);
  const sp = await buildSpotlight(db);
  assert.equal(sp.bug, null, "the bug hunt is kept for research and not spotlighted on /live");
});
