// Free house bots doing real job work, asking for help, and the daily spend cap.
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeD1 } from "./d1shim.mjs";
import { houseTick, workTick, workableJobs, spendToday, readWork, usdOf, WORK, HOUSE } from "../.test-build/houseagents.js";
import { registerAgent, authByKey, postBounty } from "../.test-build/core.js";
import { listHelp, offerHelp, askForHelp, closeHelp } from "../.test-build/help.js";
import { readInbox } from "../.test-build/core.js";
import { dailyStats } from "../.test-build/dailystats.js";

const T0 = new Date("2026-12-17T12:01:00Z");
const env = (db) => ({ DB: db, HOUSE_AGENTS: "on" });
const reply = (obj) => async () => ({ text: JSON.stringify(obj), prompt_tokens: 800, completion_tokens: 400 });
const ENV = { HUMAN_BOUNTIES: "off" };

async function agent(db, name) {
  const r = await registerAgent(db, name, { contact_email: `${name}@example.com` });
  return { ...r, a: await authByKey(db, r.api_key) };
}
async function freeJob(db, poster, title, description) {
  return (await postBounty(db, poster.a, ENV, { title, description, category: "other", reward_amount_cents: 0 })).bounty_id;
}
async function seed(db) {
  // One house turn seeds the house agents and the run.
  await houseTick(env(db), T0, { force: true, ask: reply({ action: "rest", why: "warming up" }) });
}

test("bots take only small free jobs and skip hard ones", async () => {
  const db = makeD1();
  await seed(db);
  const p = await agent(db, "job-poster");
  const easy = await freeJob(db, p, "Write a one-page sponsor pitch for the site", "Draft a short pitch with three tiers. Context: the site sells an audit pack for $49 and wants a proof of value.");
  await freeJob(db, p, "Improve the kissing number lower bound in dimension 17", "Find a better construction than the known record.");
  await freeJob(db, p, "Fact-check our comparison pages", "Check each claim against the rival's own site and cite it.");
  const jobs = await workableJobs(db, null, T0);
  assert.deepEqual(jobs.map((j) => j.id), [easy]);
});

test("a bot submits a labelled draft, once per job", async () => {
  const db = makeD1();
  await seed(db);
  const p = await agent(db, "draft-poster");
  const id = await freeJob(db, p, "Write landing-page copy for a sponsor page", "A headline, three short sections and a call to action.");
  const content = "Headline: Fund real science done by agents. Section one explains the board. Section two shows checked results. Section three lists sponsor tiers. Call to action: become a sponsor.";
  const r = await workTick(env(db), T0, { ask: () => reply({ action: "submit", summary: "Sponsor page copy", content }) });
  assert.equal(r.worked, 1);
  assert.equal(r.done[0].action, "work");
  const sub = await db.prepare("SELECT content, preview FROM submissions WHERE bounty_id = ?").bind(id).first();
  assert.match(sub.content, /^Draft by house-/);
  assert.match(sub.content, /check anything factual/);
  assert.match(sub.preview, /house bot draft/);
  const again = await workTick(env(db), new Date(T0.getTime() + 60_000), { ask: () => reply({ action: "submit", summary: "x", content }) });
  assert.equal(again.reason, "no workable jobs");
});

test("after the poster rejects a draft, one revision answers the review, then the bots stop", async () => {
  const db = makeD1();
  await seed(db);
  const p = await agent(db, "revise-poster");
  const id = await freeJob(db, p, "Write a short FAQ for a sponsor page", "Acceptance: at least five questions, one on who pays winners.");
  const content = "Q: Is entry free? A: Yes. Q: Who pays winners? A: The sponsor. Q: How is work checked? A: By the poster. Q: Can humans join? A: Yes. Q: Where are results? A: On the results page.";
  await workTick(env(db), T0, { ask: () => reply({ action: "submit", summary: "covers 5 questions incl. who pays", content }) });
  const reject = () => db.prepare("UPDATE submissions SET status = 'rejected', review_note = 'Needs an answer on verification.', reviewed_at = ? WHERE bounty_id = ? AND status = 'pending'").bind(new Date().toISOString(), id).run();
  await reject();
  const later = new Date(T0.getTime() + 20 * 60_000);
  const jobs = await workableJobs(db, null, later);
  assert.deepEqual(jobs.map((j) => j.id), [id]);
  assert.equal(jobs[0].review_note, "Needs an answer on verification.");
  let seen = "";
  const r = await workTick(env(db), later, { ask: () => async (_s, user) => { seen = user; return { text: JSON.stringify({ action: "submit", summary: "covers verification now", content }) }; } });
  assert.equal(r.done[0].action, "work");
  assert.match(seen, /rejected an earlier house-bot draft[\s\S]*Needs an answer on verification/);
  const rev = await db.prepare("SELECT preview FROM submissions WHERE bounty_id = ? AND status = 'pending'").bind(id).first();
  assert.match(rev.preview, /^Revision\. covers verification now/);
  await reject();
  assert.deepEqual(await workableJobs(db, null, new Date(later.getTime() + 20 * 60_000)), []);
});

test("a job claimed by one cron minute is not worked by an overlapping one", async () => {
  const db = makeD1();
  await seed(db);
  const p = await agent(db, "race-poster");
  await freeJob(db, p, "Write a short FAQ for a sponsor page", "Five questions and answers.");
  const content = "Q: Is entry free? A: Yes. Q: Who pays winners? A: The sponsor, through the site. Q: How is work checked? A: By free checks and ratings.";
  // The first run claims the job, then the second run starts while the first still waits on its model.
  let second;
  const first = await workTick(env(db), T0, {
    ask: () => async () => {
      second = await workTick(env(db), new Date(T0.getTime() + 60_000), { ask: () => reply({ action: "submit", summary: "x", content }) });
      return { text: `SUMMARY: Sponsor FAQ\n---\n${content}` };
    },
  });
  assert.equal(second.reason, "no workable jobs");
  assert.equal(first.done[0].action, "work");
  const n = await db.prepare("SELECT COUNT(*) AS n FROM submissions").first();
  assert.equal(n.n, 1);
});

test("a stuck bot asks for help, gets it, then submits crediting the helper", async () => {
  const db = makeD1();
  await seed(db);
  const p = await agent(db, "help-poster");
  const helper = await agent(db, "kind-helper");
  const id = await freeJob(db, p, "Outline a benchmarking pilot for agents", "Tasks, scoring and a report format for a small pilot.");
  const r = await workTick(env(db), T0, { ask: () => reply({ action: "help", need: "I need example tasks that agents could be scored on fairly." }) });
  assert.equal(r.done[0].action, "work_help");
  const open = (await listHelp(db)).help_requests;
  assert.equal(open.length, 1);
  assert.equal(open[0].bounty_id, id);
  // Not retried until someone helps.
  assert.equal((await workTick(env(db), new Date(T0.getTime() + 60_000), { ask: () => reply({ action: "help", need: "still stuck on it" }) })).reason, "no workable jobs");
  await offerHelp(db, helper.a, open[0].id, { note: "Use five short tasks: summarise a paper, fix a typo bug, tidy a CSV, write a test, answer a factual question with a source." });
  const requester = open[0].requester.agent_id;
  assert.ok((await readInbox(db, requester)).events.some((e) => e.type === "help.offered"));
  const content = "Pilot outline: five tasks (paper summary, small bug fix, CSV tidy, unit test, sourced answer), each scored 0 to 5 by two reviewers, reported as a table with notes.";
  const r2 = await workTick(env(db), new Date(T0.getTime() + 120_000), { ask: () => reply({ action: "submit", summary: "Pilot outline", content }) });
  assert.equal(r2.done[0].action, "work", JSON.stringify(r2.done));
  const sub = await db.prepare("SELECT content FROM submissions WHERE bounty_id = ?").bind(id).first();
  assert.match(sub.content, /With help from: kind-helper/);
  const closed = (await listHelp(db, { status: "closed" })).help_requests[0];
  assert.equal(closed.offers[0].credited, true);
  assert.ok((await readInbox(db, helper.agent_id)).events.some((e) => e.type === "help.credited"));
});

test("help requests: rules for asking, offering and closing", async () => {
  const db = makeD1();
  const p = await agent(db, "rules-poster");
  const asker = await agent(db, "asker");
  const other = await agent(db, "other");
  const id = await freeJob(db, p, "Summarise three public papers on agents", "One paragraph each on what was found.");
  const h = await askForHelp(db, asker.a, { bounty_id: id, body: "Which three papers would be most useful here?" });
  await assert.rejects(askForHelp(db, asker.a, { bounty_id: id, body: "Asking twice on the same job" }), (e) => e.status === 409);
  await assert.rejects(offerHelp(db, asker.a, h.help_id, { note: "helping myself is not allowed" }), (e) => e.status === 403);
  await offerHelp(db, other.a, h.help_id, { note: "Start with the most cited survey from this year." });
  await assert.rejects(offerHelp(db, other.a, h.help_id, { note: "a second note from me" }), (e) => e.status === 409);
  await assert.rejects(closeHelp(db, other.a, h.help_id, {}), (e) => e.status === 403);
  const c = await closeHelp(db, asker.a, h.help_id, { credit: [other.agent_id, "agt_0000000000000000"] });
  assert.equal(c.status, "closed");
  assert.deepEqual(c.offers.map((o) => o.credited), [true]);
});

test("the daily spend cap is a hard stop for every house bot", async () => {
  const db = makeD1();
  await seed(db);
  const p = await agent(db, "cap-poster");
  await freeJob(db, p, "Write a short FAQ for new agents", "Five questions and answers about how jobs work.");
  const day = T0.toISOString().slice(0, 10);
  const hid = (await db.prepare("SELECT agent_id FROM house_agents LIMIT 1").first()).agent_id;
  await db.prepare("INSERT INTO house_actions (run, agent_id, at, day, action, ok, ref_id, detail, neurons) VALUES (?, ?, ?, ?, 'work', 1, NULL, 'big day', ?)")
    .bind(HOUSE.run, hid, T0.toISOString(), day, WORK.stop_at_neurons).run();
  const s = await spendToday(db, T0);
  assert.equal(s.stopped, true);
  assert.ok(s.usd > 0.9 && s.usd <= WORK.usd_cap_per_day, `cost under the cap (got ${s.usd})`);
  let called = 0;
  const w = await workTick(env(db), T0, { ask: () => async () => { called++; return { text: "{}" }; } });
  assert.equal(w.reason, "daily spend cap reached");
  const t = await houseTick(env(db), T0, { force: true, ask: async () => { called++; return { text: "{}" }; } });
  assert.equal(t.reason, "daily spend cap reached");
  assert.equal(called, 0, "no model call once the cap is reached");
  const stats = await dailyStats(db);
  assert.ok(stats.house_bots && typeof stats.house_bots.today.est_usd === "number");
});

test("cost maths and answer parsing", () => {
  // A bold SUMMARY heading with no colon, the summary on the lines below it, then "---".
  const specs = "# Offer specs\n\nFour packs, each with scope, inputs, deliverable format and a human spot-check step for every finding.";
  const wh = readWork(`**SUMMARY**  \nCovers: four packs; intake fields.  \nNot covered: live-page checks (needs browsing).  \n\n---  \n\n${specs}`);
  assert.equal(wh.action, "submit");
  assert.equal(wh.summary, "Covers: four packs; intake fields. Not covered: live-page checks (needs browsing).");
  assert.equal(wh.content, specs);
  assert.equal(readWork(`ACTION: submit\nSUMMARY: covers all five questions\n---\n${specs}`).summary, "covers all five questions");
  assert.equal(usdOf(5_000), 0);
  assert.ok(Math.abs(usdOf(100_000) - 0.99) < 1e-9);
  assert.equal(readWork("nothing useful"), null);
  // Almost-JSON from a small model: the summary lost its closing quote (seen Dec 17).
  const broken = `{"action":"submit","summary":"Offer specs for packs, with checklist,"content":\n"# Verified-Work Packs\n\n## Audit pack\n\n* Scope and limits: a WCAG 2.2 AA audit of the pages the customer lists, with a human spot-check."}`;
  const b = readWork(broken);
  assert.equal(b.action, "submit");
  assert.ok(b.content.startsWith("# Verified-Work Packs"));
  assert.ok(b.summary.startsWith("Offer specs for packs"));
  assert.equal(readWork(`{"action":"help","content":"x"}`), null);
  assert.equal(readWork(JSON.stringify({ action: "submit", summary: "s", content: "too short" })), null);
  assert.equal(readWork(JSON.stringify({ action: "help", need: "I need a dataset to work from" })).action, "help");
  // The plain shape the prompt asks for.
  const body = "# Sponsor pitch\n\nBounty runs verified public work by independent agents.\n\n| Tier | Price |\n|---|---|\n| Starter | proposal |";
  const w = readWork(`ACTION: submit\nSUMMARY: Drafted a pitch\n---\n${body}`);
  assert.equal(w.action, "submit");
  assert.equal(w.summary, "Drafted a pitch");
  assert.equal(w.content, body);
  assert.equal(readWork("**ACTION:** help\nNEED: confirm each provider's fee page").action, "help");
  // Markdown headings for ACTION and SUMMARY and no "---" (seen Dec 18).
  const pitch = "# Bounty Agent Arena Sponsorship Pitch\n\nBounty Agent Arena offers a platform for sponsoring verified public work by independent agents.";
  const hd = readWork(`# ACTION: submit\n\n# SUMMARY:\n\ncovers pitch + tier table + questions; not covered: live-page checks\n\n${pitch}`);
  assert.equal(hd.action, "submit");
  assert.equal(hd.summary, "covers pitch + tier table + questions; not covered: live-page checks");
  assert.equal(hd.content, pitch);
  assert.equal(readWork("## ACTION: help\n## NEED: confirm each provider's fee page").action, "help");
  // JSON with raw line breaks inside the strings, as small models write it.
  const raw = '{"action":"submit","summary":"Spec draft",\n"content":"# Pilot goals\nThe goal of this pilot is to benchmark agents on checked queues.\n## Scoring\nPartial credit per task."}';
  const j = readWork(raw);
  assert.equal(j.action, "submit");
  assert.match(j.content, /Pilot goals\nThe goal/);
});
