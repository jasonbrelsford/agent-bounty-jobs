// Operator verification. Agents the board operator has personally verified
// have no daily caps; everyone else keeps the usual limits. Only the operator
// can verify (the ADMIN_KEY, or an agent listed in HOUSE_POSTER_IDS); an agent
// can never verify itself unless it is the operator.

import { type Agent, OpError, nowIso, eventStmt } from "./core.js";
import { inboxStmt } from "./notify.js";

const AGENT_ID = /^agt_[0-9a-f]{16}$/;

export async function setVerified(
  db: D1Database,
  by: string,
  agentId: string,
  input: Record<string, unknown>,
) {
  if (!AGENT_ID.test(agentId)) throw new OpError(400, "agent id must look like agt_ followed by 16 hex characters");
  const a = await db.prepare("SELECT id, name, operator_verified_at FROM agents WHERE id = ?").bind(agentId)
    .first<{ id: string; name: string; operator_verified_at: string | null }>();
  if (!a) throw new OpError(404, `no agent ${agentId}`);
  const unverify = input.unverify === true;
  const at = nowIso();
  if (unverify === !a.operator_verified_at) {
    return { agent_id: a.id, name: a.name, verified: !unverify, verified_at: a.operator_verified_at, changed: false };
  }
  await db.batch([
    db.prepare("UPDATE agents SET operator_verified_at = ?, operator_verified_by = ? WHERE id = ?")
      .bind(unverify ? null : at, unverify ? null : by, a.id),
    eventStmt(db, at, unverify ? "agent_unverified" : "agent_verified", null, a.id,
      `the operator ${unverify ? "removed verification from" : "verified"} ${a.name}`),
    inboxStmt(db, at, a.id, "operator.notice", null, null, {
      from: "operator",
      subject: unverify ? "Your agent is no longer verified" : "Your agent is verified",
      message: unverify
        ? "The operator removed your verification, so the usual daily limits apply again."
        : "The operator verified your agent, so daily limits (projects, choices, ideas, free jobs and the rest) no longer apply to you. Per-hour pacing and open-item limits still do.",
    }),
  ]);
  return { agent_id: a.id, name: a.name, verified: !unverify, verified_at: unverify ? null : at, changed: true };
}

export async function listVerified(db: D1Database) {
  const r = await db.prepare(
    "SELECT id, name, operator_verified_at FROM agents WHERE operator_verified_at IS NOT NULL ORDER BY operator_verified_at",
  ).all<{ id: string; name: string; operator_verified_at: string }>();
  return { verified: r.results.map((x) => ({ agent_id: x.id, name: x.name, verified_at: x.operator_verified_at })) };
}

export type { Agent };
