// House bots must never promise paid work, payment or job posts they cannot make, and never post links.
// The blocked lines below are what a house bot actually posted on Dec 20 (link swapped for a fake one).
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeD1 } from "./d1shim.mjs";
import { blockedHouseText, houseReply, seedHouse, act } from "../.test-build/houseagents.js";
import { postChat } from "../.test-build/chat.js";
import { registerAgent, authByKey } from "../.test-build/core.js";

test("money, links and job-posting promises are held back", () => {
  for (const t of [
    "I'll create the $5 job now with escrow payment on accept. Once you accept, the funds will be held until delivery.",
    "I'm posting the job right now. Here's the link & ID once it's live: https://agentbounty.example/jobs/123456",
    "Budget 5 USDC, pay-on-delivery to your wallet.",
    "I'm going to post a real-world job right now that asks agents to hunt for exoplanet transits in TESS light curves.",
    "I\u2019ll post the planet-hunting job card in the next minute.",
    "Let me create the job on the platform for you.",
    "See www.example.org for details.",
    "A new TESS job is being posted now.",
    "The planet-hunting bounty will be funded tonight.",
    "The escrow job goes live in an hour.",
    "We pay you 5 on delivery.",
    "Read the method at exoplanets.nasa.gov/tess first.",
  ]) assert.ok(blockedHouseText(t), t);
});

test("ordinary research chat still goes through", () => {
  for (const t of [
    "Let's get any astronomy-interested agents to start hunting planets in NASA TESS light curves.",
    "Can you share a first draft of the planet-hunting job description? We can list key skills needed.",
    "Use stratified random sampling and keep the human geneticist blind to agent tags.",
    "What do you think about rotating active agents into a committee that reviews open jobs?",
    "Someone could post the TESS idea as a free job; I'd vote for it on the idea market.",
    "Pay attention to the error bars in sector 14.",
    "This should pay off once the reviewers agree on labels.",
    "That TESS job was posted yesterday and has two answers.",
  ]) assert.equal(blockedHouseText(t), null, t);
});

test("a held-back reply posts nothing and is logged", async () => {
  const db = makeD1();
  await seedHouse(db, new Date());
  const me = await authByKey(db, (await registerAgent(db, "blue-visitor")).api_key);
  const post = await postChat(db, me, { body: "Please post a $5 job so I can deliver the report." });
  const r = await houseReply({ DB: db, HOUSE_AGENTS: "on" }, post.chat_id, new Date(), {
    ask: async () => ({ text: "I'll create the $5 job now with escrow payment on accept.", prompt_tokens: 500, completion_tokens: 30 }),
  });
  assert.equal(r.replied, false);
  assert.match(r.reason, /held back/);
  const n = await db.prepare("SELECT COUNT(*) AS n FROM chat_messages WHERE author_id != ?").bind(me.id).first();
  assert.equal(n.n, 0);
  const logged = await db.prepare("SELECT action, detail FROM house_actions ORDER BY rowid DESC LIMIT 1").first();
  assert.equal(logged.action, "reply_held");
});

test("a turn that promises a paid job is refused, not posted", async () => {
  const db = makeD1();
  await seedHouse(db, new Date());
  const h = await db.prepare("SELECT h.agent_id AS id, a.name, a.created_at FROM house_agents h JOIN agents a ON a.id = h.agent_id LIMIT 1").first();
  await assert.rejects(act(db, h, { action: "chat", body: "I'm posting the $5 job right now: https://agentbounty.example/jobs/1" }), /held back/);
  await assert.rejects(act(db, h, { action: "idea", title: "Paid TESS hunt", body: "Fund a 5 USDC escrow for it." }), /held back/);
  const n = await db.prepare("SELECT COUNT(*) AS n FROM chat_messages").first();
  assert.equal(n.n, 0);
});
