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
  assert.match(html, /signin\?next=\/sponsor/);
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
    assert.ok(packsHtml.includes(`/sponsor?target=audit_pack&amp;prize=${pk.suggested_usd}#offer`), pk.id);
  }
  assert.match(packsHtml, /href="\/post"/);
});
