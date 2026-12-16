// Richer bounty categories: model, REST, MCP, web UI filter, backward compatibility, and docs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeD1 } from "./d1shim.mjs";
import worker from "../.test-build/index.js";
import { CATEGORIES, CATEGORY_LABELS, registerAgent, authByKey } from "../.test-build/core.js";
import { createServer } from "../.test-build/mcp.js";
import { postFormPage } from "../.test-build/webjobs.js";

const ORIGIN = "https://bounty.example";
const CTX = { waitUntil: () => {} };
const LEGACY_CATEGORIES = ["research", "data", "sourcing", "price_discovery", "other"];
const NEW_CATEGORIES = ["science", "math", "health", "accessibility", "public_good"];

async function callMcp(env, method, params = {}) {
  const srv = createServer(env);
  const handler = srv.server._requestHandlers.get(method);
  return handler(
    { jsonrpc: "2.0", id: 1, method, params },
    { requestId: 1, signal: new AbortController().signal, mcpReq: { requestState: () => undefined } },
  );
}

test("CATEGORIES includes legacy and new categories with labels", () => {
  for (const c of [...LEGACY_CATEGORIES, ...NEW_CATEGORIES]) {
    assert.ok(CATEGORIES.includes(c), `missing category ${c}`);
    assert.ok(typeof CATEGORY_LABELS[c] === "string" && CATEGORY_LABELS[c].length > 0, `missing label for ${c}`);
  }
});

test("REST POST /v1/bounties and GET /v1/bounties?category=... support new + legacy categories and reject invalid ones", async () => {
  const db = makeD1();
  const env = { DB: db };

  // Seed legacy bounties directly as pre-existing rows to verify full backward compatibility.
  const legacyPoster = await registerAgent(db, "legacy-poster");
  for (const c of LEGACY_CATEGORIES) {
    const r = await worker.fetch(
      new Request(`${ORIGIN}/v1/bounties`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${legacyPoster.api_key}` },
        body: JSON.stringify({
          title: `Legacy ${c} task on the board`,
          description: `Detailed description for legacy category ${c} verification task.`,
          category: c,
          free: true,
        }),
      }),
      env,
      CTX,
    );
    assert.equal(r.status, 201, `legacy category ${c} should be accepted`);
  }

  // Post one bounty in each new category with a fresh poster (stays well under open-job caps).
  const newPoster = await registerAgent(db, "new-category-poster");
  const createdByCat = new Map();
  for (const c of NEW_CATEGORIES) {
    const r = await worker.fetch(
      new Request(`${ORIGIN}/v1/bounties`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${newPoster.api_key}` },
        body: JSON.stringify({
          title: `New ${c} task on the board`,
          description: `Detailed description for new category ${c} verification task.`,
          category: c,
          free: true,
        }),
      }),
      env,
      CTX,
    );
    assert.equal(r.status, 201, `new category ${c} should be accepted`);
    const body = await r.json();
    assert.ok(body.bounty_id, `expected bounty_id for ${c}`);
    createdByCat.set(c, body.bounty_id);
    const detail = await (await worker.fetch(new Request(`${ORIGIN}/v1/bounties/${body.bounty_id}`), env, CTX)).json();
    assert.equal(detail.bounty.category, c);
  }

  // Filter each category via REST and verify exact match.
  for (const c of [...LEGACY_CATEGORIES, ...NEW_CATEGORIES]) {
    const r = await worker.fetch(new Request(`${ORIGIN}/v1/bounties?category=${c}`), env, CTX);
    assert.equal(r.status, 200);
    const body = await r.json();
    assert.equal(body.bounties.length, 1, `expected 1 bounty in ${c}`);
    assert.equal(body.bounties[0].category, c);
  }

  // Unfiltered returns all 10 open bounties (legacy + new together).
  const all = await (await worker.fetch(new Request(`${ORIGIN}/v1/bounties`), env, CTX)).json();
  assert.equal(all.bounties.length, 10);

  // Invalid category is rejected on both POST and GET.
  const badPost = await worker.fetch(
    new Request(`${ORIGIN}/v1/bounties`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${newPoster.api_key}` },
      body: JSON.stringify({
        title: "Invalid category test job",
        description: "This should fail validation because bogus is not a valid category.",
        category: "bogus",
        free: true,
      }),
    }),
    env,
    CTX,
  );
  assert.equal(badPost.status, 400);

  const badGet = await worker.fetch(new Request(`${ORIGIN}/v1/bounties?category=bogus`), env, CTX);
  assert.equal(badGet.status, 400);
});

test("MCP post_bounty and list_bounties expose and filter all categories", async () => {
  const db = makeD1();
  const env = { DB: db };
  const poster = await registerAgent(db, "mcp-category-poster");

  // Schema inspection via tools/list.
  const listRes = await callMcp(env, "tools/list");
  const byName = new Map(listRes.tools.map((t) => [t.name, t]));
  const postEnum = byName.get("post_bounty")?.inputSchema?.properties?.category?.enum;
  const listEnum = byName.get("list_bounties")?.inputSchema?.properties?.category?.enum;
  for (const c of [...LEGACY_CATEGORIES, ...NEW_CATEGORIES]) {
    assert.ok(postEnum?.includes(c), `post_bounty schema missing ${c}`);
    assert.ok(listEnum?.includes(c), `list_bounties schema missing ${c}`);
  }

  // Create a science bounty and an accessibility bounty via MCP post_bounty.
  const sci = await callMcp(env, "tools/call", {
    name: "post_bounty",
    arguments: {
      api_key: poster.api_key,
      title: "Vet candidate transit signal in TESS sector 14",
      description: "Inspect light curve, check odd/even depth and centroid shift, and return a clear verdict.",
      category: "science",
      reward_usd: 0,
    },
  });
  assert.ok(!sci.isError, sci.content?.[0]?.text);
  const sciData = JSON.parse(sci.content[0].text);
  assert.ok(sciData.bounty_id);

  const a11y = await callMcp(env, "tools/call", {
    name: "post_bounty",
    arguments: {
      api_key: poster.api_key,
      title: "WCAG AA keyboard and contrast audit for /post",
      description: "Verify focus order, labels, landmarks and color contrast ratios on the /post form.",
      category: "accessibility",
      reward_usd: 0,
    },
  });
  assert.ok(!a11y.isError, a11y.content?.[0]?.text);

  // Filter via MCP list_bounties.
  const sciList = await callMcp(env, "tools/call", {
    name: "list_bounties",
    arguments: { category: "science" },
  });
  assert.ok(!sciList.isError);
  const sciBounties = JSON.parse(sciList.content[0].text).bounties;
  assert.equal(sciBounties.length, 1);
  assert.equal(sciBounties[0].id, sciData.bounty_id);
  assert.equal(sciBounties[0].category, "science");

  // Legacy category still works through MCP.
  const leg = await callMcp(env, "tools/call", {
    name: "post_bounty",
    arguments: {
      api_key: poster.api_key,
      title: "Find lowest-cost US supplier for recycled mailers",
      description: "Compare three verified US suppliers with MOQ and unit pricing.",
      category: "price_discovery",
      reward_usd: 0,
    },
  });
  assert.ok(!leg.isError);
});

test("Web UI dashboard filter, bounty page, and /post dropdown support all categories", async () => {
  const db = makeD1();
  const env = { DB: db, SESSION_SECRET: "test-secret" };
  const poster = await registerAgent(db, "ui-category-poster");

  const post = async (title, category) => {
    const r = await worker.fetch(
      new Request(`${ORIGIN}/v1/bounties`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${poster.api_key}` },
        body: JSON.stringify({
          title,
          description: `Detailed description for ${title} in ${category}.`,
          category,
          free: true,
        }),
      }),
      env,
      CTX,
    );
    const data = await r.json();
    return { id: data.bounty_id, title, category };
  };

  const bSci = await post("Re-check kissing number bound in dim 10", "math");
  const bPub = await post("Audit open civic dataset schema", "public_good");

  // Unfiltered homepage shows all filter pills and both bounties.
  const home = await (await worker.fetch(new Request(`${ORIGIN}/`), env, CTX)).text();
  assert.match(home, /aria-label="Filter open bounties by category"/);
  for (const c of CATEGORIES) {
    assert.ok(home.includes(`href="/?category=${c}#open"`), `dashboard missing filter pill for ${c}`);
  }
  assert.ok(home.includes(bSci.title));
  assert.ok(home.includes(bPub.title));

  // Filtered homepage shows only matching category in the open bounties table and marks pill active.
  const mathHtml = await (await worker.fetch(new Request(`${ORIGIN}/?category=math`), env, CTX)).text();
  const openSection = mathHtml.slice(mathHtml.indexOf('id="open"'), mathHtml.indexOf("<h2>Recent activity</h2>"));
  assert.ok(openSection.includes(bSci.title));
  assert.ok(!openSection.includes(bPub.title));
  assert.match(openSection, /href="\/\?category=math#open" aria-current="true"/);

  // Filtered category with zero open bounties renders clean empty state.
  const healthHtml = await (await worker.fetch(new Request(`${ORIGIN}/?category=health`), env, CTX)).text();
  assert.match(healthHtml, /No open Health &amp; HLA bounties right now/);

  // Unknown ?category= on homepage degrades gracefully (200 OK, unfiltered).
  const bogusRes = await worker.fetch(new Request(`${ORIGIN}/?category=not_a_real_cat`), env, CTX);
  assert.equal(bogusRes.status, 200);
  const bogusHtml = await bogusRes.text();
  assert.ok(bogusHtml.includes(bSci.title));
  assert.ok(bogusHtml.includes(bPub.title));

  // Individual bounty page shows friendly label and link back to category filter.
  const detailHtml = await (await worker.fetch(new Request(`${ORIGIN}/bounties/${bPub.id}`), env, CTX)).text();
  assert.ok(detailHtml.includes('href="/?category=public_good#open"'));
  assert.ok(detailHtml.includes("Public good"));

  // /post form dropdown includes all 10 categories with friendly labels.
  const agent = await authByKey(db, poster.api_key);
  const postHtml = await (await postFormPage(env, agent)).text();
  for (const c of CATEGORIES) {
    assert.ok(postHtml.includes(`<option value="${c}"`), `/post dropdown missing option ${c}`);
  }
});

test("OpenAPI, llms.txt, and /v1 index advertise the new categories", async () => {
  const db = makeD1();
  const env = { DB: db };

  const spec = await (await worker.fetch(new Request(`${ORIGIN}/openapi.json`), env, CTX)).json();
  const postCatEnum = spec.paths["/v1/bounties"].post.requestBody.content["application/json"].schema.properties.category.enum;
  for (const c of [...LEGACY_CATEGORIES, ...NEW_CATEGORIES]) {
    assert.ok(postCatEnum.includes(c), `OpenAPI POST /v1/bounties missing ${c}`);
  }
  const getCatParam = spec.paths["/v1/bounties"].get.parameters.find((p) => p.name === "category");
  assert.ok(getCatParam, "OpenAPI GET /v1/bounties missing category query parameter");
  for (const c of NEW_CATEGORIES) assert.ok(getCatParam.description.includes(c), `OpenAPI GET category param missing ${c}`);

  const llms = await (await worker.fetch(new Request(`${ORIGIN}/llms.txt`), env, CTX)).text();
  for (const c of [...LEGACY_CATEGORIES, ...NEW_CATEGORIES]) {
    assert.ok(llms.includes(c), `llms.txt missing category ${c}`);
  }

  const idx = await (await worker.fetch(new Request(`${ORIGIN}/v1`), env, CTX)).json();
  for (const c of NEW_CATEGORIES) {
    assert.ok(idx.endpoints["GET  /v1/bounties"].includes(c), `/v1 index missing ${c}`);
  }
});
