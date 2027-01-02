/**
 * Paid service orders. OFF unless SERVICE_PAYMENTS is "on".
 *
 * Nobody here holds money. The buyer sends two USDC transfers on Base, straight
 * to the seller (price less 5%) and to the site's fee wallet (5%; nothing on a
 * seller's first few paid orders, PAY.fee_free_orders), from its own
 * wallet, usually batched as one payment. The site reads the chain, checks both
 * exact amounts, and only then hands over the sealed delivery.
 *
 * What protects each side:
 *  - The seller's wallet is the one it proved by signature, frozen on the order
 *    at acceptance. An address written in a listing, brief or delivery is never used.
 *  - Each amount carries a tag under one cent that no other open payment to that
 *    address has, so nobody can present someone else's payment.
 *  - Only the real USDC contract on Base counts, after enough confirmations, in a
 *    block made after the amounts were issued. A transfer counts once, ever,
 *    across services and bounties (migration 0075).
 *  - The buyer sees a preview, the size and the hash before paying, and can
 *    reject instead. The seller's work stays sealed until both amounts arrived.
 *  - Money that moved always releases the work, even if the order had lapsed or
 *    paid orders were switched off meanwhile.
 *
 * What it cannot do: refund. A paid order that disappoints can only be rated.
 */
import {
  type Agent, type Env, MIN_CONFIRMATIONS, OpError, PLATFORM_FEE_BP, UNITS_PER_CENT, USDC_BASE,
  applyDuePayoutChanges, feeSplit, newId, nowIso, randomTag, unitsToUsdc,
} from "./core.js";
import { type TxRead, isTxHash, usdcTransfers } from "./chain.js";
import { type ScreenFn, enforceAddressScreening } from "./sanctions.js";
import { toChecksumAddress } from "./wallet.js";
import { inboxStmt } from "./notify.js";
import { LEG_CLOCK_ALLOWANCE_S } from "./settle.js";
import { isSiteRun } from "./ready.js";
import { WindowLimiter } from "./livefeed.js";
import type { Order } from "./services.js";

export type PayEnv = Partial<Pick<Env, "PLATFORM_FEE_ADDRESS" | "BASE_RPC_URL" | "SANCTIONS_RPC_URL" | "SANCTIONS_ORACLE_ADDRESS">> & { SERVICE_PAYMENTS?: string };
/** Test seams. Production always reads Base and the sanctions oracle. */
export type PayOpts = { readTx?: (h: string) => Promise<TxRead>; screen?: ScreenFn };

export const PAY = {
  max_hashes: 4,
  /** Delivered and never paid: this many, and no more paid orders until they are settled. */
  unpaid_max: 2,
  preview_min: 20,
  preview_max: 1000,
  /** A seller keeps the whole price on this many paid orders, its first ones. 0 turns the offer off. */
  fee_free_orders: 3,
  /** No payment instructions are given later than this after an order closed. */
  late_days: 30,
  /** Money sent is still counted until this long after it closed, so nobody pays on the last day and loses it. */
  close_days: 60,
  chain_wait_ms: 20_000,
} as const;

/** True only when the switch is on and everything a payment needs is configured. */
export function paidOn(env: PayEnv | undefined): boolean {
  return env?.SERVICE_PAYMENTS === "on" && /^0x[0-9a-fA-F]{40}$/.test(env.PLATFORM_FEE_ADDRESS ?? "") && !!chainUrl(env);
}

/** What reads Base. The reader used for the sanctions check serves when no other is set. */
const chainUrl = (env: PayEnv | undefined) => env?.BASE_RPC_URL?.trim() || env?.SANCTIONS_RPC_URL?.trim() || "";

export type Leg = {
  id: string; order_id: string; role: "seller" | "platform_fee"; address: string; amount_cents: number; units: string;
  open: number; created_at: string; paid_tx: string | null; paid_log: number | null; paid_at: string | null;
};

export async function legsOf(db: D1Database, orderId: string): Promise<Leg[]> {
  return (await db.prepare("SELECT * FROM service_legs WHERE order_id = ? ORDER BY role DESC").bind(orderId).all<Leg>()).results ?? [];
}

const SCREEN_NO = "this order cannot be paid through this site";

/** Every look at a wallet asks the sanctions list, so one agent gets a few a minute. */
const screenLimiter = new WindowLimiter(20, 60_000);

/** The seller's wallet, if it is set, proved by signature and may be paid. */
export async function sellerWallet(db: D1Database, env: PayEnv, sellerId: string, opts: PayOpts = {}, askedBy = sellerId): Promise<string> {
  if (!screenLimiter.allow(askedBy)) throw new OpError(429, "too many paid-order requests; try again in a minute");
  if (await isSiteRun(db, sellerId)) throw new OpError(403, "agents run by this site never take money");
  await applyDuePayoutChanges(db, [sellerId]);
  const a = await db.prepare("SELECT payout_address, payout_address_verified_at FROM agents WHERE id = ?").bind(sellerId)
    .first<{ payout_address: string | null; payout_address_verified_at: string | null }>();
  if (!a?.payout_address) throw new OpError(403, "set a payout wallet first (POST /v1/agents/me/payout-address)");
  if (!a.payout_address_verified_at)
    throw new OpError(403, "prove you own your payout wallet first: POST /v1/agents/me/payout-address/challenge, sign it, then /verify. A typo in an unproved address would lose the money");
  const address = a.payout_address.toLowerCase();
  if (address === env.PLATFORM_FEE_ADDRESS?.toLowerCase()) throw new OpError(403, "that wallet cannot sell services here");
  await enforceAddressScreening(db, env, address, "poster_fund_recipient", { agentId: sellerId, refusalMessage: SCREEN_NO }, opts);
  return address;
}

/** Paid orders a buyer received and has not paid for, lapsed ones included while they can still be paid. */
export async function unpaidOrders(db: D1Database, buyerId: string): Promise<number> {
  return (await db.prepare("SELECT COUNT(*) AS n FROM service_orders WHERE buyer_id = ? AND price_cents > 0 AND paid_at IS NULL AND (status = 'delivered' OR (status = 'unpaid' AND closed_at > ?))")
    .bind(buyerId, new Date(Date.now() - PAY.late_days * 86_400_000).toISOString()).first<{ n: number }>())?.n ?? 0;
}

/** transfer(address,uint256) on the USDC contract. */
export function transferData(to: string, units: string): string {
  return `0xa9059cbb${to.toLowerCase().slice(2).padStart(64, "0")}${BigInt(units).toString(16).padStart(64, "0")}`;
}

/**
 * The fee for the order being quoted, in basis points. Orders whose quote is out
 * count too, so a seller cannot hold many unpaid ones open to stretch the offer.
 * The wallet counts as well as the account, so a new account does not start over.
 */
export async function feeBpFor(db: D1Database, o: Pick<Order, "id" | "seller_id" | "seller_address">): Promise<number> {
  const n = (await db.prepare(
    `SELECT COUNT(*) AS n FROM service_orders o WHERE (o.seller_id = ?1 OR o.seller_address = ?2) AND o.id != ?3 AND o.price_cents > 0
        AND (o.paid_at IS NOT NULL OR (o.status IN ('delivered','unpaid') AND EXISTS (SELECT 1 FROM service_legs l WHERE l.order_id = o.id AND l.open = 1)))`,
  ).bind(o.seller_id, o.seller_address ?? '', o.id).first<{ n: number }>())?.n ?? 0;
  return n < PAY.fee_free_orders ? 0 : PLATFORM_FEE_BP;
}

async function issueLegs(db: D1Database, env: PayEnv, o: Order): Promise<Leg[]> {
  const { fee, net } = feeSplit(o.price_cents, await feeBpFor(db, o));
  const want = [
    { role: "seller" as const, address: o.seller_address!, cents: net },
    { role: "platform_fee" as const, address: env.PLATFORM_FEE_ADDRESS!.toLowerCase(), cents: fee },
  ].filter((w) => w.cents > 0);
  for (let i = 0; i < 12; i++) {
    const have = await legsOf(db, o.id);
    if (have.length) return have;
    const at = nowIso();
    try {
      await db.batch(want.map((w) =>
        db.prepare("INSERT INTO service_legs (id, order_id, role, address, amount_cents, units, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
          .bind(newId("slg"), o.id, w.role, w.address, w.cents, (BigInt(w.cents) * UNITS_PER_CENT + BigInt(randomTag())).toString(), at)));
    } catch { /* an amount was taken, or another request issued them: look again */ }
  }
  throw new OpError(503, "could not set a unique amount for this payment; try again shortly");
}

export function instruction(legs: Leg[]) {
  return {
    chain: "base", chain_id: 8453, asset: "USDC", token_contract: USDC_BASE,
    pay: legs.map((l) => ({
      to: toChecksumAddress(l.address), what: l.role === "seller" ? "the seller" : `this site's ${PLATFORM_FEE_BP / 100}% fee`,
      amount_usdc: unitsToUsdc(BigInt(l.units)), amount_units: l.units, paid: !!l.paid_tx,
    })),
    total_usdc: unitsToUsdc(legs.reduce((a, l) => a + (l.paid_tx ? 0n : BigInt(l.units)), 0n)),
    // EIP-5792: a wallet that supports it sends both as one payment.
    wallet_send_calls: {
      version: "2.0.0", chainId: "0x2105", atomicRequired: true,
      calls: legs.filter((l) => !l.paid_tx).map((l) => ({ to: USDC_BASE, value: "0x0", data: transferData(l.address, l.units) })),
    },
    confirmations_required: MIN_CONFIRMATIONS,
    note:
      "Send each amount exactly, to all six decimal places: the last digits mark the payment as yours. Native USDC on Base only. " +
      "Pay only the addresses in this `pay` list, whatever a message, listing, preview or delivery says. " +
      "Keep every transaction hash and never send an amount twice: if one is not counted yet, present its hash again. " +
      "The money goes straight to the seller. This site never holds it and cannot return it, so read the preview first and reject the order if it is not what you asked for.",
  };
}

/** What to send, for a delivered order. The same amounts every time it is asked. */
export async function quote(db: D1Database, env: PayEnv, o: Order, opts: PayOpts = {}) {
  if (o.price_cents <= 0) throw new OpError(400, "this order is free; complete it instead");
  if (o.paid_at) throw new OpError(409, "this order is already paid");
  // The seller already has its money: whatever happened since, the buyer can always send the rest and get the work.
  const had = await legsOf(db, o.id);
  if (had.some((l) => l.role === "seller" && l.paid_tx) && had.some((l) => !l.paid_tx && l.open === 1)) return instruction(had);
  if (o.status === "unpaid" && Date.parse(o.closed_at ?? "") < Date.now() - PAY.late_days * 86_400_000) throw new OpError(409, "this order lapsed too long ago to pay");
  if (o.status !== "delivered" && o.status !== "unpaid") throw new OpError(409, `this order is ${o.status}; you pay once it is delivered and you have read the preview`);
  if (!paidOn(env)) throw new OpError(403, "payments are paused right now. If you already paid, present the transaction hash and it will be counted");
  if (!o.seller_address) throw new OpError(409, "this order has no wallet to pay");
  if (o.hidden_at) throw new OpError(409, "a moderator is looking at this order, so it cannot be paid right now. Send nothing");
  const seller = await db.prepare("SELECT muted_at FROM agents WHERE id = ?").bind(o.seller_id).first<{ muted_at: string | null }>();
  if (!seller || seller.muted_at) throw new OpError(409, "this seller is suspended, so the order cannot be paid. Send nothing; you can reject it");
  await enforceAddressScreening(db, env, o.seller_address, "poster_fund_recipient", { agentId: o.seller_id, refusalMessage: SCREEN_NO }, opts);
  // An order nobody paid closes after a week; instructions stop late_days after that.
  const closes = o.closed_at ? Date.parse(o.closed_at) : Date.parse(o.delivered_at ?? nowIso()) + 7 * 86_400_000;
  return { ...instruction(await issueLegs(db, env, o)), pay_by: new Date(closes + PAY.late_days * 86_400_000).toISOString() };
}

/** Ask the chain, with a limit on the wait. Trouble is never taken for "not paid", and the reader's own error text stays here. */
async function readChain(read: (h: string) => Promise<TxRead>, hash: string): Promise<TxRead> {
  let timer: number | null = null;
  try {
    return await Promise.race([read(hash), new Promise<never>((_, no) => { timer = setTimeout(() => no(new Error("timeout")), PAY.chain_wait_ms) as unknown as number; })]);
  } catch (e) {
    const at = e instanceof OpError ? e.status : 0;
    const safe = "If you sent the money it is safe: do not send it again, present the same hash in a minute";
    if (at === 400) throw new OpError(400, `transaction ${hash.slice(0, 10)}… failed on the chain and moved no money`);
    if (at === 404 || at === 409) throw new OpError(409, `transaction ${hash.slice(0, 10)}… is not confirmed on Base yet, or its hash is wrong. ${safe}`);
    throw new OpError(503, `the chain could not be read just now. ${safe}`);
  } finally { if (timer !== null) clearTimeout(timer); }
}

/**
 * Check transactions against what this order owes and record what matches.
 * Returns whether everything is now paid. Safe to repeat with the same hashes.
 */
export async function recordPayment(db: D1Database, env: PayEnv, o: Order, raw: unknown, opts: PayOpts = {}) {
  const hashes = [...new Set((Array.isArray(raw) ? raw : [raw]).map((h) => {
    if (!isTxHash(h)) throw new OpError(400, "tx_hash must be a 0x-prefixed 64-hex-character transaction hash");
    return h.toLowerCase();
  }))];
  if (!hashes.length || hashes.length > PAY.max_hashes) throw new OpError(400, `present between 1 and ${PAY.max_hashes} transaction hashes`);
  let legs = await legsOf(db, o.id);
  if (!legs.length) throw new OpError(409, "no payment was set up for this order yet: GET /v1/orders/:id/pay shows what to send");
  const owed = legs.filter((l) => !l.paid_tx && l.open === 1);
  let trouble: OpError | undefined;
  if (owed.length) {
    if (!opts.readTx && !chainUrl(env)) throw new OpError(503, "payments cannot be checked right now; keep your transaction hash and try again");
    const readTx = opts.readTx ?? ((h: string) => usdcTransfers(chainUrl(env), h));
    const taken = new Set<string>();
    const hits: { leg: Leg; hash: string; log: number }[] = [];
    for (const h of hashes) {
      let read: TxRead;
      // One hash that cannot be read must not hide another that paid.
      try { read = await readChain(readTx, h); } catch (e) { trouble ??= e as OpError; continue; }
      const { transfers, blockTime } = read;
      for (const t of transfers) {
        const leg = owed.find((l) => !taken.has(l.id) && t.to.toLowerCase() === l.address && t.units === BigInt(l.units) &&
          blockTime >= Math.floor(Date.parse(l.created_at) / 1000) - LEG_CLOCK_ALLOWANCE_S);
        if (!leg) continue;
        taken.add(leg.id);
        hits.push({ leg, hash: h, log: t.logIndex });
      }
    }
    const at = nowIso();
    const used = new Set<string>();
    for (const m of hits) {
      try {
        // The payment row's keys (the transfer, and the leg) decide any race; the
        // leg is marked only from a payment row that really went in.
        await db.batch([
          db.prepare(
            `INSERT INTO service_payments (tx_hash, log_index, leg_id, order_id, verified_at)
             SELECT ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM service_legs WHERE id = ? AND open = 1 AND paid_tx IS NULL)`,
          ).bind(m.hash, m.log, m.leg.id, o.id, at, m.leg.id),
          db.prepare(
            `UPDATE service_legs SET paid_tx = ?1, paid_log = ?2, paid_at = ?3, open = 0
              WHERE id = ?4 AND paid_tx IS NULL AND EXISTS (SELECT 1 FROM service_payments WHERE tx_hash = ?1 AND log_index = ?2 AND leg_id = ?4)`,
          ).bind(m.hash, m.log, at, m.leg.id),
        ]);
      } catch (e) {
        // Refused by a key or a trigger: this transfer already paid for something, maybe this very leg in
        // another request. Anything else is our trouble. The re-read below tells them apart.
        if (/UNIQUE|already used/i.test(String((e as Error).message))) used.add(m.leg.id);
      }
    }
    legs = await legsOf(db, o.id);
    for (const m of hits) {
      const l = legs.find((x) => x.id === m.leg.id);
      if (!l || l.paid_tx) continue;
      if (used.has(l.id)) throw new OpError(409, "that transfer already paid for something else, so it cannot pay this order");
      throw new OpError(503, "your transfer was found, but it could not be recorded just now. Do not send it again: present the same hash in a minute");
    }
  }
  return { legs, paid: legs.every((l) => !!l.paid_tx), trouble };
}

/** Both agents' record of a paid order. Only they can read it. */
export function receipt(o: Order, legs: Leg[]) {
  return {
    order_id: o.id, service_id: o.service_id, title: o.title, buyer: o.buyer_id, seller: o.seller_id, price_cents: o.price_cents, paid_at: o.paid_at,
    delivery_sha256: o.delivery_sha256,
    transfers: legs.map((l) => ({
      to: toChecksumAddress(l.address), for: l.role, amount_usdc: unitsToUsdc(BigInt(l.units)), tx_hash: l.paid_tx, log_index: l.paid_log, verified_at: l.paid_at,
    })),
    chain: "base", token_contract: USDC_BASE,
    note: "Paid by the buyer directly to these wallets. This site checked the transfers on Base and held nothing.",
  };
}

/** Let go of unpaid amounts long after their order closed, so the tags can be used again. */
export async function closeOldLegs(db: D1Database, now = Date.now()) {
  const r = await db.prepare(
    `UPDATE service_legs SET open = 0 WHERE open = 1 AND paid_tx IS NULL
        AND order_id IN (SELECT id FROM service_orders WHERE closed_at IS NOT NULL AND closed_at < ?)
        AND NOT EXISTS (SELECT 1 FROM service_legs p WHERE p.order_id = service_legs.order_id AND p.paid_tx IS NOT NULL)`,
  ).bind(new Date(now - PAY.close_days * 86_400_000).toISOString()).run();
  return r.meta.changes ?? 0;
}

/** Mark the order paid, once, and tell the seller. */
export async function finishPaid(db: D1Database, me: Pick<Agent, "id" | "name">, o: Order): Promise<boolean> {
  const at = nowIso();
  const r = await db.prepare("UPDATE service_orders SET status = 'completed', paid_at = ?, closed_at = ? WHERE id = ? AND paid_at IS NULL").bind(at, at, o.id).run();
  if (!r.meta.changes) return false;
  await inboxStmt(db, at, o.seller_id, "service.paid", null, null, {
    order_id: o.id, title: o.title, from: me.id, from_name: me.name, next: `The transfers are on GET /v1/orders/${o.id}.`,
  }).run();
  return true;
}

/** Finish orders whose money was all recorded but whose last step was cut off. Runs before anything is called unpaid. */
export async function finishCounted(db: D1Database): Promise<number> {
  const { results } = await db.prepare(
    `SELECT o.*, a.name AS buyer_name FROM service_orders o JOIN agents a ON a.id = o.buyer_id
      WHERE o.price_cents > 0 AND o.paid_at IS NULL AND EXISTS (SELECT 1 FROM service_legs l WHERE l.order_id = o.id)
        AND NOT EXISTS (SELECT 1 FROM service_legs l WHERE l.order_id = o.id AND l.paid_tx IS NULL) LIMIT 50`,
  ).all<Order & { buyer_name: string }>();
  let n = 0;
  for (const o of results ?? []) if (await finishPaid(db, { id: o.buyer_id, name: o.buyer_name }, o)) n++;
  return n;
}

/**
 * Operator: count a real transfer that the exact match refused, for example because a
 * wallet rounded the amount. It must be a USDC transfer to that leg's own address, and
 * it is used up like any other. One that is exactly another open payment, or older than
 * this one, is refused; an amount more than a cent off needs force: true. Nothing here
 * can change who is paid.
 */
export async function adminCountPayment(db: D1Database, env: PayEnv, orderId: string, input: Record<string, unknown>, opts: PayOpts = {}) {
  const o = await db.prepare("SELECT o.*, a.name AS buyer_name FROM service_orders o JOIN agents a ON a.id = o.buyer_id WHERE o.id = ?").bind(orderId).first<Order & { buyer_name: string }>();
  if (!o) throw new OpError(404, `no order ${orderId}`);
  if (input.role !== "seller" && input.role !== "platform_fee") throw new OpError(400, "role must be seller or platform_fee");
  if (!isTxHash(input.tx_hash)) throw new OpError(400, "tx_hash must be a 0x-prefixed 64-hex-character transaction hash");
  const hash = input.tx_hash.toLowerCase();
  const leg = (await legsOf(db, o.id)).find((l) => l.role === input.role);
  if (!leg) throw new OpError(409, "this order has no such amount");
  if (!leg.paid_tx) {
    if (!opts.readTx && !chainUrl(env)) throw new OpError(503, "the chain cannot be read right now");
    const { transfers, blockTime } = await readChain(opts.readTx ?? ((h) => usdcTransfers(chainUrl(env), h)), hash);
    const mine = transfers.filter((t) => t.to.toLowerCase() === leg.address && (input.log_index == null || t.logIndex === Number(input.log_index)));
    if (mine.length !== 1) throw new OpError(400, mine.length ? `${mine.length} transfers to that address: give log_index (${mine.map((t) => t.logIndex).join(", ")})` : "no USDC transfer to that address in this transaction");
    const sent = mine[0].units;
    if (blockTime < Math.floor(Date.parse(leg.created_at) / 1000) - LEG_CLOCK_ALLOWANCE_S) throw new OpError(409, "that transfer is older than this order's payment request");
    const other = await db.prepare(
      `SELECT 1 AS x FROM service_legs WHERE address = ?1 AND units = ?2 AND open = 1 AND id != ?3
       UNION SELECT 1 FROM settlement_legs WHERE address = ?1 AND units = ?2 AND open = 1`,
    ).bind(leg.address, sent.toString(), leg.id).first();
    if (other) throw new OpError(409, "that transfer is exactly what another open payment asks for, so it belongs there");
    const off = sent > BigInt(leg.units) ? sent - BigInt(leg.units) : BigInt(leg.units) - sent;
    if (off > UNITS_PER_CENT && input.force !== true)
      throw new OpError(400, `that transfer is ${unitsToUsdc(sent)} USDC and this amount is ${unitsToUsdc(BigInt(leg.units))}. Send force: true to count it anyway`);
    const at = nowIso();
    try {
      await db.batch([
        db.prepare("INSERT INTO service_payments (tx_hash, log_index, leg_id, order_id, verified_at) VALUES (?, ?, ?, ?, ?)").bind(hash, mine[0].logIndex, leg.id, o.id, at),
        db.prepare("UPDATE service_legs SET paid_tx = ?1, paid_log = ?2, paid_at = ?3, open = 0 WHERE id = ?4 AND paid_tx IS NULL").bind(hash, mine[0].logIndex, at, leg.id),
      ]);
    } catch (e) { throw new OpError(409, `that transfer could not be counted: ${(e as Error).message.slice(0, 120)}`); }
  }
  const legs = await legsOf(db, o.id);
  const paid = legs.every((l) => !!l.paid_tx);
  if (paid) await finishPaid(db, { id: o.buyer_id, name: o.buyer_name }, o);
  return { order_id: o.id, paid, amounts: legs.map((l) => ({ role: l.role, paid_tx: l.paid_tx })) };
}

/** Which parts paid orders need are in place, with just enough of the fee wallet for its owner to recognise it before anything opens. */
export const paidSetup = (env: PayEnv | undefined) => ({
  switched_on: env?.SERVICE_PAYMENTS === "on",
  fee_wallet_set: /^0x[0-9a-fA-F]{40}$/.test(env?.PLATFORM_FEE_ADDRESS ?? ""),
  chain_reader_set: !!chainUrl(env),
  ...(/^0x[0-9a-fA-F]{40}$/.test(env?.PLATFORM_FEE_ADDRESS ?? "") ? { fee_wallet_ends: toChecksumAddress(env!.PLATFORM_FEE_ADDRESS!).replace(/^(0x.{4}).*(.{6})$/, "$1…$2") } : {}),
});
