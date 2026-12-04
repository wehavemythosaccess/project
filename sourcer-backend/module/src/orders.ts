// Orders: creation from a run (priced here, never by the caller), status moves with their event
// history, and the JSON the web app reads. Used by the web routes (web_routes.ts), the MCP server
// (agent.ts) and the reducers in index.ts. Tables: order_tables.ts.
import { SenderError } from 'spacetimedb/server';
import { ORDER_FLOW, ORDER_FINAL, ORDER_MODES, ORDER_STATUSES, LINE_STATUSES } from './order_tables';
import { grant } from './access';
import { planOrder, type Mode, type PricedLine, type Rates } from './pricing';

type Any = any;

export const ORDER_ID_RE = /^[\w.:-]{1,80}$/;
export const MAX_CENTS = 100_000_000_000n; // one billion EUR: anything above is a bug in the caller
export const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
const iso = (v: Any): string | null => (v === undefined || v === null ? null : new Date(Number(v.toMillis())).toISOString());
const num = (v: Any) => (v === undefined || v === null ? null : Number(v));

export class OrderError extends Error {}

/** A new order id: `SO-` and twelve random hex digits. Call on a handler context, outside a transaction. */
export const newOrderId = (ctx: Any) => `SO-${ctx.newUuidV4().toString().replace(/-/g, '').slice(0, 12).toUpperCase()}`;

/** 'same' for a repeat, true for an allowed move, false otherwise. */
export function orderMove(from: string, to: string): boolean | 'same' {
  if (from === to) return 'same';
  if (ORDER_FINAL.includes(from)) return false;
  if (to === 'failed' || to === 'cancelled') return true;
  const a = ORDER_FLOW.indexOf(from);
  const b = ORDER_FLOW.indexOf(to);
  return a >= 0 && b > a;
}

export function addEvent(tx: Any, orderId: string, status: string, detail: string, actor: string) {
  tx.db.orderEvent.insert({ id: 0n, orderId, status, detail: clip(detail, 1000), actor, at: tx.timestamp });
}

export interface NewOrder {
  userId: string;
  runId: string;
  board: string;
  mode: Mode;
  /** Run line id -> alternative MPN the customer chose instead of the part. */
  picks: Record<string, string>;
  destination: string;
  source: 'web' | 'mcp';
}

/**
 * Creates an order from the caller's run, priced with the shared rules (pricing.ts). Call inside a
 * transaction. `doc` is the assembled run document. Throws OrderError with a message for the customer.
 */
export function createOrder(tx: Any, id: string, doc: Any, o: NewOrder, today: number, rates: Rates) {
  const run = tx.db.run.runId.find(o.runId);
  if (!run || run.ownerId !== o.userId) throw new OrderError(`No run ${clip(o.runId, 80)} for this account.`);
  if (!ORDER_MODES.includes(o.mode)) throw new OrderError(`mode must be one of ${ORDER_MODES.join(', ')}`);
  if (!/^[A-Z]{2}$/.test(o.destination)) throw new OrderError('destination must be an ISO country code such as DE.');
  const plan = planOrder(doc?.lines ?? [], run.status, o.mode, o.picks, today, rates);
  if (plan.lines.length === 0) throw new OrderError('No line of this run can be bought in stock yet.');
  const category = new Map<number, string>();
  for (const l of tx.db.runRequestLine.runId.filter(o.runId)) category.set(l.lineId, l.description ?? '');
  const totalCents = BigInt(Math.round(plan.totalEur * 100));
  if (totalCents > MAX_CENTS) throw new OrderError('The order total is out of range.');
  tx.db.purchaseOrder.insert({
    id, runId: o.runId, board: clip(o.board || run.bomName, 200), mode: o.mode, status: 'placed', totalCents, currency: 'EUR',
    checkoutId: '', detail: '', placedAt: tx.timestamp, updatedAt: tx.timestamp, cartKey: undefined, cartTotalCents: undefined,
    extraCents: 0n, ownerId: o.userId, destination: o.destination, source: o.source, checkoutUrl: '', chargedCents: 0n,
    paidCents: 0n, promoCode: '', discountPct: 0, supplierOrderId: '', paymentId: '',
  });
  plan.lines.forEach((l, i) =>
    tx.db.purchaseOrderLine.insert({
      key: `${id}:${i}`, orderId: id, lineIndex: i, part: clip(l.part, 200), mpn: clip(l.offer.mpn ?? l.replacedBy ?? '', 120),
      qty: l.qty, supplier: clip(l.offer.supplier, 120), supplierPn: clip(l.offer.orderCode ?? '', 120),
      unitPriceEur: l.offer.unitPrice, leadDays: Math.min(l.offer.leadDays, 3650), sourceUrl: clip(l.offer.url ?? '', 2000),
      status: 'pending', supplierOrderId: '', detail: l.replacedBy ? clip(`replaced by ${l.replacedBy}`, 1000) : '',
      category: clip(category.get(l.lineId) ?? '', 40), origin: clip(l.offer.origin, 60), needQty: l.needQty,
    })
  );
  grant(tx, id, ownerIdentities(tx, o.runId));
  addEvent(tx, id, 'placed', `${plan.lines.length} lines, ${plan.unpriced.length} without a price left out`, o.source === 'mcp' ? 'agent' : 'customer');
  return { id, unpriced: plan.unpriced };
}

/** The identities that can already see the run (the customer's session), so the order follows it. */
function ownerIdentities(tx: Any, runId: string) {
  return [...tx.db.accessGrant.subject.filter(runId)].map((g: Any) => g.who);
}

export interface StatusChange {
  status: string;
  detail?: string;
  actor: string;
  checkoutId?: string;
  paidCents?: bigint;
  supplierOrderId?: string;
  paymentId?: string;
  /** Admin override: any status, also out of a final one. */
  force?: boolean;
}

/** Moves an order and records the event. Repeating the current status only updates the extras. */
export function setStatus(tx: Any, id: string, c: StatusChange) {
  const o = tx.db.purchaseOrder.id.find(id);
  if (!o) throw new OrderError(`unknown order ${clip(id, 80)}`);
  if (!ORDER_STATUSES.includes(c.status)) throw new OrderError(`status must be one of ${ORDER_STATUSES.join(', ')}`);
  // A customer can only cancel an order that is not paid yet; payment states come from the payment
  // provider, the supplier side or the team.
  if (c.actor === 'customer' && !(c.status === 'cancelled' && ['placed', 'priced'].includes(o.status))) {
    throw new OrderError(`a customer can only cancel an unpaid order (order ${clip(id, 80)} is ${o.status})`);
  }
  const move = c.force ? (o.status === c.status ? 'same' : true) : orderMove(o.status, c.status);
  if (!move) throw new OrderError(`order ${clip(id, 80)} is ${o.status}, cannot become ${c.status}`);
  const detail = c.detail ? clip(c.detail, 1000) : '';
  if (move === 'same' && !detail && !c.checkoutId && c.paidCents === undefined && !c.supplierOrderId && !c.paymentId) return o;
  const next = {
    ...o, status: c.status, detail: detail || o.detail, checkoutId: c.checkoutId || o.checkoutId,
    paidCents: c.paidCents ?? o.paidCents, supplierOrderId: c.supplierOrderId || o.supplierOrderId,
    paymentId: c.paymentId || o.paymentId, updatedAt: tx.timestamp,
  };
  tx.db.purchaseOrder.id.update(next);
  addEvent(tx, id, c.status, detail || (move === 'same' ? 'updated' : ''), c.actor);
  return next;
}

/** Sets the status of order lines by key. Keys of other orders are an error; unknown keys are ignored. */
export function setLines(tx: Any, id: string, lines: Array<{ key: string; status: string; supplierOrderId?: string; detail?: string }>) {
  for (const u of lines) {
    if (!u.key.startsWith(`${id}:`)) throw new OrderError(`key ${clip(u.key, 80)} is not a line of order ${clip(id, 80)}`);
    if (!LINE_STATUSES.includes(u.status)) throw new OrderError(`line status must be one of ${LINE_STATUSES.join(', ')}`);
    const l = tx.db.purchaseOrderLine.key.find(u.key);
    if (!l) continue;
    tx.db.purchaseOrderLine.key.update({
      ...l, status: u.status, supplierOrderId: u.supplierOrderId ? clip(u.supplierOrderId, 200) : l.supplierOrderId,
      detail: u.detail ? clip(u.detail, 1000) : l.detail,
    });
  }
}

export interface CheckoutRecord {
  checkoutId: string;
  checkoutUrl: string;
  chargedCents: number;
  promoCode: string;
  discountPct: number;
  cartKey?: string;
  cartTotalCents?: number;
  extraCents: number;
  /** Lines the supplier cart holds: they are bought there, at the cart's price. */
  cartLines: Array<{ key: string; supplierPn: string; unitPriceEur: number }>;
}

/** Stores the checkout the web app created; the order moves to priced. */
export function recordCheckout(tx: Any, id: string, c: CheckoutRecord) {
  const o = tx.db.purchaseOrder.id.find(id);
  if (!o) throw new OrderError(`unknown order ${clip(id, 80)}`);
  if (o.status !== 'placed' && o.status !== 'priced') throw new OrderError(`order ${clip(id, 80)} is ${o.status}: it has a payment already`);
  const cents = (v: number) => {
    if (!Number.isFinite(v) || v < 0) throw new OrderError('cents must be non-negative numbers');
    const b = BigInt(Math.round(v));
    if (b > MAX_CENTS) throw new OrderError('cents are out of range');
    return b;
  };
  if ((c.cartKey ?? '').length > 20_000) throw new OrderError('cart_key is longer than 20000 characters');
  for (const l of Array.isArray(c.cartLines) ? c.cartLines : []) {
    if (!l.key.startsWith(`${id}:`)) throw new OrderError(`key ${clip(l.key, 80)} is not a line of order ${clip(id, 80)}`);
    const row = tx.db.purchaseOrderLine.key.find(l.key);
    if (!row) continue;
    const moved = row.supplier !== 'Mouser';
    tx.db.purchaseOrderLine.key.update({
      ...row, supplier: 'Mouser', supplierPn: clip(l.supplierPn, 120),
      unitPriceEur: Number.isFinite(l.unitPriceEur) ? l.unitPriceEur : row.unitPriceEur,
      detail: moved ? clip(`bought at Mouser instead of ${row.supplier}`, 1000) : row.detail,
    });
  }
  tx.db.purchaseOrder.id.update({
    ...o, status: 'priced', checkoutId: clip(c.checkoutId, 200), checkoutUrl: clip(c.checkoutUrl, 2000),
    chargedCents: cents(c.chargedCents), promoCode: clip(c.promoCode, 40),
    discountPct: Math.min(100, Math.max(0, Number(c.discountPct) || 0)),
    cartKey: c.cartKey || undefined,
    cartTotalCents: c.cartTotalCents === undefined ? undefined : cents(c.cartTotalCents),
    extraCents: cents(c.extraCents), updatedAt: tx.timestamp,
  });
  addEvent(tx, id, 'priced', `checkout created for ${(c.chargedCents / 100).toFixed(2)} EUR${c.promoCode ? ` with ${c.promoCode}` : ''}`, 'payment');
}

/** An order as the web app reads it. */
export function orderJson(tx: Any, o: Any, withEvents = true) {
  return {
    id: o.id, run_id: o.runId, board: o.board, mode: o.mode, status: o.status, total_cents: num(o.totalCents),
    currency: o.currency, checkout_id: o.checkoutId, checkout_url: o.checkoutUrl || null, detail: o.detail,
    cart_key: o.cartKey ?? null, cart_total_cents: num(o.cartTotalCents), extra_cents: num(o.extraCents),
    charged_cents: num(o.chargedCents), paid_cents: num(o.paidCents), promo_code: o.promoCode, discount_pct: o.discountPct,
    supplier_order_id: o.supplierOrderId, payment_id: o.paymentId, owner_id: o.ownerId, destination: o.destination, source: o.source,
    placed_at: iso(o.placedAt), updated_at: iso(o.updatedAt),
    lines: [...tx.db.purchaseOrderLine.orderId.filter(o.id)]
      .sort((a: Any, b: Any) => a.lineIndex - b.lineIndex)
      .map((l: Any) => ({
        key: l.key, line_index: l.lineIndex, part: l.part, mpn: l.mpn, qty: l.qty, supplier: l.supplier,
        supplier_pn: l.supplierPn, unit_price_eur: l.unitPriceEur, lead_days: l.leadDays, source_url: l.sourceUrl,
        status: l.status, supplier_order_id: l.supplierOrderId, detail: l.detail, category: l.category, origin: l.origin,
        need_qty: l.needQty ?? 0,
      })),
    ...(withEvents
      ? {
          events: [...tx.db.orderEvent.orderId.filter(o.id)]
            .sort((a: Any, b: Any) => (a.id < b.id ? -1 : 1))
            .map((e: Any) => ({ status: e.status, detail: e.detail, actor: e.actor, at: iso(e.at) })),
        }
      : {}),
  };
}

export const orderError = (e: unknown) => {
  if (e instanceof OrderError || e instanceof SenderError) return (e as Error).message;
  throw e;
};
