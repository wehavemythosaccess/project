import {
  CreemError,
  MAX_CENTS,
  MIN_CENTS,
  createOrderCheckout,
  isConfigured,
  verifyRedirect,
} from "@/lib/creem";
import { createCart, MouserError, type CartItem } from "@/lib/mouser";

// Creem checkout for the whole BOM. Each order gets its own Creem product priced
// at the order total; see lib/creem.ts. Without CREEM_API_KEY the route answers
// 503 and the UI falls back to a demo order.
//
// Request bodies:
//   { items: [{ mouserPartNumber, quantity, unitPrice? }], extraCents?, board?, lines?, mode?, promoCode? }
//       Creates a Mouser cart from the selected parts (lib/mouser.ts) and charges its price
//       (+ MNEMOS_MARGIN_PCT) plus `extraCents`, the demo price of the lines that have no
//       Mouser offer (those are not ordered). `cartKey` and `cartTotalCents` go into the Creem
//       metadata, and POST /api/webhooks/creem orders that cart after payment. `unitPrice`
//       only prices mock carts (no MOUSER_ORDER_API_KEY).
//   { amountCents, board?, lines?, mode?, promoCode? }
//       Demo flow with mocked client-side prices. Nothing is ordered at a supplier.

const MAX_ITEMS = 200;
/** Mouser order numbers look like "595-DRV8353SRTAT": a 2-4 digit prefix, a dash, no spaces. */
const MOUSER_PN = /^\d{2,4}-\S{1,56}$/;
const MARGIN = Math.max(0, Number(process.env.MNEMOS_MARGIN_PCT) || 0) / 100;

function parseItems(value: unknown): CartItem[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_ITEMS) return null;
  const items: CartItem[] = [];
  for (const v of value) {
    const { mouserPartNumber, quantity, unitPrice } = (v ?? {}) as Record<string, unknown>;
    const qty = Number(quantity);
    if (typeof mouserPartNumber !== "string" || !MOUSER_PN.test(mouserPartNumber)) return null;
    if (!Number.isInteger(qty) || qty < 1 || qty > 1_000_000) return null;
    const price = Number(unitPrice);
    items.push({ mouserPartNumber, quantity: qty, ...(Number.isFinite(price) && price >= 0 ? { unitPrice: price } : {}) });
  }
  return items;
}

export async function POST(request: Request) {
  if (!isConfigured()) {
    return Response.json({ error: "Creem is not configured." }, { status: 503 });
  }

  const body = await request.json().catch(() => null);
  let amountCents = Math.round(Number(body?.amountCents));
  let metadata: Record<string, string | number> | undefined;

  if (body?.items !== undefined) {
    const items = parseItems(body.items);
    if (!items) {
      return Response.json(
        { error: `Send 1 to ${MAX_ITEMS} items as { mouserPartNumber: "595-...", quantity: integer }.` },
        { status: 400 },
      );
    }
    try {
      const cart = await createCart(items);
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
      // Lines without a Mouser offer are still demo-priced by the client and not ordered.
      const extra = Math.round(Number(body.extraCents ?? 0));
      const extraCents = Number.isFinite(extra) && extra > 0 ? Math.min(extra, MAX_CENTS) : 0;
      amountCents = Math.round(cartTotalCents * (1 + MARGIN)) + extraCents;
      metadata = { cartKey: cart.cartKey, cartTotalCents, extraCents, supplier: "mouser" };
    } catch (error) {
      const message = error instanceof MouserError ? error.message : "Could not create the Mouser cart.";
      return Response.json({ error: message }, { status: 502 });
    }
  }

  if (!Number.isFinite(amountCents) || amountCents < MIN_CENTS || amountCents > MAX_CENTS) {
    return Response.json({ error: "Order total is outside what Creem accepts." }, { status: 400 });
  }

  try {
    const checkout = await createOrderCheckout({
      amountCents,
      board: String(body?.board ?? ""),
      lines: Number(body?.lines) || 0,
      mode: String(body?.mode ?? ""),
      promoCode: typeof body?.promoCode === "string" ? body.promoCode : undefined,
      successUrl: new URL("/", request.url).toString(),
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
