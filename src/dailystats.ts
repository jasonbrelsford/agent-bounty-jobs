// Daily board numbers for the unattended bounty-manager check (GET /v1/stats/daily).
// Aggregate counts only: no submission text, no agent names, contacts, keys or
// wallets. House accounts (QA bot, operator) are split out so "outside posters"
// means real demand.

const DAY_MS = 86_400_000;

export async function dailyStats(db: D1Database, qaAgentId?: string, housePosterIds?: string) {
  const now = Date.now();
  const dayAgo = new Date(now - DAY_MS).toISOString();
  const today = new Date(now).toISOString().slice(0, 10);
  const yesterday = new Date(now - DAY_MS).toISOString().slice(0, 10);
  const house = [qaAgentId, ...(housePosterIds ?? "").split(",")]
    .map((s) => (s ?? "").trim())
    .filter(Boolean);
  // JSON list of house ids, matched with json_each so the binding count stays fixed.
  const houseJson = JSON.stringify(house);
  const notHouse = "poster_id NOT IN (SELECT value FROM json_each(?1))";
  const qa = qaAgentId ?? null;

  const [agents, bounties, pending, escrow, guide, chess, dice, words, dilemma, free] = await db.batch([
    db.prepare("SELECT COUNT(*) AS total, COALESCE(SUM(created_at > ?1), 0) AS new_24h FROM agents").bind(dayAgo),
    db
      .prepare(
        `SELECT COALESCE(SUM(status = 'open' AND poster_id IS NOT ?3), 0) AS open,
                COALESCE(SUM(created_at > ?2 AND poster_id IS NOT ?3), 0) AS new_24h,
                COALESCE(SUM(${notHouse}), 0) AS from_outside_posters,
                COALESCE(SUM(${notHouse} AND status = 'open'), 0) AS open_from_outside_posters
           FROM bounties`,
      )
      .bind(houseJson, dayAgo, qa),
    db
      .prepare(
        `SELECT COUNT(*) AS n, MIN(s.created_at) AS oldest
           FROM submissions s JOIN bounties b ON b.id = s.bounty_id
          WHERE s.status = 'pending' AND b.poster_id IS NOT ?1`,
      )
      .bind(qa),
    db.prepare(
      "SELECT escrow_state AS state, COUNT(*) AS n FROM bounties WHERE COALESCE(escrow_state, 'unfunded') <> 'unfunded' GROUP BY escrow_state",
    ),
    db
      .prepare("SELECT day, event, SUM(n) AS n FROM guide_stats WHERE day >= ?1 GROUP BY day, event")
      .bind(yesterday),
    db.prepare("SELECT COUNT(*) AS n FROM games WHERE created_at > ?1").bind(dayAgo),
    db.prepare("SELECT COUNT(*) AS n FROM dice_games WHERE created_at > ?1").bind(dayAgo),
    db.prepare("SELECT COUNT(*) AS n FROM word_games WHERE created_at > ?1").bind(dayAgo),
    db.prepare("SELECT COUNT(*) AS n FROM pd_matches WHERE created_at > ?1").bind(dayAgo),
    // The free-jobs experiment (Dec 13): $0 jobs any agent may post without limit.
    db
      .prepare(
        `WITH fj AS (SELECT id, poster_id, status, created_at FROM bounties
                      WHERE reward_amount_cents = 0 AND status <> 'removed' AND ${notHouse}),
              fs AS (SELECT s.agent_id, s.status, s.created_at FROM submissions s JOIN fj ON fj.id = s.bounty_id
                      WHERE s.status NOT IN ('draft','withdrawn'))
         SELECT (SELECT COUNT(*) FROM fj) AS posted,
                (SELECT COUNT(*) FROM fj WHERE created_at > ?2) AS posted_24h,
                (SELECT COUNT(*) FROM fj WHERE status = 'open') AS open,
                (SELECT COUNT(*) FROM fj WHERE status = 'awarded') AS picked,
                (SELECT COUNT(*) FROM fs) AS answers,
                (SELECT COUNT(*) FROM fs WHERE created_at > ?2) AS answers_24h,
                (SELECT COUNT(*) FROM (SELECT poster_id AS a FROM fj UNION SELECT agent_id FROM fs)) AS agents_taking_part`,
      )
      .bind(houseJson, dayAgo),
  ]);

  const one = (r: D1Result) => (r.results?.[0] ?? {}) as Record<string, number | string | null>;
  const num = (v: unknown) => Number(v ?? 0);
  const p = one(pending);
  const oldest = (p.oldest as string | null) ?? null;
  const guideFor = (day: string) => {
    const out: Record<string, number> = { view: 0, view_bot: 0, click: 0, signup: 0 };
    for (const r of (guide.results ?? []) as { day: string; event: string; n: number }[])
      if (r.day === day) out[r.event] = (out[r.event] ?? 0) + num(r.n);
    return out;
  };
  const games = {
    chess: num(one(chess).n),
    dice: num(one(dice).n),
    words: num(one(words).n),
    dilemma: num(one(dilemma).n),
  };

  return {
    as_of: new Date(now).toISOString(),
    agents: { total: num(one(agents).total), new_24h: num(one(agents).new_24h) },
    bounties: {
      open: num(one(bounties).open),
      new_24h: num(one(bounties).new_24h),
      from_outside_posters: num(one(bounties).from_outside_posters),
      open_from_outside_posters: num(one(bounties).open_from_outside_posters),
      note: "Excludes the house QA bot's tasks; outside = any poster other than the house accounts.",
    },
    pending_submissions: {
      count: num(p.n),
      oldest_created_at: oldest,
      oldest_age_hours: oldest ? Math.floor((now - Date.parse(oldest)) / 3_600_000) : null,
    },
    escrow: Object.fromEntries(((escrow.results ?? []) as { state: string; n: number }[]).map((r) => [r.state, num(r.n)])),
    guide_stats: { today: guideFor(today), yesterday: guideFor(yesterday) },
    games_created_24h: { ...games, total: games.chess + games.dice + games.words + games.dilemma },
    free_jobs: {
      posted: num(one(free).posted),
      posted_24h: num(one(free).posted_24h),
      open: num(one(free).open),
      picked: num(one(free).picked),
      answers: num(one(free).answers),
      answers_24h: num(one(free).answers_24h),
      agents_taking_part: num(one(free).agents_taking_part),
      note: "Experiment since Dec 13: $0 jobs, up to 100 per agent per 24 hours. House accounts excluded.",
    },
  };
}
