import type { Rates, RunDoc } from "./doc";

// HTTP calls to the sourcing backend (SpacetimeDB module `sourcer`). Both endpoints are
// anonymous. Polling the document route needs no generated bindings; a WebSocket
// subscription can replace `fetchDoc` later without touching the callers.

const BASE = process.env.NEXT_PUBLIC_SOURCER_URL?.replace(/\/$/, "");
const DB = process.env.NEXT_PUBLIC_SOURCER_DB || "sourcer";

/** False when no backend is configured: the demo then runs on simulated offers. */
export const sourcerConfigured = Boolean(BASE);

/** Queues a run for the CSV and returns its id. */
export async function startRun(bomName: string, csv: string, signal?: AbortSignal): Promise<string> {
  const runId = crypto.randomUUID();
  const res = await fetch(`${BASE}/v1/database/${DB}/call/upload_bom_csv`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    // One board, and the backend's single EU delivery profile.
    body: JSON.stringify({ run_id: runId, bom_name: bomName, csv, build_qty: 1, destination: "FI" }),
    signal,
  });
  if (!res.ok) throw new Error(`Sourcing run was not accepted (${res.status})`);
  return runId;
}

/** The run document as it stands right now. */
export async function fetchDoc(runId: string, signal?: AbortSignal): Promise<RunDoc> {
  const res = await fetch(`${BASE}/v1/database/${DB}/route/doc-live?run=${encodeURIComponent(runId)}`, { signal });
  if (!res.ok) throw new Error(`Sourcing run could not be read (${res.status})`);
  return res.json();
}

/** Today's ECB reference rates as EUR per unit of currency, via our own /api/fx. */
export async function fetchRates(signal?: AbortSignal): Promise<Rates> {
  const res = await fetch("/api/fx", { signal });
  if (!res.ok) return {};
  return (await res.json()).eurPer ?? {};
}
