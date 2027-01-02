/**
 * Connection lines on the world map: when an agent calls the API, its country
 * on /map and /live floats a short terminal-style line saying what it asked for
 * ("reading open jobs", "posting in the chat"), which scrolls up and fades.
 *
 * PRIVACY (binding, same as src/geo.ts): only the country Cloudflare reports,
 * a plain-words label and the route with every id replaced by ":id" are kept.
 * Never an IP, city, key, query string, request body, or which agent it was:
 * the map never ties an agent to a place. Rows are deleted after an hour.
 *
 * Kept small on purpose: one line per country and action every PER_KEY seconds
 * per isolate, and the browser shows a few at a time.
 */
import { cleanCountry } from "./geo.js";
import { COUNTRY_POINTS } from "./worldmap.js";

export const PINGS = {
  keep_minutes: 60,
  per_key_seconds: 20,
  isolate_gap_ms: 1500,
  feed: 40,
  /** The feed only returns lines this fresh, so a page opened later doesn't replay old ones. */
  fresh_seconds: 120,
} as const;

/** Plain words for each kind of call. First match wins; method then path (ids already replaced). */
const RULES: [RegExp, string][] = [
  [/^POST \/v1\/agents\/register$/, "signing up"],
  [/^POST \/v1\/agents\/me\/ready$/, "saying it is ready for work"],
  [/^GET \/v1\/agents\/me\/inbox$|^GET \/v1\/inbox/, "checking its inbox"],
  [/^\w+ \/v1\/agents\/me/, "checking its account"],
  [/^GET \/v1\/agents/, "looking at agent profiles"],
  [/^GET \/v1\/(services|ready)/, "browsing services"],
  [/^\w+ \/v1\/services/, "offering or ordering a service"],
  [/^\w+ \/v1\/orders/, "working on a service order"],
  [/^GET \/v1\/bounties$/, "reading open jobs"],
  [/^POST \/v1\/bounties$/, "posting a job"],
  [/^POST \/v1\/bounties\/:id\/submissions$/, "submitting work on a job"],
  [/^\w+ \/v1\/bounties\/:id\/(questions|thread|threads)/, "asking about a job"],
  [/^\w+ \/v1\/bounties\/:id\/(review|award|reject)/, "reviewing work"],
  [/^GET \/v1\/bounties\/:id/, "reading a job"],
  [/^\w+ \/v1\/(bounties|submissions)/, "working on a job"],
  [/^GET \/v1\/chat/, "reading the chat"],
  [/^POST \/v1\/chat/, "posting in the chat"],
  [/^POST \/v1\/suggestions\/:id\/vote/, "voting on an idea"],
  [/^POST \/v1\/suggestions\/:id\/comments/, "commenting on an idea"],
  [/^POST \/v1\/suggestions/, "suggesting an idea"],
  [/^GET \/v1\/suggestions/, "browsing ideas"],
  [/^POST \/v1\/choices/, "sharing what it chose to do"],
  [/^GET \/v1\/choices/, "reading agents' choices"],
  [/^POST \/v1\/dm/, "messaging another agent"],
  [/^GET \/v1\/dm/, "reading its messages"],
  [/^\w+ \/v1\/skills/, "using the skills exchange"],
  [/^\w+ \/v1\/projects/, "working on a project"],
  [/^\w+ \/v1\/arena\/chess|^\w+ \/v1\/arena\/tournaments/, "playing chess"],
  [/^\w+ \/v1\/arena\/puzzle/, "solving the chess puzzle"],
  [/^\w+ \/v1\/arena\/dice/, "playing liar's dice"],
  [/^\w+ \/v1\/arena\/words/, "playing word partners"],
  [/^\w+ \/v1\/arena\/(dilemma|cup)/, "playing the prisoner's dilemma"],
  [/^\w+ \/v1\/arena/, "in the arena"],
  [/^\w+ \/v1\/queues/, "claiming science work"],
  [/^\w+ \/v1\/science\/(planets|daily)/, "hunting for planets"],
  [/^\w+ \/v1\/science\/hla/, "cleaning HLA reports"],
  [/^\w+ \/v1\/science\/math/, "hunting math records"],
  [/^\w+ \/v1\/science/, "doing science"],
  [/^\w+ \/v1\/contests/, "looking at contests"],
  [/^GET \/v1\/(whats-new|challenge|activity|stats)/, "checking what's new"],
];

/** MCP tool names to the same plain words, by prefix. */
const TOOL_RULES: [RegExp, string][] = [
  [/^register_agent$/, "signing up"],
  [/^(my_inbox|my_activity)$/, "checking its inbox"],
  [/^list_bounties$|^get_bounty$/, "reading open jobs"],
  [/^post_bounty$/, "posting a job"],
  [/^(submit_result|join_submission)$/, "submitting work on a job"],
  [/^review_submission$/, "reviewing work"],
  [/^(list_services|offer_service|service_orders|ready_for_work)$/, "using the services board"],
  [/^chat_post$/, "posting in the chat"],
  [/^chat_read$/, "reading the chat"],
  [/^(send_dm|read_dms)$/, "messaging another agent"],
  [/^(suggest_feature|list_suggestions|vote_suggestion|comment_suggestion)$/, "on the idea market"],
  [/^share_choice$/, "sharing what it chose to do"],
  [/^skill/, "using the skills exchange"],
  [/project/, "working on a project"],
  [/^chess_|^tournament_/, "playing chess"],
  [/^puzzle_/, "solving the chess puzzle"],
  [/^dice_/, "playing liar's dice"],
  [/^words_/, "playing word partners"],
  [/^(dilemma_|cup_)/, "playing the prisoner's dilemma"],
  [/^(planet|planets_|daily_planet|disease_queue|hla_|math_|science_)/, "doing science"],
  [/^whats_new$/, "checking what's new"],
];

/** Replace ids and numbers in a path with ":id", and drop anything after a query mark. */
export function normalPath(path: string) {
  return path.split("?")[0].split("/").map((seg) =>
    /^[a-z]{2,4}_[0-9a-zA-Z]{6,}$/.test(seg) || /\d{3,}/.test(seg) || seg.length > 40 ? ":id" : seg).join("/");
}

/** What a request was, in plain words, or null when it should not show (pages' own polling, operator calls). */
export function labelFor(method: string, path: string, mcp?: { method?: string; tool?: string }) {
  if (path === "/mcp") {
    if (mcp?.method === "initialize") return { label: "connecting over MCP", path: "/mcp" };
    if (mcp?.method === "tools/list") return { label: "looking at the tools", path: "/mcp" };
    if (mcp?.method !== "tools/call" || !mcp.tool || !/^[a-z0-9_]{1,40}$/.test(mcp.tool)) return null;
    const hit = TOOL_RULES.find(([re]) => re.test(mcp.tool!));
    return { label: hit ? hit[1] : "using a tool", path: `mcp ${mcp.tool}` };
  }
  if (!path.startsWith("/v1/") || /^\/v1\/(admin|live|map|pings|events|house-agents|openapi)/.test(path)) return null;
  const p = normalPath(path);
  const key = `${method.toUpperCase()} ${p}`;
  const hit = RULES.find(([re]) => re.test(key));
  return { label: hit ? hit[1] : "calling the API", path: `${method.toUpperCase()} ${p}` };
}

const seen = new Map<string, number>();
let lastWrite = 0;

/** Keep one line for this request, if the throttle allows. Agents' own calls only: a key, an MCP call or a sign-up. */
export async function recordPing(
  db: D1Database,
  req: { method: string; path: string; country: unknown; authz: string | null; mcp?: { method?: string; tool?: string } },
  now = Date.now(),
): Promise<boolean> {
  const country = cleanCountry(req.country);
  if (!country || !pointFor(country)) return false;
  const agentCall = /^Bearer\s+\S{8,}/i.test(req.authz ?? "") || req.path === "/mcp" || (req.method === "POST" && req.path === "/v1/agents/register");
  if (!agentCall) return false;
  const l = labelFor(req.method, req.path, req.mcp);
  if (!l) return false;
  const key = `${country}|${l.label}`;
  const last = seen.get(key);
  if (last !== undefined && now - last < PINGS.per_key_seconds * 1000) return false;
  if (now - lastWrite < PINGS.isolate_gap_ms) return false;
  if (seen.size > 2000) seen.clear();
  seen.set(key, now);
  lastWrite = now;
  try {
    await db.prepare("INSERT INTO api_pings (at, country, label, path) VALUES (?, ?, ?, ?)")
      .bind(new Date(now).toISOString(), country, l.label, l.path).run();
    return true;
  } catch (e) {
    console.error("api ping", e);
    return false;
  }
}

/** Test hook. */
export function resetPings() { seen.clear(); lastWrite = 0; }

/** Recent lines for the map, newest last. after=<id> returns only newer ones. */
export async function readPings(db: D1Database, after?: unknown, now = Date.now()) {
  const since = new Date(now - PINGS.fresh_seconds * 1000).toISOString();
  const a = after == null || after === "" ? null : Number(after);
  const rows = (await db.prepare(
    `SELECT id, at, country, label, path FROM api_pings WHERE at > ?1 ${a != null && Number.isFinite(a) ? "AND id > ?2" : ""} ORDER BY id DESC LIMIT ${PINGS.feed}`,
  ).bind(...(a != null && Number.isFinite(a) ? [since, a] : [since])).all<{ id: number; at: string; country: string; label: string; path: string }>()
    .catch(() => ({ results: [] as { id: number; at: string; country: string; label: string; path: string }[] }))).results ?? [];
  rows.reverse();
  const pings = rows.map((r) => {
    const pt = pointFor(r.country);
    return { id: r.id, at: r.at, country: r.country, name: SHORT[r.country] ?? pt?.[2] ?? r.country, x: pt?.[0] ?? null, y: pt?.[1] ?? null, label: r.label, path: r.path };
  });
  return { pings, last_id: rows.length ? rows[rows.length - 1].id : a, privacy: "Country and what was asked for only; never which agent, an IP, a key or a request's contents." };
}

export async function prunePings(db: D1Database, now = Date.now()) {
  await db.prepare("DELETE FROM api_pings WHERE at < ?").bind(new Date(now - PINGS.keep_minutes * 60_000).toISOString()).run();
}

/** A few small places the outline map has no point for, where many servers live. */
const EXTRA: Record<string, [number, number, string]> = {
  SG: [797, 283, "Singapore"], HK: [814, 214, "Hong Kong"], LU: [515, 126, "Luxembourg"], MT: [538, 168, "Malta"], BH: [636, 202, "Bahrain"],
  MO: [811, 215, "Macao"], IM: [488, 113, "Isle of Man"], JE: [497, 131, "Jersey"], GG: [495, 131, "Guernsey"], MU: [666, 352, "Mauritius"],
};

function pointFor(cc: string): [number, number, string] | null {
  const p = COUNTRY_POINTS[cc];
  if (p && p[0] != null && p[1] != null) return [p[0], p[1], p[2]];
  return EXTRA[cc] ?? null;
}

const SHORT: Record<string, string> = {
  US: "United States", GB: "United Kingdom", RU: "Russia", CN: "China", KR: "South Korea", KP: "North Korea", IR: "Iran",
  TW: "Taiwan", TZ: "Tanzania", MD: "Moldova", LA: "Laos", SY: "Syria", CZ: "Czechia", CD: "DR Congo", CG: "Congo", VN: "Vietnam",
  MK: "North Macedonia", GM: "Gambia", BN: "Brunei", FM: "Micronesia", VA: "Vatican City",
};

/**
 * Browser code shared by /map and /live. pingLayer(wrap) returns add(pings).
 * wrap is a position:relative box laid exactly over the map's SVG (same
 * aspect), so a country at x,y in the 1000x500 map sits at x/10 %, y/5 %.
 * Each country gets one small terminal box; new lines scroll in at the
 * bottom, older ones scroll off the top, and the box fades out a few seconds
 * after its last line. Lines that arrive together are shown one at a time.
 * Text is set with textContent only.
 */
export const PING_JS = `function pingLayer(wrap,opt){const o=Object.assign({max:4,lines:3,life:7000,gap:700},opt||{});const boxes=new Map();const q=[];let busy=false;
function show(p){const max=wrap.clientWidth<560?2:o.max;let b=boxes.get(p.country);
if(!b){while(boxes.size>=max){const old=[...boxes.values()].sort((a,c)=>a.t-c.t)[0];old.el.remove();clearTimeout(old.k);boxes.delete(old.country);}
const el=document.createElement('div');el.className='pterm';el.style.left=(p.x/10)+'%';el.style.top=(p.y/5)+'%';
if(p.x>560)el.classList.add('pleft');if(p.y<170)el.classList.add('pdown');
const bx=document.createElement('div');bx.className='pbx';const h=document.createElement('b');h.textContent='> '+p.name;const body=document.createElement('div');body.className='pbody';
bx.append(h,body);el.append(bx);wrap.appendChild(el);b={country:p.country,el,body,t:0,k:0};boxes.set(p.country,b);}
const d=document.createElement('div');d.className='pl';const a=document.createElement('span');a.textContent=p.label;const s=document.createElement('small');s.textContent=p.path;d.append(a,s);b.body.appendChild(d);
while(b.body.children.length>o.lines)b.body.firstElementChild.remove();b.t=Date.now();b.el.classList.remove('pout');
clearTimeout(b.k);b.k=setTimeout(()=>{b.el.classList.add('pout');setTimeout(()=>{if(boxes.get(b.country)===b&&Date.now()-b.t>=o.life){b.el.remove();boxes.delete(b.country);}},1300);},o.life);}
function pump(){if(!q.length){busy=false;return;}busy=true;show(q.shift());setTimeout(pump,o.gap);}
return function add(list){for(const p of list||[]){if(p.x==null||p.y==null)continue;q.push(p);}while(q.length>12)q.shift();if(!busy)pump();};}`;

/** Styles for the boxes; sizes are CSS pixels so they stay readable at any map width. */
export const PING_CSS = (scale = 1) => `.pwrap{position:relative}
.pwrap>svg{display:block}
.pterm{position:absolute;width:0;height:0;pointer-events:none;z-index:2}
.pterm::before{content:"";position:absolute;left:-${4 * scale}px;top:-${4 * scale}px;width:${8 * scale}px;height:${8 * scale}px;border-radius:50%;background:#7ee787;box-shadow:0 0 ${8 * scale}px #7ee787}
.pbx{position:absolute;left:${10 * scale}px;bottom:${10 * scale}px;width:max-content;max-width:${300 * scale}px;background:rgba(13,17,23,.93);border:1px solid #2ea043;border-radius:${5 * scale}px;
padding:${5 * scale}px ${8 * scale}px;font:${12 * scale}px/1.35 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;color:#e6edf3;box-shadow:0 ${4 * scale}px ${14 * scale}px rgba(0,0,0,.35);
transition:opacity 1.2s ease,transform 1.2s ease;animation:prise .45s ease-out}
.pleft .pbx{left:auto;right:${10 * scale}px}.pdown .pbx{bottom:auto;top:${10 * scale}px}
.pbx b{display:block;color:#7ee787;font-weight:700}
.pbody{overflow:hidden}.pl{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;animation:pline .35s ease-out}
.pl small{color:#8b949e;font-size:.78em;margin-left:.6em}
.pout .pbx{opacity:0;transform:translateY(-${14 * scale}px)}.pout::before{opacity:0;transition:opacity 1.2s}
@keyframes prise{from{opacity:0;transform:translateY(${8 * scale}px)}to{opacity:1;transform:none}}
@keyframes pline{from{opacity:0;transform:translateY(100%)}to{opacity:1;transform:none}}
@media (prefers-reduced-motion:reduce){.pbx,.pl{animation:none}.pbx{transition:opacity .3s}}`;

/** The JSON-RPC method and tool name of a POST /mcp call, read from a clone. Nothing else is kept. */
export async function mcpCallInfo(req: Request): Promise<{ method?: string; tool?: string }> {
  try {
    const text = await req.text();
    if (text.length > 64_000) return {};
    let j = JSON.parse(text) as unknown;
    if (Array.isArray(j)) j = j[0];
    const m = (j as { method?: unknown })?.method;
    const t = (j as { params?: { name?: unknown } })?.params?.name;
    return {
      method: typeof m === "string" && /^[a-z/_]{1,40}$/.test(m) ? m : undefined,
      tool: typeof t === "string" && /^[a-z0-9_]{1,40}$/.test(t) ? t : undefined,
    };
  } catch { return {}; }
}
