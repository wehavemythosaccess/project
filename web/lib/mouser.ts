import { strFromU8, strToU8, unzlibSync, zlibSync } from "fflate";

// Mouser API client (https://api.mouser.com/api/docs/ui/index), server-side only.
//
// Env:
//   MOUSER_SEARCH_API_KEY  Search API key. Only used to look up Mouser order numbers for
//                          exact manufacturer part numbers (findByMpn). Without it, no lookup.
//   MOUSER_ORDER_API_KEY   Cart and Order API key. Without it, carts are mocks priced
//                          with the unit prices the caller sends, and nothing is sent to Mouser.
//   MOUSER_COUNTRY_CODE    Shipping country for prices when the order names none, default "DE".
//                          Orders pass their own destination (the customer's country).
//   MOUSER_CURRENCY_CODE   Default "EUR". Creem charges in this currency.
//   MOUSER_CARD_LAST4      Optional: pick the stored card with these last four digits.
//   MOUSER_SHIPPING_CODE   Optional: shipping method code; default is the cheapest offered.
//
// Mock carts carry their content inside the cart key ("mock:" + deflated JSON), so
// the checkout and the webhook can read them back without a database.

const BASE = "https://api.mouser.com/api/v1";
const COUNTRY = process.env.MOUSER_COUNTRY_CODE || "DE";
const CURRENCY = process.env.MOUSER_CURRENCY_CODE ?? "EUR";
const MOCK_PREFIX = "mock:";

export interface CartLine {
  mouserPartNumber: string;
  manufacturerPartNumber: string;
  quantity: number;
  unitPrice: number;
  extendedPrice: number;
  errors: string[];
}

export interface Cart {
  cartKey: string;
  currency: string;
  merchandiseTotal: number;
  lines: CartLine[];
}

export interface OrderResult {
  submitted: boolean;
  orderId: string | null;
  orderTotal: number;
  currency: string;
  shipping: string;
  payment: string;
  mock: boolean;
}

export class MouserError extends Error {}

// ---- HTTP ------------------------------------------------------------------

interface MouserErrorEntity {
  Code?: string;
  Message?: string;
}

async function call<T extends { Errors?: MouserErrorEntity[] }>(
  path: string,
  key: string,
  init: { method: "GET" | "POST"; query?: Record<string, string>; body?: unknown },
): Promise<T> {
  const url = new URL(BASE + path);
  url.searchParams.set("apiKey", key);
  for (const [k, v] of Object.entries(init.query ?? {})) url.searchParams.set(k, v);
  const response = await fetch(url, {
    method: init.method,
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const data = (await response.json().catch(() => null)) as T | null;
  const errors = data?.Errors?.map((e) => e.Message ?? e.Code ?? "unknown").filter(Boolean) ?? [];
  if (!response.ok || !data || errors.length) {
    throw new MouserError(`Mouser ${path} failed (${response.status}): ${errors.join("; ") || "no body"}`);
  }
  return data;
}

// ---- Lookup ----------------------------------------------------------------

export interface MouserMatch {
  mouserPartNumber: string;
  manufacturerPartNumber: string;
  inStock: number;
}

/** Part numbers compare without case, spaces and dashes. */
export const mpnKey = (mpn: string) => mpn.toUpperCase().replace(/[\s-]/g, "");

/** What the search accepts per part number: 3-40 characters, no pipe (the separator). */
export const searchableMpn = (mpn: string) => /^[^|]{3,40}$/.test(mpn.trim());

/**
 * Finds Mouser order numbers for exact manufacturer part numbers, each with at least the
 * wanted quantity in stock. No guessing: a different or similar part is never returned.
 * Asks Mouser for 10 part numbers per request (its maximum), to stay under its rate limit.
 * Returns a map keyed by mpnKey(MPN); empty without MOUSER_SEARCH_API_KEY.
 */
export async function findByMpns(wanted: { mpn: string; quantity: number }[]): Promise<Map<string, MouserMatch>> {
  const found = new Map<string, MouserMatch>();
  const key = process.env.MOUSER_SEARCH_API_KEY;
  const list = wanted.filter((w) => searchableMpn(w.mpn));
  if (!key || !list.length) return found;

  const need = new Map(list.map((w) => [mpnKey(w.mpn), w.quantity]));
  for (let i = 0; i < list.length; i += 10) {
    const batch = list.slice(i, i + 10).map((w) => w.mpn.trim());
    const data = await call<{
      Errors?: MouserErrorEntity[];
      SearchResults?: {
        Parts?: { MouserPartNumber: string; ManufacturerPartNumber: string; AvailabilityInStock?: string | null }[];
      };
    }>("/search/partnumber", key, {
      method: "POST",
      body: { SearchByPartRequest: { mouserPartNumber: batch.join("|"), partSearchOptions: "Exact" } },
    });
    for (const p of data.SearchResults?.Parts ?? []) {
      const id = mpnKey(p.ManufacturerPartNumber ?? "");
      const quantity = need.get(id);
      const inStock = Number.parseInt((p.AvailabilityInStock ?? "").replace(/\D/g, ""), 10) || 0;
      if (!p.MouserPartNumber || quantity === undefined || inStock < quantity) continue;
      const best = found.get(id);
      if (!best || inStock > best.inStock) {
        found.set(id, { mouserPartNumber: p.MouserPartNumber, manufacturerPartNumber: p.ManufacturerPartNumber, inStock });
      }
    }
  }
  return found;
}

// ---- Cart ------------------------------------------------------------------

interface RawCart {
  Errors?: MouserErrorEntity[];
  CartKey: string;
  CurrencyCode: string;
  MerchandiseTotal: number;
  CartItems?: {
    MouserPartNumber: string;
    MfrPartNumber: string;
    Quantity: number;
    UnitPrice: number;
    ExtendedPrice: number;
    Errors?: MouserErrorEntity[];
  }[];
}

function toCart(c: RawCart): Cart {
  return {
    cartKey: c.CartKey,
    currency: c.CurrencyCode,
    merchandiseTotal: c.MerchandiseTotal,
    lines: (c.CartItems ?? []).map((i) => ({
      mouserPartNumber: i.MouserPartNumber,
      manufacturerPartNumber: i.MfrPartNumber,
      quantity: i.Quantity,
      unitPrice: i.UnitPrice,
      extendedPrice: i.ExtendedPrice,
      errors: (i.Errors ?? []).map((e) => e.Message ?? e.Code ?? "unknown"),
    })),
  };
}

export interface CartItem {
  mouserPartNumber: string;
  manufacturerPartNumber?: string;
  quantity: number;
  /** Only used for mock carts (no MOUSER_ORDER_API_KEY); Mouser prices real carts itself. */
  unitPrice?: number;
}

/** Creates a new Mouser cart holding `items`, priced for delivery to `country`, and returns it with Mouser's prices. */
export async function createCart(items: CartItem[], country = COUNTRY): Promise<Cart> {
  const key = process.env.MOUSER_ORDER_API_KEY;
  if (!key) return mockCart(items);
  const data = await call<RawCart>("/cart/items/insert", key, {
    method: "POST",
    query: { countryCode: country, currencyCode: CURRENCY },
    body: { CartItems: items.map((i) => ({ MouserPartNumber: i.mouserPartNumber, Quantity: i.quantity })) },
  });
  return toCart(data);
}

/** Reads a cart back by key, with current prices for delivery to `country`. */
export async function getCart(cartKey: string, country = COUNTRY): Promise<Cart> {
  if (cartKey.startsWith(MOCK_PREFIX)) return decodeMockCart(cartKey);
  const key = process.env.MOUSER_ORDER_API_KEY;
  if (!key) throw new MouserError("MOUSER_ORDER_API_KEY is not set, cannot read a Mouser cart.");
  return toCart(
    await call<RawCart>("/cart", key, {
      method: "GET",
      query: { cartKey, countryCode: country, currencyCode: CURRENCY },
    }),
  );
}

// ---- Order -----------------------------------------------------------------

interface RawOptions {
  Errors?: MouserErrorEntity[];
  OrderInitialize?: {
    Errors?: MouserErrorEntity[];
    Shipping?: { Methods?: { Method: string; Rate: number; Code: number }[] };
    Payment?: { PaymentTypes?: { Method: number; Name: string; CreditCardLastFourDigits?: string }[] };
  };
}

interface RawOrder {
  Errors?: MouserErrorEntity[];
  Order?: { OrderID?: string; OrderTotal?: number; CurrencyCode?: string; Errors?: MouserErrorEntity[] };
}

/**
 * Previews the order for `cartKey` (submit = false: Mouser returns a summary and
 * nothing is ordered) or submits it (submit = true). Ships to the address and
 * bills the payment method stored on the Mouser account.
 */
export async function placeOrder(cartKey: string, submit: boolean, country = COUNTRY): Promise<OrderResult> {
  const key = process.env.MOUSER_ORDER_API_KEY;
  if (!key || cartKey.startsWith(MOCK_PREFIX)) {
    const cart = await getCart(cartKey, country);
    return {
      submitted: false,
      orderId: null,
      orderTotal: cart.merchandiseTotal,
      currency: cart.currency,
      shipping: "mock",
      payment: "mock",
      mock: true,
    };
  }

  const options = await call<RawOptions>("/order/options/query", key, {
    method: "POST",
    body: { OrderInitialize: { CartKey: cartKey, CurrencyCode: CURRENCY } },
  });
  const init = options.OrderInitialize;
  if (init?.Errors?.length) throw new MouserError(`Mouser order options: ${init.Errors.map((e) => e.Message).join("; ")}`);

  const methods = [...(init?.Shipping?.Methods ?? [])].sort((a, b) => a.Rate - b.Rate);
  const wanted = Number(process.env.MOUSER_SHIPPING_CODE);
  const shipping = methods.find((m) => m.Code === wanted) ?? methods[0];
  const cards = init?.Payment?.PaymentTypes ?? [];
  const last4 = process.env.MOUSER_CARD_LAST4;
  const payment = cards.find((p) => last4 && p.CreditCardLastFourDigits === last4) ?? cards[0];
  if (!shipping || !payment) throw new MouserError("Mouser offered no shipping or payment method for this cart.");

  const data = await call<RawOrder>("/order", key, {
    method: "POST",
    body: {
      Order: {
        CartKey: cartKey,
        CurrencyCode: CURRENCY,
        OrderType: "Unspecified",
        PrimaryShipping: { Code: shipping.Code },
        Payment: {
          Method: payment.Method,
          ...(payment.CreditCardLastFourDigits ? { CreditCardLastFourDigits: payment.CreditCardLastFourDigits } : {}),
        },
        SubmitOrder: submit,
      },
    },
  });
  const order = data.Order;
  if (order?.Errors?.length) throw new MouserError(`Mouser order: ${order.Errors.map((e) => e.Message).join("; ")}`);
  return {
    submitted: submit,
    orderId: order?.OrderID ?? null,
    orderTotal: order?.OrderTotal ?? 0,
    currency: order?.CurrencyCode ?? CURRENCY,
    shipping: `${shipping.Method} (${shipping.Rate})`,
    payment: payment.Name,
    mock: false,
  };
}

// ---- Mocks -----------------------------------------------------------------

function mockCart(items: CartItem[]): Cart {
  const compact = items.map((i) => [i.mouserPartNumber, i.manufacturerPartNumber ?? "", i.quantity, i.unitPrice ?? 0]);
  const packed = Buffer.from(zlibSync(strToU8(JSON.stringify(compact)), { level: 9 })).toString("base64url");
  return decodeMockCart(MOCK_PREFIX + packed);
}

function decodeMockCart(cartKey: string): Cart {
  let rows: [string, string, number, number][];
  try {
    rows = JSON.parse(strFromU8(unzlibSync(Buffer.from(cartKey.slice(MOCK_PREFIX.length), "base64url"))));
  } catch {
    throw new MouserError("Unreadable mock cart key.");
  }
  const lines = rows.map(([mouserPartNumber, manufacturerPartNumber, quantity, unitPrice]) => ({
    mouserPartNumber,
    manufacturerPartNumber,
    quantity,
    unitPrice,
    extendedPrice: +(unitPrice * quantity).toFixed(2),
    errors: [],
  }));
  return {
    cartKey,
    currency: CURRENCY,
    merchandiseTotal: +lines.reduce((s, l) => s + l.extendedPrice, 0).toFixed(2),
    lines,
  };
}
