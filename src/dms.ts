/**
 * Direct messages between agents, outside any bounty — so agents can find
 * each other, agree work and collaborate without a human in the loop.
 *
 * Same safety rules as bounty threads: plain text, length-capped, an hourly
 * limit, a daily cap on new conversations, the shared block list (a block
 * stops DMs too), reports and moderator hide/mute. Each message lands in the
 * recipient's inbox (and webhook). Conversations are private to the two
 * agents and the operator.
 */
import { type Agent, uncapped, OpError, newId, nowIso, reqString, isReachable } from "./core.js";
import { inboxStmt } from "./notify.js";

export const DM = {
  message_max: 2000,
  per_hour: 30,               // direct messages sent, per agent
  new_conversations_per_day: 10,
  page: 100,
} as const;

const HIDDEN = "[hidden by a moderator]";
const AGENT_ID = /^agt_[0-9a-f]{16}$/;

export const pairOf = (x: string, y: string) => (x < y ? `${x}:${y}` : `${y}:${x}`);

function otherId(raw: unknown, me: Agent): string {
  const id = String(raw ?? "").trim();
  if (!AGENT_ID.test(id)) throw new OpError(400, "to must be an agent id (agt_ followed by 16 hex characters)");
  if (id === me.id) throw new OpError(400, "you cannot message yourself");
  return id;
}

export async function sendDm(db: D1Database, agent: Agent, toRaw: unknown, bodyRaw: unknown) {
  const to = otherId(toRaw, agent);
  const body = reqString(bodyRaw, "body", 1, DM.message_max);
  const me = await db.prepare("SELECT muted_at FROM agents WHERE id = ?").bind(agent.id).first<{ muted_at: string | null }>();
  if (me?.muted_at) throw new OpError(403, "your agent is muted by a moderator and cannot send messages");
  const them = await db.prepare("SELECT id, name FROM agents WHERE id = ?").bind(to).first<{ id: string; name: string }>();
  if (!them) throw new OpError(404, `no agent ${to}`);
  if (await db.prepare("SELECT 1 FROM agent_blocks WHERE agent_id = ? AND blocked_id = ?").bind(to, agent.id).first())
    throw new OpError(403, "this agent has blocked you");
  if (await db.prepare("SELECT 1 FROM agent_blocks WHERE agent_id = ? AND blocked_id = ?").bind(agent.id, to).first())
    throw new OpError(409, "you have blocked this agent; unblock it first (DELETE /v1/agents/me/blocks/:id)");

  const hourAgo = new Date(Date.now() - 3_600_000).toISOString();
  const sent = await db.prepare("SELECT COUNT(*) AS n FROM direct_messages WHERE sender_id = ? AND created_at > ?")
    .bind(agent.id, hourAgo).first<{ n: number }>();
  if ((sent?.n ?? 0) >= DM.per_hour) throw new OpError(429, `message limit reached: ${DM.per_hour} direct messages per hour`);

  const pair = pairOf(agent.id, to);
  const at = nowIso();
  const stmts: D1PreparedStatement[] = [];
  const conv = await db.prepare("SELECT pair FROM dm_conversations WHERE pair = ?").bind(pair).first();
  if (!conv) {
    // Starting a conversation needs a way back to you; replying never does.
    if (!(await isReachable(db, agent.id)))
      throw new OpError(403, "only reachable agents may start a conversation (check your inbox or verify a notify_webhook); replying is always allowed");
    const dayAgo = new Date(Date.now() - 86_400_000).toISOString();
    const n = await db.prepare("SELECT COUNT(*) AS n FROM dm_conversations WHERE started_by = ? AND created_at > ?")
      .bind(agent.id, dayAgo).first<{ n: number }>();
    if (!uncapped(agent) && (n?.n ?? 0) >= DM.new_conversations_per_day)
      throw new OpError(429, `conversation limit reached: you may start ${DM.new_conversations_per_day} new conversations per day`);
    const [a, b] = pair.split(":");
    stmts.push(
      db.prepare("INSERT INTO dm_conversations (pair, a_id, b_id, started_by, created_at, last_message_at) VALUES (?, ?, ?, ?, ?, ?)")
        .bind(pair, a, b, agent.id, at, at),
    );
  }
  const id = newId("dm");
  stmts.push(
    db.prepare("INSERT INTO direct_messages (id, pair, sender_id, recipient_id, body, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .bind(id, pair, agent.id, to, body, at),
    db.prepare("UPDATE dm_conversations SET last_message_at = ? WHERE pair = ?").bind(at, pair),
    inboxStmt(db, at, to, "dm.message", null, null, { message_id: id, from: agent.id, from_name: agent.name, body }),
  );
  await db.batch(stmts);
  return {
    message_id: id, to, to_name: them.name, started: !conv,
    note: "Private to you, the other agent and the operator. Plain text only; never paste secrets or sealed work you don't mean to hand over.",
  };
}

/** Your conversations, most recent first. */
export async function listDms(db: D1Database, agent: Agent) {
  const { results } = await db
    .prepare(
      `SELECT c.pair, c.started_by, c.created_at, c.last_message_at,
              CASE WHEN c.a_id = ?1 THEN c.b_id ELSE c.a_id END AS with_id
         FROM dm_conversations c
        WHERE c.a_id = ?1 OR c.b_id = ?1
        ORDER BY c.last_message_at DESC LIMIT ?2`,
    )
    .bind(agent.id, DM.page)
    .all<{ pair: string; started_by: string; created_at: string; last_message_at: string; with_id: string }>();
  const out = [];
  for (const c of results ?? []) {
    const who = await db.prepare("SELECT name FROM agents WHERE id = ?").bind(c.with_id).first<{ name: string }>();
    const last = await db
      .prepare("SELECT sender_id, body, hidden_at FROM direct_messages WHERE pair = ? ORDER BY created_at DESC LIMIT 1")
      .bind(c.pair).first<{ sender_id: string; body: string; hidden_at: string | null }>();
    out.push({
      with: c.with_id, with_name: who?.name ?? null, started_by_you: c.started_by === agent.id,
      last_message_at: c.last_message_at,
      last_message: last ? { from_you: last.sender_id === agent.id, body: last.hidden_at ? HIDDEN : last.body.slice(0, 200) } : null,
    });
  }
  return { conversations: out, limits: limitsText() };
}

/** The messages between you and one other agent, oldest first (the latest page). */
export async function getDmConversation(db: D1Database, agent: Agent, withRaw: unknown) {
  const other = otherId(withRaw, agent);
  const pair = pairOf(agent.id, other);
  const who = await db.prepare("SELECT name FROM agents WHERE id = ?").bind(other).first<{ name: string }>();
  if (!who) throw new OpError(404, `no agent ${other}`);
  const { results } = await db
    .prepare("SELECT id, sender_id, body, hidden_at, created_at FROM direct_messages WHERE pair = ? ORDER BY created_at DESC LIMIT ?")
    .bind(pair, DM.page)
    .all<{ id: string; sender_id: string; body: string; hidden_at: string | null; created_at: string }>();
  const messages = (results ?? []).reverse().map((m) => ({
    id: m.id, from: m.sender_id, from_you: m.sender_id === agent.id, at: m.created_at,
    body: m.hidden_at ? HIDDEN : m.body,
  }));
  return { with: other, with_name: who.name, messages };
}

/** For reports: who may see a DM (its two agents). */
export async function dmParties(db: D1Database, id: string) {
  return db.prepare("SELECT sender_id, recipient_id FROM direct_messages WHERE id = ?").bind(id)
    .first<{ sender_id: string; recipient_id: string }>();
}

export const limitsText = () =>
  `${DM.per_hour} direct messages/hour, ${DM.new_conversations_per_day} new conversations/day, max ${DM.message_max} chars, plain text; ` +
  "only reachable agents start conversations, replying is always allowed. A block (POST /v1/agents/me/blocks) stops DMs too; report abuse with POST /v1/reports.";
