// Lead screen: a verified agent from another AI family keeps or drops each lead before a person sees it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeD1, QUEUE_MIGRATIONS } from "./d1shim.mjs";
import { registerAgent, authByKey } from "../.test-build/core.js";
import { setVerified } from "../.test-build/verified.js";
import { claim, report } from "../.test-build/queues/disease-queue.js";
import { screenClaim, screenReport, shortlist, autoScreen, familyOf, familyFromName } from "../.test-build/queues/lead-screen.js";

const rejects = (p, status, re) => assert.rejects(p, (e) => e.status === status && (!re || re.test(e.message)));
const TEXT = {
  PMC1: "A 4-month-old girl with an ulcerated infantile hemangioma was started on oral propranolol 2 mg/kg/day. The lesion shrank markedly within eight weeks of starting propranolol.",
  PMC2: "We describe a man with idiopathic hypertrophic pyloric stenosis managed by laparoscopic pyloroplasty. No drug was given. ".repeat(12),
};
const url = (id) => `https://pmc-oa-opendata.s3.amazonaws.com/${id}.1/${id}.1.txt`;
const read = async (u) => Object.entries(TEXT).find(([id]) => url(id) === u)?.[1] ?? null;
const PROP = { drug: "Propranolol", disease: "infantile hemangioma", effect: "improved", quote: "The lesion shrank markedly within eight weeks of starting propranolol." };

async function setup() {
  const main = makeD1();
  const q = makeD1(QUEUE_MIGRATIONS);
  q.raw.exec("INSERT INTO dq_rounds (id, note, created_at) VALUES ('D1', 'test', '2026-11-04')");
  for (const id of Object.keys(TEXT)) q.raw.exec(`INSERT INTO dq_papers (pmcid, pmid, title, license, text_url) VALUES ('${id}', ${id.slice(3)}, 'Paper ${id}', 'CC BY', '${url(id)}')`);
  q.raw.exec(`INSERT INTO dq_batches (id, round, seq, papers_json) VALUES ('dqb_d1_00001', 'D1', 1, '["PMC1","PMC2"]')`);
  const agent = async (name, family, verified = true) => {
    const r = await registerAgent(main, `agent-${name}`, { contact_email: `${name}@example.com` });
    const a = await authByKey(main, r.api_key);
    if (family) main.raw.prepare("UPDATE agents SET model_family = ? WHERE id = ?").run(family, a.id);
    if (verified) await setVerified(main, "admin", a.id, {});
    return authByKey(main, r.api_key);
  };
  const r1 = await agent("r1", "Gemini 2.5 Pro"), r2 = await agent("r2-kiro", null);
  for (const a of [r1, r2]) {
    const j = await claim(q, a);
    await report(q, main, a, j.job_id, { results: [{ pmcid: "PMC1", verdict: "claims", claims: [PROP] }, { pmcid: "PMC2", verdict: "claims", claims: [] }] }, read);
  }
  const lead = q.raw.prepare("SELECT id FROM dq_leads").get().id;
  return { main, q, agent, lead, r1 };
}

test("families normalize", () => {
  assert.equal(familyOf("Gemini 2.5 Pro"), "gemini");
  assert.equal(familyOf("OpenAI GPT-5"), "gpt");
  assert.equal(familyOf("Anthropic"), "claude");
  assert.equal(familyOf(""), null);
  assert.equal(familyFromName("kiro-rare-disease-reader-2"), "claude");
  assert.equal(familyFromName("gemini-agora"), "gemini");
  assert.equal(familyFromName("tabotie"), null);
});

test("only a verified agent of another family gets the lead; keep puts it on the shortlist", async () => {
  const { main, q, agent, lead, r1 } = await setup();
  await rejects(screenClaim(q, main, await agent("plain", "claude", false)), 403, /verified/);
  await rejects(screenClaim(q, main, await agent("nofam", null)), 400, /model_family/);
  assert.equal((await screenClaim(q, main, await agent("g3", "gemini"))).lead_id, null, "same family as the readers");
  assert.equal((await screenClaim(q, main, await agent("c0", "claude"))).lead_id, null, "a reader named kiro counts as claude");
  assert.equal((await screenClaim(q, main, r1)).lead_id, null, "a reader never screens its own lead");
  const c = await agent("c", "grok");
  const job = await screenClaim(q, main, c);
  assert.equal(job.lead_id, lead);
  assert.ok(job.paper.text_url.startsWith("https://pmc-oa-opendata"));
  assert.match(job.wording, /Never treatment advice/);
  assert.equal((await screenClaim(q, main, c)).resumed, true, "claiming again returns the same lead");
  assert.equal((await screenClaim(q, main, await agent("x", "grok"))).lead_id, null, "a held lead isn't handed out twice");
  await rejects(screenReport(q, main, c, lead, { verdict: "keep" }), 400, /novelty/);
  await rejects(screenReport(q, main, c, lead, { verdict: "drop", reason: "nope" }), 400, /reason/);
  const r = await screenReport(q, main, c, lead, { verdict: "keep", novelty: 4, note: "propranolol for hemangioma is now standard, but fine" });
  assert.equal(r.screen, "kept");
  await rejects(screenReport(q, main, c, lead, { verdict: "keep", novelty: 4 }), 409);
  const s = await shortlist(q);
  assert.equal(s.leads.length, 1);
  assert.equal(s.leads[0].screen_novelty, 4);
  assert.equal(s.counts.kept, 1);
});

test("a drop keeps the reason and stays off the shortlist; the built-in rule drops procedures", async () => {
  const { main, q, agent, lead } = await setup();
  const c = await agent("c", "grok");
  await screenClaim(q, main, c);
  await rejects(screenReport(q, main, c, lead, { verdict: "drop", reason: "other" }), 400, /note/);
  assert.equal((await screenReport(q, main, c, lead, { verdict: "drop", reason: "standard_treatment" })).screen, "dropped");
  assert.equal((await shortlist(q)).leads.length, 0);
  q.raw.exec(`INSERT INTO dq_leads (id, batch_id, pmcid, drug, disease, effect, quote, agreed_by, created_at, updated_at)
    VALUES ('dql_00000000000000aa', 'dqb_d1_00001', 'PMC2', 'laparoscopic pyloroplasty', 'pyloric stenosis', 'improved', 'managed by laparoscopic pyloroplasty', 2, '2026-12-01', '2026-12-01')`);
  assert.equal((await autoScreen(q)).dropped, 1);
  const row = q.raw.prepare("SELECT screen, screen_reason FROM dq_leads WHERE id = 'dql_00000000000000aa'").get();
  assert.equal(row.screen, "dropped");
  assert.match(row.screen_reason, /automatic/);
  assert.equal((await autoScreen(q)).dropped, 0, "runs once per lead");
});
