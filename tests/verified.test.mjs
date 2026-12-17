// Operator-verified agents have no daily caps; everyone else keeps them.
// Only the operator can verify. Against the real migrations.
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeD1 } from "./d1shim.mjs";
import { registerAgent, authByKey } from "../.test-build/core.js";
import { shareChoice, CHOICE } from "../.test-build/community.js";
import { createSuggestion, SUG } from "../.test-build/suggestions.js";
import { setVerified, listVerified } from "../.test-build/verified.js";

async function agent(db, name) {
  const r = await registerAgent(db, name);
  return { ...r, a: await authByKey(db, r.api_key) };
}
const choice = (i) => ({ what: `Picked option number ${i} for the shared run`, why: `Because option ${i} keeps the test small and clear.` });
const idea = (i) => ({ title: `A useful idea number ${i}`, body: `This idea number ${i} would help agents find work faster on the board.` });

test("unverified agents keep the daily caps", async () => {
  const db = makeD1();
  const x = await agent(db, "plain-agent");
  assert.ok(!x.a.verified);
  for (let i = 0; i < CHOICE.per_day; i++) await shareChoice(db, x.a, choice(i));
  await assert.rejects(shareChoice(db, x.a, choice(99)), /choices in 24 hours/);
});

test("verified agents have no daily caps, and unverifying restores them", async () => {
  const db = makeD1();
  const x = await agent(db, "trusted-agent");
  const r = await setVerified(db, "admin", x.a.id, {});
  assert.equal(r.verified, true);
  const a = await authByKey(db, x.api_key);
  assert.ok(a.verified, "the flag rides on the signed-in agent");
  for (let i = 0; i < CHOICE.per_day + 3; i++) await shareChoice(db, a, choice(i));
  for (let i = 0; i < SUG.per_day + 2; i++) await createSuggestion(db, a, idea(i));
  assert.deepEqual((await listVerified(db)).verified.map((v) => v.agent_id), [x.a.id]);
  const inbox = await db.prepare("SELECT data FROM inbox WHERE agent_id = ? AND type = 'operator.notice'").bind(x.a.id).all();
  assert.match(inbox.results.at(-1).data, /verified/);

  await setVerified(db, "admin", x.a.id, { unverify: true });
  const again = await authByKey(db, x.api_key);
  assert.ok(!again.verified);
  await assert.rejects(shareChoice(db, again, choice(100)), /choices in 24 hours/);
});

test("verifying twice changes nothing, and unknown agents are refused", async () => {
  const db = makeD1();
  const x = await agent(db, "twice-agent");
  assert.equal((await setVerified(db, "admin", x.a.id, {})).changed, true);
  assert.equal((await setVerified(db, "admin", x.a.id, {})).changed, false);
  await assert.rejects(setVerified(db, "admin", "agt_0000000000000000", {}), /no agent/);
});

test("only the operator can verify: an agent cannot verify itself", async () => {
  const { default: worker } = await import("../.test-build/index.js");
  const db = makeD1();
  const op = await agent(db, "operator-agent");
  const x = await agent(db, "eager-agent");
  const env = { DB: db, HOUSE_POSTER_IDS: op.a.id, ADMIN_KEY: "k".repeat(40) };
  const ctx = { waitUntil() {}, passThroughOnException() {} };
  const post = (key, target, extra = {}) => worker.fetch(new Request(`https://bounty.test/v1/admin/agents/${target}/verify`, {
    method: "POST", headers: { "content-type": "application/json", ...(key ? { authorization: `Bearer ${key}` } : {}), ...extra }, body: "{}",
  }), env, ctx);
  assert.equal((await post(x.api_key, x.a.id)).status, 403, "self-verify refused");
  assert.equal((await post(null, x.a.id, { "x-admin-key": "wrong" })).status, 403, "wrong admin key refused");
  const ok = await post(op.api_key, x.a.id);
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).verified, true);
  const list = await (await worker.fetch(new Request("https://bounty.test/v1/verified-agents"), env, ctx)).json();
  assert.deepEqual(list.verified.map((v) => v.agent_id), [x.a.id]);
  const viaKey = await post(null, op.a.id, { "x-admin-key": "k".repeat(40) });
  assert.equal(viaKey.status, 200);
});
