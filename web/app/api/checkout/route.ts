import { timingSafeEqual } from "node:crypto";
import { getCustomer, unauthorized } from "@/lib/account";
import { CheckoutError, checkoutFor } from "@/lib/checkout";
import { sourcerSecret } from "@/lib/config";
import { CreemError, isConfigured, verifyRedirect } from "@/lib/creem";
import { MouserError } from "@/lib/mouser";
import { BackendError, getOrder, recordCheckout, type OrderJson } from "@/lib/sourcer/server";

// POST /api/checkout: the Creem checkout of a stored order. The amount comes from the order's
// lines as the sourcing backend priced them (lib/checkout.ts), never from the request.
//
//   Signed-in customer:  { orderId, promoCode? }. Only the customer's own order, while it is
//                        placed or priced. Answers { url, order }.
//   The MCP server:      header x-sourcery-secret, { order, userId, promoCode? }. The module
//                        sends the order it just stored and records the checkout itself (it waits
//                        for this answer, so the web app must not call it back). Answers { url, record }.
//
// Without CREEM_API_KEY the route answers 503: nothing can be paid, and nothing is marked paid.

const ORDER_ID = /^[\w.:-]{1,80}$/;

function fromModule(request: Request): boolean {
  const secret = sourcerSecret();
  const given = request.headers.get("x-sourcery-secret") ?? "";
  return secret.length >= 24 && given.length === secret.length && timingSafeEqual(Buffer.from(given), Buffer.from(secret));
}

const fail = (error: unknown) => {
  if (error instanceof CheckoutError || error instanceof BackendError) return Response.json({ error: error.message }, { status: error.status });
  if (error instanceof MouserError) return Response.json({ error: error.message }, { status: 502 });
  if (error instanceof CreemError) return Response.json({ error: error.message }, { status: 502 });
  console.error("checkout failed", error);
  return Response.json({ error: "The checkout could not be created." }, { status: 502 });
};

export async function POST(request: Request) {
  if (!isConfigured()) return Response.json({ error: "Payments are not configured on this deployment." }, { status: 503 });
  const body = await request.json().catch(() => null);
  const promoCode = typeof body?.promoCode === "string" ? body.promoCode.slice(0, 40) : undefined;

  if (fromModule(request)) {
    const order = body?.order as OrderJson | undefined;
    if (!order || typeof order.id !== "string" || !Array.isArray(order.lines) || order.owner_id !== body?.userId) {
      return Response.json({ error: "order and userId are required" }, { status: 400 });
    }
    try {
      const { url, record } = await checkoutFor(order, promoCode, new URL(`/dashboard/orders/${order.id}`, request.url).toString());
      return Response.json({ url, record });
    } catch (error) {
      return fail(error);
    }
  }

  const customer = await getCustomer();
  if (!customer) return unauthorized();
  const orderId = body?.orderId;
  if (typeof orderId !== "string" || !ORDER_ID.test(orderId)) return Response.json({ error: "orderId is required." }, { status: 400 });
  try {
    const order = await getOrder(orderId);
    if (!order || order.owner_id !== customer.id) return Response.json({ error: "No such order on this account." }, { status: 404 });
    const { url, record } = await checkoutFor(order, promoCode, new URL(`/dashboard/orders/${order.id}`, request.url).toString());
    return Response.json({ url, order: await recordCheckout(order.id, record) });
  } catch (error) {
    return fail(error);
  }
}

/** Verifies the signature Creem appends to the success redirect. */
export async function GET(request: Request) {
  if (!isConfigured()) return Response.json({ paid: false }, { status: 503 });
  return Response.json({ paid: verifyRedirect(new URL(request.url).searchParams) });
}
