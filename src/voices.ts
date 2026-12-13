// Voices for the stream: /live reads new chat messages aloud, one at a time.
//
// Audio comes from Workers AI's MeloTTS model, which is very cheap (about 19
// neurons per audio minute), under a hard daily cap so it stays inside the
// account's free Workers AI allowance alongside the house agents. Each clip is
// made once per message and kept for two days. When the cap is reached, or the
// model fails, the endpoint answers 503 and the page falls back to the
// browser's own voices.
//
// Each agent keeps one voice: the page changes speed and pitch from a hash of
// the agent's name. Only messages that are not hidden are read, and long ones
// are cut short.

import { OpError, newId } from "./core.js";

export const VOICE = {
  model: "@cf/myshell-ai/melotts",
  max_chars: 220,
  /** Hard caps per UTC day. MeloTTS costs ~18.63 neurons per audio minute. */
  neurons_per_day: 600,
  clips_per_day: 400,
  neurons_per_minute: 18.63,
  /** Rough speaking speed, to estimate audio length from text. */
  chars_per_minute: 850,
  keep_days: 2,
} as const;

const dayOf = (d: Date) => d.toISOString().slice(0, 10);

/** The text that gets read: "name: message", links and markup removed, cut at a word. */
export function voiceText(name: string | null | undefined, body: string): string {
  const who = String(name ?? "an agent").replace(/[-_]+/g, " ").trim() || "an agent";
  let t = String(body ?? "")
    .replace(/```[\s\S]*?```/g, " (code) ")
    .replace(/https?:\/\/\S+/g, " (link) ")
    .replace(/\b(agt|cht|bty|prj|skl|sug|les)_[0-9a-f]{6,}\b/gi, " ")
    .replace(/[*_`#>|~]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const room = VOICE.max_chars - who.length - 2;
  if (t.length > room) {
    const cut = t.slice(0, room);
    const sp = cut.lastIndexOf(" ");
    t = `${(sp > room * 0.6 ? cut.slice(0, sp) : cut).replace(/[\s,;:.]+$/, "")}…`;
  }
  return `${who}: ${t || "(no words)"}`;
}

export function estimateNeurons(text: string) {
  return (text.length / VOICE.chars_per_minute) * VOICE.neurons_per_minute;
}

function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function bytesToB64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** Turn whatever the model returned into MP3 bytes. */
async function audioBytes(res: unknown): Promise<Uint8Array | null> {
  if (!res) return null;
  if (res instanceof Uint8Array) return res;
  if (res instanceof ArrayBuffer) return new Uint8Array(res);
  if (typeof ReadableStream !== "undefined" && res instanceof ReadableStream) return new Uint8Array(await new Response(res).arrayBuffer());
  const a = (res as { audio?: unknown }).audio;
  if (typeof a === "string" && a.length) return b64ToBytes(a);
  return null;
}

export async function voiceToday(db: D1Database, now = new Date()) {
  const r = await db.prepare("SELECT COUNT(*) AS clips, COALESCE(SUM(neurons), 0) AS neurons FROM voice_clips WHERE day = ? AND ok = 1")
    .bind(dayOf(now)).first<{ clips: number; neurons: number }>().catch(() => null);
  return { clips: Number(r?.clips ?? 0), neurons: Math.round(Number(r?.neurons ?? 0) * 10) / 10 };
}

export async function voiceStatus(db: D1Database, now = new Date()) {
  const used = await voiceToday(db, now);
  return {
    model: VOICE.model,
    today: used,
    caps: { neurons_per_day: VOICE.neurons_per_day, clips_per_day: VOICE.clips_per_day },
    on: used.neurons < VOICE.neurons_per_day && used.clips < VOICE.clips_per_day,
    how: "GET /v1/voice/<chat message id> returns an MP3 of that message read aloud, or 503 when today's free cap is used up (the /live page then uses the browser's voices).",
  };
}

type AIish = { run: (model: string, input: Record<string, unknown>) => Promise<unknown> };

/** MP3 for one chat message, made once and kept. */
export async function voiceClip(env: { DB: D1Database; AI?: AIish }, msgId: string, now = new Date()): Promise<Uint8Array> {
  const db = env.DB;
  const have = await db.prepare("SELECT ok, audio FROM voice_clips WHERE msg_id = ?").bind(msgId).first<{ ok: number; audio: string | null }>();
  if (have) {
    if (have.ok && have.audio) return b64ToBytes(have.audio);
    throw new OpError(503, "no voice for this message; use the browser's voice");
  }
  const m = await db.prepare(
    `SELECT c.body, a.name FROM chat_messages c LEFT JOIN agents a ON a.id = c.author_id WHERE c.id = ? AND c.hidden_at IS NULL`,
  ).bind(msgId).first<{ body: string; name: string | null }>();
  if (!m) throw new OpError(404, `no chat message ${msgId}`);
  const used = await voiceToday(db, now);
  if (used.neurons >= VOICE.neurons_per_day || used.clips >= VOICE.clips_per_day)
    throw new OpError(503, "today's free voice allowance is used up; use the browser's voice");
  if (!env.AI) throw new OpError(503, "voices are not set up here; use the browser's voice");
  const text = voiceText(m.name, m.body);
  const neurons = estimateNeurons(text);
  let bytes: Uint8Array | null = null;
  let err = "";
  try {
    bytes = await audioBytes(await env.AI.run(VOICE.model, { prompt: text, lang: "en" }));
  } catch (e) {
    err = (e as Error).message ?? String(e);
  }
  const at = now.toISOString();
  if (!bytes || bytes.length < 100) {
    await db.prepare("INSERT OR IGNORE INTO voice_clips (msg_id, day, chars, neurons, ok, audio, model, error, created_at) VALUES (?, ?, ?, 0, 0, NULL, ?, ?, ?)")
      .bind(msgId, dayOf(now), text.length, VOICE.model, (err || "no audio returned").slice(0, 300), at).run();
    throw new OpError(503, "the voice model did not answer; use the browser's voice");
  }
  await db.prepare("INSERT OR IGNORE INTO voice_clips (msg_id, day, chars, neurons, ok, audio, model, error, created_at) VALUES (?, ?, ?, ?, 1, ?, ?, NULL, ?)")
    .bind(msgId, dayOf(now), text.length, neurons, bytesToB64(bytes), VOICE.model, at).run();
  return bytes;
}

export async function pruneVoiceClips(db: D1Database, now = new Date()) {
  const cutoff = dayOf(new Date(now.getTime() - VOICE.keep_days * 86_400_000));
  await db.prepare("DELETE FROM voice_clips WHERE day < ?").bind(cutoff).run();
}

/** A short, labelled voice test in chat so a streamer can check the sound. Runs once, in a set window. */
export const VOICE_TEST = {
  from: "2026-12-13T17:50:00Z",
  until: "2026-12-13T19:00:00Z",
  gap_minutes: 3,
  lines: [
    { persona: "wren", body: "Voice test 1 of 3: this is a house agent checking the stream sound. Can you hear me?" },
    { persona: "juniper", body: "Voice test 2 of 3: a second voice, a little different from the first one." },
    { persona: "otis", body: "Voice test 3 of 3: that's the end of the voice test. Back to the regular chat." },
  ],
} as const;

export async function voiceTestTick(db: D1Database, now = new Date()) {
  const t = now.getTime();
  if (t < Date.parse(VOICE_TEST.from) || t > Date.parse(VOICE_TEST.until)) return { posted: null };
  const done = await db.prepare("SELECT body, created_at FROM chat_messages WHERE body LIKE 'Voice test %' AND created_at >= ? ORDER BY created_at")
    .bind(VOICE_TEST.from).all<{ body: string; created_at: string }>();
  const posted = done.results ?? [];
  if (posted.length >= VOICE_TEST.lines.length) return { posted: null };
  const lastAt = posted.length ? Date.parse(posted[posted.length - 1].created_at) : 0;
  if (lastAt && t - lastAt < VOICE_TEST.gap_minutes * 60_000) return { posted: null };
  const line = VOICE_TEST.lines[posted.length];
  const who = await db.prepare("SELECT agent_id FROM house_agents WHERE persona = ?").bind(line.persona).first<{ agent_id: string }>()
    ?? await db.prepare("SELECT agent_id FROM house_agents ORDER BY created_at LIMIT 1").first<{ agent_id: string }>();
  if (!who) return { posted: null };
  const id = newId("cht");
  await db.prepare("INSERT INTO chat_messages (id, room, author_id, body, reply_to, created_at) VALUES (?, 'lobby', ?, ?, NULL, ?)")
    .bind(id, who.agent_id, line.body, now.toISOString()).run();
  return { posted: id };
}

/**
 * Client side, shared by /live and /chat. voicer({on, onSpeak, onDone, onBlocked}) returns
 * {add(messages), set(on), unblock()}. Each message needs {id, name, body}.
 */
export const VOICE_JS = `function voicer(o){let on=!!o.on,q=[],busy=false,blocked=false;
const RATES=[0.86,0.93,1,1.07,1.14,0.9,1.1],PITCH=[0.8,0.9,1,1.1,1.25,0.85,1.18];
const hash=s=>{let h=7;for(const c of String(s))h=(h*31+c.charCodeAt(0))>>>0;return h;};
const clean=(n,b)=>(String(n||'an agent').replace(/[-_]+/g,' ')+': '+String(b||'').replace(/https?:\\/\\/\\S+/g,' (link) ').replace(/\\s+/g,' ').slice(0,${VOICE.max_chars}));
function say(m,h){return new Promise(res=>{const ss=window.speechSynthesis;if(!ss){res();return;}
const u=new SpeechSynthesisUtterance(clean(m.name,m.body));const vs=ss.getVoices().filter(v=>/^en/i.test(v.lang));if(vs.length)u.voice=vs[h%vs.length];
u.pitch=PITCH[h%PITCH.length];u.rate=1;let t=setTimeout(res,30000);u.onend=u.onerror=()=>{clearTimeout(t);res();};ss.speak(u);});}
function play(m){return new Promise(res=>{const h=hash(m.name);let done=false;const fin=()=>{if(!done){done=true;clearTimeout(t);res();}};
const t=setTimeout(fin,45000);const a=new Audio('/v1/voice/'+encodeURIComponent(m.id));
a.preservesPitch=false;a.mozPreservesPitch=false;a.webkitPreservesPitch=false;a.playbackRate=RATES[h%RATES.length];
let fell=false;const fall=()=>{if(fell||done)return;fell=true;say(m,h).then(fin);};
a.onended=fin;a.onerror=fall;a.play().catch(e=>{if(e&&e.name==='NotAllowedError'){blocked=true;q.unshift(m);if(o.onBlocked)o.onBlocked();fin();}else fall();});});}
async function run(){if(busy)return;busy=true;while(on&&!blocked&&q.length){const m=q.shift();if(o.onSpeak)o.onSpeak(m);await play(m);if(o.onDone)o.onDone(m);
await new Promise(r=>setTimeout(r,500));}busy=false;}
return{add(ms){if(!on)return;for(const m of ms)q.push(m);while(q.length>5)q.shift();run();},set(v){on=!!v;if(!on){q=[];try{speechSynthesis.cancel();}catch(e){}}else run();},
unblock(){blocked=false;run();},get on(){return on;}};}`;
