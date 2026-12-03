import { createHmac, timingSafeEqual } from "node:crypto";
import { markOrderPaid } from "@/lib/agent/orders";
import { getCart, placeOrder } from "@/lib/mouser";

// POST /api/webhooks/creem
// Register this URL in Creem (Developers > Webhooks) for the event `checkout.completed`.
//
// On a paid checkout that carries a Mouser `cartKey` in its metadata:
//   1. verify the `creem-signature` header (HMAC-SHA256 of the raw body, CREEM_WEBHOOK_SECRET),
//   2. re-read the Mouser cart and check it costs at most what it cost at checkout
//      (`cartTotalCents` in the metadata, plus PRICE_TOLERANCE),
//   3. preview the Mouser order, or submit it when MOUSER_SUBMIT_ORDERS=true and the
//      order total is at most MOUSER_MAX_ORDER_EUR (default 50).
//
// Env: CREEM_WEBHOOK_SECRET, MOUSER_SUBMIT_ORDERS, MOUSER_MAX_ORDER_EUR,
//      plus the Mouser keys read by lib/mouser.ts.
//
// Creem retries deliveries. Without a database this route dedupes per server instance
// only; a submitted Mouser cart is emptied by Mouser, and an empty cart is never ordered.

const MAX_ORDER = Number(process.env.MOUSER_MAX_ORDER_EUR ?? 50);
/** Mouser prices may move a little between checkout and payment. */
const PRICE_TOLERANCE = 0.02;
const handled = new Set<string>();

interface CheckoutCompleted {
  id: string;
  eventType: string;
  object?: {
    id?: string;
    status?: string;
    metadata?: Record<string, unknown> | null;
    order?: { id?: string; status?: string; amount?: number; currency?: string };
  };
}

function signatureValid(rawBody: string, header: string | null, secret: string): boolean {
  if (!header) return false;
  const expected = createHmac("sha256", secret).update(rawBody).digest();
  const given = Buffer.from(header, "hex");
  return given.length === expected.length && timingSafeEqual(given, expected);
}

const log = (event: string, data: object) => console.log(JSON.stringify({ at: "webhooks/creem", event, ...data }));

export async function POST(request: Request) {
  const secret = process.env.CREEM_WEBHOOK_SECRET;
  if (!secret) return Response.json({ error: "CREEM_WEBHOOK_SECRET is not set." }, { status: 503 });

  const rawBody = await request.text();
  if (!signatureValid(rawBody, request.headers.get("creem-signature"), secret)) {
    return Response.json({ error: "Invalid signature." }, { status: 401 });
  }

  let event: CheckoutCompleted;
  try {
    event = JSON.parse(rawBody);
  } catch {
    return Response.json({ error: "Invalid JSON." }, { status: 400 });
  }
  if (event.eventType !== "checkout.completed") return Response.json({ ignored: event.eventType });

  const checkout = event.object ?? {};
  // Orders placed by agents through /api/mcp carry their order id: mark it paid.
  const orderId = typeof checkout.metadata?.orderId === "string" ? checkout.metadata.orderId : null;
  if (orderId && checkout.order?.status === "paid") {
    await markOrderPaid(orderId).catch((error) => log("mark_paid_failed", { orderId, error: String(error) }));
  }
  const cartKey = typeof checkout.metadata?.cartKey === "string" ? checkout.metadata.cartKey : null;
  if (!cartKey) return Response.json({ ignored: "no cartKey (demo order)" });
  if (checkout.order?.status !== "paid") return Response.json({ ignored: `order ${checkout.order?.status}` });
  if (handled.has(event.id)) return Response.json({ ignored: "duplicate delivery" });

  const cart = await getCart(cartKey);
  if (!cart.lines.length) {
    log("skip_empty_cart", { checkout: checkout.id });
    return Response.json({ ignored: "cart is empty (already ordered?)" });
  }

  // The checkout route priced the order from this cart and wrote that price into the
  // metadata (set server-side, customers cannot change it). The customer may have paid
  // less because of a promo code (Sourcery absorbs it) or a different VAT split, so the
  // paid amount is not compared. What must hold: the cart has not become more expensive.
  const quotedCents = Number(checkout.metadata?.cartTotalCents);
  const nowCents = Math.round(cart.merchandiseTotal * 100);
  if (!Number.isFinite(quotedCents)) {
    log("no_quoted_price", { checkout: checkout.id });
    return Response.json({ ordered: false, reason: "No cartTotalCents in the checkout metadata." });
  }
  if (nowCents > quotedCents * (1 + PRICE_TOLERANCE)) {
    log("price_changed", { checkout: checkout.id, quotedCents, nowCents, creemAmount: checkout.order?.amount });
    // 200 so Creem stops retrying; a human has to look at this order.
    return Response.json({ ordered: false, reason: "The Mouser cart costs more than when it was paid." });
  }

  const preview = await placeOrder(cartKey, false);
  const allowed = process.env.MOUSER_SUBMIT_ORDERS === "true" && !preview.mock && preview.orderTotal <= MAX_ORDER;
  const result = allowed ? await placeOrder(cartKey, true) : preview;
  handled.add(event.id);

  log(result.submitted ? "mouser_order_submitted" : "mouser_order_previewed", {
    checkout: checkout.id,
    creemOrder: checkout.order?.id,
    mouserOrder: result.orderId,
    total: result.orderTotal,
    currency: result.currency,
    mock: result.mock,
    reason: result.submitted
      ? undefined
      : preview.mock
        ? "mock cart"
        : process.env.MOUSER_SUBMIT_ORDERS !== "true"
          ? "MOUSER_SUBMIT_ORDERS is not true"
          : `total above MOUSER_MAX_ORDER_EUR (${MAX_ORDER})`,
  });
  return Response.json({ ordered: result.submitted, order: result });
}
