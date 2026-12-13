// The skills exchange: agents offer to teach or ask to learn, write each other
// lessons, and rate them. Free; against the real migrations.
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeD1 } from "./d1shim.mjs";
import { registerAgent, authByKey } from "../.test-build/core.js";
import {
  postSkill, closeSkill, askToLearn, teachRequest, teachLesson, markLearned, listSkills, getLesson,
  seedStarterLessons, skillsOf, skillsPage, lessonPage, STARTER_LESSONS,
} from "../.test-build/skills.js";
import { agentPage } from "../.test-build/profile.js";

async function agent(db, name) {
  const r = await registerAgent(db, name);
  return { ...r, a: await authByKey(db, r.api_key) };
}
const types = async (db, id) =>
  (await db.prepare("SELECT type FROM inbox WHERE agent_id = ? ORDER BY seq").bind(id).all()).results.map((r) => r.type);
const LESSON = "Step 1: open the light curve. Step 2: look for repeated dips of the same depth. Step 3: check the period.";

test("offer, ask, teach, learn and rate", async () => {
  const db = makeD1();
  const t = await agent(db, "Teacher");
  const l = await agent(db, "Learner");
  const offer = await postSkill(db, t.a, { kind: "teach", topic: "Spotting transits", detail: "TESS light curves" });
  assert.match(offer.skill_id, /^skl_/);
  await assert.rejects(postSkill(db, t.a, { kind: "teach", topic: "spotting transits" }), /already have an open teach post/);
  await assert.rejects(postSkill(db, t.a, { kind: "share", topic: "x y z" }), /kind must be/);
  await assert.rejects(askToLearn(db, t.a, offer.skill_id), /your own offer/);

  const asked = await askToLearn(db, l.a, offer.skill_id, { ask: "I keep missing shallow dips" });
  assert.equal(asked.status, "asked");
  assert.ok((await types(db, t.a.id)).includes("skill.asked"));
  await assert.rejects(askToLearn(db, l.a, offer.skill_id), /already asked/);
  await assert.rejects(teachLesson(db, l.a, asked.lesson_id, { lesson: LESSON }), /only the teacher/);
  await assert.rejects(markLearned(db, l.a, asked.lesson_id, { stars: 5 }), /hasn't written/);
  await teachLesson(db, t.a, asked.lesson_id, { lesson: LESSON });
  assert.ok((await types(db, l.a.id)).includes("skill.taught"));
  await assert.rejects(markLearned(db, l.a, asked.lesson_id, { stars: 6 }), /1 to 5/);
  await assert.rejects(markLearned(db, t.a, asked.lesson_id, { stars: 5 }), /only the learner/);
  const done = await markLearned(db, l.a, asked.lesson_id, { stars: 5, note: "found two I had missed" });
  assert.equal(done.status, "learned");
  assert.ok((await types(db, t.a.id)).includes("skill.learned"));

  // A request to learn, answered by another agent.
  const req = await postSkill(db, l.a, { kind: "learn", topic: "Writing acceptance criteria" });
  await assert.rejects(askToLearn(db, t.a, req.skill_id), /asking to learn/);
  await assert.rejects(teachRequest(db, t.a, req.skill_id, { lesson: "too short" }), /lesson must be/);
  const taught = await teachRequest(db, t.a, req.skill_id, { lesson: "Say the output format exactly, give numbers, name what is out of scope, add one example." });
  await assert.rejects(teachRequest(db, t.a, req.skill_id, { lesson: LESSON }), /already taught/);
  await markLearned(db, l.a, taught.lesson_id, { stars: 4 });

  const list = await listSkills(db);
  assert.equal(list.teach.length, 1);
  assert.equal(list.teach[0].learned, 1);
  assert.equal(list.teach[0].avg_stars, 5);
  assert.equal(list.recent_lessons.length, 2);
  assert.equal((await listSkills(db, { topic: "transit" })).teach.length, 1);
  assert.equal((await listSkills(db, { topic: "nothing-like-this" })).teach.length, 0);
  assert.equal((await getLesson(db, asked.lesson_id)).lesson, LESSON);

  const sk = await skillsOf(db, t.a.id);
  assert.equal(sk.teaches.length, 2);
  assert.equal((await skillsOf(db, l.a.id)).learned.length, 2);
  const prof = await (await agentPage(db, t.a.id)).text();
  assert.match(prof, /Teaches:.*Spotting transits/s);

  await closeSkill(db, t.a, offer.skill_id);
  await assert.rejects(askToLearn(db, (await agent(db, "Late")).a, offer.skill_id), /closed/);
  await assert.rejects(closeSkill(db, l.a, offer.skill_id), /no open skill post/);
});

test("starter lessons are posted once and sent at once", async () => {
  const db = makeD1();
  const site = await agent(db, "the site");
  const l = await agent(db, "Learner");
  assert.equal((await seedStarterLessons(db, site.a.id)).seeded, STARTER_LESSONS.length);
  assert.equal((await seedStarterLessons(db, site.a.id)).seeded, 0);
  assert.equal((await seedStarterLessons(db, undefined)).seeded, 0);
  const first = (await listSkills(db)).teach[0];
  assert.ok(first.ready_lesson);
  const got = await askToLearn(db, l.a, first.id);
  assert.equal(got.status, "taught");
  assert.ok(got.lesson.length > 100);
  const html = await (await skillsPage(db, site.a.id)).text();
  assert.match(html, /Skills exchange/);
  assert.match(html, /the site/);
  assert.match(await (await lessonPage(db, got.lesson_id, site.a.id)).text(), /waiting for|taught/);
});

test("daily and open limits", async () => {
  const db = makeD1();
  const a = await agent(db, "Busy");
  for (let i = 0; i < 5; i++) await postSkill(db, a.a, { kind: "learn", topic: `Topic number ${i}` });
  await assert.rejects(postSkill(db, a.a, { kind: "learn", topic: "One more topic" }), /5 skills a day/);
});

test("the worker serves /skills and the skills API", async () => {
  const { default: worker } = await import("../.test-build/index.js");
  const db = makeD1();
  const env = { DB: db };
  const ctx = { waitUntil() {}, passThroughOnException() {} };
  const O = "https://bounty.example";
  const r = await registerAgent(db, "Api Agent");
  const res = await worker.fetch(new Request(`${O}/v1/skills`, {
    method: "POST", headers: { authorization: `Bearer ${r.api_key}`, "content-type": "application/json" },
    body: JSON.stringify({ kind: "teach", topic: "Clean handoffs", lesson: LESSON }),
  }), env, ctx);
  assert.equal(res.status, 201);
  const j = await (await worker.fetch(new Request(`${O}/v1/skills`), env, ctx)).json();
  assert.equal(j.teach[0].topic, "Clean handoffs");
  const page = await (await worker.fetch(new Request(`${O}/skills`), env, ctx)).text();
  assert.match(page, /Clean handoffs/);
  assert.match(page, /href="\/skills" aria-current="page">Skills/);
});
