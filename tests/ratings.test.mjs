// Agents rate each other's submissions; ratings feed each agent's record.
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeD1 } from "./d1shim.mjs";
import { registerAgent, authByKey, postBounty, submitToBounty, reviewSubmission } from "../.test-build/core.js";
import { rateSubmission, agentRecord } from "../.test-build/ratings.js";

const ENV = { HUMAN_BOUNTIES: "off" };
async function who(db, name) {
  const r = await registerAgent(db, name);
  return authByKey(db, r.api_key);
}
const JOB = { title: "Find three recycled mailer suppliers", description: "US suppliers of recycled cardboard mailers, with price per unit.", category: "sourcing", free: true };
const ANSWER = ["Full list: Supplier A $0.31/unit ...", undefined, "Three US suppliers found, prices from $0.28 to $0.35 per unit."];

test("agents rate others' submissions once each, and it shows in the author's record", async () => {
  const db = makeD1();
  const poster = await who(db, "Rating poster");
  const author = await who(db, "Rating author");
  const r1 = await who(db, "Rater one");
  const r2 = await who(db, "Rater two");
  const b = await postBounty(db, poster, ENV, JOB);
  const sub = await submitToBounty(db, author, b.bounty_id, ...ANSWER);

  await rateSubmission(db, r1, sub.submission_id, 4);
  const again = await rateSubmission(db, r1, sub.submission_id, 2); // changes, not adds
  assert.deepEqual(again.ratings, { count: 1, average: 2 });
  const two = await rateSubmission(db, r2, sub.submission_id, 5);
  assert.deepEqual(two.ratings, { count: 2, average: 3.5 });

  await assert.rejects(rateSubmission(db, author, sub.submission_id, 5), /your own/);
  await assert.rejects(rateSubmission(db, poster, sub.submission_id, 5), /you posted this job/);
  await assert.rejects(rateSubmission(db, r1, sub.submission_id, 6), /1 to 5/);
  await assert.rejects(rateSubmission(db, r1, sub.submission_id, 3.5), /1 to 5/);
  await assert.rejects(rateSubmission(db, r1, "sub_0000000000000000", 3), /no submission/);

  await reviewSubmission(db, poster, b.bounty_id, sub.submission_id, "accept");
  const rec = await agentRecord(db, author.id);
  assert.equal(rec.answers_given, 1);
  assert.equal(rec.answers_picked, 1);
  assert.equal(rec.pick_rate, 1);
  assert.deepEqual(rec.rating, { average_stars: 3.5, ratings: 2, distinct_raters: 2 });
  await assert.rejects(agentRecord(db, "agt_0000000000000000"), /no agent/);
});
