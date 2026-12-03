import {
  CreemError,
  MAX_CENTS,
  MIN_CENTS,
  createOrderCheckout,
  isConfigured,
} from "@/lib/creem";
import { createCart, findByMpns, mpnKey, MouserError, searchableMpn, type CartItem } from "@/lib/mouser";

// Creem checkout for the whole BOM, used by POST /api/checkout and the MCP tool
// `place_order`. Each order gets its own Creem product priced at the order total;
// see lib/creem.ts. Without CREEM_API_KEY the result is a 503 and the UI falls back
// to a demo order.
//
// Request bodies:
//   { items: [...], extraCents?, board?, lines?, mode?, promoCode? }
//       Each item is { mouserPartNumber, quantity, unitPrice? } or { mpn, quantity, unitPrice }.
//       `mpn` items are looked up at Mouser (exact manufacturer part number, enough stock;
//       needs MOUSER_SEARCH_API_KEY); found ones join the cart, the rest are charged at
//       `unitPrice` and not ordered. Creates a Mouser cart from the parts (lib/mouser.ts) and
//       charges its price (+ MNEMOS_MARGIN_PCT) plus `extraCents`, the demo price of lines
//       with no Mouser part (not ordered). `cartKey` and `cartTotalCents` go into the Creem
//       metadata, and POST /api/webhooks/creem orders that cart after payment. On
//       `mouserPartNumber` items, `unitPrice` only prices mock carts (no MOUSER_ORDER_API_KEY).
//   { amountCents, board?, lines?, mode?, promoCode? }
//       Demo flow with mocked client-side prices. Nothing is ordered at a supplier.

const MAX_ITEMS = 200;
/** Mouser order numbers look like "595-DRV8353SRTAT": a 2-4 digit prefix, a dash, no spaces. */
export const MOUSER_PN = /^\d{2,4}-\S{1,56}$/;
const MARGIN = Math.max(0, Number(process.env.MNEMOS_MARGIN_PCT) || 0) / 100;

interface Lookup {
  mpn: string;
  quantity: number;
  unitPrice: number;
}

function parseItems(value: unknown): { cart: CartItem[]; lookups: Lookup[] } | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_ITEMS) return null;
  const cart: CartItem[] = [];
  const lookups: Lookup[] = [];
  for (const v of value) {
    const { mouserPartNumber, mpn, quantity, unitPrice } = (v ?? {}) as Record<string, unknown>;
    const qty = Number(quantity);
    const price = Number(unitPrice);
    const hasPrice = Number.isFinite(price) && price >= 0;
    if (!Number.isInteger(qty) || qty < 1 || qty > 1_000_000) return null;
    if (typeof mouserPartNumber === "string") {
      if (!MOUSER_PN.test(mouserPartNumber)) return null;
      cart.push({ mouserPartNumber, quantity: qty, ...(hasPrice ? { unitPrice: price } : {}) });
    } else if (typeof mpn === "string" && mpn.trim() && mpn.length <= 80 && hasPrice) {
      lookups.push({ mpn: mpn.trim(), quantity: qty, unitPrice: price });
    } else {
      return null;
    }
  }
  return { cart, lookups };
}

/** Several BOM lines can map to the same Mouser part: one cart line per part. */
function mergeItems(items: CartItem[]): CartItem[] {
  const merged = new Map<string, CartItem>();
  for (const item of items) {
    const same = merged.get(item.mouserPartNumber);
    if (same) same.quantity += item.quantity;
    else merged.set(item.mouserPartNumber, { ...item });
  }
  return [...merged.values()];
}

export interface CheckoutResult {
  status: number;
  body: Record<string, unknown>;
}

const reply = (body: Record<string, unknown>, status = 200): CheckoutResult => ({ status, body });

/**
 * Prices a checkout request and creates the Creem checkout. `body` is the request body
 * described above; `metadata` is merged into the Creem metadata (server-set values only).
 */
export async function createCheckout(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untrusted JSON, every field is checked below
  body: any,
  successUrl: string,
  extraMetadata?: Record<string, string | number>,
): Promise<CheckoutResult> {
  if (!isConfigured()) return reply({ error: "Creem is not configured." }, 503);
  let amountCents = Math.round(Number(body?.amountCents));
  let metadata: Record<string, string | number> | undefined = extraMetadata;

  if (body?.items !== undefined) {
    const parsed = parseItems(body.items);
    if (!parsed) {
      return reply(
        {
          error: `Send 1 to ${MAX_ITEMS} items as { mouserPartNumber: "595-...", quantity } or { mpn, quantity, unitPrice }.`,
        },
        400,
      );
    }
    try {
      // Look up the `mpn` items; what Mouser does not carry stays demo-priced.
      const found = await findByMpns(parsed.lookups);
      let lookupExtraCents = 0;
      for (const l of parsed.lookups) {
        const match = searchableMpn(l.mpn) ? found.get(mpnKey(l.mpn)) : undefined;
        if (match) parsed.cart.push({ mouserPartNumber: match.mouserPartNumber, quantity: l.quantity, unitPrice: l.unitPrice });
        else lookupExtraCents += Math.round(l.unitPrice * l.quantity * 100);
      }
      // Lines without a Mouser part are still demo-priced by the client and not ordered.
      const extra = Math.round(Number(body.extraCents ?? 0));
      const extraCents = Math.min((Number.isFinite(extra) && extra > 0 ? extra : 0) + lookupExtraCents, MAX_CENTS);
      if (!parsed.cart.length) {
        amountCents = extraCents; // nothing orderable at Mouser: a plain demo order
      } else {
        const cart = await createCart(mergeItems(parsed.cart));
        const rejected = cart.lines.filter((l) => l.errors.length);
        if (rejected.length) {
          return reply(
            {
              error: "Mouser rejected some cart lines.",
              lines: rejected.map((l) => ({ mouserPartNumber: l.mouserPartNumber, errors: l.errors })),
            },
            400,
          );
        }
        if (!cart.lines.length) return reply({ error: "The Mouser cart is empty." }, 400);
        const cartTotalCents = Math.round(cart.merchandiseTotal * 100);
        amountCents = Math.round(cartTotalCents * (1 + MARGIN)) + extraCents;
        metadata = { ...extraMetadata, cartKey: cart.cartKey, cartTotalCents, extraCents, supplier: "mouser" };
      }
    } catch (error) {
      const message = error instanceof MouserError ? error.message : "Could not create the Mouser cart.";
      return reply({ error: message }, 502);
    }
  }

  if (!Number.isFinite(amountCents) || amountCents < MIN_CENTS || amountCents > MAX_CENTS) {
    return reply({ error: "Order total is outside what Creem accepts." }, 400);
  }

  try {
    const checkout = await createOrderCheckout({
      amountCents,
      board: String(body?.board ?? ""),
      lines: Number(body?.lines) || 0,
      mode: String(body?.mode ?? ""),
      promoCode: typeof body?.promoCode === "string" ? body.promoCode : undefined,
      successUrl,
      metadata,
    });
    return reply({ ...checkout, amountCents, cartKey: metadata?.cartKey ?? null });
  } catch (error) {
    const message =
      error instanceof CreemError ? error.message : "Creem did not create a checkout.";
    return reply({ error: message }, 502);
  }
}

