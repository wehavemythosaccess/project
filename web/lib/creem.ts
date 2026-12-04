import { createHash } from "node:crypto";
import { promoCodes } from "./config";
import type { CreemCheckout } from "./creditPurchase";
import { buyable, CREDIT, CREDIT_UNIT, MAX_CREDITS, maxCreditsFor } from "./credits";
import { PLAN } from "./plan";

// Server-side Creem client. Everything Sourcery does with Creem goes through here:
// per-order products, discounts, checkouts, the signed return, the customer portal,
// refunds and the monitoring subscription.
//
// Env: CREEM_API_KEY, CREEM_PRODUCT_ID (fallback product charged with a custom
// price), optional CREEM_API_BASE (defaults to the host the key belongs to: a creem_test_
// key talks to the test API, any other key to the live API),
// CREEM_PLAN_PRODUCT_ID (skips the lookup of the monitoring plan), CREEM_CREDITS_100_PRODUCT_ID (skips
// the lookup of the credits product) and SOURCERY_PROMO_CODES (lib/config.ts).

const API_BASE =
  process.env.CREEM_API_BASE ||
  (process.env.CREEM_API_KEY?.startsWith("creem_test_") ? "https://test-api.creem.io" : "https://api.creem.io");

export const MIN_CENTS = 100;
export const MAX_CENTS = 99_999_999;

/** Percent off for a promo code (SOURCERY_PROMO_CODES), 0 for an unknown one. */
export const promoPct = (code: string | undefined) => promoCodes()[code?.trim().toUpperCase() ?? ""] ?? 0;

export class CreemError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export const isConfigured = () => Boolean(process.env.CREEM_API_KEY);
export const isTestMode = () => API_BASE.includes("test-api");

async function creem<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
  const apiKey = process.env.CREEM_API_KEY;
  if (!apiKey) throw new CreemError(503, "Creem is not configured.");
  const response = await fetch(`${API_BASE}${path}`, {
    method,
    headers: { "x-api-key": apiKey, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: "no-store",
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const detail = Array.isArray(data?.message) ? data.message.join("; ") : data?.message;
    const message = `Creem ${method} ${path} failed (${response.status})${detail ? `: ${detail}` : ""}`;
    console.error(message);
    throw new CreemError(response.status, message);
  }
  return data as T;
}

export interface OrderCheckoutInput {
  amountCents: number;
  /** Board name, shown on the Creem checkout page. */
  board: string;
  lines: number;
  mode: string;
  promoCode?: string;
  successUrl: string;
  metadata?: Record<string, string | number>;
}

export interface OrderCheckout {
  url: string;
  /** Creem's checkout id, '' if it sent none. */
  checkoutId: string;
  requestId: string;
  /** "order" = a product created for this order; "fallback" = the shared product with a custom price. */
  product: "order" | "fallback";
  /** Percent taken off by the promo code, 0 if none applied. */
  discountPct: number;
}

/**
 * One checkout for the whole BOM. Creates a one-time product priced at the order
 * total (VAT included), so the checkout page and the receipt name the board. If
 * Creem refuses the product, the shared CREEM_PRODUCT_ID is charged with a
 * custom price instead.
 */
export async function createOrderCheckout(input: OrderCheckoutInput): Promise<OrderCheckout> {
  const requestId = `order-${crypto.randomUUID()}`;
  const board = input.board.slice(0, 60) || "Hardware order";
  const metadata = { ...input.metadata, board, lines: input.lines, mode: input.mode };

  let productId: string | undefined;
  let customPrice: number | undefined;
  try {
    const base = {
      name: `Sourcery order: ${board}`,
      description: `${input.lines} BOM lines for ${board}, sourced ${input.mode}. Parts, shipping and tracking included.`,
      price: input.amountCents,
      currency: "EUR",
      billing_type: "onetime",
      tax_mode: "inclusive",
      tax_category: "digital-goods-service",
    };
    // Creem's validation of one-time products differs between API versions.
    const product = await creem<{ id: string }>("POST", "/v1/products", base).catch(() =>
      creem<{ id: string }>("POST", "/v1/products", { ...base, billing_period: "once" }),
    );
    productId = product.id;
  } catch (error) {
    productId = process.env.CREEM_PRODUCT_ID;
    customPrice = input.amountCents;
    if (!productId) throw error;
  }

  // A promo code becomes a single-use Creem discount bound to this product.
  let discountCode: string | undefined;
  let discountPct = 0;
  const pct = promoPct(input.promoCode);
  if (pct) {
    try {
      const discount = await creem<{ code: string }>("POST", "/v1/discounts", {
        name: `${input.promoCode!.trim().toUpperCase()} · ${board}`.slice(0, 80),
        type: "percentage",
        percentage: pct,
        duration: "once",
        max_redemptions: 1,
        applies_to_products: [productId],
      });
      discountCode = discount.code;
      discountPct = pct;
    } catch {
      // The order still goes through at full price; the UI reports discountPct = 0.
    }
  }

  const checkout = await creem<{ id?: string; checkout_url?: string }>("POST", "/v1/checkouts", {
    product_id: productId,
    request_id: requestId,
    units: 1,
    ...(customPrice ? { custom_price: customPrice } : {}),
    ...(discountCode ? { discount_code: discountCode } : {}),
    custom_fields: [
      {
        type: "text",
        key: "ponumber",
        label: "Purchase order number",
        optional: true,
        text: { max_length: 40 },
      },
    ],
    success_url: input.successUrl,
    metadata,
  });
  if (!checkout.checkout_url) throw new CreemError(502, "Creem returned no checkout URL.");
  return {
    url: checkout.checkout_url,
    checkoutId: checkout.id ?? "",
    requestId,
    product: customPrice ? "fallback" : "order",
    discountPct,
  };
}

/** Checks the signature Creem appends to the success redirect. */
export function verifyRedirect(params: URLSearchParams): boolean {
  const apiKey = process.env.CREEM_API_KEY;
  const signature = params.get("signature");
  if (!apiKey || !signature) return false;
  const parts: string[] = [];
  for (const [key, value] of params) {
    if (key !== "signature" && value !== "" && value !== "null") parts.push(`${key}=${value}`);
  }
  parts.push(`salt=${apiKey}`);
  return createHash("sha256").update(parts.join("|")).digest("hex") === signature;
}

/** Link to Creem's hosted customer portal (receipts, payment methods, subscriptions). */
export async function portalLink(customerId: string): Promise<string | null> {
  try {
    const data = await creem<{ customer_portal_link?: string }>("POST", "/v1/customers/billing", {
      customer_id: customerId,
    });
    return data.customer_portal_link ?? null;
  } catch {
    return null;
  }
}

/** Cancels a subscription at the end of its period. */
export async function cancelSubscription(subscriptionId: string): Promise<void> {
  await creem("POST", `/v1/subscriptions/${encodeURIComponent(subscriptionId)}/cancel`, {});
}

/** Refunds the payment of a Creem order (Creem's order id, not ours) in full. */
export async function refundOrder(orderId: string): Promise<{ status: string }> {
  const found = await creem<{ items?: { id: string; type?: string }[] }>(
    "GET",
    `/v1/transactions/search?order_id=${encodeURIComponent(orderId)}`,
  );
  const transaction = found.items?.find((item) => item.type !== "refund") ?? found.items?.[0];
  if (!transaction) throw new CreemError(404, "Creem has no payment for this order yet.");
  const refund = await creem<{ status?: string }>("POST", "/v1/refunds", {
    transaction_id: transaction.id,
  });
  return { status: refund.status ?? "pending" };
}

/** A product of ours, looked up by name (and price) and created on first use. */
async function namedProductId(name: string, priceCents: number, create: Record<string, unknown>): Promise<string> {
  try {
    const found = await creem<{ items?: { id: string; name: string; price?: number; status?: string }[] }>(
      "GET",
      "/v1/products/search?page_number=1&page_size=100",
    );
    const existing = found.items?.find(
      (item) => item.name === name && item.status !== "archived" && (item.price === undefined || item.price === priceCents),
    );
    if (existing) return existing.id;
  } catch {
    // Fall through and create it.
  }
  const product = await creem<{ id: string }>("POST", "/v1/products", { name, price: priceCents, currency: "EUR", ...create });
  return product.id;
}

/** The monthly monitoring plan. */
const planProductId = async () =>
  process.env.CREEM_PLAN_PRODUCT_ID ||
  namedProductId(PLAN.name, PLAN.priceCents, {
    description: PLAN.description,
    billing_type: "recurring",
    billing_period: "every-month",
    tax_mode: "inclusive",
    tax_category: "saas",
  });

/**
 * One unit of CREDIT_UNIT credits; a checkout buys several as units. CREEM_CREDIT_PRODUCT_ID named
 * the product of the old pricing (one run, 5 EUR) and is no longer read.
 */
let creditProduct: Promise<string> | null = null;
const creditProductId = () =>
  process.env.CREEM_CREDITS_100_PRODUCT_ID ||
  (creditProduct ??= namedProductId(CREDIT.name, CREDIT_UNIT * CREDIT.priceCents, {
    description: CREDIT.description,
    billing_type: "onetime",
    tax_mode: "inclusive",
    tax_category: "saas",
  }).catch((error) => {
    creditProduct = null;
    throw error;
  }));

/**
 * Checkout that charges `paid` credits at CREDIT.priceCents each, sold in units of CREDIT_UNIT, and books `credits`
 * (paid plus volume bonus and promo, lib/credits.ts creditsFor). The webhook, or the return to the credits page, adds
 * them to `userId` once Creem reports the payment (lib/creditPurchase.ts).
 */
export async function createCreditsCheckout(paid: number, credits: number, successUrl: string, userId: string, email: string, customerId?: string) {
  if (!buyable(paid)) throw new CreemError(400, `Buy between ${CREDIT_UNIT} and ${MAX_CREDITS} credits, in steps of ${CREDIT_UNIT}.`);
  if (!Number.isInteger(credits) || credits < paid || credits > maxCreditsFor(paid)) throw new CreemError(400, "Invalid credit amount.");
  return checkoutUrl(
    {
      product_id: await creditProductId(),
      request_id: `credits-${crypto.randomUUID()}`,
      units: paid / CREDIT_UNIT,
      success_url: successUrl,
      metadata: { kind: "credits", credits, paid, userId },
    },
    email,
    customerId,
  );
}

/**
 * POST /v1/checkouts for a known customer. A stored customer id Creem no longer knows (one saved in
 * test mode, before the live key) answers 404 "Customer not found": the checkout then goes by email,
 * and the live id is stored again once the payment is booked.
 */
async function checkoutUrl(body: Record<string, unknown>, email: string, customerId?: string) {
  const byEmail = email ? { customer: { email } } : {};
  const create = (customer: object) => creem<{ checkout_url?: string }>("POST", "/v1/checkouts", { ...body, ...customer });
  const checkout = customerId
    ? await create({ customer: { id: customerId } }).catch((error) => {
        if (error instanceof CreemError && error.status === 404) return create(byEmail);
        throw error;
      })
    : await create(byEmail);
  if (!checkout.checkout_url) throw new CreemError(502, "Creem returned no checkout URL.");
  return checkout.checkout_url;
}

/** A checkout as Creem has it now (status, order with amount and payment status, metadata). */
export const getCheckout = (checkoutId: string) =>
  creem<CreemCheckout>("GET", `/v1/checkouts?checkout_id=${encodeURIComponent(checkoutId)}`);

/** Checkout for the monitoring subscription, with a free trial. `userId` ties it to the account (webhook). */
export async function createPlanCheckout(successUrl: string, userId: string, email: string, customerId?: string) {
  return checkoutUrl(
    {
      product_id: await planProductId(),
      request_id: `plan-${crypto.randomUUID()}`,
      trial_period_days: PLAN.trialDays,
      success_url: successUrl,
      metadata: { plan: "monitor", userId },
    },
    email,
    customerId,
  );
}
