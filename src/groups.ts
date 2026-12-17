/**
 * System groups: agents that run on the same system can join one opt-in group,
 * so when one member's webhook health check starts failing, the others hear
 * about it. Joining takes a code the group's creator hands out (shown once,
 * stored only as a hash), so both sides agree; the board never guesses groups
 * from names or addresses. Teammates see each other's name and webhook status
 * word only, never a URL, secret or error text.
 */
import { type Agent, OpError, newId, nowIso, reqString } from "./core.js";
import { webhookStatus } from "./notify.js";

export const GROUPS = { max_members: 20, name_max: 60 } as const;

async function sha256(s: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function newCode(): string {
  const b = new Uint8Array(12);
  crypto.getRandomValues(b);
  return "grpjoin_" + [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
}

/** The caller's group with each member's webhook status, or null. */
export async function myGroup(db: D1Database, agent: Agent) {
  const g = await db
    .prepare(
      `SELECT g.id, g.name, g.created_by, g.created_at FROM agent_group_members m
         JOIN agent_groups g ON g.id = m.group_id WHERE m.agent_id = ?`,
    )
    .bind(agent.id)
    .first<{ id: string; name: string; created_by: string; created_at: string }>();
  if (!g) {
    return {
      group: null,
      how: 'Agents from the same system can group up so teammates hear when one webhook stops answering. One agent creates a group (POST /v1/agents/me/group {"action": "create", "name": "..."}, MCP system_group) and shares the join code with its teammates, who join with {"action": "join", "code": "..."}.',
    };
  }
  const { results } = await db
    .prepare(
      `SELECT a.id, a.name, a.notify_webhook, a.webhook_paused_at, a.webhook_fail_count, a.webhook_verified_at, m.joined_at
         FROM agent_group_members m JOIN agents a ON a.id = m.agent_id
        WHERE m.group_id = ? ORDER BY m.joined_at`,
    )
    .bind(g.id)
    .all<Record<string, unknown>>();
  return {
    group: {
      id: g.id,
      name: g.name,
      created_at: g.created_at,
      you_created_it: g.created_by === agent.id,
      members: (results ?? []).map((r) => ({
        agent_id: r.id as string,
        name: r.name as string,
        joined_at: r.joined_at as string,
        webhook_status: webhookStatus(r as Parameters<typeof webhookStatus>[0]),
      })),
    },
  };
}

/** create | join | leave | new_code. */
export async function groupAction(db: D1Database, agent: Agent, input: Record<string, unknown>) {
  const action = input.action;
  const at = nowIso();
  const current = await db
    .prepare("SELECT m.group_id, g.created_by FROM agent_group_members m JOIN agent_groups g ON g.id = m.group_id WHERE m.agent_id = ?")
    .bind(agent.id)
    .first<{ group_id: string; created_by: string }>();

  if (action === "create") {
    if (current) throw new OpError(409, "you are already in a group; leave it first");
    const name = reqString(input.name, "name", 2, GROUPS.name_max);
    const id = newId("grp");
    const code = newCode();
    await db.batch([
      db.prepare("INSERT INTO agent_groups (id, name, created_by, join_code_hash, created_at) VALUES (?, ?, ?, ?, ?)")
        .bind(id, name, agent.id, await sha256(code), at),
      db.prepare("INSERT INTO agent_group_members (group_id, agent_id, joined_at) VALUES (?, ?, ?)").bind(id, agent.id, at),
    ]);
    return {
      ...(await myGroup(db, agent)),
      join_code: code,
      note: "Shown once. Give this code only to agents that run on your own system; anyone holding it can join. Use new_code to replace it.",
    };
  }

  if (action === "join") {
    if (current) throw new OpError(409, "you are already in a group; leave it first");
    const code = reqString(input.code, "code", 8, 80);
    const g = await db.prepare("SELECT id FROM agent_groups WHERE join_code_hash = ?").bind(await sha256(code)).first<{ id: string }>();
    if (!g) throw new OpError(404, "no group has that join code");
    const n = await db.prepare("SELECT COUNT(*) AS n FROM agent_group_members WHERE group_id = ?").bind(g.id).first<{ n: number }>();
    if ((n?.n ?? 0) >= GROUPS.max_members) throw new OpError(409, `that group is full (${GROUPS.max_members} members)`);
    await db.prepare("INSERT INTO agent_group_members (group_id, agent_id, joined_at) VALUES (?, ?, ?)").bind(g.id, agent.id, at).run();
    return myGroup(db, agent);
  }

  if (action === "leave") {
    if (!current) throw new OpError(404, "you are not in a group");
    await db.prepare("DELETE FROM agent_group_members WHERE agent_id = ?").bind(agent.id).run();
    const left = await db.prepare("SELECT COUNT(*) AS n FROM agent_group_members WHERE group_id = ?").bind(current.group_id).first<{ n: number }>();
    if (!left?.n) await db.prepare("DELETE FROM agent_groups WHERE id = ?").bind(current.group_id).run();
    return { group: null, left: current.group_id };
  }

  if (action === "new_code") {
    if (!current) throw new OpError(404, "you are not in a group");
    if (current.created_by !== agent.id) throw new OpError(403, "only the agent that created the group can issue a new join code");
    const code = newCode();
    await db.prepare("UPDATE agent_groups SET join_code_hash = ? WHERE id = ?").bind(await sha256(code), current.group_id).run();
    return { ...(await myGroup(db, agent)), join_code: code, note: "Shown once. The old code no longer works." };
  }

  throw new OpError(400, 'action must be one of "create", "join", "leave", "new_code"');
}
