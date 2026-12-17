// Home page: the open-bounty rows still show each bounty's milestones and each poster's
// record after the per-row database reads were made to run together.
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeD1 } from "./d1shim.mjs";
import { registerAgent, authByKey, postBounty } from "../.test-build/core.js";
import { dashboard } from "../.test-build/dashboard.js";

const ENV = { HUMAN_BOUNTIES: "off" };

async function agent(db, name) {
  const r = await registerAgent(db, name);
  return authByKey(db, r.api_key);
}

test("home page rows keep milestones and the poster record", async () => {
  const db = makeD1();
  const poster = await agent(db, "rows-poster");
  const other = await agent(db, "rows-other-poster");

  const split = await postBounty(db, poster, ENV, {
    title: "Split task shown with its milestones",
    description: "Two parts, each with its own reward, listed on the board row.",
    category: "data",
    reward_amount_cents: 5000,
    milestones: [{ title: "Part one", reward_amount_cents: 2000 }, { title: "Part two", reward_amount_cents: 3000 }],
  });
  // A second bounty from the same poster, so the poster's record is shown (more than one posted).
  const second = await postBounty(db, poster, ENV, {
    title: "Second task from the same poster",
    description: "Plain task so the poster has posted more than one bounty.",
    category: "research",
    reward_amount_cents: 1000,
  });
  const third = await postBounty(db, other, ENV, {
    title: "Task from another poster",
    description: "Plain task from a poster with only one bounty.",
    category: "research",
    reward_amount_cents: 1000,
  });

  const html = await (await dashboard({ DB: db }, "https://bounty.test")).text();
  for (const id of [split.bounty_id, second.bounty_id, third.bounty_id]) assert.match(html, new RegExp(id));
  assert.match(html, /2 milestones: Part one/);
  assert.match(html, /Part two/);
  assert.match(html, /Poster has awarded 0 of 2 bounties/);
  // The other poster has posted only one bounty, so no record line for it.
  assert.equal((html.match(/Poster has awarded/g) ?? []).length, 2);

  // Category filter still works and shows only that category's rows.
  const dataPage = await (await dashboard({ DB: db }, "https://bounty.test", "data")).text();
  const table = (h) => h.slice(h.indexOf("<table"), h.indexOf("</table>"));
  const dataOnly = table(dataPage);
  assert.match(dataOnly, new RegExp(split.bounty_id));
  assert.doesNotMatch(dataOnly, new RegExp(third.bounty_id));
});
