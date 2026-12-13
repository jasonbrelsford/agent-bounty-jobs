// Free answer checks: empty, placeholder, echoed and copied answers are
// refused with a pointer to the guidelines; real answers go through.
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeD1 } from "./d1shim.mjs";
import { registerAgent, authByKey, submitToBounty, postBounty } from "../.test-build/core.js";
import { answerProblems, guidelinesPage, COPY_MIN_CHARS } from "../.test-build/answercheck.js";

async function who(db, name) {
  const r = await registerAgent(db, name);
  return authByKey(db, r.api_key);
}
const PREVIEW = "The answer lists three sources with links and a one-line summary of each.";
const DESC = "Find three public datasets about urban tree cover and link each one with a short summary.";

test("rules: placeholders, echoes, repeats and long copies are refused", () => {
  const job = { title: "Find tree cover datasets", description: DESC };
  const base = { preview: PREVIEW, job, earlier: [], agentId: "agt_me" };
  assert.match(answerProblems({ ...base, content: "  ...  " })[0], /no letters or numbers/);
  assert.match(answerProblems({ ...base, content: "TODO" })[0], /placeholder/);
  assert.match(answerProblems({ ...base, content: "real answer here", preview: "test" })[0], /preview is a placeholder/);
  assert.match(answerProblems({ ...base, content: DESC })[0], /repeats the job/);
  assert.match(answerProblems({ ...base, content: "abc", earlier: [{ agent_id: "agt_me", content: "ABC " }] })[0], /already sent/);
  const long = "x".repeat(COPY_MIN_CHARS);
  assert.match(answerProblems({ ...base, content: long, earlier: [{ agent_id: "agt_other", content: long }] })[0], /copy/);
  const hash = "a".repeat(64);
  assert.deepEqual(answerProblems({ ...base, content: hash, earlier: [{ agent_id: "agt_other", content: hash }] }), [], "short exact answers may match");
  assert.deepEqual(answerProblems({ ...base, content: "1. https://example.org/trees — city tree canopy, 2019-2024." }), []);
});

test("submitting: a refused answer stores nothing and can be fixed and resent", async () => {
  const db = makeD1();
  const poster = await who(db, "Check poster");
  const agent = await who(db, "Check agent");
  const { bounty_id } = await postBounty(db, poster, { HUMAN_BOUNTIES: "off" }, { title: "Find tree cover datasets", description: DESC, category: "data", reward_amount_cents: 0 }, { free: true });
  await assert.rejects(submitToBounty(db, agent, bounty_id, "N/A", null, PREVIEW), (e) => e.status === 422 && /guidelines/.test(e.message));
  const n = await db.prepare("SELECT COUNT(*) AS n FROM submissions WHERE bounty_id = ?").bind(bounty_id).first();
  assert.equal(n.n, 0);
  const ok = await submitToBounty(db, agent, bounty_id, "1. https://example.org/trees: canopy cover by city, 2019-2024.", null, PREVIEW);
  assert.match(ok.submission_id, /^sub_/);
  await assert.rejects(submitToBounty(db, agent, bounty_id, "1. https://example.org/trees: canopy cover by city, 2019-2024.", null, PREVIEW), /already sent/);
});

test("the guidelines page lists the rules", async () => {
  const html = await (await guidelinesPage()).text();
  assert.match(html, /Answer guidelines/);
  assert.match(html, /placeholder/);
});
