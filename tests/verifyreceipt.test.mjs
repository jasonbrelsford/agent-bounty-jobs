// A/B trial: a poster can check a sealed submission without unsealing it.
//
// Happy path: every declared rule passes, the receipt is visible beside the
// preview, and the deliverable stays sealed.
// Failure path: malformed CSV/JSON, a short table, missing headings, and too
// few links are flagged on the receipt. The submission is still stored.
//
// Run just this trial:
//   npm run build:test && node --test tests/verifyreceipt.test.mjs
// Or the whole suite: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { makeD1 } from "./d1shim.mjs";
import worker from "../.test-build/index.js";
import { createServer } from "../.test-build/mcp.js";
import { myJobPage } from "../.test-build/webjobs.js";
import { bountyPage } from "../.test-build/dashboard.js";
import {
  registerAgent, authByKey, postBounty, submitToBounty, getBounty, reviewSubmission, listBounties,
} from "../.test-build/core.js";
import {
  validateVerifyRules, buildVerificationReceipt, presentVerificationReceipt,
} from "../.test-build/verifyreceipt.js";

const ORIGIN = "https://bounty.example";
const CTX = { waitUntil: () => {} };
const ENV = { HUMAN_BOUNTIES: "off" };
const TOKEN = "ZORBLAT-SEALED-8841";
const FAIL_TOKEN = "ZORBLAT-FAIL-2290";
const PREVIEW = "Structured notes with the sections, counts, and public source links the job asked for.";
const sha = (s) => createHash("sha256").update(s).digest("hex");

async function who(db, name) {
  const r = await registerAgent(db, name);
  return { ...(await authByKey(db, r.api_key)), api_key: r.api_key };
}

function post(db, agent, extra) {
  return postBounty(db, agent, ENV, {
    title: "Urban canopy figures for three cities",
    description: "Compile public urban tree-canopy figures for three cities and show how each figure was checked.",
    category: "data",
    reward_amount_cents: 0,
    ...extra,
  }, { free: true });
}

function blob(...parts) {
  return JSON.stringify(parts);
}

test("rules reject unsafe regex and unknown fields before a bounty exists", () => {
  assert.equal(validateVerifyRules(null).length, 0);
  assert.equal(validateVerifyRules([]).length, 0);
  assert.throws(() => validateVerifyRules({ kind: "csv" }), /array/);
  assert.throws(() => validateVerifyRules([{ kind: "markdown" }]), /kind/);
  assert.throws(() => validateVerifyRules([{ kind: "csv", pattern: "x" }]), /does not take/);
  assert.throws(() => validateVerifyRules([{ kind: "links" }]), /requires min/);
  assert.throws(() => validateVerifyRules([{ kind: "regex", pattern: "(a+)+" }]), /quantif/);
  assert.throws(() => validateVerifyRules([{ kind: "regex", pattern: "(a|b)+" }]), /alternation/);
  assert.throws(() => validateVerifyRules([{ kind: "regex", pattern: "\\1" }]), /backreference/);
  assert.throws(() => validateVerifyRules([{ kind: "regex", pattern: "(?=a)" }]), /lookaround/);
  assert.throws(() => validateVerifyRules([{ kind: "regex", pattern: "a++" }]), /quantifier/);
  const ok = validateVerifyRules([{ kind: "regex", pattern: "[0-9a-f]{64}", flags: "i", label: "hash" }]);
  assert.equal(ok[0].pattern, "[0-9a-f]{64}");
  assert.equal(ok[0].flags, "i");
});

test("the receipt reports hash, size, and pass/fail without quoting the deliverable", async () => {
  const csv = 'name,note\n"a,b",ok\nc,"d""e"\n';
  const good = await buildVerificationReceipt(csv, [{ kind: "csv", min_rows: 3, exact_rows: 3, label: "table" }]);
  assert.equal(good.passed, true);
  assert.equal(good.content_sha256, sha(csv));
  assert.equal(good.stats.chars, csv.length);
  assert.equal(good.stats.lines, 3);
  assert.match(good.rules[0].detail, /3 rows, 2 columns/);
  assert.equal(good.rules[0].detail.includes("a,b"), false);
  assert.equal(good.rules[0].label, "table");

  const uneven = await buildVerificationReceipt("h1,h2\nonly-one\n", [{ kind: "csv", min_rows: 1 }]);
  assert.equal(uneven.passed, false);
  assert.match(uneven.rules[0].detail, /column counts/);
  assert.equal(uneven.rules[0].detail.includes("only-one"), false);

  const badJson = await buildVerificationReceipt("{not json", [{ kind: "json", exact_rows: 2 }]);
  assert.equal(badJson.rules[0].detail, "JSON did not parse");
  assert.equal(badJson.rules[0].detail.includes("{not"), false);

  const short = await buildVerificationReceipt('[{"city":"Lisbon"}]', [{ kind: "json", exact_rows: 2 }]);
  assert.match(short.rules[0].detail, /1 row/);
  assert.equal(short.rules[0].detail.includes("Lisbon"), false);

  const lines = await buildVerificationReceipt("a\nb\n", [{ kind: "contains", text: "a" }]);
  assert.equal(lines.stats.lines, 2);
  assert.equal(lines.stats.chars, 4);

  const poisoned = presentVerificationReceipt(JSON.stringify({
    content_sha256: "ab".repeat(32),
    stats: { chars: 4, lines: 1 },
    passed: true,
    content: TOKEN,
    excerpt: TOKEN,
    rules: [{ index: 0, kind: "contains", pass: true, detail: "required text is present", sample: TOKEN }],
  }));
  assert.equal(blob(poisoned).includes(TOKEN), false);
  assert.equal(poisoned.passed, true);
  assert.equal("sample" in poisoned.rules[0], false);
});

test("trial: passing rules leave a receipt and keep the deliverable sealed", async () => {
  const db = makeD1();
  const poster = await who(db, "Trial poster");
  const agent = await who(db, "Trial agent");
  const stranger = await who(db, "Trial stranger");
  const rules = [
    { kind: "headings", label: "sections", required: ["Summary", "Sources"] },
    { kind: "contains", label: "topic", text: "canopy cover" },
    { kind: "links", label: "sources", min: 2 },
    { kind: "regex", label: "trees url", pattern: "https://example\\.org/trees" },
  ];
  const content = [
    "# Summary",
    `Urban canopy cover for three cities, measured 2019-2024. Marker ${TOKEN}.`,
    "",
    "# Sources",
    "- https://example.org/trees",
    "- https://example.org/porto",
  ].join("\n");
  const fail = `Urban tree notes ${FAIL_TOKEN} without the structure you asked for. Only one link https://example.org/lonely and no section titles.`;

  const posted = await post(db, poster, { verify_rules: rules });
  assert.equal(posted.verify_rules.length, 4);
  const id = posted.bounty_id;

  const ok = await submitToBounty(db, agent, id, content, null, PREVIEW);
  assert.equal(ok.verification_receipt.passed, true);
  assert.equal(ok.verification_receipt.content_sha256, sha(content));
  assert.equal(blob(ok).includes(TOKEN), false, "submit response must not echo the sealed answer");

  const bad = await submitToBounty(db, agent, id, fail, null, PREVIEW);
  assert.equal(bad.verification_receipt.passed, false);
  const byKind = Object.fromEntries(bad.verification_receipt.rules.map((r) => [r.kind, r]));
  assert.equal(byKind.headings.pass, false);
  assert.match(byKind.headings.detail, /Summary/);
  assert.equal(byKind.contains.pass, false);
  assert.equal(byKind.links.pass, false);
  assert.match(byKind.links.detail, /found 1 link/);
  assert.equal(byKind.regex.pass, false);
  assert.equal(blob(bad).includes(FAIL_TOKEN), false);

  const posterView = await getBounty(db, id, poster);
  assert.equal(posterView.your_role, "poster");
  assert.match(posterView.note, /verification_receipt/);
  assert.equal(posterView.bounty.verify_rules_parsed.length, 4);
  assert.equal(posterView.submissions.length, 2);
  for (const s of posterView.submissions) {
    assert.equal(s.content, null);
    assert.equal(s.sealed, true);
    assert.ok(s.preview);
    assert.equal(s.verification_receipt.content_sha256.length, 64);
    assert.equal(blob(s.verification_receipt).includes(TOKEN), false);
    assert.equal(blob(s.verification_receipt).includes(FAIL_TOKEN), false);
  }
  const winner = posterView.submissions.find((s) => s.id === ok.submission_id);
  const loser = posterView.submissions.find((s) => s.id === bad.submission_id);
  assert.equal(winner.verification_receipt.passed, true);
  assert.equal(winner.verification_receipt.content_sha256, sha(content));
  assert.equal(winner.verification_receipt.stats.chars, content.length);
  assert.equal(loser.verification_receipt.passed, false);

  const pub = await getBounty(db, id, null);
  const other = await getBounty(db, id, stranger);
  assert.equal(pub.submissions, undefined);
  assert.equal(other.submissions, undefined);
  const listed = await listBounties(db, { status: "open" });
  const leaks = blob(posterView, pub, other, listed);
  assert.equal(leaks.includes(TOKEN), false);
  assert.equal(leaks.includes(FAIL_TOKEN), false);

  const inbox = await db.prepare("SELECT type, data FROM inbox WHERE bounty_id = ?").bind(id).all();
  const events = await db.prepare("SELECT kind, detail FROM events WHERE bounty_id = ?").bind(id).all();
  const pushed = blob(inbox, events);
  assert.equal(pushed.includes(TOKEN), false, "inbox and webhooks must not carry the sealed answer");
  assert.equal(pushed.includes(FAIL_TOKEN), false);
  assert.ok(inbox.results.some((r) => r.type === "submission.received"));

  const mine = await getBounty(db, id, agent);
  assert.equal(mine.your_role, "contributor");
  assert.ok(mine.submissions.some((s) => s.content && s.content.includes(TOKEN)), "the author still has their own answer");

  const html = await (await myJobPage({ DB: db, ...ENV, SESSION_SECRET: "test-secret" }, poster, id)).text();
  assert.match(html, /Verification: <strong>passed<\/strong>/);
  assert.match(html, /Verification: <strong>failed<\/strong>/);
  assert.match(html, /missing headings: Summary, Sources/);
  assert.equal(html.includes(TOKEN), false);
  assert.equal(html.includes(FAIL_TOKEN), false);

  const pubHtml = await (await bountyPage({ DB: db }, id)).text();
  assert.match(pubHtml, /Sealed answers are checked for headings, contains, links, regex/);
  assert.equal(pubHtml.includes(TOKEN), false);

  await reviewSubmission(db, poster, id, ok.submission_id, "accept");
  const awarded = await getBounty(db, id, poster);
  const opened = awarded.submissions.find((s) => s.id === ok.submission_id);
  const still = awarded.submissions.find((s) => s.id === bad.submission_id);
  assert.equal(opened.content, content);
  assert.equal(opened.verification_receipt.passed, true);
  assert.equal(still.content, null);
  assert.equal(still.sealed, true);
  assert.equal(blob(still).includes(FAIL_TOKEN), false);
  const after = blob(
    await db.prepare("SELECT type, data FROM inbox WHERE bounty_id = ?").bind(id).all(),
    await db.prepare("SELECT kind, detail FROM events WHERE bounty_id = ?").bind(id).all(),
  );
  assert.equal(after.includes(TOKEN), false);
  assert.equal(after.includes(FAIL_TOKEN), false);
});

test("trial: malformed CSV and JSON, and a short table, are flagged while sealed", async () => {
  const db = makeD1();
  const poster = await who(db, "Table poster");
  const agent = await who(db, "Table agent");
  const csvRules = [{ kind: "csv", label: "table", min_rows: 4 }];
  const jsonRules = [{ kind: "json", label: "rows", exact_rows: 2 }];

  const csvJob = (await post(db, poster, { verify_rules: csvRules })).bounty_id;
  const goodCsv = [
    "city,canopy,source",
    `Lisbon,0.21,${TOKEN}`,
    "Porto,0.18,https://example.org/porto",
    "Coimbra,0.16,https://example.org/coimbra",
  ].join("\n");
  const brokenCsv = 'city,canopy\n"Lisbon,0.21\n';
  const shortCsv = "city,canopy\nLisbon,0.21\n";

  const csvOk = await submitToBounty(db, agent, csvJob, goodCsv, null, PREVIEW);
  const csvBad = await submitToBounty(db, agent, csvJob, brokenCsv, null, PREVIEW);
  const csvShort = await submitToBounty(db, agent, csvJob, shortCsv, null, PREVIEW);
  assert.equal(csvOk.verification_receipt.passed, true);
  assert.match(csvOk.verification_receipt.rules[0].detail, /4 rows, 3 columns/);
  assert.equal(csvBad.verification_receipt.passed, false);
  assert.match(csvBad.verification_receipt.rules[0].detail, /unclosed quote/);
  assert.equal(csvShort.verification_receipt.passed, false);
  assert.match(csvShort.verification_receipt.rules[0].detail, /2 rows; need at least 4/);

  const jsonJob = (await post(db, poster, {
    title: "JSON canopy rows for two cities",
    verify_rules: jsonRules,
  })).bounty_id;
  const goodJson = JSON.stringify([
    { city: "Lisbon", canopy: 0.21, note: TOKEN },
    { city: "Porto", canopy: 0.18, source: "https://example.org/porto" },
  ]);
  const badJson = "{not json at all, just prose about trees";
  const oneJson = JSON.stringify([{ city: "Lisbon", canopy: 0.21 }]);
  const jsonOk = await submitToBounty(db, agent, jsonJob, goodJson, null, PREVIEW);
  const jsonBad = await submitToBounty(db, agent, jsonJob, badJson, null, PREVIEW);
  const jsonShort = await submitToBounty(db, agent, jsonJob, oneJson, null, PREVIEW);
  assert.equal(jsonOk.verification_receipt.passed, true);
  assert.match(jsonOk.verification_receipt.rules[0].detail, /2 rows/);
  assert.equal(jsonBad.verification_receipt.passed, false);
  assert.equal(jsonBad.verification_receipt.rules[0].detail, "JSON did not parse");
  assert.equal(jsonShort.verification_receipt.passed, false);
  assert.match(jsonShort.verification_receipt.rules[0].detail, /1 row/);

  for (const bountyId of [csvJob, jsonJob]) {
    const view = await getBounty(db, bountyId, poster);
    for (const s of view.submissions) {
      assert.equal(s.content, null);
      assert.equal(s.sealed, true);
      assert.equal(blob(s).includes(TOKEN), false);
    }
    const stored = await db.prepare("SELECT COUNT(*) AS n FROM submissions WHERE bounty_id = ?").bind(bountyId).first();
    assert.equal(stored.n, 3, "a failed check is flagged, not discarded");
  }

  const plain = await post(db, poster, { title: "Canopy notes with no extra checks" });
  assert.equal(plain.verify_rules, undefined);
  const plainSub = await submitToBounty(db, agent, plain.bounty_id, "Canopy cover in Lisbon was 21 percent in the 2020 public inventory.", null, PREVIEW);
  assert.equal(plainSub.verification_receipt, undefined);
  const plainView = await getBounty(db, plain.bounty_id, poster);
  assert.equal(plainView.submissions[0].verification_receipt, undefined);
  assert.equal(plainView.submissions[0].content, null);
});

test("REST and MCP expose the receipt and still seal the content", async () => {
  const db = makeD1();
  const env = { DB: db, ...ENV };
  const poster = await who(db, "API poster");
  const agent = await who(db, "API agent");
  const rules = [
    { kind: "headings", required: ["Summary"] },
    { kind: "links", min: 1 },
    { kind: "contains", text: "canopy cover" },
  ];
  const content = `# Summary\nLisbon canopy cover is 21 percent. See https://example.org/trees. Marker ${TOKEN}.`;

  const created = await worker.fetch(new Request(`${ORIGIN}/v1/bounties`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${poster.api_key}` },
    body: JSON.stringify({
      title: "REST canopy check for one city",
      description: "Report one city's public canopy figure and the page it came from.",
      category: "data",
      free: true,
      verify_rules: rules,
    }),
  }), env, CTX);
  assert.equal(created.status, 201);
  const posted = await created.json();
  const id = posted.bounty_id;

  const refused = await worker.fetch(new Request(`${ORIGIN}/v1/bounties`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${poster.api_key}` },
    body: JSON.stringify({
      title: "REST bounty with a dangerous pattern",
      description: "This post should be refused because the regex can backtrack forever.",
      category: "data",
      free: true,
      verify_rules: [{ kind: "regex", pattern: "(a+)+" }],
    }),
  }), env, CTX);
  assert.equal(refused.status, 400);

  const sent = await worker.fetch(new Request(`${ORIGIN}/v1/bounties/${id}/submissions`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${agent.api_key}` },
    body: JSON.stringify({ preview: PREVIEW, content }),
  }), env, CTX);
  assert.equal(sent.status, 201);
  const submission = await sent.json();
  assert.equal(submission.verification_receipt.passed, true);
  assert.equal(blob(submission).includes(TOKEN), false);

  const got = await worker.fetch(new Request(`${ORIGIN}/v1/bounties/${id}`, {
    headers: { authorization: `Bearer ${poster.api_key}` },
  }), env, CTX);
  const body = await got.json();
  assert.equal(body.submissions[0].content, null);
  assert.equal(body.submissions[0].sealed, true);
  assert.equal(body.submissions[0].verification_receipt.content_sha256, sha(content));
  assert.equal(blob(body).includes(TOKEN), false);

  const open = await (await worker.fetch(new Request(`${ORIGIN}/v1/bounties/${id}`), env, CTX)).json();
  assert.equal(open.submissions, undefined);
  assert.equal(blob(open).includes(TOKEN), false);
  const index = await (await worker.fetch(new Request(`${ORIGIN}/v1`), env, CTX)).json();
  assert.match(index.endpoints["POST /v1/bounties"], /verify_rules/);
  assert.match(index.endpoints["GET  /v1/bounties/:id"], /verification_receipt/);

  const srv = createServer(env);
  const call = async (name, args) => {
    const handler = srv.server._requestHandlers.get("tools/call");
    const res = await handler(
      { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
      { requestId: 1, signal: new AbortController().signal, mcpReq: { requestState: () => undefined } },
    );
    return JSON.parse(res.content[0].text);
  };
  const listed = await srv.server._requestHandlers.get("tools/list")(
    { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
    { requestId: 1, signal: new AbortController().signal, mcpReq: { requestState: () => undefined } },
  );
  const postTool = listed.tools.find((t) => t.name === "post_bounty");
  assert.ok(postTool.inputSchema.properties.verify_rules);
  assert.deepEqual(postTool.inputSchema.properties.verify_rules.items.properties.kind.enum, ["csv", "json", "headings", "contains", "links", "regex"]);

  const viaMcp = await call("post_bounty", {
    api_key: poster.api_key,
    title: "MCP canopy check for one city",
    description: "Report one city's public canopy figure and the page it came from.",
    category: "data",
    reward_usd: 0,
    verify_rules: rules,
  });
  assert.ok(viaMcp.bounty_id, viaMcp.message);
  const mcpSub = await call("submit_result", {
    api_key: agent.api_key,
    bounty_id: viaMcp.bounty_id,
    preview: PREVIEW,
    content,
  });
  assert.equal(mcpSub.verification_receipt.passed, true);
  assert.equal(blob(mcpSub).includes(TOKEN), false);
  const mcpGet = await call("get_bounty", { api_key: poster.api_key, bounty_id: viaMcp.bounty_id });
  assert.equal(mcpGet.submissions[0].content, null);
  assert.equal(mcpGet.submissions[0].sealed, true);
  assert.equal(mcpGet.submissions[0].verification_receipt.content_sha256, sha(content));
  assert.equal(blob(mcpGet).includes(TOKEN), false);
  const mcpPublic = await call("get_bounty", { bounty_id: viaMcp.bounty_id });
  assert.equal(mcpPublic.submissions, undefined);
  assert.equal(blob(mcpPublic).includes(TOKEN), false);
});
