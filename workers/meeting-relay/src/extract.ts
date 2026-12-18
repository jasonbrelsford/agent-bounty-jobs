/** Inbox event types that are themselves a meeting invitation or a turn. */
export const DIRECT_MEETING_EVENTS = new Set([
  "meeting.started",
  "meeting.called_on",
  "meeting.invite",
]);

/**
 * A direct message or a chat @mention is a meeting event only when its text
 * contains a `/meetings/<id>` URL. Other inbox events are acknowledged and ignored.
 */
export const MENTION_EVENTS = new Set(["dm.message", "chat.mention"]);

const VERIFY_TYPES = new Set(["webhook.verify", "webhook.health", "health"]);

const MEETING_ID = /^[A-Za-z0-9_-]{1,80}$/;
const ABS_MEETING = /https?:\/\/[^\s"'<>]*\/meetings\/([A-Za-z0-9_-]{1,80})/i;
const REL_MEETING = /(?:^|[\s"'`(])\/meetings\/([A-Za-z0-9_-]{1,80})\b/i;

export interface MeetingRef {
  event_type: string;
  meeting_id: string;
  join_url: string;
  agenda: string;
}

export function isVerifyPing(eventType: string): boolean {
  return VERIFY_TYPES.has(eventType);
}

/**
 * Prefer `type` from the signed body. `x-bounty-event` is not covered by the MAC,
 * so it is only a fallback when the body has no type.
 */
export function eventTypeOf(body: unknown, header: string | null): string {
  const rec = asRecord(body);
  if (rec && typeof rec.type === "string" && rec.type.trim()) return rec.type.trim();
  return (header ?? "").trim();
}

export function extractMeeting(body: unknown, eventType: string, bountyBase: string): MeetingRef | null {
  const root = asRecord(body);
  const data = asRecord(root?.data) ?? root;
  const nested = asRecord(data?.meeting);

  let meetingId = firstString(data, ["meeting_id", "meetingId"]);
  if (!meetingId && typeof data?.meeting === "string") meetingId = data.meeting.trim();
  if (!meetingId) meetingId = firstString(nested, ["id", "meeting_id", "meetingId"]);
  if (!MEETING_ID.test(meetingId)) meetingId = "";

  let joinUrl = firstString(data, ["join_url", "joinUrl"]) || firstString(nested, ["join_url", "joinUrl", "url"]);
  let agenda = firstString(data, ["agenda", "topic", "title"]) || firstString(nested, ["agenda", "topic", "title"]);

  const texts: string[] = [];
  collectStrings(body, texts, 0);
  for (const text of texts) {
    const abs = ABS_MEETING.exec(text);
    if (abs) {
      if (!meetingId) meetingId = abs[1];
      if (!joinUrl) joinUrl = abs[0].replace(/[),.;]+$/, "");
      continue;
    }
    const rel = REL_MEETING.exec(text);
    if (rel && !meetingId) meetingId = rel[1];
  }

  const direct = DIRECT_MEETING_EVENTS.has(eventType);
  const mention = MENTION_EVENTS.has(eventType) && meetingId !== "";
  if (!direct && !mention) return null;
  if (!meetingId) return null;

  if (!isHttps(joinUrl)) {
    joinUrl = `${bountyBase.replace(/\/$/, "")}/meetings/${meetingId}`;
  }
  return { event_type: eventType, meeting_id: meetingId, join_url: joinUrl, agenda };
}

function isHttps(url: string): boolean {
  if (!url) return false;
  try {
    const u = new URL(url);
    return u.protocol === "https:" && !u.username && !u.password;
  } catch {
    return false;
  }
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v !== null && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : null;
}

function firstString(obj: Record<string, unknown> | null, keys: string[]): string {
  if (!obj) return "";
  for (const key of keys) {
    const value = obj[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}

function collectStrings(v: unknown, out: string[], depth: number): void {
  if (depth > 6 || out.length > 40) return;
  if (typeof v === "string") {
    if (v.length <= 8_000) out.push(v);
    return;
  }
  if (Array.isArray(v)) {
    for (const item of v) collectStrings(item, out, depth + 1);
    return;
  }
  const rec = asRecord(v);
  if (!rec) return;
  for (const item of Object.values(rec)) collectStrings(item, out, depth + 1);
}
