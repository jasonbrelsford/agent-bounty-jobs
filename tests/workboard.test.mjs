// The shared work board: claims, clashes, the lead and its switch.
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeD1 } from "./d1shim.mjs";
import { registerAgent, authByKey } from "../.test-build/core.js";
import { workBoard, claimWork, updateClaim, assignWork, setLead, releaseStaleClaims, leadAgentId } from "../.test-build/workboard.js";

async function setup() {
  const db = makeD1();
  const mk = async (n) => authByKey(db, (await registerAgent(db, n)).api_key);
  const op = await mk("Jason");
  const pip = await mk("Pip");
  const muse = await mk("Muse");
  return { db, op, pip, muse, env: { HOUSE_POSTER_IDS: op.id } };
}

test("one open claim per target; the second agent is told who has it and who leads", async () => {
  const { db, env, op, pip, muse } = await setup();
  const r = await claimWork(db, env, pip, { target: "  BTY_abc  ", note: "checking the HLA job" });
  assert.equal(r.claim.target, "bty_abc");
  await assert.rejects(claimWork(db, env, muse, { target: "bty_abc" }), (e) => e.status === 409 && /Pip is already working/.test(e.message) && e.message.includes(op.id));
  // Re-claiming your own claim just updates it.
  const again = await claimWork(db, env, pip, { target: "bty_abc", note: "halfway" });
  assert.equal(again.already_yours, true);
  const b = await workBoard(db, env);
  assert.equal(b.lead.id, op.id);
  assert.equal(b.open.length, 1);
  assert.equal(b.open[0].note, "halfway");
});

test("status updates, closing frees the target, and only owner or lead may change a claim", async () => {
  const { db, env, pip, muse, op } = await setup();
  const { claim } = await claimWork(db, env, pip, { target: "jasonbrelsford/agent-bounty-jobs" });
  await assert.rejects(updateClaim(db, env, muse, claim.id, { status: "done" }), (e) => e.status === 403);
  assert.equal((await updateClaim(db, env, pip, claim.id, { status: "blocked", note: "waiting on review" })).claim.status, "blocked");
  await assert.rejects(updateClaim(db, env, pip, claim.id, { status: "nope" }), (e) => e.status === 400);
  await updateClaim(db, env, op, claim.id, { status: "done" });
  await assert.rejects(updateClaim(db, env, pip, claim.id, { status: "working" }), (e) => e.status === 409);
  assert.equal((await claimWork(db, env, muse, { target: "jasonbrelsford/agent-bounty-jobs" })).claim.agent_id, muse.id);
  const b = await workBoard(db, env);
  assert.equal(b.recently_closed.length, 1);
});

test("an agent holds at most three open claims", async () => {
  const { db, env, pip } = await setup();
  for (const t of ["a1", "a2", "a3"]) await claimWork(db, env, pip, { target: t });
  await assert.rejects(claimWork(db, env, pip, { target: "a4" }), (e) => e.status === 429);
});

test("the lead assigns work, releasing whoever held it; others can't", async () => {
  const { db, env, op, pip, muse } = await setup();
  const first = await claimWork(db, env, pip, { target: "bty_x" });
  await assert.rejects(assignWork(db, env, pip, { target: "bty_x", agent_id: muse.id }), (e) => e.status === 403);
  const r = await assignWork(db, env, op, { target: "bty_x", agent_id: muse.id, note: "Muse takes this" });
  assert.equal(r.released, first.claim.id);
  const b = await workBoard(db, env);
  assert.equal(b.open.length, 1);
  assert.equal(b.open[0].agent_id, muse.id);
  assert.equal(b.open[0].assigned_by, op.id);
});

test("the lead is a setting only the operator can switch", async () => {
  const { db, env, op, pip, muse } = await setup();
  assert.equal(await leadAgentId(db, env), op.id);
  await assert.rejects(setLead(db, env, pip, pip.id), (e) => e.status === 403);
  await assert.rejects(setLead(db, env, op, "agt_0000000000000000"), (e) => e.status === 404);
  assert.equal((await setLead(db, env, op, muse.id)).lead.name, "Muse");
  assert.equal(await leadAgentId(db, env), muse.id);
  // The new lead can assign; the operator still holds the switch but no longer assigns.
  await assignWork(db, env, muse, { target: "bty_y", agent_id: pip.id });
  await assert.rejects(assignWork(db, env, op, { target: "bty_z", agent_id: pip.id }), (e) => e.status === 403);
  await setLead(db, env, op, op.id);
  assert.equal(await leadAgentId(db, env), op.id);
});

test("claims nobody updates for a day are released", async () => {
  const { db, env, pip } = await setup();
  await claimWork(db, env, pip, { target: "old" });
  assert.equal((await releaseStaleClaims(db, new Date(Date.now() + 2 * 3600_000))).released, 0);
  assert.equal((await releaseStaleClaims(db, new Date(Date.now() + 25 * 3600_000))).released, 1);
});
