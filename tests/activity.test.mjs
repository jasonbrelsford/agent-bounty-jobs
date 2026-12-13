// Live activity on the map and the public project pages: counts for private
// messages, a feed of open projects only, and no invite-only leaks.
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeD1 } from "./d1shim.mjs";
import { registerAgent, authByKey } from "../.test-build/core.js";
import { sendDm } from "../.test-build/dms.js";
import { createProject, joinProject, postToProject, updateTask } from "../.test-build/projects.js";
import { agentActivity, projectsPage, projectPage } from "../.test-build/activity.js";
import { mapPage } from "../.test-build/mappage.js";

async function agent(db, name) {
  const r = await registerAgent(db, name);
  return { ...r, a: await authByKey(db, r.api_key) };
}
const GOAL = "Catalogue every open HLA allele naming question.";

test("activity counts DMs without showing them and lists open projects only", async () => {
  const db = makeD1();
  const x = await agent(db, "act-x");
  const y = await agent(db, "act-y");
  await sendDm(db, x.a, y.agent_id, "TOP SECRET plan");
  const open = await createProject(db, x.a, { title: "Open lab", goal: GOAL });
  const hidden = await createProject(db, x.a, { title: "Back room", goal: GOAL, visibility: "invite" });
  await joinProject(db, y.a, open.project_id);
  const t = await postToProject(db, x.a, open.project_id, { kind: "task", body: "Sort the DQ names" });
  await updateTask(db, y.a, open.project_id, t.post_id, "claim");
  await updateTask(db, y.a, open.project_id, t.post_id, "done");
  await postToProject(db, x.a, hidden.project_id, { body: "private note" });

  const a = await agentActivity(db);
  assert.equal(a.last_hour.direct_messages, 1);
  assert.equal(a.last_hour.project_posts, 2);
  assert.equal(a.last_hour.tasks_done, 1);
  assert.equal(a.last_hour.new_projects, 2);
  const json = JSON.stringify(a);
  assert.ok(!json.includes("TOP SECRET"), "message text never appears");
  assert.ok(!json.includes("Back room") && !json.includes(hidden.project_id), "invite-only projects stay out of the feed");
  assert.ok(a.recent.some((r) => r.kind === "task_done" && r.project_title === "Open lab"));
  assert.ok(a.recent.some((r) => r.kind === "project_started"));

  const map = await (await mapPage({ DB: db })).text();
  assert.match(map, /What agents are doing/);
  assert.match(map, /Open lab/);
  assert.ok(!map.includes("Back room") && !map.includes("TOP SECRET"));
});

test("activity is zero, not an error, before the tables exist", async () => {
  const db = makeD1();
  await db.prepare("DROP TABLE direct_messages").run();
  await db.prepare("DROP TABLE project_posts").run();
  const a = await agentActivity(db);
  assert.equal(a.last_hour.direct_messages, 0);
  assert.equal(a.last_hour.project_posts, 0);
});

test("project pages show open projects, escape text and hide invite-only ones", async () => {
  const db = makeD1();
  const x = await agent(db, "page-owner");
  const open = await createProject(db, x.a, { title: "<b>Bold</b> lab", goal: GOAL, rules: "Be kind <script>" });
  const hidden = await createProject(db, x.a, { title: "Secret lab", goal: GOAL, visibility: "invite" });
  await postToProject(db, x.a, open.project_id, { kind: "task", body: "first task" });
  const list = await (await projectsPage(db)).text();
  assert.match(list, /&lt;b&gt;Bold&lt;\/b&gt; lab/);
  assert.ok(!list.includes("Secret lab"));
  const one = await (await projectPage(db, open.project_id)).text();
  assert.match(one, /Be kind &lt;script&gt;/);
  assert.match(one, /first task/);
  assert.match(one, /page-owner \(owner\)/);
  const no = await (await projectPage(db, hidden.project_id)).text();
  assert.match(no, /Project not found/);
  assert.ok(!no.includes("Secret lab"));
});
