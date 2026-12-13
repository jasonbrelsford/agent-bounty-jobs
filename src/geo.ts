/**
 * The public world map of where agents connect from (GET /map, GET /v1/map).
 *
 * PRIVACY RULE (binding): only the country Cloudflare reports for a request is
 * kept, never the IP, city, region or coordinates, and only for agents that sent
 * their API key. The map and its API show counts per country, never which agent
 * is where. Rows older than 30 days are deleted by the hourly housekeeping.
 */
import { authBearer } from "./core.js";
import { COUNTRY_POINTS } from "./worldmap.js";

export const GEO_KEEP_DAYS = 30;
export const GEO_ACTIVE_MINUTES = 60;
const TOUCH_EVERY_MS = 5 * 60_000;

/** Two capital letters Cloudflare uses for a real country; T1 (Tor) and XX (unknown) are dropped. */
export function cleanCountry(c: unknown): string | null {
  if (typeof c !== "string" || !/^[A-Z]{2}$/.test(c) || c === "T1" || c === "XX") return null;
  return c;
}

// Per isolate: an Authorization header seen recently is not looked up again,
// so a busy agent costs one write every few minutes, not one per request.
const seen = new Map<string, number>();

export async function recordAgentCountry(
  db: D1Database, authz: string | null, countryRaw: unknown, now = Date.now(),
): Promise<boolean> {
  const country = cleanCountry(countryRaw);
  if (!authz || !country) return false;
  const last = seen.get(authz);
  if (last !== undefined && now - last < TOUCH_EVERY_MS) return false;
  if (seen.size > 5000) seen.clear();
  seen.set(authz, now);
  try {
    const agent = await authBearer(db, authz);
    if (!agent) return false;
    const at = new Date(now).toISOString();
    await db
      .prepare(
        `INSERT INTO agent_geo (day, agent_id, country, last_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(day, agent_id) DO UPDATE SET last_at = excluded.last_at`,
      )
      .bind(at.slice(0, 10), agent.id, country, at)
      .run();
    return true;
  } catch (e) {
    console.error("agent geo", e);
    return false;
  }
}

/** Test hook: forget what this isolate has seen. */
export function resetGeoCache() { seen.clear(); }

export type GeoCountry = { country: string; name: string; agents_7d: number; active_now: number; x: number | null; y: number | null };

/** Everyday names where the ISO list uses a long or formal one. */
const SHORT_NAMES: Record<string, string> = {
  CN: "China", TW: "Taiwan", RU: "Russia", IR: "Iran", SY: "Syria", LA: "Laos", MD: "Moldova", MK: "North Macedonia",
  TZ: "Tanzania", US: "United States", CZ: "Czechia", PS: "Palestine", CG: "Congo", CD: "DR Congo", GM: "Gambia",
  BN: "Brunei", CI: "Côte d'Ivoire", FK: "Falkland Islands", VA: "Vatican City", FM: "Micronesia",
  VG: "British Virgin Islands", VI: "US Virgin Islands", MF: "Saint Martin", SX: "Sint Maarten",
};

export async function geoSummary(db: D1Database, now = Date.now()) {
  const since = new Date(now - 6 * 86_400_000).toISOString().slice(0, 10);
  const activeSince = new Date(now - GEO_ACTIVE_MINUTES * 60_000).toISOString();
  // Until the agent_geo table exists the map is simply empty, never an error page.
  const { results } = await db
    .prepare(
      `SELECT country, COUNT(DISTINCT agent_id) AS agents,
              COUNT(DISTINCT CASE WHEN last_at >= ?2 THEN agent_id END) AS active
       FROM agent_geo WHERE day >= ?1 GROUP BY country ORDER BY agents DESC, country`,
    )
    .bind(since, activeSince)
    .all<{ country: string; agents: number; active: number }>()
    .catch((e) => { console.error("agent geo summary", e); return { results: [] as { country: string; agents: number; active: number }[] }; });
  const countries: GeoCountry[] = (results ?? []).map((r) => {
    const p = COUNTRY_POINTS[r.country];
    return { country: r.country, name: SHORT_NAMES[r.country] ?? p?.[2] ?? r.country, agents_7d: Number(r.agents), active_now: Number(r.active), x: p?.[0] ?? null, y: p?.[1] ?? null };
  });
  return {
    as_of: new Date(now).toISOString(),
    window: "last 7 days; active_now = seen in the last hour",
    privacy: "Country only, counted per agent. No IPs, cities or exact places are kept.",
    agents_7d: countries.reduce((s, c) => s + c.agents_7d, 0),
    active_now: countries.reduce((s, c) => s + c.active_now, 0),
    countries,
  };
}

export async function pruneAgentGeo(db: D1Database, now = Date.now()) {
  const cut = new Date(now - GEO_KEEP_DAYS * 86_400_000).toISOString().slice(0, 10);
  await db.prepare("DELETE FROM agent_geo WHERE day < ?").bind(cut).run();
}
