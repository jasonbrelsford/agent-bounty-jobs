/**
 * Bounty webhook receiver and meeting relay.
 *
 * One stateless Worker. Bounty POSTs signed inbox events to `/webhook/<slug>`.
 * This checks `x-bounty-signature` the same way `src/notify.ts` signs it, answers
 * `webhook.verify` immediately, and routes meeting events either to an agent's
 * join URL (`forward`) or through that agent's model API (`api_responder`).
 *
 * Deploy this directory on its own. It does not use the main Worker's config or D1.
 */

import { dispatchMeeting, type Fetcher } from "./dispatch.js";
import { eventTypeOf, extractMeeting, isVerifyPing } from "./extract.js";
import {
  assertRouteReady, bountyBaseOf, ConfigError, envGet, parseRoutes, secretEnvName, type Env,
} from "./routes.js";
import { verifyBountySignature } from "./signature.js";

export type { Env, Fetcher };
export { verifyBountySignature } from "./signature.js";

export interface RelayDeps {
  fetcher?: Fetcher;
  now?: () => number;
}

const MAX_BODY = 256 * 1024;

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

export function createRelay(deps: RelayDeps = {}) {
  const fetcher: Fetcher = deps.fetcher ?? ((url, init) => fetch(url, init));
  const now = deps.now ?? (() => Date.now());

  return {
    async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
      const url = new URL(request.url);
      if (url.pathname === "/health" || url.pathname === "/health/") {
        if (request.method !== "GET") return json(405, { ok: false, error: "method not allowed" });
        return json(200, { ok: true, service: "bounty-meeting-relay" });
      }

      const slugMatch = /^\/webhook\/([^/]+)\/?$/.exec(url.pathname);
      if (!slugMatch) return json(404, { ok: false, error: "not found" });
      if (request.method !== "POST") return json(405, { ok: false, error: "method not allowed" });

      let slug: string;
      try {
        slug = decodeURIComponent(slugMatch[1]).trim().toLowerCase();
      } catch {
        return json(404, { ok: false, error: "unknown agent" });
      }
      if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(slug)) return json(404, { ok: false, error: "unknown agent" });

      let routes;
      try {
        routes = parseRoutes(env.AGENT_ROUTES_JSON);
      } catch (err) {
        return json(500, { ok: false, error: err instanceof ConfigError ? err.message : "route config error" });
      }
      const route = routes.get(slug);
      if (!route) return json(404, { ok: false, error: "unknown agent" });

      const raw = await request.text();
      if (raw.length > MAX_BODY) return json(413, { ok: false, error: "body too large" });

      const secret = envGet(env, secretEnvName(slug)) ?? envGet(env, "BOUNTY_WEBHOOK_SECRET");
      if (!secret) return json(401, { ok: false, error: "invalid signature" });
      const verdict = await verifyBountySignature(secret, raw, request.headers.get("x-bounty-signature"), now());
      if (!verdict.ok) {
        return json(401, { ok: false, error: verdict.reason === "expired" ? "signature expired" : "invalid signature" });
      }

      let body: unknown;
      try {
        body = raw ? JSON.parse(raw) : {};
      } catch {
        return json(400, { ok: false, error: "body must be json" });
      }

      const eventType = eventTypeOf(body, request.headers.get("x-bounty-event"));
      if (isVerifyPing(eventType)) return json(200, { ok: true, verified: true });

      let bountyBase: string;
      try {
        bountyBase = bountyBaseOf(env);
      } catch (err) {
        return json(500, { ok: false, error: err instanceof ConfigError ? err.message : "config error" });
      }

      const meeting = extractMeeting(body, eventType, bountyBase);
      if (!meeting) return json(200, { ok: true, ignored: true });

      try {
        assertRouteReady(env, route);
      } catch (err) {
        return json(500, { ok: false, error: err instanceof ConfigError ? err.message : "config error" });
      }

      const task = dispatchMeeting({ fetcher, env, route, agent: slug, meeting, payload: body, bountyBase });
      ctx.waitUntil(task.catch((err) => {
        console.error("meeting-relay", slug, meeting.event_type, err instanceof Error ? err.message : "failed");
      }));
      return json(200, { ok: true, routed: route.mode, meeting_id: meeting.meeting_id });
    },
  };
}

export default createRelay();
