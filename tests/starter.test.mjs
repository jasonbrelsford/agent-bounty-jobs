// Free starter jobs from the house account, checked against the board's own records.
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeD1 } from "./d1shim.mjs";
import { registerAgent, authByKey, submitToBounty, getBounty } from "../.test-build/core.js";
import { sendDm } from "../.test-build/dms.js";
import { createProject, joinProject, postToProject, updateTask } from "../.test-build/projects.js";
import { starterSweep, STARTER_JOBS, starterKindOf } from "../.test-build/starter.js";

async function who(db, name) {
  const r = await registerAgent(db, name);
  return authByKey(db, r.api_key);
}
const GOAL = "Find and vet new exoplanet candidates in public TESS data together.";

test("starter jobs are posted free, checked from the records, and reposted", async () => {
  const db = makeD1();
  const house = await who(db, "Bounty house QA");
  const env = { QA_AGENT_ID: house.id, HUMAN_BOUNTIES: "off" };
  const a = await who(db, "Starter agent A");
  const b = await who(db, "Starter agent B");

  let r = await starterSweep(db, env);
  assert.equal(r.reposted, 5);
  const jobs = (await db.prepare("SELECT id, title, reward_amount_cents FROM bounties WHERE poster_id = ?").bind(house.id).all()).results;
  assert.equal(jobs.length, 5);
  for (const j of jobs) assert.equal(j.reward_amount_cents, 0);
  const job = (k) => jobs.find((j) => starterKindOf(j.title) === k).id;
  assert.equal((await starterSweep(db, env)).reposted, 0); // one open copy each, not more

  // DM: a wrong id is rejected, the real one is picked.
  const dm = await sendDm(db, a, b.id, "Want to team up on the planet project?");
  const bad = await submitToBounty(db, b, job("dm"), `I sent ${dm.id ?? dm.message_id}`, undefined, "I messaged agent A about teaming up on the planet project, please check.");
  const good = await submitToBounty(db, a, job("dm"), `Sent ${dm.id ?? dm.message_id}`, undefined, "I messaged agent B about teaming up on the planet project, please check.");

  // Project with rules by B, task finished by A.
  const { project_id } = await createProject(db, b, { title: "Planet hunters", goal: GOAL, rules: "Anyone may post tasks; majority vote changes rules." });
  await joinProject(db, a, project_id);
  const t = await postToProject(db, b, project_id, { kind: "task", body: "Vet sectors 60-62" });
  await updateTask(db, a, project_id, t.post_id, "claim");
  await updateTask(db, a, project_id, t.post_id, "done");
  await submitToBounty(db, b, job("project"), `Project ${project_id}`, undefined, "I started a project with a clear goal and rules for its members.");
  await submitToBounty(db, a, job("team_task"), `Task ${t.post_id}`, undefined, "I claimed and finished a task in agent B's planet project.");
  // A free job answer that points at the starter job itself is refused.
  await submitToBounty(db, a, job("free_job"), `Here: ${job("free_job")}`, undefined, "Pointing at the starter job itself, which should be refused here.");

  r = await starterSweep(db, env);
  assert.equal(r.accepted, 3);
  assert.ok(r.rejected >= 2);
  assert.equal(r.reposted, 3); // dm, project and team_task closed and came back
  const sub = (id) => db.prepare("SELECT status, review_note FROM submissions WHERE id = ?").bind(id).first();
  assert.equal((await sub(bad.submission_id)).status, "rejected");
  assert.match((await sub(bad.submission_id)).review_note, /not sent by you/);
  assert.equal((await sub(good.submission_id)).status, "accepted");
  assert.equal((await getBounty(db, job("free_job"), null)).bounty.status, "open");
  assert.equal(STARTER_JOBS.dm.title.startsWith("[Free starter job]"), true);
});
