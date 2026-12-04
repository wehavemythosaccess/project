import { createHmac, timingSafeEqual } from "node:crypto";
import { saveCreemCustomer } from "@/lib/account";
import { expectedPaidCents } from "@/lib/checkout";
import { CREDIT, MAX_CREDITS } from "@/lib/credits";
import { db, dbConfigured, ensureSchema } from "@/lib/db";
import { getCart, placeOrder } from "@/lib/mouser";
import { isMouserOrderCode } from "@/lib/sourcer/pricing";
import { addCredits, getOrder, setOrderStatus, type OrderJson } from "@/lib/sourcer/server";

// POST /api/webhooks/creem
// Register this URL in Creem (Developers > Webhooks) for `checkout.completed`, `refund.created` and
// the `subscription.*` events. Every delivery is checked against `creem-signature` (HMAC-SHA256 of
// the raw body with CREEM_WEBHOOK_SECRET).
//
// checkout.completed of an order (metadata.orderId). The order is read from the sourcing backend:
//   0. it must be `priced` with this checkout recorded (checkout id and charged amount); otherwise
//      the route answers 409 and Creem retries,
//   1. the paid amount must match what the checkout asked (charged_cents, less the promo code
//      stored with the order, one percent tolerance for rounding); otherwise the order fails and
//      nothing is bought,
//   2. the order becomes `paid` (with the Creem order id, for refunds),
//   3. its Mouser cart (stored with the order, never taken from the request) is re-read and must
//      cost at most what it cost at checkout (PRICE_TOLERANCE),
//   4. the Mouser order is submitted when MOUSER_SUBMIT_ORDERS=true and the total is at most
//      MOUSER_MAX_ORDER_EUR (default 50). Only a submitted order counts as `ordered` (or `ordering`
//      while lines outside the cart are still to be bought by the team); a preview leaves it `paid`
//      with the reason, for the team to order by hand.
// checkout.completed of the plan (metadata.plan) and subscription.*: the account's plan status.
// checkout.completed of run credits (metadata.kind = "credits"): once the payment covers
//   metadata.credits x CREDIT.priceCents, the credits are added to metadata.userId in the sourcing
//   backend, booked once per checkout id (a retried delivery adds nothing).
//
// Creem retries deliveries until it gets a 2xx. The order status is the deduplication: an order
// that is already past `paid` is not bought again.

const MAX_ORDER = Number(process.env.MOUSER_MAX_ORDER_EUR ?? 50);
/** Mouser prices may move a little between checkout and payment. */
const PRICE_TOLERANCE = 0.02;
const PAID_TOLERANCE = 0.01;

/** The payment does not belong to a checkout stored with the order: answered 409, so Creem retries it. */
class CheckoutMismatch extends Error {}

interface CreemEvent {
  id: string;
  eventType: string;
  object?: {
    id?: string;
    status?: string;
    metadata?: Record<string, unknown> | null;
    order?: { id?: string; status?: string; amount?: number; currency?: string };
    customer?: { id?: string } | string;
    subscription?: { id?: string; status?: string } | string;
    current_period_end_date?: string;
  };
}

function signatureValid(rawBody: string, header: string | null, secret: string): boolean {
  if (!header) return false;
  const expected = createHmac("sha256", secret).update(rawBody).digest();
  const given = Buffer.from(header, "hex");
  return given.length === expected.length && timingSafeEqual(given, expected);
}

const log = (event: string, data: object) => console.log(JSON.stringify({ at: "webhooks/creem", event, ...data }));
const idOf = (v: { id?: string } | string | undefined) => (typeof v === "string" ? v : (v?.id ?? ""));

async function savePlan(userId: string, status: string, customerId: string, subscriptionId: string, periodEnd?: string) {
  if (!dbConfigured() || !userId) return;
  await ensureSchema();
  await db()`
    insert into subscriptions (user_id, status, creem_customer_id, creem_subscription_id, current_period_end)
    values (${userId}, ${status}, ${customerId}, ${subscriptionId}, ${periodEnd ?? null})
    on conflict (user_id) do update set status = excluded.status,
      creem_customer_id = coalesce(nullif(excluded.creem_customer_id, ''), subscriptions.creem_customer_id),
      creem_subscription_id = coalesce(nullif(excluded.creem_subscription_id, ''), subscriptions.creem_subscription_id),
      current_period_end = coalesce(excluded.current_period_end, subscriptions.current_period_end), updated_at = now()`;
}

/** Subscription events carry our user id in the metadata of the plan checkout; older ones by subscription id. */
async function planUser(subscriptionId: string, metadata: Record<string, unknown> | null | undefined): Promise<string> {
  if (typeof metadata?.userId === "string") return metadata.userId;
  if (!dbConfigured() || !subscriptionId) return "";
  await ensureSchema();
  const [row] = await db()`select user_id from subscriptions where creem_subscription_id = ${subscriptionId}`;
  return (row?.user_id as string) ?? "";
}

async function handleOrder(event: CreemEvent, order: OrderJson) {
  const checkout = event.object ?? {};
  const paidCents = Math.round(Number(checkout.order?.amount));
  const payment = { checkoutId: checkout.id ?? "", paymentId: checkout.order?.id ?? "" };
  if (checkout.order?.status !== "paid") return { ignored: `payment ${checkout.order?.status}` };
  if (!["placed", "priced"].includes(order.status)) return { ignored: `order is ${order.status} already` };
  // Only a checkout this app recorded can pay an order: its amount is what the payment is checked against.
  if (order.status !== "priced" || !(order.charged_cents > 0) || (order.checkout_id && checkout.id !== order.checkout_id)) {
    log("checkout_unknown", { order: order.id, checkout: checkout.id, recorded: order.checkout_id });
    throw new CheckoutMismatch(`order ${order.id} has no recorded checkout ${checkout.id ?? ""}`);
  }

  const expected = expectedPaidCents(order);
  if (!Number.isFinite(paidCents) || paidCents < expected * (1 - PAID_TOLERANCE)) {
    log("amount_mismatch", { order: order.id, paidCents, expected });
    await setOrderStatus(order.id, {
      status: "failed", actor: "payment", ...payment, paidCents: Number.isFinite(paidCents) ? paidCents : 0,
      detail: `Paid ${Number.isFinite(paidCents) ? (paidCents / 100).toFixed(2) : "an unknown amount"} EUR, expected ${(expected / 100).toFixed(2)} EUR. Nothing was ordered; the team will refund or follow up.`,
    });
    return { ordered: false, reason: "amount mismatch" };
  }
  await setOrderStatus(order.id, { status: "paid", actor: "payment", ...payment, paidCents, detail: `Paid ${(paidCents / 100).toFixed(2)} EUR via Creem.` });
  await saveCreemCustomer(order.owner_id, idOf(checkout.customer)).catch((e) => console.warn("Creem customer not stored", e));

  // The checkout put these lines into the Mouser cart and gave them its order numbers.
  const inCart = (l: OrderJson["lines"][number]) => Boolean(order.cart_key) && isMouserOrderCode(l.supplier, l.supplier_pn);
  const manual = order.lines.filter((l) => l.status === "pending" && !inCart(l));
  const leftForTeam = manual.length ? `; ${manual.length} ${manual.length === 1 ? "line is" : "lines are"} ordered by the Sourcery team` : "";
  if (!order.cart_key) {
    await setOrderStatus(order.id, { status: "paid", actor: "supplier", detail: `No supplier cart: the Sourcery team orders all ${manual.length} lines.` });
    return { ordered: false, reason: "no supplier cart" };
  }

  // Mouser errors throw and Creem retries; the order stays `ordering` with the reason.
  const country = order.destination || undefined;
  const mouserFailed = async (error: unknown): Promise<never> => {
    await setOrderStatus(order.id, { status: "ordering", actor: "supplier", detail: `Mouser error, will retry: ${error instanceof Error ? error.message : String(error)}` });
    throw error;
  };
  const cart = await getCart(order.cart_key, country).catch(mouserFailed);
  if (!cart.lines.length) return { ignored: "cart is empty (already ordered?)" };
  const nowCents = Math.round(cart.merchandiseTotal * 100);
  const quotedCents = order.cart_total_cents ?? 0;
  if (nowCents > quotedCents * (1 + PRICE_TOLERANCE)) {
    log("price_changed", { order: order.id, quotedCents, nowCents });
    await setOrderStatus(order.id, { status: "paid", actor: "supplier", detail: `Mouser price changed from ${(quotedCents / 100).toFixed(2)} to ${(nowCents / 100).toFixed(2)} EUR: not ordered, the team decides${leftForTeam}.` });
    return { ordered: false, reason: "price changed" };
  }

  const preview = await placeOrder(order.cart_key, false, country).catch(mouserFailed);
  const allowed = process.env.MOUSER_SUBMIT_ORDERS === "true" && !preview.mock && preview.orderTotal <= MAX_ORDER;
  if (!allowed) {
    const reason = preview.mock
      ? "no Mouser order key on this deployment (mock cart)"
      : process.env.MOUSER_SUBMIT_ORDERS !== "true"
        ? "automatic ordering is off (MOUSER_SUBMIT_ORDERS)"
        : `the total is above the automatic limit of ${MAX_ORDER} EUR`;
    log("mouser_order_previewed", { order: order.id, total: preview.orderTotal, reason });
    await setOrderStatus(order.id, { status: "paid", actor: "supplier", detail: `Mouser order not submitted: ${reason}. The team places it by hand${leftForTeam}.` });
    return { ordered: false, reason };
  }
  await setOrderStatus(order.id, { status: "ordering", actor: "supplier", detail: "Submitting the Mouser order." });
  const result = await placeOrder(order.cart_key, true, country).catch(mouserFailed);
  const mouserId = result.orderId ?? "";
  log("mouser_order_submitted", { order: order.id, mouserOrder: mouserId, total: result.orderTotal });
  const cartKeys = order.lines.filter((l) => l.status === "pending" && inCart(l)).map((l) => l.key);
  await setOrderStatus(order.id, {
    status: manual.length ? "ordering" : "ordered",
    actor: "supplier",
    supplierOrderId: mouserId,
    lines: cartKeys.map((key) => ({ key, status: "ordered", supplierOrderId: mouserId })),
    detail: `Mouser order ${mouserId || "(no number returned)"} placed${leftForTeam}.`,
  });
  return { ordered: true, mouserOrder: mouserId };
}

async function handleCredits(event: CreemEvent) {
  const checkout = event.object ?? {};
  const metadata = checkout.metadata ?? {};
  const userId = typeof metadata.userId === "string" ? metadata.userId : "";
  const credits = Number(metadata.credits);
  const paidCents = Math.round(Number(checkout.order?.amount));
  if (checkout.order?.status !== "paid") return { ignored: `payment ${checkout.order?.status}` };
  if (!userId || !checkout.id || !Number.isInteger(credits) || credits < 1 || credits > MAX_CREDITS) {
    log("credits_invalid", { checkout: checkout.id, userId, credits });
    return { ignored: "credits checkout without user or count" };
  }
  const expected = credits * CREDIT.priceCents;
  if (!Number.isFinite(paidCents) || paidCents < expected * (1 - PAID_TOLERANCE)) {
    log("credits_amount_mismatch", { checkout: checkout.id, userId, paidCents, expected });
    return { credited: false, reason: "amount mismatch" };
  }
  // A backend error throws: Creem retries, and the checkout id keeps the retry from adding twice.
  const booked = await addCredits(userId, credits, `creem:${checkout.id}`, "purchase");
  await saveCreemCustomer(userId, idOf(checkout.customer)).catch((e) => console.warn("Creem customer not stored", e));
  log("credits_added", { checkout: checkout.id, userId, credits, new: booked.booked, balance: booked.balance });
  return { credited: booked.booked, balance: booked.balance };
}

export async function POST(request: Request) {
  const secret = process.env.CREEM_WEBHOOK_SECRET;
  if (!secret) return Response.json({ error: "CREEM_WEBHOOK_SECRET is not set." }, { status: 503 });
  const rawBody = await request.text();
  if (!signatureValid(rawBody, request.headers.get("creem-signature"), secret)) {
    return Response.json({ error: "Invalid signature." }, { status: 401 });
  }
  let event: CreemEvent;
  try {
    event = JSON.parse(rawBody);
  } catch {
    return Response.json({ error: "Invalid JSON." }, { status: 400 });
  }
  const object = event.object ?? {};
  const metadata = object.metadata ?? {};

  if (event.eventType.startsWith("subscription.")) {
    const userId = await planUser(object.id ?? "", metadata);
    const status = event.eventType === "subscription.canceled" ? "cancelled" : event.eventType === "subscription.expired" ? "expired" : (object.status ?? "active");
    await savePlan(userId, status, idOf(object.customer), object.id ?? "", object.current_period_end_date);
    return Response.json({ plan: status, user: Boolean(userId) });
  }
  if (event.eventType === "checkout.completed" && metadata.plan === "monitor") {
    await savePlan(String(metadata.userId ?? ""), "active", idOf(object.customer), idOf(object.subscription));
    return Response.json({ plan: "active" });
  }
  if (event.eventType === "checkout.completed" && metadata.kind === "credits") {
    return Response.json(await handleCredits(event));
  }
  if (event.eventType === "refund.created") {
    const orderId = typeof metadata.orderId === "string" ? metadata.orderId : "";
    if (orderId) await setOrderStatus(orderId, { status: "cancelled", actor: "payment", detail: "Refunded via Creem." }).catch(() => undefined);
    return Response.json({ refunded: Boolean(orderId) });
  }
  if (event.eventType !== "checkout.completed") return Response.json({ ignored: event.eventType });

  const orderId = typeof metadata.orderId === "string" ? metadata.orderId : null;
  if (!orderId) return Response.json({ ignored: "no orderId in the metadata" });
  const order = await getOrder(orderId);
  if (!order) {
    log("unknown_order", { orderId, checkout: object.id });
    return Response.json({ ignored: "unknown order" });
  }
  try {
    return Response.json(await handleOrder(event, order));
  } catch (error) {
    if (error instanceof CheckoutMismatch) return Response.json({ error: error.message }, { status: 409 });
    throw error;
  }
}
