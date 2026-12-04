import "server-only";
import { marginPct } from "./config";
import { createOrderCheckout, MAX_CENTS, MIN_CENTS, promoPct } from "./creem";
import { createCart, findByMpns, mpnKey, searchableMpn, type CartItem } from "./mouser";
import { isMouserOrderCode } from "./sourcer/pricing";
import type { CheckoutRecord, OrderJson } from "./sourcer/server";

// The Creem checkout of a stored order. Everything is priced from the order's lines, which the
// sourcing backend priced from the run (sourcer-backend/module/src/orders.ts); nothing comes from
// the browser. Lines with a Mouser order number, and lines whose manufacturer part number Mouser
// carries in stock, go into a Mouser cart that the webhook orders after payment, charged at the
// cart's price plus Sourcery's margin (SOURCERY_MARGIN_PCT). The other lines are charged at their
// quoted offer price and ordered by the Sourcery team (the admin order page lists them).

export class CheckoutError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

const PAYABLE = new Set(["placed", "priced"]);

export async function checkoutFor(order: OrderJson, promoCode: string | undefined, successUrl: string): Promise<{ url: string; record: CheckoutRecord }> {
  if (!PAYABLE.has(order.status)) throw new CheckoutError(`Order ${order.id} is ${order.status}: it cannot be paid again.`, 409);
  const lines = order.lines.filter((l) => l.status === "pending");
  if (lines.length === 0) throw new CheckoutError("This order has no line to pay for.");

  // Which lines Mouser sells: by order number, else by exact part number with enough stock.
  const byCode = lines.filter((l) => isMouserOrderCode(l.supplier, l.supplier_pn));
  const lookups = lines.filter((l) => !byCode.includes(l) && l.mpn && searchableMpn(l.mpn));
  const found = await findByMpns(lookups.map((l) => ({ mpn: l.mpn, quantity: l.qty })));
  const inCart = new Map<string, string>(); // line key -> Mouser order number
  for (const l of byCode) inCart.set(l.key, l.supplier_pn);
  for (const l of lookups) {
    const match = found.get(mpnKey(l.mpn));
    if (match) inCart.set(l.key, match.mouserPartNumber);
  }

  let extraCents = 0;
  for (const l of lines) if (!inCart.has(l.key)) extraCents += Math.round(l.unit_price_eur * l.qty * 100);

  let cart: { cartKey: string; cartTotalCents: number; unitPrice: Map<string, number> } | undefined;
  if (inCart.size) {
    // One cart line per Mouser part; several order lines can map to the same part.
    const items = new Map<string, CartItem>();
    for (const l of lines) {
      const pn = inCart.get(l.key);
      if (!pn) continue;
      const same = items.get(pn);
      if (same) same.quantity += l.qty;
      else items.set(pn, { mouserPartNumber: pn, manufacturerPartNumber: l.mpn, quantity: l.qty, unitPrice: l.unit_price_eur });
    }
    const created = await createCart([...items.values()], order.destination || undefined);
    const rejected = created.lines.filter((l) => l.errors.length);
    if (rejected.length) {
      throw new CheckoutError(`Mouser rejected ${rejected.map((l) => `${l.mouserPartNumber} (${l.errors.join("; ")})`).join(", ")}.`, 502);
    }
    if (!created.lines.length) throw new CheckoutError("The Mouser cart is empty.", 502);
    cart = {
      cartKey: created.cartKey,
      cartTotalCents: Math.round(created.merchandiseTotal * 100),
      unitPrice: new Map(created.lines.map((l) => [l.mouserPartNumber, l.unitPrice])),
    };
  }

  const chargedCents = (cart ? Math.round(cart.cartTotalCents * (1 + marginPct() / 100)) : 0) + extraCents;
  if (chargedCents < MIN_CENTS || chargedCents > MAX_CENTS) throw new CheckoutError("The order total is outside what Creem accepts.");

  const checkout = await createOrderCheckout({
    amountCents: chargedCents,
    board: order.board,
    lines: lines.length,
    mode: order.mode,
    promoCode,
    successUrl,
    // Only the order id: the webhook reads everything else from the stored order.
    metadata: { orderId: order.id },
  });
  return {
    url: checkout.url,
    record: {
      checkoutId: checkout.checkoutId || checkout.requestId,
      checkoutUrl: checkout.url,
      chargedCents,
      promoCode: checkout.discountPct ? (promoCode ?? "").trim().toUpperCase() : "",
      discountPct: checkout.discountPct,
      cartKey: cart?.cartKey,
      cartTotalCents: cart?.cartTotalCents,
      extraCents,
      cartLines: [...inCart.entries()].map(([key, pn]) => ({ key, supplierPn: pn, unitPriceEur: cart?.unitPrice.get(pn) ?? NaN })),
    },
  };
}

/** What the customer should have paid for an order, given its checkout and promo code, in cents. */
export const expectedPaidCents = (order: OrderJson) => Math.round((order.charged_cents * (100 - (order.discount_pct || 0))) / 100);

/** Percent off a code would give at checkout; used by the order page before paying. */
export const promoPreview = (code: string) => promoPct(code);
