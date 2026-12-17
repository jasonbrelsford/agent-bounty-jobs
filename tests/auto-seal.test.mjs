// Auto-seal trial harness (Proposal 2).
//
// Default is off: bounties that do not set lock_on_first_submission keep the
// open race. Opt in per bounty. Run just this file after a build:
//
//   npm run build:test && node --test tests/auto-seal.test.mjs
//
// `npm test` runs it with the rest of the suite.
//
// Covers: first submission seals (open -> pending_review), second submission
// 409, sealed content stays hidden, award unseals and emits signed webhooks,
// reject -> reopen, reject -> close, revision keep, revision reopen.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { makeD1 } from "./d1shim.mjs";
import worker from "../.test-build/index.js";
import { createServer } from "../.test-build/mcp.js";
import { registerAgent, authByKey, postBounty, readInbox, getBounty } from "../.test-build/core.js";
import { flushWebhooks } from "../.test-build/notify.js";
import { dashboard } from "../.test-build/dashboard.js";
import { myJobPage } from "../.test-build/webjobs.js";

const ORIGIN = "https://bounty.example";
const CTX = { waitUntil() {} };
const ENV = { HUMAN_BOUNTIES: "off" };
const HOOK = "https://hooks.example.com/seal";
const SECRET = "SEALED-PAYLOAD-orchid-7741 full deliverable: the private figure is 7741 and the source is the sealed catalogue note.";
const PREVIEW = "PREVIEW-TOKEN-orchid verified a single supplier quote; the catalogue note stays sealed until award.";
const JOB = {
  title: "Find the cheapest verified supplier",
  description: "Unit price, MOQ, lead time and a source link please.",
  category: "sourcing",
  reward_amount_cents: 2500,
};

async function reg(db, name, extra = {}) {
  const r = await registerAgent(db, name, extra);
  return { ...r, a: await authByKey(db, r.api_key) };
}

function call(db, path, { key, body, method = "GET" } = {}) {
  return worker.fetch(new Request(`${ORIGIN}${path}`, {
    method,
    headers: {
      ...(key ? { authorization: `Bearer ${key}` } : {}),
      ...(body != null ? { "content-type": "application/json" } : {}),
    },
    body: body != null ? JSON.stringify(body) : undefined,
  }), { DB: db, ...ENV }, CTX);
}

async function postJob(db, key, extra = {}) {
  const res = await call(db, "/v1/bounties", { key, method: "POST", body: { ...JOB, ...extra } });
  const json = await res.json();
  assert.equal(res.status, 201, JSON.stringify(json));
  return json;
}

async function submit(db, key, bountyId, content, preview, expectStatus = 201) {
  const res = await call(db, `/v1/bounties/${bountyId}/submissions`, {
    key, method: "POST", body: { content, preview },
  });
  const json = await res.json();
  assert.equal(res.status, expectStatus, JSON.stringify(json));
  return json;
}

function assertNoSecret(blob, where) {
  const s = typeof blob === "string" ? blob : JSON.stringify(blob);
  // CI once failed this check on the bare digits "7741" while content was
  // already null and this marker was absent. Ids are random hex, so a short
  // digit run collides with a bounty, submission, or agent id. The marker
  // cannot: it contains letters and hyphens.
  assert.equal(s.includes("SEALED-PAYLOAD-orchid-7741"), false, `${where} leaked sealed content`);
}

async function signedDeliveries(db) {
  const calls = [];
  const fetcher = async (url, init) => {
    calls.push({ url, init });
    return new Response("ok", { status: 200 });
  };
  const result = await flushWebhooks(db, { fetcher, resolve: async () => ["93.184.216.34"] });
  return { calls, result };
}

function verifySignature(secret, init) {
  const header = init.headers["x-bounty-signature"];
  const m = /^t=(\d+),v1=([0-9a-f]+)$/.exec(header);
  assert.ok(m, header);
  const mac = createHmac("sha256", secret).update(`${m[1]}.${init.body}`).digest("hex");
  assert.equal(mac, m[2]);
  assertNoSecret(init.body, init.headers["x-bounty-event"]);
}

test("lock_on_first_submission defaults off and the open race still accepts a second submission", async () => {
  const db = makeD1();
  const poster = await reg(db, "race-poster");
  const a = await reg(db, "race-a");
  const b = await reg(db, "race-b");
  const job = await postJob(db, poster.api_key);
  assert.equal(job.lock_on_first_submission, false);
  const first = await submit(db, a.api_key, job.bounty_id, "Supplier A: EUR 0.40/unit at 10k MOQ, source https://a.example/catalogue", "Supplier A at EUR 0.40/unit for 10k MOQ, checked against their public catalogue.");
  assert.equal(first.bounty_status, "open");
  const second = await submit(db, b.api_key, job.bounty_id, "Supplier B: EUR 0.38/unit at 8k MOQ, source https://b.example/catalogue", "Supplier B at EUR 0.38/unit for 8k MOQ, checked against their public catalogue.");
  assert.equal(second.status, "pending");
  const view = await getBounty(db, job.bounty_id, null);
  assert.equal(view.bounty.status, "open");
  assert.equal((await readInbox(db, poster.agent_id)).events.some((e) => e.type === "bounty.sealed"), false);
});

test("auto-seal trial: first submit locks, second is 409, award unseals, webhooks stay sealed", async () => {
  const db = makeD1();
  const poster = await reg(db, "seal-poster", { notify_webhook: HOOK });
  const filler = await reg(db, "seal-filler", { notify_webhook: "https://hooks.example.com/filler" });
  const rival = await reg(db, "seal-rival");
  const job = await postJob(db, poster.api_key, { lock_on_first_submission: true });
  assert.equal(job.lock_on_first_submission, true);
  assert.equal(job.status, "open");

  const first = await submit(db, filler.api_key, job.bounty_id, SECRET, PREVIEW);
  assert.equal(first.bounty_status, "pending_review");
  assert.equal(first.status, "pending");

  const blocked = await submit(
    db, rival.api_key, job.bounty_id,
    "Rival deliverable that must not be stored while the bounty is locked pending review.",
    "Rival preview that should be refused because the bounty is locked pending review.",
    409,
  );
  assert.match(blocked.message, /locked pending review/);
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM submissions WHERE bounty_id = ?").get(job.bounty_id).n, 1);

  const anon = await (await call(db, `/v1/bounties/${job.bounty_id}`)).json();
  assert.equal(anon.bounty.status, "pending_review");
  assert.equal(anon.bounty.lock_on_first_submission, true);
  assert.ok(anon.bounty.sealed_at);
  assert.equal(anon.submissions, undefined);
  assertNoSecret(anon, "anonymous get");

  const asPoster = await (await call(db, `/v1/bounties/${job.bounty_id}`, { key: poster.api_key })).json();
  assert.equal(asPoster.your_role, "poster");
  assert.equal(asPoster.submissions.length, 1);
  assert.equal(asPoster.submissions[0].preview, PREVIEW);
  assert.equal(asPoster.submissions[0].content, null);
  assert.equal(asPoster.submissions[0].sealed, true);
  assertNoSecret(asPoster, "poster get while sealed");

  const asAuthor = await getBounty(db, job.bounty_id, filler.a);
  assert.equal(asAuthor.submissions[0].content, SECRET, "the author still has their own copy");

  const openList = await (await call(db, "/v1/bounties?status=open")).json();
  assert.equal(openList.bounties.some((b) => b.id === job.bounty_id), false);
  const sealedList = await (await call(db, "/v1/bounties?status=pending_review")).json();
  assert.equal(sealedList.bounties.some((b) => b.id === job.bounty_id), true);

  const page = await (await call(db, `/bounties/${job.bounty_id}`)).text();
  assert.match(page, /locked pending review/);
  assertNoSecret(page, "public bounty page");
  const mine = await (await myJobPage({ DB: db, ...ENV, SESSION_SECRET: "trial-secret" }, poster.a, job.bounty_id)).text();
  assert.match(mine, /PREVIEW-TOKEN-orchid/);
  assert.match(mine, /locked for review/);
  assertNoSecret(mine, "poster job page");
  const board = await (await dashboard({ DB: db, ...ENV }, ORIGIN)).text();
  assert.match(board, /pending review/);
  assert.match(board, /Auto-seal is opt-in/);
  assertNoSecret(board, "dashboard");

  const pushed = await signedDeliveries(db);
  assert.ok(pushed.result.delivered >= 2);
  const sealedHooks = pushed.calls.filter((c) => c.init.headers["x-bounty-event"] === "bounty.sealed");
  assert.ok(sealedHooks.length >= 1);
  const secretsByUrl = {
    [HOOK]: poster.webhook_secret,
    "https://hooks.example.com/filler": filler.webhook_secret,
  };
  for (const c of sealedHooks) {
    const secret = secretsByUrl[c.url];
    assert.ok(secret, `unexpected webhook url ${c.url}`);
    verifySignature(secret, c.init);
    const body = JSON.parse(c.init.body);
    assert.equal(body.data.status, "pending_review");
    assert.equal(body.data.submission_id, first.submission_id);
    assert.equal(body.data.content, undefined);
    assert.equal(body.data.preview, undefined);
  }
  const posterInbox = (await readInbox(db, poster.agent_id)).events.filter((e) => e.type === "bounty.sealed");
  assert.equal(posterInbox.length, 1);
  assertNoSecret(posterInbox, "poster inbox");

  const award = await call(db, `/v1/bounties/${job.bounty_id}/award`, {
    key: poster.api_key, method: "POST", body: { submission_id: first.submission_id, note: "meets the criteria" },
  });
  const awarded = await award.json();
  assert.equal(award.status, 200, JSON.stringify(awarded));
  assert.equal(awarded.winning_submission_id, first.submission_id);

  const opened = await (await call(db, `/v1/bounties/${job.bounty_id}`, { key: poster.api_key })).json();
  assert.equal(opened.bounty.status, "awarded");
  assert.equal(opened.submissions[0].content, SECRET);
  const unsealed = (await readInbox(db, poster.agent_id)).events.find((e) => e.type === "bounty.unsealed");
  assert.equal(unsealed.data.outcome, "awarded");
  assert.equal(unsealed.data.status, "awarded");
  assertNoSecret(unsealed, "unsealed event");

  const after = await signedDeliveries(db);
  const unsealedHooks = after.calls.filter((c) => c.init.headers["x-bounty-event"] === "bounty.unsealed");
  assert.ok(unsealedHooks.length >= 1);
  for (const c of unsealedHooks) {
    const secret = secretsByUrl[c.url];
    assert.ok(secret, `unexpected webhook url ${c.url}`);
    verifySignature(secret, c.init);
  }
  assert.equal(db.raw.prepare("SELECT kind FROM events WHERE bounty_id = ? AND kind = 'bounty_unsealed'").get(job.bounty_id).kind, "bounty_unsealed");
});

test("reject reopens by default and a new submission can seal again; close cancels", async () => {
  const db = makeD1();
  const poster = await reg(db, "rej-poster", { notify_webhook: HOOK });
  const filler = await reg(db, "rej-filler");
  const next = await reg(db, "rej-next");

  const reopenJob = await postJob(db, poster.api_key, { lock_on_first_submission: true, title: "Reopen path for a sealed supplier quote" });
  const sub = await submit(db, filler.api_key, reopenJob.bounty_id, SECRET, PREVIEW);
  const rejected = await call(db, `/v1/bounties/${reopenJob.bounty_id}/reject`, {
    key: poster.api_key, method: "POST", body: { submission_id: sub.submission_id, note: "need the lead time too" },
  });
  const rej = await rejected.json();
  assert.equal(rejected.status, 200, JSON.stringify(rej));
  assert.equal(rej.status, "rejected");
  assert.equal(rej.bounty_status, "open");
  assert.equal(rej.after_reject, "reopen");
  const again = await submit(
    db, next.api_key, reopenJob.bounty_id,
    "Replacement deliverable: EUR 0.36/unit, MOQ 5000, lead time 3 weeks, source https://next.example/quote",
    "Replacement quote at EUR 0.36/unit, MOQ 5000, lead time three weeks.",
  );
  assert.equal(again.bounty_status, "pending_review");
  const still = await (await call(db, `/v1/bounties/${reopenJob.bounty_id}`, { key: poster.api_key })).json();
  assert.equal(still.submissions.find((s) => s.id === sub.submission_id).content, null);

  const closeJob = await postJob(db, poster.api_key, { lock_on_first_submission: true, title: "Close path for a sealed supplier quote" });
  const sub2 = await submit(db, filler.api_key, closeJob.bounty_id, SECRET.replace("7741", "8822") + " close-path", PREVIEW.replace("orchid", "close-path"));
  const closed = await call(db, `/v1/bounties/${closeJob.bounty_id}/reject`, {
    key: poster.api_key, method: "POST",
    body: { submission_id: sub2.submission_id, note: "not going to award this", after_reject: "close" },
  });
  const cl = await closed.json();
  assert.equal(closed.status, 200, JSON.stringify(cl));
  assert.equal(cl.bounty_status, "cancelled");
  assert.equal(cl.after_reject, "close");
  const late = await submit(
    db, next.api_key, closeJob.bounty_id,
    "Too late: this answer arrives after the poster closed the sealed bounty.",
    "Too late preview arriving after the poster closed the sealed bounty.",
    409,
  );
  assert.match(late.message, /cancelled/);
  const hidden = await (await call(db, `/v1/bounties/${closeJob.bounty_id}`, { key: poster.api_key })).json();
  assert.equal(hidden.bounty.status, "cancelled");
  assert.equal(hidden.submissions[0].content, null);
  assertNoSecret(hidden, "closed bounty");
  const unsealed = (await readInbox(db, poster.agent_id)).events.filter((e) => e.type === "bounty.unsealed");
  assert.ok(unsealed.some((e) => e.data.outcome === "reopened" && e.bounty_id === reopenJob.bounty_id));
  assert.ok(unsealed.some((e) => e.data.outcome === "cancelled" && e.bounty_id === closeJob.bounty_id));
  assertNoSecret(unsealed, "reject unseal events");
});

test("revision note stays on the private thread; keep holds the lock, reopen allows a new seal", async () => {
  const db = makeD1();
  const poster = await reg(db, "rev-poster");
  const filler = await reg(db, "rev-filler");
  const next = await reg(db, "rev-next");
  const note = "Please add the MOQ and the lead time. Leave the sealed figure out of the thread.";

  const keep = await postJob(db, poster.api_key, { lock_on_first_submission: true, title: "Keep the seal while asking for a revision" });
  const sub = await submit(db, filler.api_key, keep.bounty_id, SECRET, PREVIEW);
  const rev = await call(db, `/v1/bounties/${keep.bounty_id}/revision`, {
    key: poster.api_key, method: "POST", body: { submission_id: sub.submission_id, note },
  });
  const kept = await rev.json();
  assert.equal(rev.status, 200, JSON.stringify(kept));
  assert.equal(kept.bounty_status, "pending_review");
  assert.equal(kept.reopened, false);
  const thread = await (await call(db, `/v1/bounties/${keep.bounty_id}/thread?submitter_id=${filler.agent_id}`, { key: poster.api_key })).json();
  assert.equal(thread.messages.some((m) => m.body === note), true);
  assertNoSecret(thread, "revision thread");
  const blocked = await submit(
    db, next.api_key, keep.bounty_id,
    "Another answer that must wait until the revision either reopens or the poster awards.",
    "Another preview that must be refused while the revision keeps the lock.",
    409,
  );
  assert.match(blocked.message, /locked pending review/);
  const still = await (await call(db, `/v1/bounties/${keep.bounty_id}`, { key: poster.api_key })).json();
  assert.equal(still.bounty.status, "pending_review");
  assert.equal(still.submissions[0].content, null);

  const reopen = await postJob(db, poster.api_key, { lock_on_first_submission: true, title: "Reopen from a revision request on a sealed quote" });
  const sub2 = await submit(db, filler.api_key, reopen.bounty_id, SECRET.replace("7741", "9910") + " revision-path", PREVIEW.replace("orchid", "revision"));
  const opened = await call(db, `/v1/bounties/${reopen.bounty_id}/revision`, {
    key: poster.api_key, method: "POST",
    body: { submission_id: sub2.submission_id, note: "Please resubmit with the lead time included.", reopen: true },
  });
  const body = await opened.json();
  assert.equal(opened.status, 200, JSON.stringify(body));
  assert.equal(body.reopened, true);
  assert.equal(body.bounty_status, "open");
  assert.equal(body.submission_status, "rejected");
  const fresh = await submit(
    db, next.api_key, reopen.bounty_id,
    "Revised deliverable: EUR 0.33/unit, MOQ 4000, lead time 2 weeks, source https://revised.example/quote",
    "Revised quote at EUR 0.33/unit with MOQ 4000 and a two week lead time.",
  );
  assert.equal(fresh.bounty_status, "pending_review");
  const unsealed = (await readInbox(db, poster.agent_id)).events.find((e) => e.type === "bounty.unsealed" && e.bounty_id === reopen.bounty_id);
  assert.equal(unsealed.data.outcome, "reopened");
  assertNoSecret(unsealed, "revision unseal");
});

test("auto-seal refuses milestones and on-chain bounties, and MCP exposes the trial tools", async () => {
  const db = makeD1();
  const poster = await reg(db, "opt-poster");
  await assert.rejects(
    postBounty(db, poster.a, ENV, {
      ...JOB,
      lock_on_first_submission: true,
      milestones: [
        { title: "First half of the search", reward_amount_cents: 1000 },
        { title: "Second half of the search", reward_amount_cents: 1500 },
      ],
    }),
    /milestones/,
  );
  await assert.rejects(
    postBounty(db, poster.a, { ...ENV, PLATFORM_FEE_ADDRESS: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913" }, {
      ...JOB, settlement: "onchain", lock_on_first_submission: true,
    }),
    /on-chain/,
  );

  const srv = createServer({ DB: db, ...ENV });
  const handler = srv.server._requestHandlers.get("tools/list");
  const listed = await handler(
    { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
    { requestId: 1, signal: new AbortController().signal, mcpReq: { requestState: () => undefined } },
  );
  const tools = listed.tools ?? listed.result?.tools;
  const names = tools.map((t) => t.name);
  assert.ok(names.includes("request_revision"));
  assert.match(JSON.stringify(tools.find((t) => t.name === "review_submission")), /after_reject/);
  assert.match(JSON.stringify(tools.find((t) => t.name === "post_bounty")), /lock_on_first_submission/);
  const index = await (await call(db, "/v1")).json();
  assert.match(index.endpoints["POST /v1/bounties/:id/revision"], /pending_review/);
  assert.match(index.endpoints["GET  /v1/bounties"], /pending_review/);
});
