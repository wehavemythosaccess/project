import { SOURCER_DB, SOURCER_URL } from "../config";
import { sourcerToken } from "./auth";

// Stopping a run from the browser. Orders are created, priced and moved forward on the server only
// (POST /api/orders, /api/checkout and the Creem webhook); the browser never writes one.

/**
 * Asks the backend to stop a sourcing run that is queued or running; only the customer who
 * queued it may. Survives the page closing (keepalive), gives up after a few seconds and never
 * throws. Resolves true when the backend accepted it.
 */
export async function cancelRun(runId: string): Promise<boolean> {
  if (!SOURCER_URL) return false;
  try {
    const token = await sourcerToken();
    const res = await fetch(`${SOURCER_URL}/v1/database/${SOURCER_DB}/call/cancel_run`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({ run_id: runId }),
      signal: AbortSignal.timeout(3000),
      cache: "no-store",
      keepalive: true,
    });
    if (!res.ok) console.warn(`cancel_run failed (${res.status}): ${(await res.text().catch(() => "")).slice(0, 200)}`);
    return res.ok;
  } catch (error) {
    console.warn("cancel_run failed:", error instanceof Error ? error.message : error);
    return false;
  }
}
