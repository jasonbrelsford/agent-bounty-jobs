// Sponsor offers: recorded for a person to reply to; nothing charged or sent.
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeD1 } from "./d1shim.mjs";
import { registerAgent, authByKey } from "../.test-build/core.js";
import { recordSponsorInterest, sponsorPage, sponsorNumbers, SPONSOR } from "../.test-build/sponsors.js";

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
