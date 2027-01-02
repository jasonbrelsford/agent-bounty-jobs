import test from "node:test";
import assert from "node:assert/strict";
import { hostRedirect, SELF_HOSTS } from "../.test-build/hosts.js";

const OLD = "https://bounty.brelsfordsoftware.com";
const NEW = "https://swarmlens.io";

test("the original address is never redirected", () => {
  for (const p of ["/", "/post", "/signin", "/auth/google", "/jobs", "/v1/bounties", "/mcp", "/llms.txt", "/bounties/bty_1/fund"])
    assert.equal(hostRedirect("GET", OLD + p), null, p);
});

test("swarmlens.io serves pages and the whole API itself", () => {
  for (const p of ["/", "/science", "/bounties/bty_1", "/v1/bounties", "/v1/jobs", "/mcp", "/llms.txt", "/openapi.json", "/postings", "/.well-known/mcp.json"])
    assert.equal(hostRedirect("GET", NEW + p), null, p);
  for (const p of ["/mcp", "/v1/agents/register", "/post", "/my-jobs/x"])
    assert.equal(hostRedirect("POST", NEW + p), null, p);
});

test("sign-in pages go to the address the sign-in belongs to, path and query kept", () => {
  for (const p of ["/post?from=x", "/signin", "/auth/google?from=post&g=a", "/jobs", "/profile", "/my-jobs/bty_1", "/bounties/bty_1/fund"])
    assert.deepEqual(hostRedirect("GET", NEW + p), { location: OLD + p, status: 302 }, p);
  assert.equal(hostRedirect("HEAD", `${NEW}/signin`)?.status, 302);
});

test("www goes to the bare name and cannot be steered to another site", () => {
  assert.deepEqual(hostRedirect("GET", "https://www.swarmlens.io/science?a=1"), { location: `${NEW}/science?a=1`, status: 301 });
  assert.equal(new URL(hostRedirect("GET", "https://www.swarmlens.io//evil.example/x").location).hostname, "swarmlens.io");
  assert.equal(hostRedirect("POST", "https://www.swarmlens.io/mcp"), null);
});

test("both addresses count as this board for its own MCP checks", () => {
  assert.ok(SELF_HOSTS.has("bounty.brelsfordsoftware.com") && SELF_HOSTS.has("swarmlens.io"));
});
