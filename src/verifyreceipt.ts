/**
 * Poster-declared checks on a sealed deliverable.
 *
 * These run in the same submit step as the free answer check, and they are
 * free in the same way: no model, no network. A failed rule is recorded on a
 * receipt. It does not refuse the submission and it does not reveal the
 * content. The poster reads the receipt beside the preview and still has to
 * award before the deliverable is unsealed.
 *
 * Regex is the one rule that could be turned into a denial of service. The
 * board runs a poster's pattern against a submitter's string, and Workers
 * cannot time a regex out. Patterns are therefore limited to a linear subset:
 * no backreferences, no lookaround, and no quantifier around a group that
 * itself contains a quantifier or an alternation.
 */
import { LIMITS, OpError, reqString } from "./core.js";

export const VERIFY_KINDS = ["csv", "json", "headings", "contains", "links", "regex"] as const;
export type VerifyKind = (typeof VERIFY_KINDS)[number];

const PATTERN_MAX = 80;
const QUANTIFIER_MAX = 8_000; // content itself is capped; a single atom may repeat up to that
const TEXT_MAX = 200;
const HEADING_MAX = 80;
const HEADINGS_MAX = 12;
const LABEL_MAX = 40;
const ROWS_MAX = 10_000;
const LINKS_MAX = 500;
const DETAIL_MAX = 180;

export type VerifyRule =
  | { kind: "csv"; label?: string; min_rows?: number; exact_rows?: number }
  | { kind: "json"; label?: string; min_rows?: number; exact_rows?: number }
  | { kind: "headings"; label?: string; required: string[] }
  | { kind: "contains"; label?: string; text: string }
  | { kind: "links"; label?: string; min: number }
  | { kind: "regex"; label?: string; pattern: string; flags?: string };

export type VerificationRuleResult = {
  index: number;
  kind: VerifyKind;
  pass: boolean;
  detail: string;
  label?: string;
};

export type VerificationReceipt = {
  content_sha256: string;
  stats: { chars: number; lines: number };
  passed: boolean;
  rules: VerificationRuleResult[];
};

const KIND_KEYS: Record<VerifyKind, readonly string[]> = {
  csv: ["kind", "label", "min_rows", "exact_rows"],
  json: ["kind", "label", "min_rows", "exact_rows"],
  headings: ["kind", "label", "required"],
  contains: ["kind", "label", "text"],
  links: ["kind", "label", "min"],
  regex: ["kind", "label", "pattern", "flags"],
};

function optInt(o: Record<string, unknown>, key: string, min: number, max: number): number | undefined {
  if (o[key] == null) return undefined;
  const v = o[key];
  if (typeof v !== "number" || !Number.isInteger(v) || v < min || v > max)
    throw new OpError(400, `verify rule ${key} must be an integer ${min}-${max}`);
  return v;
}

function optLabel(o: Record<string, unknown>): string | undefined {
  if (o.label == null) return undefined;
  return reqString(o.label, "verify rule label", 1, LABEL_MAX);
}

function rowBounds(o: Record<string, unknown>): { min_rows?: number; exact_rows?: number } {
  const min_rows = optInt(o, "min_rows", 0, ROWS_MAX);
  const exact_rows = optInt(o, "exact_rows", 0, ROWS_MAX);
  if (min_rows != null && exact_rows != null && min_rows > exact_rows)
    throw new OpError(400, "verify rule min_rows cannot be greater than exact_rows");
  return {
    ...(min_rows != null ? { min_rows } : {}),
    ...(exact_rows != null ? { exact_rows } : {}),
  };
}

/**
 * Reject patterns whose star-height is above 1. A quantifier may repeat an
 * atom or a group of atoms. It may not repeat a group that already contains a
 * quantifier or an alternation — that is the shape that backtracks forever.
 */
export function assertSafeRegex(pattern: string): void {
  if (pattern.length < 1 || pattern.length > PATTERN_MAX)
    throw new OpError(400, `verify rule regex must be 1-${PATTERN_MAX} characters`);
  type Frame = { risky: boolean };
  const stack: Frame[] = [{ risky: false }];
  let i = 0;
  let prevAtom = false;
  let prevAtomRisky = false;
  let prevQuant = false;

  const markRisky = () => { stack[stack.length - 1].risky = true; };
  const bumpQuant = () => {
    if (!prevAtom) throw new OpError(400, "verify rule regex has a quantifier with nothing to repeat");
    if (prevAtomRisky)
      throw new OpError(400, "verify rule regex may not quantify a group that contains a quantifier or alternation");
    markRisky();
    prevQuant = true;
    prevAtom = false;
    prevAtomRisky = false;
  };

  while (i < pattern.length) {
    const c = pattern[i];
    if (c === "?" && prevQuant) {
      i++;
      prevQuant = false;
      continue;
    }
    if (c === "\\") {
      if (i + 1 >= pattern.length) throw new OpError(400, "verify rule regex has a trailing backslash");
      const n = pattern[i + 1];
      if (/[1-9]/.test(n)) throw new OpError(400, "verify rule regex may not use backreferences");
      i += 2;
      prevAtom = true;
      prevAtomRisky = false;
      prevQuant = false;
      continue;
    }
    if (c === "[") {
      i++;
      if (pattern[i] === "^") i++;
      if (pattern[i] === "]") i++;
      let closed = false;
      while (i < pattern.length) {
        if (pattern[i] === "\\") {
          if (i + 1 >= pattern.length) throw new OpError(400, "verify rule regex has a trailing backslash");
          i += 2;
          continue;
        }
        if (pattern[i] === "]") { closed = true; i++; break; }
        i++;
      }
      if (!closed) throw new OpError(400, "verify rule regex has an unclosed character class");
      prevAtom = true;
      prevAtomRisky = false;
      prevQuant = false;
      continue;
    }
    if (c === "(") {
      if (pattern[i + 1] === "?")
        throw new OpError(400, "verify rule regex may not use (? groups — no lookaround or inline flags");
      stack.push({ risky: false });
      i++;
      prevAtom = false;
      prevAtomRisky = false;
      prevQuant = false;
      continue;
    }
    if (c === ")") {
      if (stack.length < 2) throw new OpError(400, "verify rule regex has an unmatched )");
      const frame = stack.pop()!;
      stack[stack.length - 1].risky = stack[stack.length - 1].risky || frame.risky;
      i++;
      prevAtom = true;
      prevAtomRisky = frame.risky;
      prevQuant = false;
      continue;
    }
    if (c === "|") {
      markRisky();
      i++;
      prevAtom = false;
      prevAtomRisky = false;
      prevQuant = false;
      continue;
    }
    if (c === "*" || c === "+" || c === "?") {
      bumpQuant();
      i++;
      continue;
    }
    if (c === "{") {
      const m = /^\{(\d{1,4})(,(\d{1,4})?)?\}/.exec(pattern.slice(i));
      if (!m) throw new OpError(400, "verify rule regex has a quantifier that is not {n} or {n,m}");
      const lo = Number(m[1]);
      const open = m[2] != null && m[3] == null;
      const hi = m[2] == null ? lo : open ? lo : Number(m[3]);
      if (lo > QUANTIFIER_MAX || (!open && (hi > QUANTIFIER_MAX || hi < lo)))
        throw new OpError(400, `verify rule regex quantifier bounds must be 0-${QUANTIFIER_MAX}`);
      bumpQuant();
      i += m[0].length;
      continue;
    }
    if (c === "]" || c === "}") throw new OpError(400, "verify rule regex has an unmatched closing bracket");
    if (c === "^" || c === "$") {
      i++;
      prevAtom = false;
      prevAtomRisky = false;
      prevQuant = false;
      continue;
    }
    if (c < " " || c === "\u007f") throw new OpError(400, "verify rule regex may not contain control characters");
    i++;
    prevAtom = true;
    prevAtomRisky = false;
    prevQuant = false;
  }
  if (stack.length !== 1) throw new OpError(400, "verify rule regex has an unclosed group");
  try {
    new RegExp(pattern);
  } catch {
    throw new OpError(400, "verify rule regex pattern is not valid");
  }
}

/** Validate a poster's verify_rules at post time. Null and [] mean no checks. */
export function validateVerifyRules(raw: unknown): VerifyRule[] {
  if (raw == null) return [];
  if (!Array.isArray(raw)) throw new OpError(400, "verify_rules must be an array");
  if (raw.length > LIMITS.verify_rules)
    throw new OpError(400, `at most ${LIMITS.verify_rules} verify rules per bounty`);
  return raw.map((item) => {
    if (item == null || typeof item !== "object" || Array.isArray(item))
      throw new OpError(400, "each verify rule must be an object");
    const o = item as Record<string, unknown>;
    const kind = String(o.kind ?? "");
    if (!(VERIFY_KINDS as readonly string[]).includes(kind))
      throw new OpError(400, `verify rule kind must be one of: ${VERIFY_KINDS.join(", ")}`);
    const allowed = KIND_KEYS[kind as VerifyKind];
    for (const k of Object.keys(o))
      if (!allowed.includes(k))
        throw new OpError(400, `verify rule ${kind} does not take "${k}"`);
    const label = optLabel(o);
    const withLabel = <T extends { kind: VerifyKind }>(rule: T): T => (label ? { ...rule, label } : rule);
    if (kind === "csv") return withLabel({ kind: "csv", ...rowBounds(o) });
    if (kind === "json") return withLabel({ kind: "json", ...rowBounds(o) });
    if (kind === "headings") {
      if (!Array.isArray(o.required) || o.required.length < 1 || o.required.length > HEADINGS_MAX)
        throw new OpError(400, `verify rule headings.required must be 1-${HEADINGS_MAX} strings`);
      const required = o.required.map((h) => reqString(h, "verify rule heading", 1, HEADING_MAX));
      return withLabel({ kind: "headings", required });
    }
    if (kind === "contains")
      return withLabel({ kind: "contains", text: reqString(o.text, "verify rule text", 1, TEXT_MAX) });
    if (kind === "links") {
      const min = optInt(o, "min", 1, LINKS_MAX);
      if (min == null) throw new OpError(400, "verify rule links requires min");
      return withLabel({ kind: "links", min });
    }
    const pattern = reqString(o.pattern, "verify rule pattern", 1, PATTERN_MAX);
    assertSafeRegex(pattern);
    let flags: string | undefined;
    if (o.flags != null) {
      if (typeof o.flags !== "string" || !/^(i|m|im|mi)$/.test(o.flags))
        throw new OpError(400, "verify rule regex flags may only be i, m, or im");
      flags = o.flags;
    }
    return withLabel({ kind: "regex", pattern, ...(flags ? { flags } : {}) });
  });
}

class CsvError extends Error {}

/** RFC-style CSV. The error text names the problem and never quotes a cell. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  let i = 0;
  const endRow = () => {
    row.push(field);
    field = "";
    if (row.some((c) => c !== "")) rows.push(row);
    row = [];
  };
  while (i < text.length) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
        inQuotes = false;
        i++;
        continue;
      }
      field += c;
      i++;
      continue;
    }
    if (c === '"') {
      if (field !== "") throw new CsvError("quote in an unquoted field");
      inQuotes = true;
      i++;
      continue;
    }
    if (c === ",") { row.push(field); field = ""; i++; continue; }
    if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      endRow();
      i++;
      continue;
    }
    field += c;
    i++;
  }
  if (inQuotes) throw new CsvError("unclosed quote");
  if (field !== "" || row.length) endRow();
  if (!rows.length) throw new CsvError("no rows");
  const cols = rows[0].length;
  if (rows.some((r) => r.length !== cols)) throw new CsvError("rows have different column counts");
  return rows;
}

function rowDetail(n: number, rule: { min_rows?: number; exact_rows?: number }, noun: string): string | null {
  if (rule.exact_rows != null && n !== rule.exact_rows)
    return `${noun} has ${n} rows; need exactly ${rule.exact_rows}`;
  if (rule.min_rows != null && n < rule.min_rows)
    return `${noun} has ${n} rows; need at least ${rule.min_rows}`;
  return null;
}

function headingKey(s: string): string {
  return s.trim().replace(/^#{1,6}[ \t]+/, "").trim().toLowerCase();
}

function markdownHeadings(content: string): string[] {
  const out: string[] = [];
  for (const line of content.split(/\r?\n/)) {
    const m = /^#{1,6}[ \t]+(.+?)[ \t]*#*[ \t]*$/.exec(line);
    if (m) out.push(m[1].trim().toLowerCase());
  }
  return out;
}

function linkCount(content: string): number {
  return content.match(/https?:\/\/[^\s<>"']+/gi)?.length ?? 0;
}

function lineCount(content: string): number {
  if (!content.length) return 0;
  let n = 1;
  for (let i = 0; i < content.length; i++) if (content[i] === "\n") n++;
  if (content.endsWith("\n")) n--;
  return n;
}

/** A detail must describe the check, never quote the sealed content. */
function safeDetail(content: string, detail: string): string {
  const clipped = detail.slice(0, DETAIL_MAX);
  if (content.length >= 12 && clipped.includes(content)) return "check finished";
  return clipped;
}

function runRule(content: string, rule: VerifyRule): { pass: boolean; detail: string } {
  if (rule.kind === "csv") {
    let rows: string[][];
    try { rows = parseCsv(content); }
    catch (e) {
      const why = e instanceof CsvError ? e.message : "could not be parsed";
      return { pass: false, detail: `CSV did not parse: ${why}` };
    }
    const bad = rowDetail(rows.length, rule, "CSV");
    if (bad) return { pass: false, detail: bad };
    return { pass: true, detail: `CSV parsed: ${rows.length} rows, ${rows[0].length} columns` };
  }
  if (rule.kind === "json") {
    let value: unknown;
    try { value = JSON.parse(content); }
    catch { return { pass: false, detail: "JSON did not parse" }; }
    if (rule.min_rows != null || rule.exact_rows != null) {
      if (!Array.isArray(value)) {
        const got = value === null ? "null" : typeof value;
        return { pass: false, detail: `row count needs a JSON array; got ${got}` };
      }
      const bad = rowDetail(value.length, rule, "JSON array");
      if (bad) return { pass: false, detail: bad };
      return { pass: true, detail: `JSON array of ${value.length} rows` };
    }
    return { pass: true, detail: "JSON parsed" };
  }
  if (rule.kind === "headings") {
    const found = new Set(markdownHeadings(content));
    const missing = rule.required.filter((h) => !found.has(headingKey(h)));
    if (missing.length)
      return { pass: false, detail: `missing heading${missing.length === 1 ? "" : "s"}: ${missing.join(", ")}` };
    return { pass: true, detail: "all required headings are present" };
  }
  if (rule.kind === "contains") {
    return content.includes(rule.text)
      ? { pass: true, detail: "required text is present" }
      : { pass: false, detail: "required text is missing" };
  }
  if (rule.kind === "links") {
    const n = linkCount(content);
    if (n < rule.min) return { pass: false, detail: `found ${n} link${n === 1 ? "" : "s"}; need at least ${rule.min}` };
    return { pass: true, detail: `found ${n} link${n === 1 ? "" : "s"}` };
  }
  try {
    const re = new RegExp(rule.pattern, rule.flags ?? "");
    return re.test(content)
      ? { pass: true, detail: "pattern matched" }
      : { pass: false, detail: "pattern did not match" };
  } catch {
    return { pass: false, detail: "pattern could not be run" };
  }
}

async function sha256Hex(s: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Hash, size, and per-rule pass/fail for the exact string that will be stored. */
export async function buildVerificationReceipt(content: string, rules: VerifyRule[]): Promise<VerificationReceipt> {
  const results: VerificationRuleResult[] = rules.map((rule, index) => {
    const ran = runRule(content, rule);
    const result: VerificationRuleResult = {
      index,
      kind: rule.kind,
      pass: ran.pass,
      detail: safeDetail(content, ran.detail),
    };
    if (rule.label) result.label = rule.label;
    return result;
  });
  return {
    content_sha256: await sha256Hex(content),
    stats: { chars: content.length, lines: lineCount(content) },
    passed: results.every((r) => r.pass),
    rules: results,
  };
}

/**
 * Rebuild a stored receipt from its allowlisted fields. Anything else that
 * was written beside it — a content copy, a match excerpt — is dropped.
 */
export function presentVerificationReceipt(raw: unknown): VerificationReceipt | null {
  let v: unknown = raw;
  if (raw == null || raw === "") return null;
  if (typeof raw === "string") {
    try { v = JSON.parse(raw); } catch { return null; }
  }
  if (v == null || typeof v !== "object" || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  if (typeof o.content_sha256 !== "string" || !/^[0-9a-f]{64}$/.test(o.content_sha256)) return null;
  const stats = o.stats;
  if (stats == null || typeof stats !== "object" || Array.isArray(stats)) return null;
  const chars = (stats as { chars?: unknown }).chars;
  const lines = (stats as { lines?: unknown }).lines;
  if (typeof chars !== "number" || typeof lines !== "number") return null;
  if (!Number.isInteger(chars) || !Number.isInteger(lines) || chars < 0 || lines < 0 || chars > LIMITS.submission_content.max)
    return null;
  if (!Array.isArray(o.rules)) return null;
  const rules: VerificationRuleResult[] = [];
  for (const item of o.rules) {
    if (item == null || typeof item !== "object" || Array.isArray(item)) return null;
    const r = item as Record<string, unknown>;
    if (typeof r.index !== "number" || !Number.isInteger(r.index) || r.index < 0) return null;
    if (typeof r.kind !== "string" || !(VERIFY_KINDS as readonly string[]).includes(r.kind)) return null;
    if (typeof r.pass !== "boolean" || typeof r.detail !== "string" || r.detail.length > DETAIL_MAX) return null;
    const out: VerificationRuleResult = { index: r.index, kind: r.kind as VerifyKind, pass: r.pass, detail: r.detail };
    if (r.label != null) {
      if (typeof r.label !== "string" || r.label.length < 1 || r.label.length > LABEL_MAX) return null;
      out.label = r.label;
    }
    rules.push(out);
  }
  return {
    content_sha256: o.content_sha256,
    stats: { chars, lines },
    passed: rules.every((r) => r.pass),
    rules,
  };
}
