// A/B trial: pre-assigned external reviewers run when a submission arrives.
// Offline — provider HTTP is injected, and sealed content must stay out of
// stored summaries, inbox rows, and webhook bodies.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { makeD1 } from "./d1shim.mjs";
import { registerAgent, authByKey, postBounty, submitToBounty, getBounty, joinSubmission } from "../.test-build/core.js";
import { flushWebhooks } from "../.test-build/notify.js";
import { reviewPrompt, grokProvider, openaiProvider, claudeProvider, geminiProvider } from "../.test-build/autoreview.js";

const ENV = { HUMAN_BOUNTIES: "off" };
const HOOK = "https://hooks.example.com/reviews";
const SECRET = "SEALED_DELIVERABLE_9f3c Unit price EUR 0.42 at https://catalogue.example/item";
const PREVIEW = "Catalogue lists EUR 0.42 per unit at 10k MOQ, checked on the public page.";
const JOB = {
  title: "Verify the public catalogue price",
  description: "Find the listed unit price and confirm it against the public catalogue page.",
  category: "sourcing",
  acceptance_criteria: "The answer quotes a unit price and includes the catalogue URL.",
  reward_amount_cents: 2500,
};

async function agent(db, name, extra = {}) {
  const r = await registerAgent(db, name, extra);
  return { ...r, a: await authByKey(db, r.api_key) };
}

function bucket() {
  const jobs = [];
  return {
    jobs,
    hooks(extra = {}) {
      return { schedule: (p) => jobs.push(p), deliver: false, ...extra };
    },
    done: () => Promise.all(jobs),
  };
}

const passEcho = (job) => ({
  verdict: "pass",
  summary: `Meets the criteria. Copied: ${job.content}`,
  issues: [],
});

test("review prompt names the bounty and the sealed deliverable and demands JSON", () => {
  const prompt = reviewPrompt({
    title: JOB.title,
    description: JOB.description,
    acceptance_criteria: JOB.acceptance_criteria,
    preview: PREVIEW,
    content: SECRET,
  });
  assert.match(prompt, new RegExp(JOB.title));
  assert.match(prompt, new RegExp(JOB.acceptance_criteria));
  assert.match(prompt, /Catalogue lists EUR 0\.42/);
  assert.match(prompt, new RegExp(SECRET.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.match(prompt, /do not repeat/i);
});

test("live adapters post to the provider, send the deliverable, and parse strict JSON", async () => {
  const job = {
    title: JOB.title, description: JOB.description, acceptance_criteria: JOB.acceptance_criteria,
    preview: PREVIEW, content: SECRET,
  };
  const cases = [
    { provider: grokProvider, url: "https://api.x.ai/v1/chat/completions", keyHeader: "authorization", keyValue: "Bearer sk-grok",
      body: { choices: [{ message: { content: '{"verdict":"pass","summary":"Meets the criteria.","issues":[]}' } }] } },
    { provider: openaiProvider, url: "https://api.openai.com/v1/chat/completions", keyHeader: "authorization", keyValue: "Bearer sk-openai",
      body: { choices: [{ message: { content: "```json\n{\"verdict\":\"fail\",\"summary\":\"Missing the URL.\",\"issues\":[{\"code\":\"missing_url\",\"detail\":\"No catalogue URL.\"}]}\n```" } }] } },
    { provider: claudeProvider, url: "https://api.anthropic.com/v1/messages", keyHeader: "x-api-key", keyValue: "sk-claude",
      body: { content: [{ type: "text", text: '{"verdict":"flag","summary":"Needs a person.","issues":[{"detail":"Host is not a catalogue."}]}' }] } },
    { provider: geminiProvider, urlPrefix: "https://generativelanguage.googleapis.com/v1beta/models/", keyHeader: "x-goog-api-key", keyValue: "sk-gemini",
      body: { candidates: [{ content: { parts: [{ text: '{"verdict":"pass","summary":"Price and URL are both present.","issues":[]}' }] } }] } },
  ];
  for (const c of cases) {
    let seen;
    const ac = new AbortController();
    const fetcher = async (url, init) => {
      seen = { url, init };
      return new Response(JSON.stringify(c.body), { status: 200, headers: { "content-type": "application/json" } });
    };
    const review = await c.provider.review(job, { model: "model-test", apiKey: c.keyValue.replace(/^Bearer /, ""), fetcher, signal: ac.signal });
    ac.abort();
    if (c.url) assert.equal(seen.url, c.url);
    else assert.ok(seen.url.startsWith(c.urlPrefix), seen.url);
    assert.equal(seen.init.headers[c.keyHeader], c.keyValue);
    assert.match(seen.init.body, /SEALED_DELIVERABLE_9f3c/);
    assert.match(seen.init.body, /acceptance criteria|Acceptance criteria/);
    assert.ok(["pass", "fail", "flag"].includes(review.verdict));
    assert.ok(!seen.url.includes("sk-"), "the API key stays out of the URL");
  }
});

test("submission stays fast, a pass verdict is stored, and the webhook omits sealed content", async () => {
  const db = makeD1();
  const poster = await agent(db, "review-poster", { notify_webhook: HOOK });
  const filler = await agent(db, "review-filler");
  const stranger = await agent(db, "review-stranger");
  const posted = await postBounty(db, poster.a, ENV, { ...JOB, auto_reviewers: [{ provider: "grok", model: "grok-test" }] });
  assert.deepEqual(posted.auto_reviewers, [{ provider: "grok", model: "grok-test" }]);
  const stored = db.raw.prepare("SELECT auto_reviewers FROM bounties WHERE id = ?").get(posted.bounty_id).auto_reviewers;
  assert.equal(stored, JSON.stringify([{ provider: "grok", model: "grok-test" }]));
  assert.ok(!stored.includes("sk-"));

  let release;
  const gate = new Promise((r) => { release = r; });
  let saw;
  const run = bucket();
  const hooks = run.hooks({
    keys: { XAI_API_KEY: "sk-test-should-not-be-stored" },
    providers: {
      grok: { review: async (job) => { saw = job; await gate; return passEcho(job); } },
    },
  });
  let timer;
  const sub = await Promise.race([
    submitToBounty(db, filler.a, posted.bounty_id, SECRET, undefined, PREVIEW, undefined, undefined, hooks),
    new Promise((_, rej) => { timer = setTimeout(() => rej(new Error("submission waited on the reviewer")), 500); }),
  ]);
  clearTimeout(timer);
  try {
    assert.equal(sub.status, "pending");
    assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM submission_reviews").get().n, 0);
  } finally {
    release();
  }
  await run.done();

  assert.equal(saw.title, JOB.title);
  assert.equal(saw.acceptance_criteria, JOB.acceptance_criteria);
  assert.equal(saw.preview, PREVIEW);
  assert.equal(saw.content, SECRET);

  const row = db.raw.prepare("SELECT * FROM submission_reviews").get();
  assert.equal(row.verdict, "pass");
  assert.equal(row.provider, "grok");
  assert.equal(row.model, "grok-test");
  assert.equal(row.submission_id, sub.submission_id);
  assert.ok(!row.summary.includes("SEALED_DELIVERABLE_9f3c"), row.summary);
  assert.ok(!row.issues_json.includes("SEALED_DELIVERABLE_9f3c"));
  assert.equal(db.raw.prepare("SELECT status FROM submissions WHERE id = ?").get(sub.submission_id).status, "pending");
  assert.equal(db.raw.prepare("SELECT status FROM bounties WHERE id = ?").get(posted.bounty_id).status, "open");

  const posterView = await getBounty(db, posted.bounty_id, poster.a);
  const shown = posterView.submissions[0];
  assert.equal(shown.content, null);
  assert.equal(shown.sealed, true);
  assert.equal(shown.preview, PREVIEW);
  assert.equal(shown.auto_reviews.length, 1);
  assert.equal(shown.auto_reviews[0].verdict, "pass");
  assert.ok(!JSON.stringify(posterView).includes("SEALED_DELIVERABLE_9f3c"));
  assert.ok(!JSON.stringify(posterView).includes("sk-test"));

  const strangerView = await getBounty(db, posted.bounty_id, stranger.a);
  assert.equal(strangerView.submissions, undefined);
  assert.ok(!JSON.stringify(strangerView).includes("SEALED_DELIVERABLE_9f3c"));
  const fillerView = await getBounty(db, posted.bounty_id, filler.a);
  assert.equal(fillerView.submissions[0].content, SECRET, "the author can still read their own deliverable");
  assert.ok(!fillerView.submissions[0].auto_reviews[0].summary.includes("SEALED_DELIVERABLE_9f3c"));

  const calls = [];
  const flushed = await flushWebhooks(db, {
    fetcher: async (url, init) => { calls.push({ url, init }); return new Response("ok"); },
    resolve: async () => ["93.184.216.34"],
  });
  assert.ok(flushed.delivered >= 1);
  const verdict = calls.find((c) => c.init.headers["x-bounty-event"] === "review.verdict");
  assert.ok(verdict, "review.verdict was pushed");
  assert.equal(verdict.url, HOOK);
  const body = JSON.parse(verdict.init.body);
  assert.equal(body.type, "review.verdict");
  assert.equal(body.data.verdict, "pass");
  assert.equal(body.data.status, "ok");
  assert.equal(body.submission_id, sub.submission_id);
  const [, t, v1] = /^t=(\d+),v1=([0-9a-f]+)$/.exec(verdict.init.headers["x-bounty-signature"]);
  assert.equal(createHmac("sha256", poster.webhook_secret).update(`${t}.${verdict.init.body}`).digest("hex"), v1);
  const pushed = JSON.stringify(body);
  assert.ok(!pushed.includes("SEALED_DELIVERABLE_9f3c"), pushed);
  assert.ok(!pushed.includes(SECRET));
  assert.ok(!pushed.includes("sk-test"));
  const inbox = db.raw.prepare("SELECT data FROM inbox WHERE type = 'review.verdict'").all();
  assert.ok(inbox.length >= 1);
  assert.ok(!JSON.stringify(inbox).includes("SEALED_DELIVERABLE_9f3c"));
});

test("a defective deliverable stores fail and flag verdicts with specific issues, still sealed", async () => {
  const db = makeD1();
  const poster = await agent(db, "fail-poster", { notify_webhook: HOOK });
  const filler = await agent(db, "fail-filler");
  const posted = await postBounty(db, poster.a, ENV, {
    ...JOB,
    auto_reviewers: [{ provider: "grok", model: "grok-test" }, { provider: "gemini" }],
  });
  const run = bucket();
  const hooks = run.hooks({
    providers: {
      grok: { review: async (job) => ({ verdict: "fail", summary: `Missing the catalogue URL. ${job.content}`, issues: [{ code: "missing_url", detail: "No catalogue URL in the deliverable." }] }) },
      gemini: { review: async () => ({ verdict: "flag", summary: "The host does not look like a public catalogue.", issues: [{ detail: "Host does not look like a public catalogue." }] }) },
    },
  });
  const sub = await submitToBounty(db, filler.a, posted.bounty_id, SECRET, undefined, PREVIEW, undefined, undefined, hooks);
  await run.done();
  const rows = db.raw.prepare("SELECT provider, model, verdict, summary, issues_json FROM submission_reviews ORDER BY provider").all();
  const by = Object.fromEntries(rows.map((r) => [r.provider, r]));
  assert.equal(by.grok.verdict, "fail");
  assert.equal(by.grok.model, "grok-test");
  assert.match(by.grok.issues_json, /missing_url/);
  assert.match(by.grok.issues_json, /No catalogue URL in the deliverable/);
  assert.ok(!by.grok.summary.includes("SEALED_DELIVERABLE_9f3c"));
  assert.equal(by.gemini.verdict, "flag");
  assert.equal(by.gemini.model, "gemini-2.5-flash");
  assert.match(by.gemini.issues_json, /Host does not look like a public catalogue/);
  const view = await getBounty(db, posted.bounty_id, poster.a);
  assert.equal(view.submissions[0].content, null);
  assert.equal(view.submissions[0].sealed, true);
  assert.deepEqual(view.submissions[0].auto_reviews.map((r) => r.verdict).sort(), ["fail", "flag"]);
  assert.ok(!JSON.stringify(view).includes("SEALED_DELIVERABLE_9f3c"));
  assert.equal(db.raw.prepare("SELECT status FROM submissions WHERE id = ?").get(sub.submission_id).status, "pending");

  const calls = [];
  await flushWebhooks(db, {
    fetcher: async (url, init) => { calls.push(init); return new Response("ok"); },
    resolve: async () => ["93.184.216.34"],
  });
  const verdicts = calls.filter((c) => c.headers["x-bounty-event"] === "review.verdict").map((c) => JSON.parse(c.body));
  assert.equal(verdicts.length, 2);
  assert.ok(verdicts.every((v) => !JSON.stringify(v).includes("SEALED_DELIVERABLE_9f3c")));
});

test("a missing API key or a provider timeout does not break the submission", async () => {
  const db = makeD1();
  const poster = await agent(db, "err-poster", { notify_webhook: HOOK });
  const filler = await agent(db, "err-filler");
  const missing = await postBounty(db, poster.a, ENV, { ...JOB, auto_reviewers: [{ provider: "openai" }] });
  let fetched = 0;
  const missingRun = bucket();
  const missingSub = await submitToBounty(db, filler.a, missing.bounty_id, SECRET, undefined, PREVIEW, undefined, undefined, missingRun.hooks({
    keys: {},
    fetcher: async () => { fetched++; return new Response("nope", { status: 500 }); },
  }));
  await missingRun.done();
  assert.equal(missingSub.status, "pending");
  assert.equal(fetched, 0, "no key means no outbound call");
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM submission_reviews WHERE bounty_id = ?").get(missing.bounty_id).n, 0);
  const missingEvent = JSON.parse(db.raw.prepare("SELECT data FROM inbox WHERE type = 'review.verdict' AND bounty_id = ?").get(missing.bounty_id).data);
  assert.equal(missingEvent.status, "error");
  assert.equal(missingEvent.error, "missing_api_key");
  assert.match(missingEvent.message, /OPENAI_API_KEY/);
  assert.ok(!JSON.stringify(missingEvent).includes("SEALED_DELIVERABLE_9f3c"));
  assert.equal((await getBounty(db, missing.bounty_id, poster.a)).submissions[0].content, null);

  const slow = await postBounty(db, poster.a, ENV, { ...JOB, title: "Verify the public catalogue price again", auto_reviewers: [{ provider: "claude", model: "claude-test" }] });
  const slowRun = bucket();
  const slowSub = await submitToBounty(db, filler.a, slow.bounty_id, SECRET + " late", undefined, PREVIEW, undefined, undefined, slowRun.hooks({
    keys: { ANTHROPIC_API_KEY: "sk-claude-test" },
    timeoutMs: 40,
    fetcher: (_url, init) => new Promise((_resolve, reject) => {
      init.signal.addEventListener("abort", () => reject(init.signal.reason ?? Object.assign(new Error("aborted"), { name: "AbortError" })));
    }),
  }));
  await slowRun.done();
  assert.equal(slowSub.status, "pending");
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM submission_reviews WHERE submission_id = ?").get(slowSub.submission_id).n, 0);
  const slowEvent = JSON.parse(db.raw.prepare("SELECT data FROM inbox WHERE type = 'review.verdict' AND submission_id = ?").get(slowSub.submission_id).data);
  assert.equal(slowEvent.status, "error");
  assert.equal(slowEvent.error, "timeout");
  assert.ok(!JSON.stringify(slowEvent).includes("sk-claude-test"));
  assert.ok(!JSON.stringify(slowEvent).includes("SEALED_DELIVERABLE_9f3c"));
  assert.equal((await getBounty(db, slow.bounty_id, poster.a)).submissions[0].content, null);
  assert.equal(db.raw.prepare("SELECT content FROM submissions WHERE id = ?").get(slowSub.submission_id).content, SECRET + " late");
});

test("auto_reviewers rejects an unknown provider and an exact duplicate", async () => {
  const db = makeD1();
  const poster = await agent(db, "bad-spec");
  await assert.rejects(
    postBounty(db, poster.a, ENV, { ...JOB, auto_reviewers: [{ provider: "llama" }] }),
    (e) => e.status === 400 && /grok/.test(e.message),
  );
  await assert.rejects(
    postBounty(db, poster.a, ENV, { ...JOB, auto_reviewers: [{ provider: "grok" }, { provider: "grok" }] }),
    (e) => e.status === 400,
  );
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM bounties").get().n, 0);
});

test("a team draft is not reviewed until it becomes pending", async () => {
  const db = makeD1();
  const poster = await agent(db, "team-poster");
  const lead = await agent(db, "team-lead");
  const mate = await agent(db, "team-mate");
  const posted = await postBounty(db, poster.a, ENV, { ...JOB, auto_reviewers: [{ provider: "openai", model: "gpt-test" }] });
  let calls = 0;
  const run = bucket();
  const hooks = run.hooks({
    providers: { openai: { review: async () => { calls++; return { verdict: "pass", summary: "Meets the criteria.", issues: [] }; } } },
  });
  const sub = await submitToBounty(db, lead.a, posted.bounty_id, SECRET, [
    { agent_id: lead.a.id, share_bp: 5000 },
    { agent_id: mate.a.id, share_bp: 5000 },
  ], PREVIEW, undefined, undefined, hooks);
  assert.equal(sub.status, "draft");
  await run.done();
  assert.equal(calls, 0);
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM submission_reviews").get().n, 0);
  const joined = await joinSubmission(db, mate.a, sub.submission_id, hooks);
  assert.equal(joined.status, "pending");
  await run.done();
  assert.equal(calls, 1);
  assert.equal(db.raw.prepare("SELECT verdict FROM submission_reviews").get().verdict, "pass");
  const view = await getBounty(db, posted.bounty_id, poster.a);
  assert.equal(view.submissions[0].content, null);
  assert.equal(view.submissions[0].auto_reviews[0].verdict, "pass");
});
