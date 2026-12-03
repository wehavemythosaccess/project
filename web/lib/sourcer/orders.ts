import type { Mode } from "../types";
import { sourcerToken } from "./auth";

// Orders in the sourcing backend (SpacetimeDB module `sourcer`), over the same HTTP
// reducer calls as `startRun` in ./client.ts. Usable from the browser and the server.
//
// Every call is best-effort: it never throws, gives up after a few seconds and only
// logs a warning, so checkout, payment and the Mouser order never depend on it.
// Without NEXT_PUBLIC_SOURCER_URL nothing is sent. Every call carries a bearer token (./auth.ts):
// the Clerk session token in the browser, SOURCER_TOKEN on the server.

const BASE = process.env.NEXT_PUBLIC_SOURCER_URL?.replace(/\/$/, "");
const DB = process.env.NEXT_PUBLIC_SOURCER_DB || "sourcer";
const TIMEOUT_MS = 3000;

export type OrderStatus = "placed" | "paid" | "ordering" | "ordered" | "failed" | "cancelled";
export type OrderLineStatus = "pending" | "ordered" | "skipped" | "failed";

export interface PlacedOrderLine {
  part: string;
  mpn?: string;
  qty: number;
  supplier: string;
  supplier_pn?: string;
  unit_price_eur: number;
  lead_days: number;
  source_url?: string;
}

export interface PlacedOrder {
  id: string;
  runId: string;
  board: string;
  mode: Mode;
  totalCents: number;
  /** Line index = array index; a line key is `<id>:<index>`. */
  lines: PlacedOrderLine[];
}

/**
 * "ok": accepted. "skipped": no backend configured. "refused": the backend answered with an
 * error. "unreachable": no answer within the timeout; callers may skip their next calls.
 */
export type CallResult = "ok" | "skipped" | "refused" | "unreachable";

async function call(reducer: string, body: Record<string, unknown>, keepalive = false): Promise<CallResult> {
  if (!BASE) return "skipped";
  try {
    const token = await sourcerToken();
    const res = await fetch(`${BASE}/v1/database/${DB}/call/${reducer}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: "no-store",
      keepalive,
    });
    if (res.ok) return "ok";
    console.warn(`sourcer ${reducer} failed (${res.status}): ${(await res.text().catch(() => "")).slice(0, 200)}`);
    return "refused";
  } catch (error) {
    console.warn(`sourcer ${reducer} failed:`, error instanceof Error ? error.message : error);
    return "unreachable";
  }
}

/** Records an order as `placed`. Idempotent on `id`. */
export const placeOrder = (order: PlacedOrder) =>
  call("place_order", {
    id: order.id,
    run_id: order.runId,
    board: order.board,
    mode: order.mode,
    total_cents: order.totalCents,
    lines_json: JSON.stringify(order.lines),
  });

/** Moves an order forward. Empty strings keep the stored checkout id and detail. */
export const setOrderStatus = (id: string, status: OrderStatus, checkoutId = "", detail = "") =>
  call("set_order_status", { id, status, checkout_id: checkoutId, detail });

/** Sets the status of order lines, each keyed `<orderId>:<lineIndex>`. */
export const setOrderLinesStatus = (keys: string[], status: OrderLineStatus, supplierOrderId = "", detail = "") =>
  call("set_order_lines_status", { keys, status, supplier_order_id: supplierOrderId, detail });

/**
 * Asks the backend to stop a sourcing run that is queued or running. Survives the page closing
 * (keepalive). Harmless on a backend without the reducer: the call is only refused.
 */
export const cancelRun = (runId: string) => call("cancel_run", { run_id: runId }, true);
