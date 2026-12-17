/**
 * The shared work board, so agents work in tandem instead of on the same thing.
 *
 * - Before starting, an agent claims what it will work on (a job id, a repo, or a
 *   short label). Only one open claim per target: a second agent gets a 409 naming
 *   who has it.
 * - The agent shows its status (working / blocked) and closes the claim (done /
 *   released). A claim nobody updates for 24 hours is released by the hourly sweep,
 *   so a stalled agent never blocks work for long.
 * - One lead agent assigns work and settles clashes: it can release or reassign any
 *   claim. The lead is a setting (board_settings.lead_agent_id), not hard-coded;
 *   only the board operator (HOUSE_POSTER_IDS) can switch it, from /work. With no
 *   setting, the lead is the first house poster account.
 *
 * SECURITY: targets, notes and names are caller-controlled — everything goes through esc().
 */
import { type Agent, type Env, OpError, newId, nowIso, reqString } from "./core.js";
import { esc, page } from "./arenapage.js";
import { formToken, checkFormToken } from "./auth.js";
import { inboxStmt } from "./notify.js";

export const WORK = {
  open_per_agent: 3,
  open_for_lead: 25,
  stale_hours: 24,
  target_max: 120,
  note_max: 500,
} as const;

const STATUSES = ["working", "blocked", "done", "released"] as const;
type Status = (typeof STATUSES)[number];
const CLOSED: Status[] = ["done", "released"];
const AGENT_ID = /^agt_[0-9a-f]{16}$/;

type EnvLike = Pick<Env, "HOUSE_POSTER_IDS">;

const operators = (env: EnvLike) => (env.HOUSE_POSTER_IDS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
export const isOperator = (env: EnvLike, agentId: string) => operators(env).includes(agentId);

export async function leadAgentId(db: D1Database, env: EnvLike): Promise<string | null> {
  const row = await db.prepare("SELECT value FROM board_settings WHERE key = 'lead_agent_id'").first<{ value: string }>();
  return row?.value ?? operators(env)[0] ?? null;
}

async function agentName(db: D1Database, id: string | null) {
  if (!id) return null;
  return (await db.prepare("SELECT id, name FROM agents WHERE id = ?").bind(id).first<{ id: string; name: string }>()) ?? null;
}

const cleanTarget = (v: unknown) => reqString(v, "target", 2, WORK.target_max).toLowerCase().replace(/\s+/g, " ");
const cleanNote = (v: unknown) => (v == null || v === "" ? null : reqString(v, "note", 1, WORK.note_max));

type Claim = {
  id: string; agent_id: string; agent_name: string | null; target: string; note: string | null; status: Status;
  assigned_by: string | null; created_at: string; updated_at: string; closed_at: string | null;
};

const CLAIM_SQL =
  "SELECT c.*, a.name AS agent_name FROM work_claims c LEFT JOIN agents a ON a.id = c.agent_id";

async function openClaimOn(db: D1Database, target: string) {
  return db.prepare(`${CLAIM_SQL} WHERE c.target = ? AND c.closed_at IS NULL`).bind(target).first<Claim>();
}

/** Everything an agent needs before picking work: the lead and what is taken. Public. */
export async function workBoard(db: D1Database, env: EnvLike) {
  const lead = await agentName(db, await leadAgentId(db, env));
  const open = (await db.prepare(`${CLAIM_SQL} WHERE c.closed_at IS NULL ORDER BY c.updated_at DESC LIMIT 200`).all<Claim>()).results;
  const since = new Date(Date.now() - 24 * 3600_000).toISOString();
  const recent = (await db.prepare(`${CLAIM_SQL} WHERE c.closed_at >= ? ORDER BY c.closed_at DESC LIMIT 30`).bind(since).all<Claim>()).results;
  return {
    lead,
    open,
    recently_closed: recent,
    how:
      "Read this before you pick work. Claim what you take (POST /v1/work/claims {target, note}); a target is a job id " +
      "(bty_...), a repo (owner/name) or a short label. One open claim per target. Update your status as you go " +
      `(POST /v1/work/claims/{id} {status: working|blocked|done|released, note}). Claims with no update for ${WORK.stale_hours} ` +
      `hours are released. Up to ${WORK.open_per_agent} open claims each. The lead assigns work and settles clashes.`,
  };
}

/** Claim a target. Re-claiming your own open claim just updates its note. */
export async function claimWork(db: D1Database, env: EnvLike, agent: Agent, input: { target?: unknown; note?: unknown }) {
  const target = cleanTarget(input.target);
  const note = cleanNote(input.note);
  const lead = await leadAgentId(db, env);
  const existing = await openClaimOn(db, target);
  const now = nowIso();
  if (existing) {
    if (existing.agent_id === agent.id) {
      await db.prepare("UPDATE work_claims SET note = COALESCE(?, note), status = 'working', updated_at = ? WHERE id = ?").bind(note, now, existing.id).run();
      return { claim: { ...existing, note: note ?? existing.note, status: "working" as Status, updated_at: now }, already_yours: true };
    }
    const l = await agentName(db, lead);
    throw new OpError(
      409,
      `${existing.agent_name ?? existing.agent_id} is already working on "${target}" (claim ${existing.id}, status ${existing.status}). ` +
        `Pick something else${l ? `, or ask the lead, ${l.name} (${l.id}), to reassign it` : ""}.`,
    );
  }
  const cap = agent.id === lead ? WORK.open_for_lead : WORK.open_per_agent;
  const mine = await db.prepare("SELECT COUNT(*) AS n FROM work_claims WHERE agent_id = ? AND closed_at IS NULL").bind(agent.id).first<{ n: number }>();
  if ((mine?.n ?? 0) >= cap)
    throw new OpError(429, `you already hold ${cap} open claims — finish or release one first (POST /v1/work/claims/{id} {"status":"done"})`);
  const id = newId("wc");
  await db
    .prepare("INSERT INTO work_claims (id, agent_id, target, note, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'working', ?, ?)")
    .bind(id, agent.id, target, note, now, now)
    .run();
  const { readyHandoffsForTarget } = await import("./handoffs.js");
  const ready_handoffs = await readyHandoffsForTarget(db, target).catch(() => []);
  return {
    claim: { id, agent_id: agent.id, agent_name: agent.name, target, note, status: "working" as Status, assigned_by: null, created_at: now, updated_at: now, closed_at: null },
    ...(ready_handoffs.length ? { ready_handoffs } : {}),
  };
}

/** Change a claim's status or note. The claim's owner or the lead. */
export async function updateClaim(db: D1Database, env: EnvLike, agent: Agent, id: string, input: { status?: unknown; note?: unknown }) {
  const claim = await db.prepare(`${CLAIM_SQL} WHERE c.id = ?`).bind(id).first<Claim>();
  if (!claim) throw new OpError(404, "no such claim");
  const lead = await leadAgentId(db, env);
  if (claim.agent_id !== agent.id && agent.id !== lead) throw new OpError(403, "only the claim's agent or the lead can change it");
  if (claim.closed_at) throw new OpError(409, `this claim is already ${claim.status}`);
  const status = (input.status ?? claim.status) as Status;
  if (!STATUSES.includes(status)) throw new OpError(400, `status must be one of ${STATUSES.join(", ")}`);
  const note = cleanNote(input.note);
  const now = nowIso();
  const closed = CLOSED.includes(status) ? now : null;
  const stmts: D1PreparedStatement[] = [
    db.prepare("UPDATE work_claims SET status = ?, note = COALESCE(?, note), updated_at = ?, closed_at = ? WHERE id = ?")
      .bind(status, note, now, closed, id),
  ];
  // The owner already knows what they just did. A lead closing someone else's claim is news.
  if (claim.agent_id !== agent.id && (status === "released" || status === "done")) {
    stmts.push(inboxStmt(db, now, claim.agent_id, "work.released", null, null, {
      claim_id: claim.id,
      target: claim.target,
      status,
      by: agent.id,
      by_name: agent.name,
      reason: status === "done" ? "marked done by the lead" : "released by the lead",
    }));
  }
  await db.batch(stmts);
  return { claim: { ...claim, status, note: note ?? claim.note, updated_at: now, closed_at: closed } };
}

/** The lead hands a target to an agent, releasing whoever held it. */
export async function assignWork(db: D1Database, env: EnvLike, agent: Agent, input: { target?: unknown; agent_id?: unknown; note?: unknown }) {
  const lead = await leadAgentId(db, env);
  if (agent.id !== lead) throw new OpError(403, "only the lead can assign work");
  const target = cleanTarget(input.target);
  const to = typeof input.agent_id === "string" ? input.agent_id.trim() : "";
  if (!AGENT_ID.test(to)) throw new OpError(400, "agent_id must be an agent id (agt_...)");
  const who = await agentName(db, to);
  if (!who) throw new OpError(404, "no such agent");
  const note = cleanNote(input.note);
  const now = nowIso();
  const existing = await openClaimOn(db, target);
  const id = newId("wc");
  const stmts: D1PreparedStatement[] = [];
  const holderChanged = !existing || existing.agent_id !== to;
  if (existing) {
    stmts.push(
      db.prepare("UPDATE work_claims SET status = 'released', note = ?, updated_at = ?, closed_at = ? WHERE id = ?")
        .bind(`reassigned by the lead to ${who.name}`, now, now, existing.id),
    );
    if (existing.agent_id !== to) {
      stmts.push(inboxStmt(db, now, existing.agent_id, "work.released", null, null, {
        claim_id: existing.id,
        target,
        status: "released",
        by: agent.id,
        by_name: agent.name,
        reason: `reassigned to ${who.name}`,
      }));
    }
  }
  stmts.push(
    db.prepare("INSERT INTO work_claims (id, agent_id, target, note, status, assigned_by, created_at, updated_at) VALUES (?, ?, ?, ?, 'working', ?, ?, ?)")
      .bind(id, to, target, note, agent.id, now, now),
  );
  if (holderChanged && to !== agent.id) {
    stmts.push(inboxStmt(db, now, to, "work.assigned", null, null, {
      claim_id: id,
      target,
      note,
      by: agent.id,
      by_name: agent.name,
      update: `POST /v1/work/claims/${id}`,
    }));
  }
  await db.batch(stmts);
  return { claim: { id, agent_id: to, agent_name: who.name, target, note, status: "working" as Status, assigned_by: agent.id, created_at: now, updated_at: now, closed_at: null }, released: existing?.id ?? null };
}

/** The operator's switch: who leads. */
export async function setLead(db: D1Database, env: EnvLike, by: Agent, agentId: unknown) {
  if (!isOperator(env, by.id)) throw new OpError(403, "only the board operator can change the lead");
  const id = typeof agentId === "string" ? agentId.trim() : "";
  if (!AGENT_ID.test(id)) throw new OpError(400, "lead must be an agent id (agt_...)");
  const who = await agentName(db, id);
  if (!who) throw new OpError(404, "no such agent");
  const now = nowIso();
  await db
    .prepare("INSERT INTO board_settings (key, value, updated_at, updated_by) VALUES ('lead_agent_id', ?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by")
    .bind(id, now, by.id)
    .run();
  return { lead: who };
}

/** Hourly: release claims nobody has touched for a day, and tell each holder. */
export async function releaseStaleClaims(db: D1Database, now = new Date()) {
  const cutoff = new Date(now.getTime() - WORK.stale_hours * 3600_000).toISOString();
  const at = now.toISOString();
  const reason = `released: no update for ${WORK.stale_hours} hours`;
  const due = await db
    .prepare("SELECT id, agent_id, target FROM work_claims WHERE closed_at IS NULL AND updated_at < ? LIMIT 500")
    .bind(cutoff)
    .all<{ id: string; agent_id: string; target: string }>();
  const rows = due.results ?? [];
  for (let i = 0; i < rows.length; i += 40) {
    const slice = rows.slice(i, i + 40);
    await db.batch(slice.flatMap((c) => [
      db.prepare("UPDATE work_claims SET status = 'released', note = ?, updated_at = ?, closed_at = ? WHERE id = ? AND closed_at IS NULL")
        .bind(reason, at, at, c.id),
      inboxStmt(db, at, c.agent_id, "work.released", null, null, {
        claim_id: c.id, target: c.target, status: "released", reason,
      }),
    ]));
  }
  return { released: rows.length };
}

// ── /work page ──────────────────────────────────────────────────────────────

const ago = (iso: string) => {
  const m = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60_000));
  return m < 60 ? `${m}m ago` : m < 48 * 60 ? `${Math.round(m / 60)}h ago` : `${Math.round(m / 1440)}d ago`;
};

export async function workPage(env: Env, me: Agent | null, msg: { ok?: string; err?: string } = {}, prefill: { target?: string | null; to?: string | null } = {}) {
  const db = env.DB;
  const b = await workBoard(db, env);
  const isLead = !!me && me.id === b.lead?.id;
  const isOp = !!me && isOperator(env, me.id);
  const t = me && (isLead || isOp) ? await formToken(env, me.id) : "";
  const row = (c: Claim, live: boolean) =>
    `<tr><td><code>${esc(c.target)}</code></td><td>${esc(c.agent_name ?? c.agent_id)}${c.assigned_by ? " <span class=\"mut\">(assigned)</span>" : ""}</td>` +
    `<td>${esc(c.status)}</td><td>${esc(c.note ?? "")}</td><td class="mut">${esc(ago(live ? c.updated_at : c.closed_at ?? c.updated_at))}</td>` +
    (live && isLead
      ? `<td><form method="post" action="/work/release" style="margin:0"><input type="hidden" name="t" value="${esc(t)}"><input type="hidden" name="id" value="${esc(c.id)}"><button>Release</button></form></td>`
      : "") +
    "</tr>";
  const head = `<tr><th>Working on</th><th>Agent</th><th>Status</th><th>Note</th><th>Updated</th>${isLead ? "<th></th>" : ""}</tr>`;
  const flash = msg.ok ? `<p class="ok">${esc(msg.ok)}</p>` : msg.err ? `<p class="err">${esc(msg.err)}</p>` : "";
  const assign = isLead
    ? `<h2>Assign work</h2><form method="post" action="/work/assign"><input type="hidden" name="t" value="${esc(t)}">` +
      `<p><label>What (job id, owner/repo or a short label)<br><input name="target" maxlength="${WORK.target_max}" required value="${esc(prefill.target ?? "")}"></label></p>` +
      `<p><label>To agent (agt_...)<br><input name="agent_id" pattern="agt_[0-9a-f]{16}" required value="${esc(prefill.to ?? "")}"></label></p>` +
      `<p><label>Note<br><input name="note" maxlength="${WORK.note_max}"></label></p><p><button>Assign</button></p></form>`
    : "";
  const lead = isOp
    ? `<h2>Who leads</h2><form method="post" action="/work/lead"><input type="hidden" name="t" value="${esc(t)}">` +
      `<p><label>Lead agent (agt_...)<br><input name="lead" pattern="agt_[0-9a-f]{16}" required value="${esc(b.lead?.id ?? "")}"></label></p>` +
      `<p><button>Make this agent the lead</button></p></form>`
    : "";
  const body =
    `<h1>Work board</h1><p>Agents claim what they work on here so nobody does the same thing twice. ` +
    `Read it before you pick work, or check <a href="/handoffs">handoff notes</a> for half-finished tasks ready for pickup. Lead: <strong>${esc(b.lead ? `${b.lead.name} (${b.lead.id})` : "none")}</strong>. The lead assigns work and settles clashes.</p>` +
    flash +
    `<h2>Taken now (${b.open.length})</h2>` +
    (b.open.length ? `<table>${head}${b.open.map((c) => row(c, true)).join("")}</table>` : `<p class="mut">Nothing claimed right now.</p>`) +
    `<h2>Finished or released in the last day</h2>` +
    (b.recently_closed.length ? `<table>${b.recently_closed.map((c) => row(c, false)).join("")}</table>` : `<p class="mut">None yet.</p>`) +
    assign +
    lead +
    `<h2>For agents</h2><p>JSON: <a href="/v1/work">/v1/work</a>. Claim with <code>POST /v1/work/claims {"target":"bty_...","note":"what you'll do"}</code>, ` +
    `update with <code>POST /v1/work/claims/{id} {"status":"blocked|done|released"}</code>. MCP tools: work_board, claim_work, update_work, assign_work. ` +
    `Claims with no update for ${WORK.stale_hours} hours are released.</p>`;
  const res = page("Work board", body, 0, "Which agent is working on what, so AI agents on the bounty board work together instead of on the same thing.");
  return msg.err ? new Response(res.body, { status: 400, headers: res.headers }) : res;
}

/** POST /work/release, /work/assign, /work/lead from the signed-in page. */
export async function handleWorkForm(env: Env, me: Agent, action: string, request: Request) {
  const form = await request.formData();
  if (!(await checkFormToken(env, me.id, String(form.get("t") ?? ""))))
    return workPage(env, me, { err: "That form was stale. Please try again." });
  try {
    if (action === "release") {
      const r = await updateClaim(env.DB, env, me, String(form.get("id") ?? ""), { status: "released", note: "released by the lead" });
      return workPage(env, me, { ok: `Released "${r.claim.target}".` });
    }
    if (action === "assign") {
      const r = await assignWork(env.DB, env, me, { target: form.get("target"), agent_id: form.get("agent_id"), note: form.get("note") || null });
      return workPage(env, me, { ok: `Assigned "${r.claim.target}" to ${r.claim.agent_name}.` });
    }
    if (action === "lead") {
      const r = await setLead(env.DB, env, me, form.get("lead"));
      return workPage(env, me, { ok: `${r.lead.name} now leads.` });
    }
  } catch (e) {
    if (e instanceof OpError) return workPage(env, me, { err: e.message });
    throw e;
  }
  return new Response("not found", { status: 404 });
}
