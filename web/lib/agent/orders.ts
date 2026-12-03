import { randomUUID } from "node:crypto";
import type { Customer, OrderLineRecord, OrderRecord } from "@/lib/account";
import { MOUSER_PN, createCheckout } from "@/lib/checkout";
import { db, ensureSchema } from "@/lib/db";
import type { Mode } from "@/lib/types";
import { getQuote, round2 } from "./quote";

// Orders placed by agents (MCP tools `place_order`, `list_orders`, `get_order`).
// They land in the same `orders` table as orders from the web demo, so they show up on
// the customer's account page and the team's Customers view.

export class AgentError extends Error {}

export interface PlacedOrder {
  orderId: string;
  /** Creem checkout page the customer pays on. Null when payments are not configured. */
  checkoutUrl: string | null;
  totalEur: number;
  discountPct: number;
  /** True when part of the order becomes a real Mouser cart that is ordered after payment. */
  supplierCart: boolean;
  note: string;
}

/** Prices the quote on the server, creates the Creem checkout and records the order as unpaid. */
export async function placeAgentOrder(
  customer: Customer,
  quoteId: string,
  mode: Mode,
  promoCode: string | undefined,
  origin: string,
): Promise<PlacedOrder> {
  const quote = await getQuote(customer.id, quoteId);
  if (!quote) throw new AgentError(`No quote ${quoteId} for this account.`);
  const pending = quote.lines.filter((l) => l.source === "pending").length;
  if (pending) throw new AgentError(`The quote is still sourcing ${pending} line(s). Call get_quote again in a minute.`);

  // Same split as the web demo: Mouser lines with an order number and other live lines with
  // a manufacturer part number become Mouser cart items; everything else is priced as extra.
  const items: Record<string, string | number>[] = [];
  let extra = 0;
  const records: OrderLineRecord[] = [];
  for (const line of quote.lines) {
    const offer = line.offers?.[mode];
    if (!offer) continue;
    records.push({
      part: line.part,
      qty: line.quantity,
      supplier: offer.supplier,
      unitPrice: offer.unitPrice,
      leadDays: offer.leadDays,
    });
    const base = { quantity: line.quantity, unitPrice: offer.unitPrice };
    if (line.source === "live" && offer.supplier === "Mouser" && offer.orderCode && MOUSER_PN.test(offer.orderCode)) {
      items.push({ mouserPartNumber: offer.orderCode, ...base });
    } else if (line.source === "live" && offer.mpn) {
      items.push({ mpn: offer.mpn, ...base });
    } else {
      extra += offer.unitPrice * line.quantity;
    }
  }
  const priced = items.length ? { items, extraCents: Math.round(extra * 100) } : { amountCents: Math.round(quote.totals[mode] * 100) };

  const orderId = `mcp-${randomUUID().slice(0, 8)}`;
  const result = await createCheckout(
    { ...priced, board: quote.board, lines: quote.lines.length, mode, promoCode },
    new URL("/account", origin).toString(),
    { orderId, source: "mcp" },
  );

  let checkoutUrl: string | null = null;
  let totalCents = Math.round(quote.totals[mode] * 100);
  let discountPct = 0;
  let supplierCart = false;
  if (result.status === 200) {
    checkoutUrl = String(result.body.url);
    totalCents = Number(result.body.amountCents);
    discountPct = Number(result.body.discountPct) || 0;
    supplierCart = Boolean(result.body.cartKey);
  } else if (result.status !== 503) {
    throw new AgentError(String(result.body.error ?? "Checkout failed."));
  }

  await ensureSchema();
  await db()`
    insert into orders (id, user_id, user_email, user_name, board_name, mode, total_cents, paid, lines)
    values (${orderId}, ${customer.id}, ${customer.email}, ${customer.name},
            ${quote.board}, ${mode}, ${totalCents}, false, ${JSON.stringify(records)}::jsonb)`;

  return {
    orderId,
    checkoutUrl,
    totalEur: round2(totalCents / 100),
    discountPct,
    supplierCart,
    note: checkoutUrl
      ? "Give checkoutUrl to the customer: the order is placed once they pay there. Payment cannot be made by the agent."
      : "Payments are not configured on this deployment, so the order is recorded unpaid as a demo order.",
  };
}

function toRecord(r: Record<string, unknown>): OrderRecord {
  return {
    id: String(r.id),
    boardName: String(r.board_name),
    mode: String(r.mode),
    totalCents: Number(r.total_cents),
    paid: Boolean(r.paid),
    placedAt: new Date(r.placed_at as string).toISOString(),
    lines: r.lines as OrderLineRecord[],
  };
}

export async function listAgentOrders(userId: string, limit: number): Promise<OrderRecord[]> {
  await ensureSchema();
  const rows = await db()`
    select id, board_name, mode, total_cents, paid, placed_at, lines from orders
    where user_id = ${userId} order by placed_at desc limit ${limit}`;
  return rows.map(toRecord);
}

export async function getAgentOrder(userId: string, orderId: string): Promise<OrderRecord | null> {
  await ensureSchema();
  const [row] = await db()`
    select id, board_name, mode, total_cents, paid, placed_at, lines from orders
    where user_id = ${userId} and (id = ${orderId} or id like ${orderId + "-%"})
    order by placed_at desc limit 1`;
  return row ? toRecord(row) : null;
}

/** Called by the Creem webhook once a checkout that carries an `orderId` is paid. */
export async function markOrderPaid(orderId: string): Promise<void> {
  if (!process.env.DATABASE_URL) return;
  await ensureSchema();
  await db()`update orders set paid = true where id = ${orderId}`;
}
