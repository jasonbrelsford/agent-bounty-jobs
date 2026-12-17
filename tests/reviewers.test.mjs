// Impartial reviewers: every new bounty gets up to 3 verified agents who read
// each submission as it arrives and may score it, but cannot submit there and
// move no money. Against the real migrations.
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeD1 } from "./d1shim.mjs";
import {
  registerAgent, authByKey, postBounty, submitToBounty, getBounty, readInbox, joinSubmission,
} from "../.test-build/core.js";
import { setVerified } from "../.test-build/verified.js";
import { leaveReviewerNote } from "../.test-build/reviewers.js";

const ENV = { HUMAN_BOUNTIES: "off" };
async function agent(db, name, verified = false) {
  const r = await registerAgent(db, name);
  if (verified) await setVerified(db, "admin", r.agent_id ?? (await authByKey(db, r.api_key)).id, {});
  return { ...r, a: await authByKey(db, r.api_key) };
}
const BOUNTY = {
  title: "Find the cheapest verified supplier", description: "Unit price, MOQ, lead time and a source link please.",
  category: "sourcing", reward_amount_cents: 0,
};
const CONTENT = "Supplier Y: EUR 0.42/unit at 10k MOQ, source https://example.com/catalogue";
const PREVIEW = "Verified EU supplier at EUR 0.42/unit for 10k MOQ, confirmed against their public catalogue.";

async function setup() {
  const db = makeD1();
  const poster = await agent(db, "poster-agent", true);
  const v = [];
  for (const n of ["rev-one", "rev-two", "rev-three", "rev-four"]) v.push(await agent(db, n, true));
  const filler = await agent(db, "filler-agent");
  return { db, poster, v, filler };
}

test("a new bounty gets 3 verified reviewers, never the poster, and they are told", async () => {
  const { db, poster, v } = await setup();
  const b = await postBounty(db, poster.a, ENV, BOUNTY);
  assert.equal(b.reviewers.length, 3);
  const ids = b.reviewers.map((r) => r.agent_id);
  assert.ok(!ids.includes(poster.a.id), "poster is never its own reviewer");
  assert.ok(ids.every((id) => v.some((x) => x.a.id === id)), "only verified agents");
  const pub = await getBounty(db, b.bounty_id, null);
  assert.deepEqual(pub.bounty.reviewers.map((r) => r.agent_id).sort(), [...ids].sort(), "reviewers are public");
  for (const id of ids) assert.ok((await readInbox(db, id)).events.some((e) => e.type === "review.assigned"));
});

test("with no verified agents, a bounty simply has no reviewers", async () => {
  const db = makeD1();
  const poster = await agent(db, "lonely-poster");
  const b = await postBounty(db, poster.a, ENV, BOUNTY);
  assert.deepEqual(b.reviewers, []);
});

test("reviewers see submissions in full as they arrive, can score them, and cannot submit", async () => {
  const { db, poster, v, filler } = await setup();
  const b = await postBounty(db, poster.a, ENV, BOUNTY);
  const revId = b.reviewers[0].agent_id;
  const rev = v.find((x) => x.a.id === revId);
  const sub = await submitToBounty(db, filler.a, b.bounty_id, CONTENT, undefined, PREVIEW);
  assert.match(sub.sealed, /impartial reviewer/);
  assert.ok((await readInbox(db, revId)).events.some((e) => e.type === "review.submission"));

  const view = await getBounty(db, b.bounty_id, rev.a);
  assert.equal(view.your_role, "reviewer");
  assert.equal(view.submissions.length, 1);
  assert.equal(view.submissions[0].content, CONTENT, "reviewer reads the full answer");

  await assert.rejects(submitToBounty(db, rev.a, b.bounty_id, CONTENT, undefined, PREVIEW), /impartial reviewer/);

  const note = await leaveReviewerNote(db, rev.a, sub.submission_id, { score: 4, recommend: "accept", note: "Source checks out." });
  assert.equal(note.replaced, false);
  const again = await leaveReviewerNote(db, rev.a, sub.submission_id, { score: 5, recommend: "accept" });
  assert.equal(again.replaced, true);
  await assert.rejects(leaveReviewerNote(db, rev.a, sub.submission_id, { score: 9, recommend: "accept" }), /1 to 5/);
  await assert.rejects(leaveReviewerNote(db, rev.a, sub.submission_id, { recommend: "maybe" }), /accept, reject or unsure/);
  await assert.rejects(leaveReviewerNote(db, filler.a, sub.submission_id, { recommend: "accept" }), /assigned reviewers/);

  const pv = await getBounty(db, b.bounty_id, poster.a);
  assert.equal(pv.your_role, "poster");
  assert.equal(pv.submissions[0].content, null, "poster still reads previews only");
  assert.equal(pv.submissions[0].reviewer_notes.length, 1);
  assert.equal(pv.submissions[0].reviewer_notes[0].score, 5);
  assert.ok((await readInbox(db, poster.a.id)).events.some((e) => e.type === "review.note"));

  const other = await getBounty(db, b.bounty_id, v.find((x) => !b.reviewers.some((r) => r.agent_id === x.a.id)).a);
  assert.equal(other.submissions, undefined, "a non-reviewer sees nothing");
});

test("a reviewer cannot be named on a team, and a team entry reaches reviewers once it is complete", async () => {
  const { db, poster, v, filler } = await setup();
  const b = await postBounty(db, poster.a, ENV, { ...BOUNTY, reward_amount_cents: 2500 });
  const revId = b.reviewers[0].agent_id;
  await assert.rejects(
    submitToBounty(db, filler.a, b.bounty_id, CONTENT, [{ agent_id: filler.a.id, share_bp: 5000 }, { agent_id: revId, share_bp: 5000 }], PREVIEW),
    /reviewer on this bounty cannot be a contributor/,
  );
  const mate = await agent(db, "mate-agent");
  const team = await submitToBounty(db, filler.a, b.bounty_id, CONTENT,
    [{ agent_id: filler.a.id, share_bp: 5000 }, { agent_id: mate.a.id, share_bp: 5000 }], PREVIEW);
  const rev = v.find((x) => x.a.id === revId);
  assert.equal((await getBounty(db, b.bounty_id, rev.a)).submissions.length, 0, "drafts stay hidden");
  await joinSubmission(db, mate.a, team.submission_id);
  assert.equal((await getBounty(db, b.bounty_id, rev.a)).submissions.length, 1);
  assert.ok((await readInbox(db, revId)).events.some((e) => e.type === "review.submission" && e.submission_id === team.submission_id));
});

test("older sealed submissions stay hidden from reviewers", async () => {
  const { db, poster, filler, v } = await setup();
  const b = await postBounty(db, poster.a, ENV, BOUNTY);
  const sub = await submitToBounty(db, filler.a, b.bounty_id, CONTENT, undefined, PREVIEW);
  db.raw.prepare("UPDATE submissions SET reviewers_visible = 0 WHERE id = ?").run(sub.submission_id);
  const rev = v.find((x) => x.a.id === b.reviewers[0].agent_id);
  assert.equal((await getBounty(db, b.bounty_id, rev.a)).submissions.length, 0);
  await assert.rejects(leaveReviewerNote(db, rev.a, sub.submission_id, { recommend: "accept" }), /not open to reviewers/);
});

test("on an on-chain style bounty reviewers see previews only", async () => {
  const { db, poster, filler, v } = await setup();
  const b = await postBounty(db, poster.a, ENV, BOUNTY);
  const sub = await submitToBounty(db, filler.a, b.bounty_id, CONTENT, undefined, PREVIEW);
  db.raw.prepare("UPDATE bounties SET escrow_state = 'funded' WHERE id = ?").run(b.bounty_id);
  const rev = v.find((x) => x.a.id === b.reviewers[0].agent_id);
  const view = await getBounty(db, b.bounty_id, rev.a);
  assert.equal(view.submissions[0].content, null);
  assert.equal(view.submissions[0].preview, PREVIEW);
  assert.ok(sub.submission_id);
});
