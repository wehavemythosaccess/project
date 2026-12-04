import {
  CreemError,
  MAX_CENTS,
  MIN_CENTS,
  createOrderCheckout,
  isConfigured,
  verifyRedirect,
} from "@/lib/creem";
import { createCart, findByMpns, mpnKey, MouserError, searchableMpn, type CartItem } from "@/lib/mouser";

// Creem checkout for the whole BOM. Each order gets its own Creem product priced
// at the order total; see lib/creem.ts. Without CREEM_API_KEY the route answers
// 503 and the UI falls back to a demo order.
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
// Both shapes take an optional `orderId` (the order in the sourcing database, [A-Za-z0-9_-]{1,64});
// it goes into the Creem metadata so the webhook can report the order's status.
// Both shapes take an optional `returnPath`, where Creem's success redirect lands: "/" (the
// default) or "/dashboard/order". Any other value is ignored and means "/".

const MAX_ITEMS = 200;
/** Mouser order numbers look like "595-DRV8353SRTAT": a 2-4 digit prefix, a dash, no spaces. */
const MOUSER_PN = /^\d{2,4}-\S{1,56}$/;
/** Order id in the sourcing database, e.g. "SO-D123456". */
const ORDER_ID = /^[A-Za-z0-9_-]{1,64}$/;
/** Pages Creem may redirect to after payment. */
const RETURN_PATHS = ["/", "/dashboard/order"];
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

export async function POST(request: Request) {
  if (!isConfigured()) {
    return Response.json({ error: "Creem is not configured." }, { status: 503 });
  }

  const body = await request.json().catch(() => null);
  let amountCents = Math.round(Number(body?.amountCents));
  let metadata: Record<string, string | number> | undefined;
  const orderId = body?.orderId;
  if (orderId !== undefined && (typeof orderId !== "string" || !ORDER_ID.test(orderId))) {
    return Response.json({ error: "orderId must be 1 to 64 characters of A-Z, a-z, 0-9, _ or -." }, { status: 400 });
  }

  if (body?.items !== undefined) {
    const parsed = parseItems(body.items);
    if (!parsed) {
      return Response.json(
        {
          error: `Send 1 to ${MAX_ITEMS} items as { mouserPartNumber: "595-...", quantity } or { mpn, quantity, unitPrice }.`,
        },
        { status: 400 },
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
          return Response.json(
            {
              error: "Mouser rejected some cart lines.",
              lines: rejected.map((l) => ({ mouserPartNumber: l.mouserPartNumber, errors: l.errors })),
            },
            { status: 400 },
          );
        }
        if (!cart.lines.length) return Response.json({ error: "The Mouser cart is empty." }, { status: 400 });
        const cartTotalCents = Math.round(cart.merchandiseTotal * 100);
        amountCents = Math.round(cartTotalCents * (1 + MARGIN)) + extraCents;
        metadata = { cartKey: cart.cartKey, cartTotalCents, extraCents, supplier: "mouser" };
      }
    } catch (error) {
      const message = error instanceof MouserError ? error.message : "Could not create the Mouser cart.";
      return Response.json({ error: message }, { status: 502 });
    }
  }

  if (!Number.isFinite(amountCents) || amountCents < MIN_CENTS || amountCents > MAX_CENTS) {
    return Response.json({ error: "Order total is outside what Creem accepts." }, { status: 400 });
  }
  // The order in the sourcing database; the webhook reports its payment and Mouser status.
  if (orderId) metadata = { ...metadata, orderId };

  try {
    const checkout = await createOrderCheckout({
      amountCents,
      board: String(body?.board ?? ""),
      lines: Number(body?.lines) || 0,
      mode: String(body?.mode ?? ""),
      promoCode: typeof body?.promoCode === "string" ? body.promoCode : undefined,
      successUrl: new URL(RETURN_PATHS.includes(body?.returnPath) ? body.returnPath : "/", request.url).toString(),
      metadata,
    });
    return Response.json({ ...checkout, amountCents, cartKey: metadata?.cartKey ?? null });
  } catch (error) {
    const message =
      error instanceof CreemError ? error.message : "Creem did not create a checkout.";
    return Response.json({ error: message }, { status: 502 });
  }
}

/** Verifies the signature Creem appends to the success redirect. */
export async function GET(request: Request) {
  if (!isConfigured()) return Response.json({ paid: false }, { status: 503 });
  return Response.json({ paid: verifyRedirect(new URL(request.url).searchParams) });
}
