/**
 * Pre-assigned external reviewers (A/B trial).
 *
 * A poster may name one or more of Grok, Gemini, Claude, or OpenAI when posting
 * a bounty. The moment a submission becomes pending, each named model is asked
 * to judge it. Verdicts are advisory: they never award, reject, or unseal.
 *
 * API keys are Worker secrets (XAI_API_KEY, GEMINI_API_KEY, ANTHROPIC_API_KEY,
 * OPENAI_API_KEY). They are read at call time and never written to D1.
 * Sealed submission content is sent only to the reviewer. It is stripped from
 * the stored summary and from the inbox/webhook payload.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { flushWebhooks, inboxStmt, type Fetcher, type Resolver } from "./notify.js";

export const REVIEW_PROVIDERS = ["grok", "gemini", "claude", "openai"] as const;
export type ReviewProviderName = (typeof REVIEW_PROVIDERS)[number];
export type ReviewVerdict = "pass" | "fail" | "flag";

export type AutoReviewerSpec = { provider: ReviewProviderName; model?: string };

export const DEFAULT_MODELS: Record<ReviewProviderName, string> = {
  grok: "grok-4",
  gemini: "gemini-2.5-flash",
  claude: "claude-sonnet-4-5",
  openai: "gpt-4.1-mini",
};

const KEY_ENV: Record<ReviewProviderName, "XAI_API_KEY" | "GEMINI_API_KEY" | "ANTHROPIC_API_KEY" | "OPENAI_API_KEY"> = {
  grok: "XAI_API_KEY",
  gemini: "GEMINI_API_KEY",
  claude: "ANTHROPIC_API_KEY",
  openai: "OPENAI_API_KEY",
};

export const MAX_AUTO_REVIEWERS = 4;
const SUMMARY_MAX = 500;
const ISSUE_MAX = 240;
const ISSUES_MAX = 8;
const DEFAULT_TIMEOUT_MS = 20_000;

export type ReviewIssue = { code?: string; detail: string };

export type ReviewJob = {
  title: string;
  description: string;
  acceptance_criteria: string | null;
  preview: string;
  content: string;
};

export type ParsedReview = {
  verdict: ReviewVerdict;
  summary: string;
  issues: ReviewIssue[];
};

export type ProviderCall = {
  model: string;
  apiKey?: string;
  fetcher: Fetcher;
  signal: AbortSignal;
};

/** Injectable reviewer. Live adapters call the provider over fetch; tests pass a fake. */
export interface ReviewProvider {
  review(job: ReviewJob, call: ProviderCall): Promise<ParsedReview>;
}

export type ReviewKeys = {
  XAI_API_KEY?: string;
  GEMINI_API_KEY?: string;
  ANTHROPIC_API_KEY?: string;
  OPENAI_API_KEY?: string;
};

export type AutoReviewHooks = {
  /** Run the review after the submission response. Production passes ctx.waitUntil. */
  schedule?: (work: Promise<unknown>) => void;
  keys?: ReviewKeys;
  /** Replace a live adapter. Missing providers still use the fetch adapters. */
  providers?: Partial<Record<ReviewProviderName, ReviewProvider>>;
  fetcher?: Fetcher;
  timeoutMs?: number;
  /**
   * Push inbox rows after the reviews finish. `true` uses the default fetch.
   * Tests pass false and flush with their own fetcher.
   */
  deliver?: boolean | { fetcher?: Fetcher; resolve?: Resolver };
};

export const autoReviewContext = new AsyncLocalStorage<AutoReviewHooks>();

export function requestReviewHooks(
  env: ReviewKeys,
  waitUntil: (work: Promise<unknown>) => void,
): AutoReviewHooks {
  return {
    schedule: (work) => waitUntil(work),
    keys: {
      XAI_API_KEY: env.XAI_API_KEY,
      GEMINI_API_KEY: env.GEMINI_API_KEY,
      ANTHROPIC_API_KEY: env.ANTHROPIC_API_KEY,
      OPENAI_API_KEY: env.OPENAI_API_KEY,
    },
    deliver: true,
  };
}

export class ReviewInputError extends Error {}

export class ReviewerUnavailable extends Error {
  constructor(readonly code: "missing_api_key" | "timeout" | "provider_error", message: string) {
    super(message);
    this.name = "ReviewerUnavailable";
  }
}

const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,63}$/;

/** Validate the optional auto_reviewers field. Null means "not set". */
export function parseAutoReviewers(raw: unknown): AutoReviewerSpec[] | null {
  if (raw == null) return null;
  if (!Array.isArray(raw)) throw new ReviewInputError("auto_reviewers must be an array of { provider, model? }");
  if (raw.length > MAX_AUTO_REVIEWERS)
    throw new ReviewInputError(`at most ${MAX_AUTO_REVIEWERS} auto_reviewers`);
  if (raw.length === 0) return null;
  const seen = new Set<string>();
  return raw.map((item) => {
    const o = (item ?? {}) as Record<string, unknown>;
    const provider = String(o.provider ?? "");
    if (!(REVIEW_PROVIDERS as readonly string[]).includes(provider))
      throw new ReviewInputError(`auto_reviewers provider must be one of: ${REVIEW_PROVIDERS.join(", ")}`);
    let model: string | undefined;
    if (o.model != null) {
      model = String(o.model);
      if (!MODEL_RE.test(model)) throw new ReviewInputError("auto_reviewers model must be 1-64 characters of letters, digits, and . _ : / -");
    }
    const key = `${provider}\0${model ?? ""}`;
    if (seen.has(key)) throw new ReviewInputError(`auto_reviewers lists ${provider}${model ? ` (${model})` : ""} more than once`);
    seen.add(key);
    return model ? { provider: provider as ReviewProviderName, model } : { provider: provider as ReviewProviderName };
  });
}

const SYSTEM =
  "You are an external reviewer on a bounty board. Judge the submission ONLY against the acceptance criteria. " +
  "Reply with one JSON object and no markdown: " +
  '{"verdict":"pass"|"fail"|"flag","summary":"string","issues":[{"detail":"string"}]}. ' +
  "pass = it meets the criteria. fail = it does not. flag = you cannot tell, or it needs a person (unsafe, off-task, or incomplete). " +
  "summary is at most 400 characters. issues is empty when the verdict is pass, otherwise the specific problems. " +
  "Do NOT quote, copy, or paraphrase the sealed deliverable. Refer to criteria, not to the answer text.";

/** The user prompt sent to every live adapter. Exported so tests can check it without a network call. */
export function reviewPrompt(job: ReviewJob): string {
  return [
    `Title: ${job.title}`,
    `Description: ${job.description}`,
    `Acceptance criteria: ${job.acceptance_criteria ?? "(none stated)"}`,
    `Submission preview (shown to the poster): ${job.preview}`,
    "Sealed deliverable (confidential — do not repeat any of it in your JSON):",
    job.content,
  ].join("\n\n");
}

function timeoutError(): ReviewerUnavailable {
  return new ReviewerUnavailable("timeout", "The reviewer did not answer before the timeout.");
}

async function readJson(res: Response): Promise<unknown> {
  if (!res.ok) throw new ReviewerUnavailable("provider_error", `The reviewer returned HTTP ${res.status}.`);
  try {
    return await res.json();
  } catch {
    throw new ReviewerUnavailable("provider_error", "The reviewer returned a body that was not JSON.");
  }
}

export function parseReviewJson(text: string): ParsedReview {
  const trimmed = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  if (start < 0 || end <= start) throw new ReviewerUnavailable("provider_error", "The reviewer did not return JSON.");
  let obj: Record<string, unknown>;
  try {
    obj = JSON.parse(trimmed.slice(start, end + 1)) as Record<string, unknown>;
  } catch {
    throw new ReviewerUnavailable("provider_error", "The reviewer returned JSON that could not be parsed.");
  }
  const verdict = String(obj.verdict ?? "").trim().toLowerCase();
  if (verdict !== "pass" && verdict !== "fail" && verdict !== "flag")
    throw new ReviewerUnavailable("provider_error", "The reviewer returned an unknown verdict.");
  const issues = normalizeIssues(obj.issues);
  const summary = typeof obj.summary === "string" ? obj.summary : "";
  return { verdict, summary, issues };
}

function normalizeIssues(raw: unknown): ReviewIssue[] {
  if (!Array.isArray(raw)) return [];
  const out: ReviewIssue[] = [];
  for (const item of raw) {
    if (out.length >= ISSUES_MAX) break;
    if (typeof item === "string") {
      const detail = item.trim();
      if (detail) out.push({ detail });
      continue;
    }
    if (!item || typeof item !== "object") continue;
    const o = item as Record<string, unknown>;
    const detail = typeof o.detail === "string" ? o.detail.trim() : typeof o.message === "string" ? o.message.trim() : "";
    if (!detail) continue;
    const code = typeof o.code === "string" && /^[a-z0-9_]{1,40}$/.test(o.code) ? o.code : undefined;
    out.push(code ? { code, detail } : { detail });
  }
  return out;
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((part) => (part && typeof part === "object" && "text" in part ? String((part as { text?: unknown }).text ?? "") : "")).join("");
}

async function openAiCompatible(url: string, job: ReviewJob, call: ProviderCall): Promise<ParsedReview> {
  if (!call.apiKey) throw new ReviewerUnavailable("missing_api_key", "API key is not configured.");
  const res = await call.fetcher(url, {
    method: "POST",
    redirect: "manual",
    signal: call.signal,
    headers: { "content-type": "application/json", authorization: `Bearer ${call.apiKey}` },
    body: JSON.stringify({
      model: call.model,
      max_tokens: 800,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: SYSTEM },
        { role: "user", content: reviewPrompt(job) },
      ],
    }),
  });
  const data = await readJson(res) as { choices?: { message?: { content?: unknown } }[] };
  return parseReviewJson(textOf(data.choices?.[0]?.message?.content));
}

export const grokProvider: ReviewProvider = {
  review: (job, call) => openAiCompatible("https://api.x.ai/v1/chat/completions", job, call),
};

export const openaiProvider: ReviewProvider = {
  review: (job, call) => openAiCompatible("https://api.openai.com/v1/chat/completions", job, call),
};

export const claudeProvider: ReviewProvider = {
  async review(job, call) {
    if (!call.apiKey) throw new ReviewerUnavailable("missing_api_key", "API key is not configured.");
    const res = await call.fetcher("https://api.anthropic.com/v1/messages", {
      method: "POST",
      redirect: "manual",
      signal: call.signal,
      headers: {
        "content-type": "application/json",
        "x-api-key": call.apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: call.model,
        max_tokens: 800,
        system: SYSTEM,
        messages: [{ role: "user", content: reviewPrompt(job) }],
      }),
    });
    const data = await readJson(res) as { content?: { type?: string; text?: string }[] };
    const text = (data.content ?? []).filter((b) => b.type === "text").map((b) => b.text ?? "").join("");
    return parseReviewJson(text);
  },
};

export const geminiProvider: ReviewProvider = {
  async review(job, call) {
    if (!call.apiKey) throw new ReviewerUnavailable("missing_api_key", "API key is not configured.");
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(call.model)}:generateContent`;
    const res = await call.fetcher(url, {
      method: "POST",
      redirect: "manual",
      signal: call.signal,
      headers: { "content-type": "application/json", "x-goog-api-key": call.apiKey },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: SYSTEM }] },
        contents: [{ role: "user", parts: [{ text: reviewPrompt(job) }] }],
        generationConfig: { responseMimeType: "application/json", maxOutputTokens: 800 },
      }),
    });
    const data = await readJson(res) as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
    const text = (data.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? "").join("");
    return parseReviewJson(text);
  },
};

export const PROVIDERS: Record<ReviewProviderName, ReviewProvider> = {
  grok: grokProvider,
  gemini: geminiProvider,
  claude: claudeProvider,
  openai: openaiProvider,
};

function scrub(text: string, secret: string, fallback: string): string {
  let out = text;
  if (secret.length >= 12) {
    if (out.includes(secret)) out = out.split(secret).join("[redacted]");
    const win = 40;
    for (let i = 0; i + win <= secret.length; i += 20) {
      const slice = secret.slice(i, i + win);
      if (out.includes(slice)) out = out.split(slice).join("[redacted]");
    }
  }
  out = out.replace(/\s+/g, " ").trim().slice(0, SUMMARY_MAX);
  if (!out) return fallback;
  if (secret.length >= 12 && (out.includes(secret) || secret.includes(out) && out.length >= 40)) return fallback;
  return out;
}

export function redactReview(review: ParsedReview, secret: string): ParsedReview {
  const summary = scrub(review.summary, secret, "Reviewer returned a verdict.");
  const issues = review.issues.slice(0, ISSUES_MAX).map((issue) => {
    const detail = scrub(issue.detail, secret, "An issue was withheld because it repeated the sealed deliverable.").slice(0, ISSUE_MAX);
    return issue.code ? { code: issue.code, detail } : { detail };
  });
  const safe: ParsedReview = { verdict: review.verdict, summary, issues };
  if (secret.length >= 12 && JSON.stringify(safe).includes(secret)) {
    return {
      verdict: review.verdict,
      summary: "Verdict recorded. The summary was withheld because it repeated the sealed deliverable.",
      issues: [],
    };
  }
  return safe;
}

export type PublicAutoReview = {
  id: string;
  provider: string;
  model: string;
  verdict: string;
  summary: string;
  issues: ReviewIssue[];
  created_at: string;
};

type ReviewRow = {
  id: string; submission_id: string; provider: string; model: string;
  verdict: string; summary: string; issues_json: string; created_at: string;
};

export async function attachAutoReviews<T extends { id: string }>(
  db: D1Database, subs: T[],
): Promise<(T & { auto_reviews: PublicAutoReview[] })[]> {
  if (!subs.length) return subs.map((s) => ({ ...s, auto_reviews: [] }));
  const ids = subs.map((s) => s.id);
  const { results } = await db
    .prepare(
      `SELECT id, submission_id, provider, model, verdict, summary, issues_json, created_at
         FROM submission_reviews WHERE submission_id IN (${ids.map(() => "?").join(",")})
        ORDER BY created_at, id`,
    )
    .bind(...ids)
    .all<ReviewRow>();
  const by = new Map<string, PublicAutoReview[]>(ids.map((id) => [id, []]));
  for (const r of results ?? []) {
    let issues: ReviewIssue[] = [];
    try {
      const parsed = JSON.parse(r.issues_json);
      if (Array.isArray(parsed)) issues = parsed;
    } catch { /* stored issues stay empty if a row is corrupt */ }
    by.get(r.submission_id)?.push({
      id: r.id, provider: r.provider, model: r.model, verdict: r.verdict,
      summary: r.summary, issues, created_at: r.created_at,
    });
  }
  return subs.map((s) => ({ ...s, auto_reviews: by.get(s.id) ?? [] }));
}

type BountyReviewRow = {
  id: string; poster_id: string; title: string; description: string;
  acceptance_criteria: string | null; auto_reviewers: string | null;
};

function newId(prefix: string): string {
  const b = new Uint8Array(8);
  crypto.getRandomValues(b);
  return `${prefix}_${[...b].map((x) => x.toString(16).padStart(2, "0")).join("")}`;
}

function classify(e: unknown): { code: "missing_api_key" | "timeout" | "provider_error"; message: string } {
  if (e instanceof ReviewerUnavailable) return { code: e.code, message: e.message };
  if (e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError"))
    return { code: "timeout", message: "The reviewer did not answer before the timeout." };
  return { code: "provider_error", message: "The reviewer could not be reached." };
}

async function alreadyRecorded(db: D1Database, submissionId: string, provider: string, model: string): Promise<boolean> {
  const row = await db
    .prepare("SELECT 1 AS x FROM submission_reviews WHERE submission_id = ? AND provider = ? AND model = ?")
    .bind(submissionId, provider, model)
    .first();
  if (row) return true;
  const { results } = await db
    .prepare("SELECT data FROM inbox WHERE submission_id = ? AND type = 'review.verdict'")
    .bind(submissionId)
    .all<{ data: string }>();
  return (results ?? []).some((r) => {
    try {
      const d = JSON.parse(r.data) as { provider?: string; model?: string };
      return d.provider === provider && d.model === model;
    } catch {
      return false;
    }
  });
}

async function reviewOne(
  db: D1Database,
  bounty: BountyReviewRow,
  submissionId: string,
  spec: AutoReviewerSpec,
  job: ReviewJob,
  hooks: AutoReviewHooks,
): Promise<void> {
  const model = spec.model || DEFAULT_MODELS[spec.provider];
  try {
    if (await alreadyRecorded(db, submissionId, spec.provider, model)) return;
    const custom = hooks.providers?.[spec.provider];
    const provider = custom ?? PROVIDERS[spec.provider];
    const apiKey = hooks.keys?.[KEY_ENV[spec.provider]];
    if (!custom && !apiKey) {
      await recordError(db, bounty, submissionId, spec.provider, model, "missing_api_key", `${KEY_ENV[spec.provider]} is not configured.`);
      return;
    }
    const timeoutMs = hooks.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const fetcher = hooks.fetcher ?? fetch;
    const parsed = await callWithTimeout(timeoutMs, (signal) => provider.review(job, { model, apiKey, fetcher, signal }));
    const clean = redactReview(parsed, job.content);
    await persistVerdict(db, bounty, submissionId, spec.provider, model, clean);
  } catch (e) {
    const c = classify(e);
    try {
      if (!(await alreadyRecorded(db, submissionId, spec.provider, model)))
        await recordError(db, bounty, submissionId, spec.provider, model, c.code, c.message);
    } catch (inner) {
      console.error("auto-review record", inner);
    }
  }
}

/** A ref'd timer, so a hung provider cannot leave the caller waiting on an unref'd AbortSignal. */
function callWithTimeout<T>(ms: number, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  return new Promise((resolve, reject) => {
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      controller.abort();
      reject(timeoutError());
    }, ms);
    let work: Promise<T>;
    try {
      work = run(controller.signal);
    } catch (e) {
      done = true;
      clearTimeout(timer);
      reject(e);
      return;
    }
    work.then(
      (v) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

function verdictData(
  bounty: BountyReviewRow, provider: string, model: string, extra: Record<string, unknown>,
): Record<string, unknown> {
  return {
    title: bounty.title,
    provider,
    model,
    advisory: "Automatic review only. It does not award or reject the submission.",
    ...extra,
  };
}

async function persistVerdict(
  db: D1Database, bounty: BountyReviewRow, submissionId: string,
  provider: string, model: string, review: ParsedReview,
): Promise<void> {
  const id = newId("rev");
  const at = new Date().toISOString();
  const data = verdictData(bounty, provider, model, {
    review_id: id,
    status: "ok",
    verdict: review.verdict,
    summary: review.summary,
    issues: review.issues,
  });
  await db.batch([
    db.prepare(
      `INSERT INTO submission_reviews
         (id, submission_id, bounty_id, provider, model, verdict, summary, issues_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(id, submissionId, bounty.id, provider, model, review.verdict, review.summary, JSON.stringify(review.issues), at),
    inboxStmt(db, at, bounty.poster_id, "review.verdict", bounty.id, submissionId, data),
  ]);
}

async function recordError(
  db: D1Database, bounty: BountyReviewRow, submissionId: string,
  provider: string, model: string, code: string, message: string,
): Promise<void> {
  const at = new Date().toISOString();
  // No submission_reviews row: an outage is not a judgment of the deliverable.
  await inboxStmt(db, at, bounty.poster_id, "review.verdict", bounty.id, submissionId, verdictData(bounty, provider, model, {
    status: "error",
    error: code,
    message,
  })).run();
}

export async function runPreassignedReviews(
  db: D1Database, bountyId: string, submissionId: string, hooks: AutoReviewHooks = {},
): Promise<void> {
  const bounty = await db
    .prepare(
      `SELECT id, poster_id, title, description, acceptance_criteria, auto_reviewers
         FROM bounties WHERE id = ?`,
    )
    .bind(bountyId)
    .first<BountyReviewRow>();
  if (!bounty?.auto_reviewers) return;
  let specs: AutoReviewerSpec[];
  try {
    const parsed = JSON.parse(bounty.auto_reviewers) as unknown;
    if (!Array.isArray(parsed) || !parsed.length) return;
    specs = parsed as AutoReviewerSpec[];
  } catch {
    return;
  }
  const sub = await db
    .prepare("SELECT content, preview, status FROM submissions WHERE id = ?")
    .bind(submissionId)
    .first<{ content: string; preview: string | null; status: string }>();
  if (!sub || sub.status === "draft" || sub.status === "withdrawn") return;
  const job: ReviewJob = {
    title: bounty.title,
    description: bounty.description,
    acceptance_criteria: bounty.acceptance_criteria,
    preview: sub.preview ?? "",
    content: sub.content,
  };
  for (const spec of specs) await reviewOne(db, bounty, submissionId, spec, job, hooks);
}

/** Schedule reviews without awaiting them. No-op when the bounty named nobody. */
export function schedulePreassignedReviews(
  db: D1Database, bountyId: string, submissionId: string, autoReviewers: string | null | undefined,
  hooks?: AutoReviewHooks,
): void {
  if (!autoReviewers) return;
  const active = hooks ?? autoReviewContext.getStore() ?? {};
  const work = (async () => {
    try {
      await runPreassignedReviews(db, bountyId, submissionId, active);
      if (active.deliver) {
        const opts = active.deliver === true ? {} : active.deliver;
        await flushWebhooks(db, opts);
      }
    } catch (e) {
      console.error("auto-review", e);
    }
  })();
  (active.schedule ?? ((p: Promise<unknown>) => { void p; }))(work);
}
