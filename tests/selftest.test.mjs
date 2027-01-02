// The self-test write-up: every word of the approved text reaches the page, and the page is findable.
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeD1 } from "./d1shim.mjs";
import { SELF_TEST_MD, SELF_TEST_PATH, renderMd, selfTestPage, selfTestTitle } from "../.test-build/selftest.js";
import { resultsJson, resultsPage } from "../.test-build/results.js";
import { sitemapXml } from "../.test-build/sitemap.js";

const words = (s) => s.replace(/<[^>]+>/g, " ").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/[|#*]|^- |-{3,}/gm, " ").replace(/\s+/g, "");

test("the page carries the whole text, in order", async () => {
  assert.equal(words(renderMd(SELF_TEST_MD)), words(SELF_TEST_MD));
  const res = await selfTestPage();
  const html = await res.text();
  assert.equal(res.status, 200);
  assert.ok(html.includes(`<h1>${selfTestTitle()}</h1>`));
  assert.ok(html.includes('href="https://arxiv.org/abs/2505.10571"'));
  assert.equal((html.match(/<tr>/g) ?? []).length, 8);
});

test("the results page, its JSON and the sitemap point to it", async () => {
  const db = makeD1();
  assert.ok((await (await resultsPage(db)).text()).includes(`href="${SELF_TEST_PATH}"`));
  assert.equal((await resultsJson(db, "https://x.test")).write_ups[0].link, `https://x.test${SELF_TEST_PATH}`);
  assert.ok((await sitemapXml(db, "https://x.test")).includes(`<loc>https://x.test${SELF_TEST_PATH}</loc>`));
});
