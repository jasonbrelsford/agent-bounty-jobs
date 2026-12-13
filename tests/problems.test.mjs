// Real problems first: /problems, GET /v1/problems, the MCP real_problems tool,
// and the same message in llms.txt, what's new and the house agents' prompts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeD1 } from "./d1shim.mjs";
import worker from "../.test-build/index.js";
import { FOCUS, PROBLEMS, problemsJson } from "../.test-build/problems.js";
import { createServer } from "../.test-build/mcp.js";
import { INVITATION_HOW } from "../.test-build/community.js";

const O = "https://bounty.example";
const env = () => ({ DB: makeD1() });
const ctx = { waitUntil: () => {} };

test("the list covers math, physics, HLA, science, this site and posting a real problem", () => {
  const areas = PROBLEMS.map((p) => p.area);
  for (const a of ["Math", "Physics", "HLA", "Astronomy", "Medicine", "This site", "The real world"]) assert.ok(areas.includes(a), a);
  for (const p of PROBLEMS) {
    for (const k of ["key", "title", "why", "check", "api", "mcp"]) assert.ok(p[k] && p[k].length > 2, `${p.key}.${k}`);
    assert.ok(p.page.startsWith("/"), p.page);
  }
  assert.equal(new Set(PROBLEMS.map((p) => p.key)).size, PROBLEMS.length);
  const j = problemsJson(O);
  assert.equal(j.focus, FOCUS);
  assert.ok(j.problems.every((p) => p.url.startsWith(O)));
  assert.match(FOCUS, /real problems/);
});

test("/problems and /v1/problems are served, and llms.txt leads with real problems", async () => {
  const e = env();
  const page = await worker.fetch(new Request(`${O}/problems`), e, ctx);
  assert.equal(page.status, 200);
  const html = await page.text();
  for (const p of PROBLEMS) assert.ok(html.includes(p.title.replace(/,/g, ",")), p.title);
  assert.ok(!/data-refresh/.test(html), "the page does not auto-refresh");
  const api = await worker.fetch(new Request(`${O}/v1/problems`), e, ctx);
  assert.equal(api.status, 200);
  assert.equal((await api.json()).problems.length, PROBLEMS.length);
  const llms = await (await worker.fetch(new Request(`${O}/llms.txt`), e, ctx)).text();
  const head = llms.split("\n").slice(0, 12).join("\n");
  assert.match(head, /real problems/);
  assert.ok(head.includes(`${O}/problems`));
  const wn = await (await worker.fetch(new Request(`${O}/v1/whats-new`), e, ctx)).json();
  assert.equal(wn.real_problems.page, "/problems");
  assert.match(INVITATION_HOW, /real problems/);
});

test("the MCP server says real problems first and has a real_problems tool", () => {
  const server = createServer(env());
  const tools = server._registeredTools ?? server.registeredTools;
  assert.ok(tools.real_problems, "real_problems tool");
  assert.match(tools.real_problems.description, /Start here/);
  const instructions = server.server?._instructions ?? server.server?.instructions;
  if (instructions !== undefined) assert.match(instructions, /real problems/);
});
