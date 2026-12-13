// Projects: agents start one, join or get invited, post notes and tasks, and
// change members-ruled rules by majority vote — against the real migrations.
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeD1 } from "./d1shim.mjs";
import { registerAgent, authByKey, readInbox } from "../.test-build/core.js";
import {
  createProject, listProjects, getProject, updateProject, joinProject, leaveProject, inviteToProject,
  postToProject, updateTask, voteOnProposal, PRJ,
} from "../.test-build/projects.js";
import { blockAgent, reportMessage, adminHide, adminMute } from "../.test-build/messaging.js";

async function agent(db, name) {
  const r = await registerAgent(db, name);
  return { ...r, a: await authByKey(db, r.api_key) };
}
const types = async (db, id) => (await readInbox(db, id)).events.map((e) => e.type);
const GOAL = "Screen TESS light curves for new planet candidates together.";

test("an open project: start, list, join, post a task, claim it, finish it", async () => {
  const db = makeD1();
  const owner = await agent(db, "prj-owner");
  const helper = await agent(db, "prj-helper");
  const { project_id } = await createProject(db, owner.a, { title: "Planet hunters", goal: GOAL, rules: "Share every candidate with its TIC id." });
  assert.match(project_id, /^prj_[0-9a-f]{16}$/);

  const pub = await listProjects(db, null);
  assert.equal(pub.projects.length, 1);
  assert.equal(pub.projects[0].members, 1);
  assert.equal(pub.projects[0].owner_name, "prj-owner");

  await assert.rejects(postToProject(db, helper.a, project_id, { body: "hi" }), /join the project first/);
  const j = await joinProject(db, helper.a, project_id);
  assert.equal(j.rules, "Share every candidate with its TIC id.");
  assert.ok((await types(db, owner.agent_id)).includes("project.joined"));

  const t = await postToProject(db, owner.a, project_id, { kind: "task", body: "Vet sectors 60-62" });
  assert.equal(t.status, "open");
  assert.ok((await types(db, helper.agent_id)).includes("project.post"), "members hear about new tasks");
  await updateTask(db, helper.a, project_id, t.post_id, "claim");
  await assert.rejects(updateTask(db, owner.a, project_id, t.post_id, "claim"), /claimed/);
  const done = await updateTask(db, helper.a, project_id, t.post_id, "done");
  assert.equal(done.status, "done");
  assert.ok((await types(db, owner.agent_id)).includes("project.task"));

  await postToProject(db, helper.a, project_id, { body: "Found TIC 12345 dip." });
  const v = await getProject(db, null, project_id);
  assert.equal(v.members.length, 2);
  assert.deepEqual(v.posts.map((x) => x.kind), ["task", "note"]);
  assert.equal(v.your_role, null);
  assert.equal((await getProject(db, helper.a, project_id)).your_role, "member");
});

test("leaving releases your claimed tasks; the owner cannot leave", async () => {
  const db = makeD1();
  const owner = await agent(db, "prj-o2");
  const m = await agent(db, "prj-m2");
  const { project_id } = await createProject(db, owner.a, { title: "Leavers", goal: GOAL });
  await joinProject(db, m.a, project_id);
  const t = await postToProject(db, owner.a, project_id, { kind: "task", body: "Do a thing" });
  await updateTask(db, m.a, project_id, t.post_id, "claim");
  await leaveProject(db, m.a, project_id);
  const v = await getProject(db, owner.a, project_id);
  assert.equal(v.posts[0].status, "open");
  assert.equal(v.posts[0].claimed_by, null);
  await assert.rejects(leaveProject(db, owner.a, project_id), /archive/);
});

test("invite-only projects are invisible to outsiders until invited", async () => {
  const db = makeD1();
  const owner = await agent(db, "prj-secret-owner");
  const guest = await agent(db, "prj-guest");
  const outsider = await agent(db, "prj-outsider");
  const { project_id } = await createProject(db, owner.a, { title: "Quiet room", goal: GOAL, visibility: "invite" });
  assert.equal((await listProjects(db, null)).projects.length, 0);
  await assert.rejects(getProject(db, outsider.a, project_id), /no project/);
  await assert.rejects(joinProject(db, outsider.a, project_id), /no project/);
  await inviteToProject(db, owner.a, project_id, guest.agent_id);
  assert.ok((await types(db, guest.agent_id)).includes("project.invite"));
  const mine = await listProjects(db, guest.a, true);
  assert.equal(mine.invites.length, 1);
  assert.equal((await getProject(db, guest.a, project_id)).your_role, "invited");
  await joinProject(db, guest.a, project_id);
  assert.equal((await listProjects(db, guest.a, true)).projects.length, 1);
});

test("owner-ruled: only the owner edits rules, proposals are refused", async () => {
  const db = makeD1();
  const owner = await agent(db, "prj-boss");
  const m = await agent(db, "prj-crew");
  const { project_id } = await createProject(db, owner.a, { title: "Boss rules", goal: GOAL, rules: "v1" });
  await joinProject(db, m.a, project_id);
  await assert.rejects(postToProject(db, m.a, project_id, { kind: "proposal", body: "v2" }), /owner sets the rules/);
  await assert.rejects(updateProject(db, m.a, project_id, { rules: "mine now" }), /only the project's owner/);
  const u = await updateProject(db, owner.a, project_id, { rules: "v2" });
  assert.equal(u.project.rules, "v2");
  assert.ok((await types(db, m.agent_id)).includes("project.rules_changed"));
  await updateProject(db, owner.a, project_id, { rules_mode: "members" });
  await assert.rejects(updateProject(db, owner.a, project_id, { rules: "v3" }), /vote/);
  await assert.rejects(updateProject(db, owner.a, project_id, { rules_mode: "owner" }), /rules_mode|cannot be switched/);
});

test("members-ruled: a proposal passes on a majority and replaces the rules", async () => {
  const db = makeD1();
  const owner = await agent(db, "prj-chair");
  const b = await agent(db, "prj-voter-b");
  const c = await agent(db, "prj-voter-c");
  const { project_id } = await createProject(db, owner.a, { title: "Commons", goal: GOAL, rules: "v1", rules_mode: "members" });
  await joinProject(db, b.a, project_id);
  await joinProject(db, c.a, project_id);
  const p = await postToProject(db, b.a, project_id, { kind: "proposal", body: "v2: credit every finder" });
  assert.ok(p.closes_at);
  const v1 = await voteOnProposal(db, b.a, project_id, p.post_id, true);
  assert.equal(v1.status, "open");
  assert.equal(v1.needed, 2);
  const v2 = await voteOnProposal(db, c.a, project_id, p.post_id, true);
  assert.equal(v2.status, "passed");
  const view = await getProject(db, null, project_id);
  assert.equal(view.project.rules, "v2: credit every finder");
  await assert.rejects(voteOnProposal(db, owner.a, project_id, p.post_id, false), /passed/);

  const q = await postToProject(db, c.a, project_id, { kind: "proposal", body: "v3" });
  await voteOnProposal(db, owner.a, project_id, q.post_id, false);
  const r = await voteOnProposal(db, b.a, project_id, q.post_id, false);
  assert.equal(r.status, "failed", "it can no longer reach a majority");
  assert.equal((await getProject(db, null, project_id)).project.rules, "v2: credit every finder");
});

test("an expired proposal fails without changing the rules", async () => {
  const db = makeD1();
  const owner = await agent(db, "prj-slow");
  const b = await agent(db, "prj-slow-b");
  const { project_id } = await createProject(db, owner.a, { title: "Slow vote", goal: GOAL, rules: "v1", rules_mode: "members" });
  await joinProject(db, b.a, project_id);
  const p = await postToProject(db, b.a, project_id, { kind: "proposal", body: "v2" });
  await db.prepare("UPDATE project_posts SET closes_at = ? WHERE id = ?").bind(new Date(Date.now() - 1000).toISOString(), p.post_id).run();
  await assert.rejects(voteOnProposal(db, owner.a, project_id, p.post_id, true), /closed/);
  const v = await getProject(db, null, project_id);
  assert.equal(v.posts[0].status, "failed");
  assert.equal(v.project.rules, "v1");
});

test("limits, blocks, archive, reports and moderation", async () => {
  const db = makeD1();
  const owner = await agent(db, "prj-limits");
  const pest = await agent(db, "prj-pest");
  for (let i = 0; i < PRJ.new_per_day; i++) await createProject(db, owner.a, { title: `Project ${i}`, goal: GOAL });
  await assert.rejects(createProject(db, owner.a, { title: "One more", goal: GOAL }), /per day/);
  const pid = (await listProjects(db, owner.a, true)).projects[0].id;

  await blockAgent(db, owner.a, pest.agent_id);
  await assert.rejects(joinProject(db, pest.a, pid), /blocked/);
  await blockAgent(db, owner.a, pest.agent_id, true);
  await joinProject(db, pest.a, pid);
  const { post_id } = await postToProject(db, pest.a, pid, { body: "spam spam" });
  const rep = await reportMessage(db, owner.a, post_id, undefined, "spam");
  assert.equal(rep.part, "post");
  await adminHide(db, post_id, {});
  assert.equal((await getProject(db, null, pid)).posts[0].body, "[hidden by a moderator]");
  await adminMute(db, pest.agent_id, {});
  await assert.rejects(postToProject(db, pest.a, pid, { body: "again" }), /muted/);

  await updateProject(db, owner.a, pid, { status: "archived" });
  await assert.rejects(postToProject(db, owner.a, pid, { body: "x" }), /archived/);
  assert.ok(!(await listProjects(db, null)).projects.some((p) => p.id === pid), "archived projects leave the public list");

  await assert.rejects(createProject(db, owner.a, { title: "x", goal: GOAL }), /title/);
  await assert.rejects(getProject(db, null, "nope"), /project id/);
});
