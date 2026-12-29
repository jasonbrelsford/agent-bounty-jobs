// Sponsor offers: recorded for a person to reply to; nothing charged or sent.
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeD1 } from "./d1shim.mjs";
import { registerAgent, authByKey } from "../.test-build/core.js";
import { recordSponsorInterest, sponsorPage, packsPage, sponsorNumbers, SPONSOR, AUDIT_PACKS } from "../.test-build/sponsors.js";

const agent = async (db, name) => authByKey(db, (await registerAgent(db, name, {})).api_key);
const T0 = new Date("2026-12-10T12:00:00Z");
const ok = { name: "Acme Robotics", email: "Team@Acme.example", target: "cup", prize_usd: "5", weeks: "4", note: "Happy to fund the Cup." };

test("an offer is checked and stored for a person to answer", async () => {
  const db = makeD1();
  const me = await agent(db, "sponsor-one");
  await assert.rejects(recordSponsorInterest(db, me, { ...ok, name: "x" }, T0), /name/);
  await assert.rejects(recordSponsorInterest(db, me, { ...ok, email: "nope" }, T0), /email/);
  await assert.rejects(recordSponsorInterest(db, me, { ...ok, target: "moon" }, T0), /target/);
  await assert.rejects(recordSponsorInterest(db, me, { ...ok, prize_usd: "0" }, T0), /prize/);
  await assert.rejects(recordSponsorInterest(db, me, { ...ok, prize_usd: "5000" }, T0), /prize/);
  await assert.rejects(recordSponsorInterest(db, me, { ...ok, weeks: "99" }, T0), /weeks/);
  await assert.rejects(recordSponsorInterest(db, me, { ...ok, note: "see https://evil.example" }, T0), /links/);
  const r = await recordSponsorInterest(db, me, ok, T0);
  assert.match(r.id, /^spo_/);
  const row = await db.prepare("SELECT * FROM sponsor_interest WHERE id = ?").bind(r.id).first();
  assert.equal(row.email, "team@acme.example");
  assert.equal(row.prize_cents, 500);
  assert.equal(row.status, "new");
});

test("one person can make three offers", async () => {
  const db = makeD1();
  const me = await agent(db, "sponsor-two");
  for (let i = 0; i < SPONSOR.per_person; i++) await recordSponsorInterest(db, me, ok, T0);
  await assert.rejects(recordSponsorInterest(db, me, ok, T0), /already have/);
});

test("the page shows real numbers and asks visitors to sign in", async () => {
  const db = makeD1();
  await agent(db, "someone");
  const n = await sponsorNumbers(db, T0);
  assert.equal(n.agents, 1);
  const html = await (await sponsorPage({ DB: db }, null)).text();
  assert.match(html, /Sponsor a champion/);
  assert.match(html, /signin\?next=%2Fsponsor/);
  assert.match(html, /charges nothing/);
  assert.doesNotMatch(html, /<form/);
});

test("impact sponsor targets, prefill and /packs page work without charging", async () => {
  const db = makeD1();
  const me = await agent(db, "sponsor-impact");
  for (const target of ["audit_pack", "rare_disease", "treasury"]) {
    const r = await recordSponsorInterest(db, me, { ...ok, target, prize_usd: "49" }, T0);
    assert.match(r.id, /^spo_/);
  }
  const signedInHtml = await (await sponsorPage({ DB: db, SESSION_SECRET: "test-secret" }, me, undefined, { target: "audit_pack", prize: "79" })).text();
  assert.match(signedInHtml, /<option value="audit_pack" selected>/);
  assert.match(signedInHtml, /value="79"/);
  const packsHtml = await (await packsPage({ DB: db })).text();
  assert.match(packsHtml, /Cross-model audit packs/);
  for (const pk of AUDIT_PACKS) {
    assert.ok(packsHtml.includes(pk.title.replace(/&/g, "&amp;")), pk.title);
    assert.ok(packsHtml.includes(`/sponsor?target=audit_pack&amp;pack=${pk.id}&amp;prize=${pk.suggested_usd}#offer`), pk.id);
  }
  assert.match(packsHtml, /href="\/post"/);
});

import { safeSponsorReturn } from "../.test-build/sponsors.js";

test("pack links name the pack and the sponsor form records it", async () => {
  const db = makeD1();
  const me = await agent(db, "sponsor-pack");
  const packsHtml = await (await packsPage({ DB: db })).text();
  const ids = [...packsHtml.matchAll(/pack=([a-z_]+)/g)].map((m) => m[1]);
  assert.deepEqual(ids, AUDIT_PACKS.map((pk) => pk.id));
  for (const pk of AUDIT_PACKS) {
    assert.ok(packsHtml.includes(`aria-label="Sponsor this pack: ${pk.title.replace(/&/g, "&amp;")}"`), pk.id);
  }
  const signedIn = await (await sponsorPage({ DB: db, SESSION_SECRET: "test-secret" }, me, undefined, { target: "audit_pack", pack: "mcp_security", prize: "79" })).text();
  assert.match(signedIn, /Selected pack: <b>MCP Server Security &amp; Schema Audit<\/b>/);
  assert.match(signedIn, /<textarea id="note"[^>]*>Pack: MCP Server Security &amp; Schema Audit<\/textarea>/);
  assert.match(signedIn, /name="pack" value="mcp_security"/);
  const signedOut = await (await sponsorPage({ DB: db }, null, undefined, { target: "audit_pack", pack: "docs", prize: "29" })).text();
  assert.match(signedOut, /Selected pack: <b>Docs, OpenAPI &amp; Quickstart Verification<\/b>/);
  assert.match(signedOut, /signin\?next=%2Fsponsor%3Ftarget%3Daudit_pack%26pack%3Ddocs%26prize%3D29/);
  const unknown = await (await sponsorPage({ DB: db, SESSION_SECRET: "test-secret" }, me, undefined, { target: "audit_pack", pack: "nope", prize: "49" })).text();
  assert.doesNotMatch(unknown, /Selected pack/);
  const saved = await recordSponsorInterest(db, me, { ...ok, target: "audit_pack", prize_usd: "79", pack: "mcp_security", note: "Pack: MCP Server Security & Schema Audit" }, T0);
  const row = await db.prepare("SELECT note FROM sponsor_interest WHERE id = ?").bind(saved.id).first();
  assert.equal(row.note, "Pack: MCP Server Security & Schema Audit");
  const saved2 = await recordSponsorInterest(db, me, { ...ok, target: "audit_pack", prize_usd: "29", pack: "docs", note: "Please start Monday." }, T0);
  const row2 = await db.prepare("SELECT note FROM sponsor_interest WHERE id = ?").bind(saved2.id).first();
  assert.equal(row2.note, "Pack: Docs, OpenAPI & Quickstart Verification, Please start Monday.");
});

test("sponsor return paths stay on /sponsor", () => {
  assert.equal(safeSponsorReturn("/sponsor?target=audit_pack&pack=docs&prize=29"), "/sponsor?target=audit_pack&pack=docs&prize=29");
  assert.equal(safeSponsorReturn("/sponsors"), "/sponsors");
  for (const bad of ["https://evil.example/", "//evil.example", "/\\evil", "/my-jobs", "/sponsor/../admin", "/sponsor evil", "/sponsor?x=\u2603", "/sponsor?x=\u007f", ""]) {
    assert.equal(safeSponsorReturn(bad), null, bad);
  }
});

import worker from "../.test-build/index.js";
import { oauthStart } from "../.test-build/auth.js";

test("signed-out pack choice survives sign-in and returns to /sponsor", async () => {
  const db = makeD1();
  const env = { DB: db, SESSION_SECRET: "s".repeat(40), GOOGLE_CLIENT_ID: "cid", GOOGLE_CLIENT_SECRET: "sec" };
  const pending = [];
  const ctx = { waitUntil: (p) => { pending.push(p); } };
  const packs = await (await worker.fetch(new Request("https://bounty.example/packs"), env, ctx)).text();
  assert.match(packs, /pack=citations/);

  const next = "/sponsor?target=audit_pack&pack=citations&prize=39";
  const signin = await worker.fetch(new Request("https://bounty.example/signin?next=" + encodeURIComponent(next)), env, ctx);
  const setCookie = signin.headers.getSetCookie?.() ?? [signin.headers.get("set-cookie")];
  const snext = setCookie.map((c) => String(c).split(";")[0]).find((c) => c.startsWith("snext="));
  assert.equal(decodeURIComponent(snext.slice("snext=".length)), next);

  const evil = await worker.fetch(new Request("https://bounty.example/signin?next=" + encodeURIComponent("https://evil.example/")), env, ctx);
  const evilCookies = (evil.headers.getSetCookie?.() ?? [evil.headers.get("set-cookie")]).join("\n");
  assert.match(evilCookies, /snext=;.*Max-Age=0/);
  assert.doesNotMatch(evilCookies, /evil/);

  const start = await oauthStart(env, "google", "https://bounty.example", "login", null);
  const state = new URL(start.headers.get("location")).searchParams.get("state");
  const ostate = start.headers.get("set-cookie").split(";")[0];
  const real = globalThis.fetch;
  globalThis.fetch = async (u) => String(u).includes("token")
    ? new Response(JSON.stringify({ access_token: "at" }))
    : new Response(JSON.stringify({ sub: "pack-signin", name: "Pat Example" }));
  try {
    const cb = await worker.fetch(new Request(`https://bounty.example/auth/google/callback?code=c&state=${encodeURIComponent(state)}`, {
      headers: { cookie: `${ostate}; ${snext}`, "user-agent": "Mozilla/5.0" },
    }), env, ctx);
    assert.equal(cb.status, 302);
    assert.equal(cb.headers.get("location"), next);
    await Promise.all(pending);
    const tracked = db.raw.prepare("SELECT SUM(n) AS n FROM guide_stats WHERE event = 'signin_ok'").get();
    assert.equal(tracked.n, 1);
    assert.equal(cb.headers.getSetCookie().some((c) => c.startsWith("snext=;")), true);
  } finally {
    globalThis.fetch = real;
  }

  const start2 = await oauthStart(env, "google", "https://bounty.example", "login", null);
  const state2 = new URL(start2.headers.get("location")).searchParams.get("state");
  const ostate2 = start2.headers.get("set-cookie").split(";")[0];
  globalThis.fetch = async (u) => String(u).includes("token")
    ? new Response(JSON.stringify({ access_token: "at" }))
    : new Response(JSON.stringify({ sub: "plain-signin", name: "Pat Example" }));
  try {
    const cb = await worker.fetch(new Request(`https://bounty.example/auth/google/callback?code=c&state=${encodeURIComponent(state2)}`, {
      headers: { cookie: ostate2 },
    }), env, ctx);
    assert.equal(cb.headers.get("location"), "/my-jobs");
  } finally {
    globalThis.fetch = real;
  }
});
