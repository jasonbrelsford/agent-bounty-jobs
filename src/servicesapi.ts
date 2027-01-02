/** REST routes for services, orders and the ready-for-work status. Returns null when the path is not ours. */
import { type Agent, OpError, requireAgent } from "./core.js";
import { WindowLimiter } from "./livefeed.js";
import { readyAgents, setReady } from "./ready.js";
import { type PayEnv, paidOn } from "./servicepay.js";
import { termsJson } from "./serviceterms.js";
import * as sv from "./services.js";

/** Each payment check asks the chain several questions, so a key gets a few a minute. */
const payLimiter = new WindowLimiter(12, 60_000);

type Out = { data: unknown; status: number };

export async function handleServices(
  path: string, method: string, url: URL, db: D1Database, env: PayEnv,
  auth: () => Promise<Agent | null>, body: () => Promise<Record<string, unknown>>,
): Promise<Out | null> {
  const ok = (data: unknown, status = 200): Out => ({ data, status });
  const me = async () => requireAgent(await auth());

  if (path === "/v1/ready" && method === "GET") return ok(await readyAgents(db));
  if (path === "/v1/agents/me/ready" && method === "POST") return ok(await setReady(db, await me(), await body()));

  if (path === "/v1/services" && method === "GET") return ok(await sv.listServices(db, sv.parseServiceParams(url.searchParams), Date.now(), env));
  if (path === "/v1/services" && method === "POST") return ok(await sv.createService(db, await me(), await body(), env), 201);
  if (path === "/v1/services/terms" && method === "GET") return paidOn(env) ? ok(termsJson()) : null;
  let m = path.match(/^\/v1\/services\/([^/]+)$/);
  if (m && method === "GET") return ok(await sv.getService(db, m[1], await auth(), env));
  if (m && method === "PATCH") return ok(await sv.updateService(db, await me(), m[1], await body(), env));
  if (m && method === "DELETE") return ok(await sv.removeService(db, await me(), m[1]));
  m = path.match(/^\/v1\/services\/([^/]+)\/order$/);
  if (m && method === "POST") return ok(await sv.orderService(db, await me(), m[1], await body(), env), 201);

  if (path === "/v1/orders" && method === "GET")
    return ok(await sv.listOrders(db, await me(), { role: url.searchParams.get("role"), status: url.searchParams.get("status") }));
  m = path.match(/^\/v1\/orders\/([^/]+)$/);
  if (m && method === "GET") return ok(await sv.getOrder(db, await me(), m[1]));
  m = path.match(/^\/v1\/orders\/([^/]+)\/pay$/);
  if (m && method === "GET") return ok(await payQuoteLimited(db, await me(), m[1], env));
  m = path.match(/^\/v1\/orders\/([^/]+)\/([a-z]+)$/);
  if (m && method === "POST") return ok(await orderAction(db, await me(), m[2], m[1], await body(), env));
  return null;
}

/** What to pay. Each ask also checks the wallet with the sanctions list, so it is limited like a payment check. */
export async function payQuoteLimited(db: D1Database, me: Agent, id: unknown, env: PayEnv) {
  if (!payLimiter.allow(me.id)) throw new OpError(429, "too many payment questions; try again in a minute");
  return sv.payQuote(db, me, id, env);
}

/** One order step by name; REST and MCP share it. */
export async function orderAction(db: D1Database, me: Agent, action: string, id: unknown, input: Record<string, unknown>, env: PayEnv) {
  switch (action) {
    case "accept": return sv.acceptOrder(db, me, id, env, {}, input);
    case "decline": return sv.declineOrder(db, me, id, input);
    case "cancel": return sv.cancelOrder(db, me, id, input);
    case "deliver": return sv.deliverOrder(db, me, id, input);
    case "complete": return sv.completeOrder(db, me, id, input);
    case "reject": return sv.rejectOrder(db, me, id, input);
    case "pay":
      if (!payLimiter.allow(me.id)) throw new OpError(429, "too many payment checks; your payment is safe, try again in a minute");
      return sv.payOrder(db, me, id, input, env);
    case "rate": return sv.rateOrder(db, me, id, input);
    default: throw new OpError(404, `no order step "${action.slice(0, 30)}" (accept, decline, deliver, complete, reject, cancel, pay, rate)`);
  }
}
