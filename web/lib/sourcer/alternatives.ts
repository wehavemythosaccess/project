import { SOURCER_DB, SOURCER_URL } from "../config";
import type { LineProgress } from "../types";
import { sourcerToken } from "./auth";

// Alternatives on request (sourcer-backend/CONTRACT.md, "Alternatives on request"): after a run, its
// owner asks the backend to search alternatives for the lines that have none yet. The worker runs
// only the alternatives phase for them; the run document shows each line's `alt_search` meanwhile.

/** Run line ids of the lines that can still get alternatives. */
export const altEligibleIds = (lines: Iterable<LineProgress | undefined>) => [
  ...new Set([...lines].filter((lp) => lp?.altEligible && lp.runLineId != null).map((lp) => lp!.runLineId!)),
];

/** True while an alternatives request waits or runs for the line. */
export const altSearching = (lp?: LineProgress) => lp?.altSearch === "queued" || lp?.altSearch === "running";

/**
 * Asks for alternatives for these lines of the run (`request_alternatives`); only the customer who
 * queued the run may. The backend ignores the call while a request of the run is pending, and when
 * none of the lines can get alternatives. Resolves to an error message, or null when it was accepted.
 */
export async function requestAlternatives(runId: string, lineIds: number[]): Promise<string | null> {
  if (!SOURCER_URL) return "The sourcing backend is not configured.";
  try {
    const token = await sourcerToken();
    const res = await fetch(`${SOURCER_URL}/v1/database/${SOURCER_DB}/call/request_alternatives`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({ run_id: runId, line_ids: lineIds }),
      signal: AbortSignal.timeout(10_000),
      cache: "no-store",
    });
    if (res.ok) return null;
    const text = (await res.text().catch(() => "")).slice(0, 200);
    console.warn(`request_alternatives failed (${res.status}): ${text}`);
    return text || `The backend refused the request (${res.status}).`;
  } catch (error) {
    console.warn("request_alternatives failed:", error instanceof Error ? error.message : error);
    return "The sourcing backend could not be reached.";
  }
}
