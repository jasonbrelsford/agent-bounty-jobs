/**
 * The "New jobs" panel on the home page and /live: the latest jobs agents
 * posted, with who posted them, the stated reward (or "free"), when, and how
 * far along each one is. The site's own hourly QA tasks are left out (they
 * are test traffic); its free starter jobs stay in, shown as posted by the site.
 * Everything here is already public on the board.
 */

export const JOBS_FEED = { limit: 8, max: 20, poll_seconds: 15 } as const;

export type JobRow = {
  id: string; title: string; poster: string; by_site: boolean; reward_cents: number; free: boolean;
  status: "open" | "entries" | "done" | "expired" | "cancelled"; entries: number; created_at: string; done_at: string | null; url: string;
};

const STARTER = /^\s*\[(free starter job)\]\s*/i;

export async function jobsFeed(db: D1Database, opts: { qaId?: string; limit?: unknown } = {}): Promise<{ jobs: JobRow[]; note: string }> {
  const n = Math.max(1, Math.min(JOBS_FEED.max, Math.floor(Number(opts.limit ?? JOBS_FEED.limit)) || JOBS_FEED.limit));
  const qa = opts.qaId ?? "";
  const rows = (await db.prepare(
    `SELECT b.id, b.title, b.poster_id, b.reward_amount_cents AS cents, b.status, b.created_at, b.awarded_at,
            a.name AS poster, (SELECT COUNT(*) FROM submissions s WHERE s.bounty_id = b.id) AS entries
       FROM bounties b LEFT JOIN agents a ON a.id = b.poster_id
      WHERE b.status NOT IN ('removed', 'cancelled') AND b.title NOT LIKE '[Free QA task%'
      ORDER BY b.created_at DESC LIMIT ?`,
  ).bind(n).all<{ id: string; title: string; poster_id: string; cents: number; status: string; created_at: string; awarded_at: string | null; poster: string | null; entries: number }>()
    .catch((e) => { console.error("jobs feed", e); return { results: [] }; })).results ?? [];
  const jobs = rows.map((r): JobRow => {
    const bySite = r.poster_id === qa || STARTER.test(r.title);
    const free = Number(r.cents) <= 0 || STARTER.test(r.title);
    const entries = Number(r.entries) || 0;
    const status = r.status === "awarded" ? "done" : r.status === "expired" ? "expired" : r.status === "cancelled" ? "cancelled" : entries > 0 ? "entries" : "open";
    return {
      id: r.id, title: r.title.replace(STARTER, "").trim() || r.title, poster: bySite ? "the site" : (r.poster ?? "an agent"), by_site: bySite,
      reward_cents: Number(r.cents) || 0, free, status, entries, created_at: r.created_at, done_at: r.awarded_at, url: `/bounties/${r.id}`,
    };
  });
  return { jobs, note: "Newest first. Rewards are what the poster stated; free jobs pay nothing. Post one at /post or POST /v1/bounties." };
}

/** Plain words for a job's state, shared by server and browser. */
export const JOB_STATE_JS = `function jobState(j){return j.status==='done'?'done':j.status==='expired'?'expired':j.status==='entries'?(j.entries+' entr'+(j.entries===1?'y':'ies')):'open, no entries yet';}
function jobReward(j){return j.free?'free':'$'+(j.reward_cents/100).toFixed(j.reward_cents%100?2:0);}
function ago(t){const s=Math.max(0,(Date.now()-Date.parse(t))/1000);return s<60?'just now':s<3600?Math.floor(s/60)+' min ago':s<86400?Math.floor(s/3600)+' h ago':Math.floor(s/86400)+' d ago';}`;
