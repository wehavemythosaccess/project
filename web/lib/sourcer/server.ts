import "server-only";
import { SOURCER_ROUTES, sourcerSecret } from "../config";
import type { RunDoc } from "./doc";

// Server-side client of the module's /route/web/* routes (sourcer-backend/module/src/web_routes.ts),
// authenticated with the shared secret. Every customer read and write of runs and orders goes
// through here, after the route handler has checked who is signed in; admins pass ALL.

export const ALL = "*";

export class BackendError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export const backendConfigured = () => Boolean(SOURCER_ROUTES && sourcerSecret().length >= 24);

export async function route<T>(path: string, init?: { method?: "GET" | "POST"; body?: unknown; timeoutMs?: number }): Promise<T> {
  if (!backendConfigured()) throw new BackendError("The sourcing backend is not configured (NEXT_PUBLIC_SOURCER_URL, SOURCER_MCP_SECRET).", 503);
  let res: Response;
  try {
    res = await fetch(`${SOURCER_ROUTES}/${path}`, {
      method: init?.method ?? "GET",
      headers: { "x-sourcery-secret": sourcerSecret(), "Content-Type": "application/json" },
      body: init?.body === undefined ? undefined : JSON.stringify(init.body),
      cache: "no-store",
      signal: AbortSignal.timeout(init?.timeoutMs ?? 10_000),
    });
  } catch {
    throw new BackendError("The sourcing backend could not be reached.", 502);
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new BackendError(data?.error ?? `The sourcing backend answered ${res.status}.`, [400, 404, 409].includes(res.status) ? res.status : 502);
  return data as T;
}

const q = encodeURIComponent;

// ---- shapes of the routes (snake_case, as the module sends them) -------------------------

export interface RunSummary {
  run_id: string;
  bom_name: string;
  status: string;
  n_lines: number;
  build_qty: number;
  destination: string;
  source: string;
  owner_id: string;
  cost_usd: number;
  queries_ok: number;
  note: string;
  created_at: string;
  finished_at: string | null;
}

export interface OrderLineJson {
  key: string;
  line_index: number;
  part: string;
  mpn: string;
  qty: number;
  supplier: string;
  supplier_pn: string;
  unit_price_eur: number;
  lead_days: number;
  source_url: string;
  /** pending | ordered | delivered | skipped | failed */
  status: string;
  supplier_order_id: string;
  detail: string;
  category: string;
  origin: string;
  /** Pieces the boards need; `qty` is what is bought from the supplier (MOQ, order multiple, price break). 0 on older lines. */
  need_qty?: number;
}

export interface OrderEventJson {
  status: string;
  detail: string;
  actor: string;
  at: string;
}

export interface OrderJson {
  id: string;
  run_id: string;
  board: string;
  mode: string;
  /** placed | priced | paid | ordering | ordered | failed | cancelled */
  status: string;
  total_cents: number;
  currency: string;
  checkout_id: string;
  checkout_url: string | null;
  detail: string;
  cart_key: string | null;
  cart_total_cents: number | null;
  extra_cents: number;
  charged_cents: number;
  paid_cents: number;
  promo_code: string;
  discount_pct: number;
  supplier_order_id: string;
  /** Creem's order id of the payment. */
  payment_id: string;
  owner_id: string;
  destination: string;
  source: string;
  placed_at: string;
  updated_at: string;
  lines: OrderLineJson[];
  events?: OrderEventJson[];
}

export interface CheckoutRecord {
  checkoutId: string;
  checkoutUrl: string;
  chargedCents: number;
  promoCode: string;
  discountPct: number;
  cartKey?: string;
  cartTotalCents?: number;
  extraCents: number;
  cartLines: { key: string; supplierPn: string; unitPriceEur: number }[];
}

export interface OpsJson {
  settings: { margin_pct: number; on_time_target: number; min_lines: number; auto_rescue_days: number; updated_at: string | null };
  rescues: { key: string; order_id: string; line_index: number; created_at: string }[];
  integrations: { name: string; state: string; detail: string; checked_at: string }[];
  needs_attention: unknown[];
  findings: unknown[];
  analyses: unknown[];
}

// ---- calls -----------------------------------------------------------------------------

export const listRuns = (user: string, limit = 100) =>
  route<{ runs: RunSummary[] }>(`web/runs?user=${q(user)}&limit=${limit}`).then((r) => r.runs);

export const getRun = (id: string) => route<{ run: RunSummary; doc: RunDoc | null }>(`web/run?id=${q(id)}`);

export const listOrders = (user: string, limit = 200) =>
  route<{ orders: OrderJson[] }>(`web/orders?user=${q(user)}&limit=${limit}`).then((r) => r.orders);

/** The order, or null when the backend has none with this id. */
export async function getOrder(id: string): Promise<OrderJson | null> {
  try {
    return (await route<{ order: OrderJson }>(`web/order?id=${q(id)}`)).order;
  } catch (error) {
    if (error instanceof BackendError && error.status === 404) return null;
    throw error;
  }
}

export const createOrder = (input: {
  userId: string;
  runId: string;
  mode: string;
  picks: Record<string, string>;
  board: string;
  destination: string;
}) => route<{ order: OrderJson; unpriced: string[] }>("web/orders", { method: "POST", body: input, timeoutMs: 20_000 });

export const recordCheckout = (id: string, record: CheckoutRecord) =>
  route<{ order: OrderJson }>("web/order/checkout", { method: "POST", body: { id, record } }).then((r) => r.order);

export interface StatusUpdate {
  status: string;
  detail?: string;
  actor: "customer" | "payment" | "supplier" | "admin" | "system";
  checkoutId?: string;
  paidCents?: number;
  paymentId?: string;
  supplierOrderId?: string;
  lines?: { key: string; status: string; supplierOrderId?: string; detail?: string }[];
  force?: boolean;
}

export const setOrderStatus = (id: string, update: StatusUpdate) =>
  route<{ order: OrderJson }>("web/order/status", { method: "POST", body: { id, ...update } }).then((r) => r.order);

export const getOps = () => route<OpsJson>("web/ops");

export const saveSettings = (s: { marginPct: number; onTimeTarget: number; minLines: number; autoRescueDays: number }) =>
  route("web/settings", { method: "POST", body: s });

export const rescue = (body: { keys: string[] } | { unrescue: string }) => route("web/rescue", { method: "POST", body });

export const saveProfile = (userId: string, destination: string) =>
  route("web/profile", { method: "POST", body: { userId, destination } });

export const exportAccount = (userId: string) => route<Record<string, unknown>>(`web/export?user=${q(userId)}`);

export const deleteAccount = (userId: string) =>
  route<{ runs: number; orders: number }>("web/account/delete", { method: "POST", body: { userId }, timeoutMs: 30_000 });

// ---- run credits (credits.ts in the module) ----------------------------------------------

export interface Credits {
  balance: number;
  purchased: number;
  spent: number;
}

export const getCredits = (userId: string) => route<Credits>(`web/credits?user=${q(userId)}`);

/** Adds credits once per `eventId` (a Creem checkout id); `booked` is false for a repeat. */
export const addCredits = (userId: string, credits: number, eventId: string, reason: string) =>
  route<Credits & { booked: boolean }>("web/credits", { method: "POST", body: { userId, credits, eventId, reason } });

// ---- part chat (sourcer-backend CONTRACT.md, "Part chat") ------------------------------------
// The backend's chat worker answers each turn with the model; the web app holds no inference key.

export interface PartChatTurn {
  status: "queued" | "running" | "done" | "failed";
  /** The model's turn as one JSON object ({say, questions, spec, pick?}), when done. */
  answer?: unknown;
  error?: string;
}

/** Queues one turn for a customer; BackendError 409 while their previous turn is still open. */
export const askPartChat = (ownerId: string, context: unknown, messages: { role: "user" | "assistant"; content: string }[]) =>
  route<{ id: string }>("web/part-chat", { method: "POST", body: { owner_id: ownerId, context, messages } });

export const partChatTurn = (id: string, ownerId: string) => route<PartChatTurn>(`web/part-chat?id=${q(id)}&owner_id=${q(ownerId)}`);
