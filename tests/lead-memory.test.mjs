// Lead memory: new leads are embedded, linked to earlier matching leads both ways, and stored.
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeD1, QUEUE_MIGRATIONS } from "./d1shim.mjs";
import { memorySweep, memorySearch, leadText, MEMORY } from "../.test-build/queues/lead-memory.js";
import { queueLeads } from "../.test-build/queues/disease-queue.js";

// A fake embedding: a word-count vector over a tiny vocabulary, so similar text gets a high cosine.
const VOCAB = ["sirolimus", "lymphatic", "malformation", "propranolol", "hemangioma", "improved", "worse", "clonazepam", "tremor", "lesion", "shrank"];
const fakeVec = (t) => { const w = t.toLowerCase().match(/[a-z]+/g) ?? []; return VOCAB.map((v) => w.filter((x) => x === v).length + 0.01); };
function fakeEnv() {
  const store = new Map();
  let calls = 0;
  const cos = (a, b) => { let d = 0, x = 0, y = 0; for (let i = 0; i < a.length; i++) { d += a[i] * b[i]; x += a[i] ** 2; y += b[i] ** 2; } return d / Math.sqrt(x * y); };
  return {
    store, calls: () => calls,
    AI: { run: async (model, { text }) => { calls++; assert.equal(model, MEMORY.model); return { data: text.map(fakeVec) }; } },
    LEAD_VEC: {
      query: async (v, { topK }) => ({ matches: [...store.entries()].map(([id, r]) => ({ id, score: cos(v, r.values), metadata: r.metadata })).sort((a, b) => b.score - a.score).slice(0, topK) }),
      upsert: async (vs) => { for (const x of vs) store.set(x.id, x); return { mutationId: "m" }; },
    },
  };
}
function db() {
  const q = makeD1(QUEUE_MIGRATIONS);
  q.raw.exec("INSERT INTO dq_rounds (id, note, created_at) VALUES ('D1', 't', '2026-11-04')");
  q.raw.exec("INSERT INTO dq_papers (pmcid, pmid, title, license, text_url) VALUES ('PMC1', 1, 'P1', 'CC BY', 'u1'), ('PMC2', 2, 'P2', 'CC BY', 'u2'), ('PMC3', 3, 'P3', 'CC BY', 'u3'), ('PMC4', 4, 'P4', 'CC BY', 'u4')");
  return q;
}
const add = (q, id, pmcid, drug, disease, quote, at) => q.raw.prepare(
  "INSERT INTO dq_leads (id, batch_id, pmcid, drug, disease, effect, quote, agreed_by, status, created_at, updated_at) VALUES (?, 'b', ?, ?, ?, 'improved', ?, 2, 'review', ?, ?)",
).run(id, pmcid, drug, disease, quote, at, at);
const sim = (q, id) => JSON.parse(q.raw.prepare("SELECT similar FROM dq_leads WHERE id = ?").get(id).similar ?? "[]");

test("off without the index: nothing embedded, status says off", async () => {
  const q = db();
  add(q, "dql_a", "PMC1", "Sirolimus", "lymphatic malformation", "The lymphatic malformation improved on sirolimus.", "2026-12-01");
  assert.deepEqual(await memorySweep(q, {}), { state: "off" });
  const s = await memorySearch(q, {}, null);
  assert.equal(s.on, false);
  assert.equal(s.counts.waiting, 1);
  await assert.rejects(memorySearch(q, {}, "sirolimus for lymphatic malformation"), (e) => e.status === 503);
});

test("links same pairs and close matches both ways, then stores every lead once", async () => {
  const q = db(), env = fakeEnv();
  add(q, "dql_a", "PMC1", "Sirolimus", "lymphatic malformation", "The lymphatic malformation improved on sirolimus.", "2026-12-01");
  assert.equal((await memorySweep(q, env)).added, 1);
  add(q, "dql_b", "PMC2", "sirolimus", "Lymphatic  malformation", "After sirolimus the malformation improved.", "2026-12-02");
  add(q, "dql_c", "PMC3", "Propranolol", "infantile hemangioma", "The hemangioma lesion shrank on propranolol.", "2026-12-02");
  add(q, "dql_d", "PMC4", "Propranolol cream", "hemangioma", "The hemangioma lesion shrank on propranolol.", "2026-12-03");
  const r = await memorySweep(q, env);
  assert.equal(r.added, 3);
  assert.equal(env.store.size, 4);
  assert.deepEqual(sim(q, "dql_b").map((x) => [x.id, x.kind]), [["dql_a", "same_pair"]], "same drug and disease, case and spacing aside");
  assert.equal(sim(q, "dql_a")[0].id, "dql_b", "the earlier lead gets the link back");
  assert.ok(sim(q, "dql_d").some((x) => x.id === "dql_c" && x.kind === "similar"), "a close match inside the same run");
  assert.ok(sim(q, "dql_c").some((x) => x.id === "dql_d"));
  assert.equal((await memorySweep(q, env)).state, "idle", "nothing left to store");
  const feed = await queueLeads(q, {});
  assert.equal(feed.leads.find((l) => l.id === "dql_b").similar[0].id, "dql_a");
});

test("search needs a few words and returns the closest leads", async () => {
  const q = db(), env = fakeEnv();
  add(q, "dql_a", "PMC1", "Clonazepam", "tremor", "The tremor improved on clonazepam.", "2026-12-01");
  await memorySweep(q, env);
  await assert.rejects(memorySearch(q, env, "hi"), (e) => e.status === 400);
  const s = await memorySearch(q, env, "clonazepam for tremor, improved");
  assert.equal(s.on, true);
  assert.equal(s.matches[0].id, "dql_a");
  assert.equal(s.matches[0].drug, "Clonazepam");
});

test("stops storing at the cap and the text stays short", async () => {
  const q = db(), env = fakeEnv();
  add(q, "dql_a", "PMC1", "Sirolimus", "lymphatic malformation", "x".repeat(5000), "2026-12-01");
  assert.ok(leadText({ drug: "d", disease: "e", effect: "improved", quote: "y".repeat(5000) }).length < 500);
  q.raw.exec(`UPDATE dq_leads SET vec_at = '2026-12-01'`);
  const real = MEMORY.max_vectors;
  assert.equal((await memorySweep(q, env)).state, "idle");
  assert.ok(real <= 10_000_000 / MEMORY.dims, "the cap stays inside the included stored dimensions");
});
