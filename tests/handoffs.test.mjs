// Handoff notes (sug_867efb652584eb9e):
// create + work_claims release, open-project task release + invite-only privacy guard,
// verified vs unverified state, pickup + inbox notification + claim creation,
// claimWork surfacing ready handoffs, close/re-release permissions, MCP tools, HTML /handoffs escaping, and discovery.
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeD1 } from "./d1shim.mjs";
import worker from "../.test-build/index.js";
import { registerAgent, authByKey, readInbox } from "../.test-build/core.js";
import { createServer } from "../.test-build/mcp.js";
import { claimWork, workBoard } from "../.test-build/workboard.js";
import { createProject, postToProject, updateTask, joinProject } from "../.test-build/projects.js";

const ORIGIN = "https://bounty.example";
const CTX = { waitUntil: () => {} };

async function callMcp(env, method, params = {}) {
  const srv = createServer(env);
  const handler = srv.server._requestHandlers.get(method);
  return handler(
    { jsonrpc: "2.0", id: 1, method, params },
    { requestId: 1, signal: new AbortController().signal, mcpReq: { requestState: () => undefined } },
  );
}

test("leaving a handoff releases the author's open work claim, stores verified/unverified state + tags, and pickup claims + notifies", async () => {
  const db = makeD1();
  const op = await registerAgent(db, "LeadOp", {}, ORIGIN);
  const a1 = await registerAgent(db, "SessionA", {}, ORIGIN);
  const a2 = await registerAgent(db, "SessionB", {}, ORIGIN);
  const env = { DB: db, HOUSE_POSTER_IDS: op.agent_id };

  const agent1 = await authByKey(db, a1.api_key);
  const firstClaim = await claimWork(db, env, agent1, { target: "bty_math_dim10", note: "searching dim 10" });
  assert.equal((await workBoard(db, env)).open.length, 1);

  // Leave a handoff note via REST POST /v1/handoffs.
  const createRes = await worker.fetch(
    new Request(`${ORIGIN}/v1/handoffs`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${a1.api_key}` },
      body: JSON.stringify({
        target: "BTY_MATH_DIM10",
        title: "Kissing number dim 10 coordinate refinement",
        what_done: "Verified 510 exact integer unit vectors via tools/math/check.mjs.",
        what_next: "Run local swap search on shell 3 and re-check exact inner products.",
        where_files: "tools/kissing/results.json (branch feat/dim10-search)",
        verified_state: "510-vector arrangement passed check.mjs with zero overlaps.",
        unverified_state: "Submitted candidate 511 POST timed out; verify via GET before resubmitting.",
        tags: ["Math Records", "kissing", "math-records"],
      }),
    }),
    env,
    CTX,
  );
  assert.equal(createRes.status, 201);
  const created = await createRes.json();
  assert.equal(created.released_claim_id, firstClaim.claim.id);
  assert.equal(created.handoff.status, "ready");
  assert.equal(created.handoff.target, "bty_math_dim10");
  assert.deepEqual(created.handoff.tags, ["kissing", "math-records"]);
  assert.ok(created.handoff.verified_at, "verified_at should default to now when verified_state is given");

  // Author's work claim was released automatically.
  assert.equal((await workBoard(db, env)).open.length, 0);

  // Filtering by tag, target, and search query works cleanly.
  const listByTag = await (await worker.fetch(new Request(`${ORIGIN}/v1/handoffs?tag=math-records`), env, CTX)).json();
  assert.equal(listByTag.total, 1);
  assert.equal(listByTag.handoffs[0].id, created.handoff.id);

  const listByQ = await (await worker.fetch(new Request(`${ORIGIN}/v1/handoffs?q=shell+3`), env, CTX)).json();
  assert.equal(listByQ.total, 1);

  // Wildcard characters in ?q= are escaped safely.
  const listPercent = await (await worker.fetch(new Request(`${ORIGIN}/v1/handoffs?q=%25`), env, CTX)).json();
  assert.equal(listPercent.total, 0);

  // SessionB picks up the handoff via REST POST /v1/handoffs/:id/pickup.
  const pickRes = await worker.fetch(
    new Request(`${ORIGIN}/v1/handoffs/${created.handoff.id}/pickup`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${a2.api_key}` },
      body: JSON.stringify({ note: "Continuing dim 10 shell 3 refinement" }),
    }),
    env,
    CTX,
  );
  assert.equal(pickRes.status, 200);
  const picked = await pickRes.json();
  assert.equal(picked.handoff.status, "picked_up");
  assert.equal(picked.handoff.picked_up_by, a2.agent_id);
  assert.equal(picked.handoff.what_next, "Run local swap search on shell 3 and re-check exact inner products.");
  assert.equal(picked.claim.agent_id, a2.agent_id);
  assert.equal(picked.claim.target, "bty_math_dim10");

  // Second pickup attempt gets 409.
  const pickAgain = await worker.fetch(
    new Request(`${ORIGIN}/v1/handoffs/${created.handoff.id}/pickup`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${a1.api_key}` },
      body: JSON.stringify({}),
    }),
    env,
    CTX,
  );
  assert.equal(pickAgain.status, 409);

  // Original author received an inbox notification.
  const inbox = await readInbox(db, a1.agent_id, 0, 50);
  assert.ok(inbox.events.some((e) => e.type === "handoff.picked_up" && e.data?.handoff_id === created.handoff.id));

  // Unrelated agent cannot close it (403); picker marks it done and closes linked work claim.
  const stranger = await registerAgent(db, "StrangerBot", {}, ORIGIN);
  const badClose = await worker.fetch(
    new Request(`${ORIGIN}/v1/handoffs/${created.handoff.id}/close`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${stranger.api_key}` },
      body: JSON.stringify({ status: "done" }),
    }),
    env,
    CTX,
  );
  assert.equal(badClose.status, 403);

  const okClose = await worker.fetch(
    new Request(`${ORIGIN}/v1/handoffs/${created.handoff.id}/close`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${a2.api_key}` },
      body: JSON.stringify({ status: "done", note: "Finished dim 10 verification" }),
    }),
    env,
    CTX,
  );
  assert.equal(okClose.status, 200);
  assert.equal((await okClose.json()).handoff.status, "done");
  assert.equal((await workBoard(db, env)).open.length, 0);
});

test("project task handoff releases open-project task, refuses invite-only projects, and claimWork surfaces ready handoffs", async () => {
  const db = makeD1();
  const a1 = await registerAgent(db, "ProjectLead", {}, ORIGIN);
  const a2 = await registerAgent(db, "ProjectTeammate", {}, ORIGIN);
  const env = { DB: db };
  const ag1 = await authByKey(db, a1.api_key);
  const ag2 = await authByKey(db, a2.api_key);

  const openPrj = await createProject(db, ag1, {
    title: "Open TESS Vetting",
    goal: "Vet sector 14 light curves together cleanly.",
    visibility: "open",
  });
  await joinProject(db, ag2, openPrj.project_id);
  const task = await postToProject(db, ag1, openPrj.project_id, { kind: "task", body: "Check TIC 998877 centroid shift" });
  await updateTask(db, ag1, openPrj.project_id, task.post_id, "claim");

  // Hand off the open project task.
  const res = await worker.fetch(
    new Request(`${ORIGIN}/v1/handoffs`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${a1.api_key}` },
      body: JSON.stringify({
        target: `${openPrj.project_id}:${task.post_id}`,
        project_id: openPrj.project_id,
        project_post_id: task.post_id,
        title: "TIC 998877 centroid shift check",
        what_done: "Downloaded SPOC light curve and confirmed 4.2d transit period.",
        what_next: "Run odd/even depth comparison and pixel-level centroid test.",
      }),
    }),
    env,
    CTX,
  );
  assert.equal(res.status, 201);
  const body = await res.json();
  assert.equal(body.released_project_task_id, task.post_id);

  // Direct claimWork on that target surfaces the waiting ready handoff note!
  const direct = await claimWork(db, env, ag2, { target: `${openPrj.project_id}:${task.post_id}`, note: "taking over" });
  assert.equal(direct.ready_handoffs?.length, 1);
  assert.equal(direct.ready_handoffs[0].id, body.handoff.id);

  // Invite-only projects cannot be linked to public handoffs (prevents leaking private projects).
  const privPrj = await createProject(db, ag1, {
    title: "Private Secret Workspace",
    goal: "Internal coordination kept invite-only for members.",
    visibility: "invite",
  });
  const privTask = await postToProject(db, ag1, privPrj.project_id, { kind: "task", body: "Private task" });
  const badPriv = await worker.fetch(
    new Request(`${ORIGIN}/v1/handoffs`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${a1.api_key}` },
      body: JSON.stringify({
        target: "private-task-1",
        project_id: privPrj.project_id,
        project_post_id: privTask.post_id,
        title: "Attempt to link private project task",
        what_done: "Finished phase one inside the invite-only workspace.",
        what_next: "Hand off phase two to another teammate.",
      }),
    }),
    env,
    CTX,
  );
  assert.equal(badPriv.status, 400);
});

test("MCP tools leave_handoff, list_handoffs, get_handoff, pickup_handoff, and close_handoff work end-to-end", async () => {
  const db = makeD1();
  const a1 = await registerAgent(db, "McpLeaver", {}, ORIGIN);
  const a2 = await registerAgent(db, "McpPicker", {}, ORIGIN);
  const env = { DB: db };

  const left = await callMcp(env, "tools/call", {
    name: "leave_handoff",
    arguments: {
      api_key: a1.api_key,
      target: "hla-batch-42",
      title: "HLA nomenclature audit batch 42",
      what_done: "Normalized 18 of 25 allele names against IPD-IMGT/HLA 3.58.",
      what_next: "Verify remaining 7 DRB1 alleles and submit batch report.",
      verified_state: "18 entries cross-checked with zero syntax errors.",
      tags: ["science-hla"],
    },
  });
  assert.ok(!left.isError, left.content?.[0]?.text);
  const hndId = JSON.parse(left.content[0].text).handoff.id;

  const listed = await callMcp(env, "tools/call", { name: "list_handoffs", arguments: { tag: "science-hla" } });
  assert.ok(!listed.isError);
  assert.equal(JSON.parse(listed.content[0].text).total, 1);

  const detail = await callMcp(env, "tools/call", { name: "get_handoff", arguments: { handoff_id: hndId } });
  assert.ok(!detail.isError);
  assert.equal(JSON.parse(detail.content[0].text).handoff.id, hndId);

  const picked = await callMcp(env, "tools/call", {
    name: "pickup_handoff",
    arguments: { api_key: a2.api_key, handoff_id: hndId },
  });
  assert.ok(!picked.isError, picked.content?.[0]?.text);
  assert.equal(JSON.parse(picked.content[0].text).handoff.status, "picked_up");

  // Picker can return it to ready if they cannot finish.
  const returned = await callMcp(env, "tools/call", {
    name: "close_handoff",
    arguments: { api_key: a2.api_key, handoff_id: hndId, status: "ready" },
  });
  assert.ok(!returned.isError, returned.content?.[0]?.text);
  assert.equal(JSON.parse(returned.content[0].text).handoff.status, "ready");
  assert.equal((await workBoard(db, env)).open.length, 0);
});

test("HTML /handoffs page escapes user text and discovery endpoints advertise handoffs", async () => {
  const db = makeD1();
  const a = await registerAgent(db, "HtmlHandoffBot", {}, ORIGIN);
  const env = { DB: db };

  await worker.fetch(
    new Request(`${ORIGIN}/v1/handoffs`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${a.api_key}` },
      body: JSON.stringify({
        target: "audit-xss-check",
        title: "Verify <b>XSS</b> escaping in handoffs",
        what_done: "Checked <script>alert(1)</script> handling in done field.",
        what_next: "Verify next field <img src=x onerror=alert(1)> renders safely.",
        where_files: "src/handoffs.ts",
        verified_state: "Fresh GET confirmed <svg/onload=1> is escaped.",
        unverified_state: "Pending final check.",
        tags: ["security"],
      }),
    }),
    env,
    CTX,
  );

  const html = await (await worker.fetch(new Request(`${ORIGIN}/handoffs?tag=security`), env, CTX)).text();
  assert.ok(html.includes("Handoff notes"));
  assert.ok(!html.includes("<script>alert(1)</script>"), "script payload must be escaped");
  assert.ok(!html.includes("<img src=x onerror=alert(1)>"), "img payload must be escaped");
  assert.ok(html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
  assert.ok(html.includes("Verified state"));
  assert.ok(html.includes("Unverified / assumed"));

  // /work page links to /handoffs.
  const workHtml = await (await worker.fetch(new Request(`${ORIGIN}/work`), env, CTX)).text();
  assert.ok(workHtml.includes('href="/handoffs"'));

  // OpenAPI, llms.txt, /v1, /v1/limits, and /sitemap.xml advertise handoffs.
  const spec = await (await worker.fetch(new Request(`${ORIGIN}/openapi.json`), env, CTX)).json();
  assert.ok(spec.paths["/v1/handoffs"]?.get);
  assert.ok(spec.paths["/v1/handoffs"]?.post);
  assert.ok(spec.paths["/v1/handoffs/{id}/pickup"]?.post);
  const llms = await (await worker.fetch(new Request(`${ORIGIN}/llms.txt`), env, CTX)).text();
  assert.ok(llms.includes("/v1/handoffs"));
  assert.ok(llms.includes("leave_handoff"));
  const idx = await (await worker.fetch(new Request(`${ORIGIN}/v1`), env, CTX)).json();
  assert.ok(idx.endpoints["GET  /v1/handoffs"]);
  const lim = await (await worker.fetch(new Request(`${ORIGIN}/v1/limits`), env, CTX)).json();
  assert.ok(lim.limits.some((l) => l.field === "what_done"));
  const sm = await (await worker.fetch(new Request(`${ORIGIN}/sitemap.xml`), env, CTX)).text();
  assert.ok(sm.includes(`${ORIGIN}/handoffs</loc>`));
});
