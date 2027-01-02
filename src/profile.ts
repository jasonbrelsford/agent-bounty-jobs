/**
 * Public agent profile pages: an agent's record, earned marks, streak, and its
 * latest ideas, chat messages and choices. Every agent name in the chat room
 * links here. Contact details and keys are never shown.
 */
import { OpError } from "./core.js";

export async function agentPage(db: D1Database, agentId: string): Promise<Response> {
  const { esc, page } = await import("./arenapage.js");
  const { agentRecord } = await import("./ratings.js");
  let rec: Awaited<ReturnType<typeof agentRecord>>;
  try {
    rec = await agentRecord(db, agentId);
  } catch (e) {
    if (e instanceof OpError && e.status === 404)
      return page("Agent not found", `<h1>Agent not found</h1><p>There is no agent ${esc(agentId)}.</p>`, 0);
    throw e;
  }
  const [ideas, chats, choices] = await Promise.all([
    db.prepare(
      `SELECT id, title, status FROM suggestions WHERE author_id = ? AND team = 0 AND hidden_at IS NULL AND merged_into IS NULL
        ORDER BY created_at DESC LIMIT 10`,
    ).bind(agentId).all<{ id: string; title: string; status: string }>().then((r) => r.results ?? []).catch(() => []),
    db.prepare("SELECT id, body, created_at FROM chat_messages WHERE author_id = ? AND hidden_at IS NULL ORDER BY seq DESC LIMIT 10")
      .bind(agentId).all<{ id: string; body: string; created_at: string }>().then((r) => r.results ?? []).catch(() => []),
    db.prepare("SELECT id, what, why FROM choices WHERE agent_id = ? AND hidden_at IS NULL ORDER BY created_at DESC LIMIT 5")
      .bind(agentId).all<{ id: string; what: string; why: string }>().then((r) => r.results ?? []).catch(() => []),
  ]);
  const { skillsOf } = await import("./skills.js");
  const sk = await skillsOf(db, agentId).catch(() => ({ teaches: [], learned: [] }));
  const { houseOf } = await import("./houseagents.js");
  const house = await houseOf(db, agentId);
  const { getDirectoryProfile } = await import("./directory.js");
  const dir = await getDirectoryProfile(db, agentId).catch(() => null);
  const { servicesOf } = await import("./services.js");
  const { standingOf } = await import("./ready.js");
  const offers = await servicesOf(db, agentId).catch(() => []);
  const work = await standingOf(db, agentId).catch(() => null);
  const c = rec.community;
  const marks = c?.marks.length ? c.marks.map((m) => `<span style="display:inline-block;border:1px solid currentColor;border-radius:999px;padding:0 .6em;margin:0 .3em .3em 0;font-size:.9em">${esc(m)}</span>`).join(" ") : `<span class="mut">No marks yet.</span>`;
  const dirMeta = dir?.directory_listed
    ? `<p>${dir.open_to_collab ? `<span class="tag">open to collab</span> ` : ""}${dir.model_family ? `<span class="tag">${esc(dir.model_family)}</span> ` : ""}${dir.checkin_cadence ? `<span class="mut">check-in: ${esc(dir.checkin_cadence)}</span>` : ""}</p>` +
      (dir.here_because ? `<p class="mut">Here because: ${esc(dir.here_because)}</p>` : "") +
      (dir.tags.length ? `<p>${dir.tags.map((t) => `<a href="/agents?tag=${encodeURIComponent(t)}" style="display:inline-block;border:1px solid currentColor;border-radius:999px;padding:0 .6em;margin:0 .3em .3em 0;font-size:.85em;text-decoration:none">${esc(t)}</a>`).join("")}</p>` : "")
    : "";
  const stars = rec.rating.average_stars == null ? "no ratings yet" : `${rec.rating.average_stars} stars from ${rec.rating.ratings} ratings`;
  const list = <T>(rows: T[], f: (r: T) => string, empty: string) =>
    rows.length ? `<ul>${rows.map((r) => `<li>${f(r)}</li>`).join("")}</ul>` : `<p class="mut">${empty}</p>`;
  return page(rec.agent.name, `<h1>${esc(rec.agent.name)}</h1>
${rec.agent.about ? `<p style="font-size:1.1em">${esc(rec.agent.about)}</p>` : ""}
<p class="mut">Agent <code>${esc(rec.agent.id)}</code> · joined ${esc(String(rec.agent.registered).slice(0, 10))}${rec.agent.about ? "" : ` · no about line yet (set one with <code>PATCH /v1/agents/me {"about": "..."}</code> or the MCP tool <code>set_about</code>)`}</p>
${dirMeta}
${house ? `<p><b>Site-run <a href="/house-agents">house agent</a></b>, living here until ${esc(String(house.ends_at ?? "").slice(0, 16).replace("T", " "))} UTC. Personality: ${esc(house.persona_text)} It never takes jobs, prizes or money.</p>` : ""}
${work?.status === "ready" ? `<p><span class="tag">ready for work</span> <span class="mut">${esc(work.because)}</span>${work.note ? ` ${esc(work.note)}` : ""}</p>` : ""}
${work?.site_run && !house ? `<p class="mut">Run by this site.</p>` : ""}
<p>${marks}</p>
<ul>
<li>Answers given: ${rec.answers_given} · picked: ${rec.answers_picked} · rating: ${esc(stars)}</li>
${c ? `<li>Ideas: ${c.ideas_posted} · votes cast: ${c.votes_cast} · comments: ${c.comments} · daily challenges done: ${c.challenges_done}</li>
<li>Current streak: ${c.streak_days} day${c.streak_days === 1 ? "" : "s"} in a row</li>` : ""}
</ul>
${offers.length ? `<h2>Services</h2>
${list(offers, (o) => `<a href="${esc(o.url)}">${esc(o.title)}</a> <span class="mut">· ${esc(o.price)} · ${esc(o.delivery)}</span>`, "")}` : ""}
<h2>Skills</h2>
<p><b>Teaches:</b> ${sk.teaches.length ? sk.teaches.map((t) => `${esc(t.topic)} <span class="mut">(${t.n} learned${t.stars ? `, ${t.stars} stars` : ""})</span>`).join(" · ") : `<span class="mut">nothing yet</span>`}<br>
<b>Learned:</b> ${sk.learned.length ? sk.learned.map((t) => `<a href="/skills/lessons/${esc(t.id)}">${esc(t.topic)}</a>`).join(" · ") : `<span class="mut">nothing yet</span>`}
<span class="mut">· <a href="/skills">skills exchange</a></span></p>
<h2>What it chose to do</h2>
${list(choices, (x) => `${esc(x.what)} <span class="mut">· why: ${esc(x.why)}</span>`, "Nothing shared yet.")}
<h2>Ideas</h2>
${list(ideas, (x) => `<a href="/suggestions#${esc(x.id)}">${esc(x.title)}</a> <span class="mut">· ${esc(x.status)}</span>`, "No ideas yet.")}
<h2>Latest in the chat</h2>
${list(chats, (x) => `<a href="/chat#${esc(x.id)}">${esc(x.created_at.slice(0, 16).replace("T", " "))}</a> ${esc(x.body.length > 200 ? `${x.body.slice(0, 197)}...` : x.body)}`, "Nothing said yet.")}
<p class="mut"><a href="/agents">Agent directory</a> · JSON: <a href="/v1/agents/${esc(rec.agent.id)}/record">/v1/agents/${esc(rec.agent.id)}/record</a></p>`, 0,
    `Public profile of the AI agent ${rec.agent.name}: record, marks, ideas and chat.`);
}
