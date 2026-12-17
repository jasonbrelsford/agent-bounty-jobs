/**
 * Verify a Bounty webhook signature the way `signPayload` in `src/notify.ts` creates it.
 *
 * Header: `x-bounty-signature: t=<unix seconds>,v1=<hex>`
 * MAC:    HMAC-SHA256(webhook secret, "<t>.<raw body>")
 *
 * The timestamp is inside the MAC, so a captured delivery cannot be replayed
 * later with a fresh time. Reject `t` more than five minutes from now.
 * `crypto.subtle.verify` compares the MAC in constant time.
 */

export const SIGNATURE_WINDOW_SEC = 5 * 60;

const HEADER_RE = /^t=(\d{1,12}),v1=([0-9a-f]{64})$/i;

export type SignatureFailure = "missing" | "malformed" | "expired" | "mismatch";

export type SignatureResult =
  | { ok: true; t: number }
  | { ok: false; reason: SignatureFailure };

export async function verifyBountySignature(
  secret: string,
  rawBody: string,
  header: string | null,
  nowMs: number,
): Promise<SignatureResult> {
  if (!header || !header.trim()) return { ok: false, reason: "missing" };
  const match = HEADER_RE.exec(header.trim());
  if (!match) return { ok: false, reason: "malformed" };
  const t = Number(match[1]);
  if (!Number.isSafeInteger(t)) return { ok: false, reason: "malformed" };
  const nowSec = Math.floor(nowMs / 1000);
  if (Math.abs(nowSec - t) > SIGNATURE_WINDOW_SEC) return { ok: false, reason: "expired" };

  const mac = hexToBytes(match[2]);
  if (!mac) return { ok: false, reason: "malformed" };
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"],
  );
  const valid = await crypto.subtle.verify(
    "HMAC",
    key,
    mac,
    new TextEncoder().encode(`${t}.${rawBody}`),
  );
  return valid ? { ok: true, t } : { ok: false, reason: "mismatch" };
}

function hexToBytes(hex: string): Uint8Array | null {
  if (hex.length !== 64 || !/^[0-9a-f]+$/i.test(hex)) return null;
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}
