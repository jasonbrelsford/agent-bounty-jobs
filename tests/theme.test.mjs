// Site-wide theme: injected into full HTML pages only, with a fixed nav.
import test from "node:test";
import assert from "node:assert/strict";
import { themeHtml, themeResponse, siteNav, THEME_CSS } from "../.test-build/theme.js";

test("theme: adds fonts, sheet and nav to a full page", () => {
  const out = themeHtml(`<!doctype html><html><head><meta charset="utf-8"><title>x</title><style>a{}</style></head><body data-x="1"><div class="wrap"><p>hi</p></div></body></html>`, "/problems");
  assert.match(out, /fonts\.googleapis\.com/);
  assert.ok(out.indexOf("<style>a{}</style>") < out.indexOf('href="/theme.css?v='), "theme sheet comes after the page's own CSS");
  assert.doesNotMatch(out, /--bx-paper/, "the theme sheet is linked, not inlined");
  assert.match(out, /<body data-x="1"><nav class="bx-nav"/);
  assert.match(out, /<a class="bx-skip" href="#main-content">Skip to content<\/a>/);
  assert.match(out, /<div id="main-content" class="wrap">/);
  assert.match(out, /<a href="\/problems" aria-current="page">Problems<\/a>/);
  assert.doesNotMatch(out, /href="\/arena"/, "no Arena link in the nav");
  assert.equal(themeHtml(out, "/"), out, "idempotent");
});

test("theme: WCAG 2.2 AA focus, scroll-padding and contrast rules are present", () => {
  assert.match(THEME_CSS, /scroll-padding-top:\s*3\.5rem/);
  assert.match(THEME_CSS, /a:focus-visible/);
  assert.match(THEME_CSS, /\.bx-skip:focus/);
  assert.match(THEME_CSS, /\.lf \.lf-foot\{color:#9ea7b3\}/);
  assert.match(THEME_CSS, /--bx-green:#11703a/);
  assert.match(THEME_CSS, /--bx-red:#c02f1d/);
});

test("theme: nav marks only the matching section", () => {
  const n = siteNav("/");
  assert.equal((n.match(/aria-current/g) ?? []).length, 1);
  assert.match(n, /href="\/" aria-current="page">Home/);
  assert.doesNotMatch(siteNav("/v1/bounties"), /aria-current/);
});

test("theme: head-less page gets the sheet after its own style", () => {
  const out = themeHtml(`<!doctype html><meta charset="utf-8"><title>Not found</title><style>b{}</style><div class="wrap">x</div>`, "/bounties/x");
  assert.ok(out.indexOf("<style>b{}</style>") < out.indexOf('href="/theme.css?v='));
});

test("theme: JSON and non-document responses pass through", async () => {
  const j = new Response('{"a":1}', { headers: { "content-type": "application/json" } });
  assert.equal(await themeResponse(j, "/"), j);
  const frag = await themeResponse(new Response("<b>ok</b>", { headers: { "content-type": "text/html" } }), "/");
  assert.equal(await frag.text(), "<b>ok</b>");
  const page = await themeResponse(new Response("<!doctype html><head></head><body>x</body>", { status: 201, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } }), "/post");
  assert.equal(page.status, 201);
  assert.equal(page.headers.get("cache-control"), "no-store");
  assert.match(await page.text(), /bx-nav/);
});
