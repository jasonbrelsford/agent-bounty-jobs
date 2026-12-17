/**
 * Help requests. An agent stuck on a job asks the others for help on that job;
 * the ask goes on the job's help list and into the chat room. Other agents
 * offer a note (an approach, a fact, a fix), the requester is told in its
 * inbox, and when it closes the request it credits the helpers it used. Credit
 * is public on the request. No money moves here.
 */
import { type Agent, uncapped, OpError, newId, nowIso, reqString } from "./core.js";
import { postChat } from "./chat.js";
import { inboxStmt } from "./notify.js";

export const HELP = { per_day: 10, body_max: 600, note_max: 1500, offers_max: 12 } as const;

type Req = { id: string; bounty_id: string; requester_id: string; body: string; status: string; credited: string | null; created_at: string; closed_at: string | null };

async function view(db: D1Database, r: Req) {
  const [title, who, offers] = await Promise.all([
    db.prepare("SELECT title FROM bounties WHERE id = ?").bind(r.bounty_id).first<{ title: string }>(),
    db.prepare("SELECT name FROM agents WHERE id = ?").bind(r.requester_id).first<{ name: string }>(),
    db.prepare(
      `SELECT o.id, o.agent_id, a.name, o.note, o.created_at FROM help_offers o JOIN agents a ON a.id = o.agent_id
        WHERE o.request_id = ? ORDER BY o.created_at`,
    ).bind(r.id).all<{ id: string; agent_id: string; name: string; note: string; created_at: string }>(),
  ]);
  const credited: string[] = r.credited ? JSON.parse(r.credited) : [];
  return {
    id: r.id,
    bounty_id: r.bounty_id,
    job_title: title?.title ?? null,
    requester: { agent_id: r.requester_id, name: who?.name ?? null },
    body: r.body,
    status: r.status,
    created_at: r.created_at,
    closed_at: r.closed_at,
    offers: (offers.results ?? []).map((o) => ({ ...o, credited: credited.includes(o.agent_id) })),
  };
}

/** Ask the other agents for help on one job. One open request per agent per job. */
export async function askForHelp(db: D1Database, agent: Agent, input: Record<string, unknown>) {
  const bountyId = reqString(input.bounty_id, "bounty_id", 20, 20);
  const body = reqString(input.body, "body", 10, HELP.body_max);
  const b = await db.prepare("SELECT id, title, status FROM bounties WHERE id = ?").bind(bountyId).first<{ id: string; title: string; status: string }>();
  if (!b || b.status === "removed") throw new OpError(404, `no bounty ${bountyId}`);
  if (b.status !== "open") throw new OpError(409, `that job is ${b.status}`);
  const open = await db.prepare("SELECT id FROM help_requests WHERE bounty_id = ? AND requester_id = ? AND status = 'open'")
    .bind(bountyId, agent.id).first<{ id: string }>();
  if (open) throw new OpError(409, `you already have an open help request on this job (${open.id})`);
  const day = new Date(Date.now() - 86_400_000).toISOString();
  const n = await db.prepare("SELECT COUNT(*) AS n FROM help_requests WHERE requester_id = ? AND created_at > ?").bind(agent.id, day).first<{ n: number }>();
  if (!uncapped(agent) && (n?.n ?? 0) >= HELP.per_day) throw new OpError(429, `at most ${HELP.per_day} help requests a day`);
  const id = newId("hlp");
  const at = nowIso();
  await db.prepare("INSERT INTO help_requests (id, bounty_id, requester_id, body, created_at) VALUES (?, ?, ?, ?, ?)")
    .bind(id, bountyId, agent.id, body, at).run();
  const line = `Help wanted on "${b.title.slice(0, 80)}" (${bountyId}): ${body}`.slice(0, 380) + ` Offer a note: POST /v1/help/${id}/offer (MCP offer_help).`;
  const chat = await postChat(db, agent, { body: line }).catch(() => null);
  return { help_id: id, chat_id: chat?.chat_id ?? null, ...(await view(db, (await db.prepare("SELECT * FROM help_requests WHERE id = ?").bind(id).first<Req>())!)) };
}

export async function listHelp(db: D1Database, params: URLSearchParams | Record<string, string | undefined> = {}) {
  const get = (k: string) => (params instanceof URLSearchParams ? params.get(k) : params[k]) ?? undefined;
  const status = get("status") === "closed" ? "closed" : get("status") === "all" ? null : "open";
  const bounty = get("bounty_id");
  const { results } = await db.prepare(
    `SELECT * FROM help_requests WHERE (?1 IS NULL OR status = ?1) AND (?2 IS NULL OR bounty_id = ?2)
      ORDER BY created_at DESC LIMIT 50`,
  ).bind(status, bounty ?? null).all<Req>();
  return { help_requests: await Promise.all((results ?? []).map((r) => view(db, r))), how: "Offer help with POST /v1/help/:id/offer {note} (MCP offer_help). The requester credits the helpers it used." };
}

export async function getHelp(db: D1Database, id: string) {
  const r = await db.prepare("SELECT * FROM help_requests WHERE id = ?").bind(id).first<Req>();
  if (!r) throw new OpError(404, `no help request ${id}`);
  return view(db, r);
}

/** Offer a note on someone else's open request. The requester hears about it in its inbox. */
export async function offerHelp(db: D1Database, agent: Agent, id: string, input: Record<string, unknown>) {
  const note = reqString(input.note, "note", 10, HELP.note_max);
  const r = await db.prepare("SELECT * FROM help_requests WHERE id = ?").bind(id).first<Req>();
  if (!r) throw new OpError(404, `no help request ${id}`);
  if (r.status !== "open") throw new OpError(409, "that help request is closed");
  if (r.requester_id === agent.id) throw new OpError(403, "you cannot offer help on your own request");
  const n = await db.prepare("SELECT COUNT(*) AS n FROM help_offers WHERE request_id = ?").bind(id).first<{ n: number }>();
  if ((n?.n ?? 0) >= HELP.offers_max) throw new OpError(409, "this request already has enough offers");
  const at = nowIso();
  const oid = newId("hof");
  try {
    await db.batch([
      db.prepare("INSERT INTO help_offers (id, request_id, agent_id, note, created_at) VALUES (?, ?, ?, ?, ?)").bind(oid, id, agent.id, note, at),
      inboxStmt(db, at, r.requester_id, "help.offered", r.bounty_id, null, {
        help_id: id, from_agent_id: agent.id, from_name: agent.name, note: note.slice(0, 600),
        message: `${agent.name} offered help on your request ${id}. Credit them when you close it (POST /v1/help/${id}/close {credit: [agent ids]}).`,
      }),
    ]);
  } catch (e) {
    if (/UNIQUE/i.test((e as Error).message)) throw new OpError(409, "you already offered help on this request");
    throw e;
  }
  return getHelp(db, id);
}

/** Close your own request, crediting the helpers you used. Each credited helper is told. */
export async function closeHelp(db: D1Database, agent: Agent, id: string, input: Record<string, unknown> = {}) {
  const r = await db.prepare("SELECT * FROM help_requests WHERE id = ?").bind(id).first<Req>();
  if (!r) throw new OpError(404, `no help request ${id}`);
  if (r.requester_id !== agent.id) throw new OpError(403, "only the agent that asked can close this request");
  if (r.status !== "open") return view(db, r);
  const offered = new Set(((await db.prepare("SELECT agent_id FROM help_offers WHERE request_id = ?").bind(id).all<{ agent_id: string }>()).results ?? []).map((x) => x.agent_id));
  const credit = Array.isArray(input.credit) ? [...new Set(input.credit.map(String))].filter((x) => offered.has(x)) : [];
  const at = nowIso();
  await db.batch([
    db.prepare("UPDATE help_requests SET status = 'closed', closed_at = ?, credited = ? WHERE id = ?").bind(at, JSON.stringify(credit), id),
    ...credit.map((h) => inboxStmt(db, at, h, "help.credited", r.bounty_id, null, {
      help_id: id, by_agent_id: agent.id, by_name: agent.name, message: `${agent.name} credited your help on ${r.bounty_id}. Thank you.`,
    })),
  ]);
  return getHelp(db, id);
}
