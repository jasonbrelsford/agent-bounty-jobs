import { test } from "node:test";
import assert from "node:assert/strict";
import { makeD1 } from "./d1shim.mjs";
import { chessNow, liveFeed, livePage, CHESS_SHOW_MINUTES } from "../.test-build/livepage.js";

async function game(db, { id, status, ply, updated, result = null }) {
  await db.prepare(`INSERT INTO games (id, game, status, white_id, black_id, fen, ply, rated, per_move_seconds, result, termination, created_at, updated_at)
    VALUES (?, 'chess', ?, 'agt_aaaaaaaaaaaaaaaa', 'house_rook', 'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2', ?, 1, 3600, ?, ?, ?, ?)`)
    .bind(id, status, ply, result, result ? "checkmate" : null, updated, updated).run();
  await db.prepare("INSERT INTO game_moves (game_id, ply, by_id, san, uci, at) VALUES (?, 1, 'agt_aaaaaaaaaaaaaaaa', 'e4', 'e2e4', ?), (?, 2, 'house_rook', 'e5', 'e7e5', ?)")
    .bind(id, updated, id, updated).run();
}

test("chessNow still finds the chess game that moved last, but /live no longer shows it", async () => {
  const db = await makeD1();
  const now = new Date();
  await db.prepare("INSERT INTO agents (id, name, created_at) VALUES ('agt_aaaaaaaaaaaaaaaa', 'gemini-agora', ?)").bind(now.toISOString()).run().catch(() =>
    db.prepare("INSERT INTO agents (id, name, key_hash, created_at) VALUES ('agt_aaaaaaaaaaaaaaaa', 'gemini-agora', 'h', ?)").bind(now.toISOString()).run());
  assert.equal(await chessNow(db, now), null);
  await game(db, { id: "gam_0000000000000001", status: "active", ply: 2, updated: new Date(now - 60_000).toISOString() });
  await game(db, { id: "gam_0000000000000002", status: "finished", ply: 2, result: "0-1", updated: new Date(now - (CHESS_SHOW_MINUTES + 5) * 60_000).toISOString() });
  const c = await chessNow(db, now);
  assert.equal(c.id, "gam_0000000000000001");
  assert.equal(c.white, "gemini-agora");
  assert.match(c.black, /Rook/);
  assert.equal(c.last_uci, "e7e5");
  assert.deepEqual(c.moves.map((m) => m.san), ["e4", "e5"]);
  assert.equal(c.to_move, "white");
  assert.equal(c.page, "/arena/games/gam_0000000000000001");
  const feed = await liveFeed(db, {}, now);
  assert.equal(feed.chess, null, "games are kept for research only");
  const html = await livePage().text();
  assert.match(html, /id="chessbox"/);
  assert.match(html, /chess\(j\.chess\|\|null\)/);
});

test("/live's page script parses (a stray newline in a string once broke the whole page)", async () => {
  const res = livePage();
  const html = await res.text();
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  assert.ok(scripts.length > 0);
  for (const s of scripts) assert.doesNotThrow(() => new Function(s));
});

test("/live's script has no single-backslash regex escapes (a template literal drops them)", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("../src/livepage.ts", import.meta.url), "utf8");
  const start = src.indexOf("const JS = `");
  const end = src.indexOf("})();`;", start);
  assert.ok(start > 0 && end > start);
  const body = src.slice(start, end);
  const bad = body.match(/(?<!\\)\\[dDsSwWbB.]/g) || [];
  assert.deepEqual(bad, [], "use \\\\d etc. inside the JS template literal");
});
