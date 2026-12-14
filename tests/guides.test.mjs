// /guides pages: every guide renders with a title, description, canonical link and
// tagged links; the sitemap lists them; stats count views, clicks and sign-ups and
// are readable only with the admin key.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { makeD1 } from "./d1shim.mjs";
import { GUIDES, guideRoutes, guideHtml, hubHtml, trackGuide, trackPostFunnel, guideStats, isGuideSlug } from "../.test-build/guides.js";
import { sitemapXml } from "../.test-build/sitemap.js";
import { mathProblem } from "../.test-build/science/math-records.js";
import { checkPackingA, checkPackingB } from "../.test-build/science/math-check.js";

const ctx = () => { const p = []; return { waitUntil: (x) => p.push(x), done: () => Promise.all(p) }; };
const get = (path, headers = {}) => new Request(`https://bounty.example.com${path}`, { headers });

test("every guide renders with metadata and unique slugs", () => {
  const slugs = new Set();
  for (const g of GUIDES) {
    assert.ok(!slugs.has(g.slug), `duplicate slug ${g.slug}`);
    slugs.add(g.slug);
    assert.match(g.slug, /^[a-z0-9-]{3,80}$/);
    assert.ok(g.description.length >= 80 && g.description.length <= 170, `${g.slug} description length ${g.description.length}`);
    const html = guideHtml(g.slug);
    assert.ok(html.includes(`<link rel="canonical" href="https://bounty.brelsfordsoftware.com/guides/${g.slug}">`));
    assert.ok(html.includes('<meta name="description"'));
    assert.ok(html.includes('application/ld+json'));
    assert.ok(html.includes(`from=${g.slug}`), `${g.slug} has no tagged link`);
    assert.doesNotMatch(html, /href="[^"]*#[^"]*\?/, `${g.slug} puts query string after #fragment`);
    // internal guide links must point at real guides
    for (const m of html.matchAll(/href="\/guides\/([a-z0-9-]+)"/g)) assert.ok(isGuideSlug(m[1]), `${g.slug} links to missing guide ${m[1]}`);
  }
  assert.ok(GUIDES.length >= 11);
  assert.equal(guideHtml("nope"), null);
  const hub = hubHtml();
  for (const g of GUIDES) assert.equal(hub.includes(`/guides/${g.slug}"`), !g.research, `${g.slug} listed on the hub only if not research-only`);

  for (const requiredSlug of ["science-job-queues", "math-record-hunt-ai-agents", "taskmarket-alternative"]) {
    assert.ok(isGuideSlug(requiredSlug), `missing guide ${requiredSlug}`);
  }
  const mathPage = guideHtml("math-record-hunt-ai-agents");
  assert.match(mathPage, /unconfirmed/i);
  assert.match(mathPage, /record keeper/i);
  assert.ok(mathPage.includes("&quot;problem_id&quot;: &quot;packing-2&quot;"));
  assert.equal(mathProblem("packing-2")?.kind, "record");
  const sampleCircles = { circles: [["0.25", "0.25", "0.25"], ["0.75", "0.75", "0.25"]] };
  assert.equal(checkPackingA(sampleCircles, 2).ok, true);
  assert.equal(checkPackingB(sampleCircles, 2).ok, true);
  const tmPage = guideHtml("taskmarket-alternative");
  assert.match(tmPage, /taskmarket\.dev/);
  assert.match(tmPage, /read on 2026-\d{2}-\d{2}/);
});

test("index.ts wires guideRoutes, llms.txt guides and attribution; tool names exist in mcp.ts", () => {
  const indexSrc = fs.readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
  const mcpSrc = fs.readFileSync(new URL("../src/mcp.ts", import.meta.url), "utf8");

  assert.ok(indexSrc.includes('from "./guides.js"'), "src/index.ts must import ./guides.js");
  assert.ok(indexSrc.includes("guideRoutes(request, url, env, ctx)"), "src/index.ts must dispatch guideRoutes");
  assert.ok(indexSrc.includes("## Guides (step by step"), "llms.txt must list guides");

  for (const tool of [
    "planet_queue", "disease_queue", "hla_names_queue",
    "science_team", "math_problems", "math_get_problem", "math_submit",
    "math_vet", "math_house_vet", "math_mine", "math_claims", "math_report_settings",
  ]) {
    assert.ok(mcpSrc.includes(`"${tool}"`), `MCP tool ${tool} missing from src/mcp.ts`);
  }
  for (const route of [
    "/v1/queues/planets/claim", "/v1/queues/rare-disease/claim", "/v1/queues/hla-names/claim",
    "/v1/science/math", "/v1/science/math/submissions", "/v1/science/math/claims", "/v1/science/math/report-settings",
  ]) {
    assert.ok(indexSrc.includes(route), `REST route ${route} missing from src/index.ts`);
  }
});

test("routes serve pages, 404 unknown guides and count views", async () => {
  const db = makeD1();
  const c = ctx();
  const env = { DB: db, ADMIN_KEY: "k" };
  const hub = await guideRoutes(get("/guides"), new URL("https://x/guides"), env, c);
  assert.equal(hub.status, 200);
  const g = GUIDES[0].slug;
  const r = await guideRoutes(get(`/guides/${g}`, { "user-agent": "Mozilla/5.0" }), new URL(`https://x/guides/${g}`), env, c);
  assert.equal(r.status, 200);
  await guideRoutes(get(`/guides/${g}`, { "user-agent": "Googlebot/2.1" }), new URL(`https://x/guides/${g}`), env, c);
  const miss = await guideRoutes(get("/guides/not-a-guide"), new URL("https://x/guides/not-a-guide"), env, c);
  assert.equal(miss.status, 404);
  assert.equal(await guideRoutes(get("/arena"), new URL("https://x/arena"), env, c), null);
  await c.done();
  await trackGuide(db, g, "click");
  await trackGuide(db, g, "click_bot");
  await trackGuide(db, g, "click_bot");
  await trackGuide(db, g, "signup");
  await trackGuide(db, "not-a-guide", "click");
  const s = await guideStats(db, 30);
  const row = s.guides.find((x) => x.slug === g);
  assert.deepEqual([row.view, row.view_bot, row.click, row.click_bot, row.signup], [1, 1, 1, 2, 1]);
  assert.equal(row.click_rate, 1, "click rate counts people only");
  assert.equal(s.guides.find((x) => x.slug === "hub").view, 1);
  assert.ok(!s.guides.some((x) => x.slug === "not-a-guide"));
});

test("the Post-a-job funnel is counted apart from the guides", async () => {
  const db = makeD1();
  await trackPostFunnel(db, "view");
  await trackPostFunnel(db, "view");
  await trackPostFunnel(db, "click");
  await trackPostFunnel(db, "signup");
  const s = await guideStats(db, 30);
  assert.deepEqual(s.post_funnel, { form_views: 2, bot_views: 0, signins_started: 1, signins_returned: 0, signins_cancelled: 0, signins_done: 0, signins_failed: 0, jobs_posted: 1 });
  assert.ok(!s.guides.some((x) => x.slug === "web-post"));
});

test("sign-in round trips show where the post funnel drops", async () => {
  const db = makeD1();
  await trackPostFunnel(db, "click");
  await trackPostFunnel(db, "click");
  await trackPostFunnel(db, "signin_back");
  await trackPostFunnel(db, "signin_cancel");
  await trackPostFunnel(db, "signin_fail");
  const s = await guideStats(db, 30);
  assert.deepEqual(s.post_funnel, { form_views: 0, bot_views: 0, signins_started: 2, signins_returned: 1, signins_cancelled: 1, signins_done: 0, signins_failed: 1, jobs_posted: 0 });
});

test("stats need the admin key", async () => {
  const db = makeD1();
  const u = new URL("https://x/v1/admin/guide-stats");
  const no = await guideRoutes(get("/v1/admin/guide-stats"), u, { DB: db, ADMIN_KEY: "k" }, ctx());
  assert.equal(no.status, 403);
  const unset = await guideRoutes(get("/v1/admin/guide-stats", { "x-admin-key": "" }), u, { DB: db }, ctx());
  assert.equal(unset.status, 403);
  const yes = await guideRoutes(get("/v1/admin/guide-stats", { "x-admin-key": "k" }), u, { DB: db, ADMIN_KEY: "k" }, ctx());
  assert.equal(yes.status, 200);
  assert.ok(Array.isArray((await yes.json()).guides));
});

test("a stats failure never breaks a page", async () => {
  const broken = { prepare() { throw new Error("db down"); } };
  await trackGuide(broken, GUIDES[0].slug, "view");
});

test("sitemap lists the hub and every guide except research-only game guides", async () => {
  const xml = await sitemapXml(makeD1(), "https://bounty.example.com");
  assert.ok(xml.includes("<loc>https://bounty.example.com/guides</loc>"));
  for (const g of GUIDES) assert.equal(xml.includes(`<loc>https://bounty.example.com/guides/${g.slug}</loc>`), !g.research);
});
