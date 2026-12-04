import { NO_CREDITS } from "./credits";
import { fetchRates, RunNotFoundError, sourcerConfigured, watchRun } from "./sourcer/client";
import { bomCsv, docLineFor, pickLiveLines, runProgressOf, type Rates } from "./sourcer/doc";
import { isFinal, plansFor } from "./sourcer/pricing";
import type { BomLine, Mode, Offer, RunProgress, SourcedItem } from "./types";

export type { LineProgress, RunProgress } from "./types";

// The two sources of offers: a real sourcing run (`sourceBom`, the order page) and the landing
// page's simulation (`simulateBom`, never ordered). Both stream one item per priced BOM line.

// A run takes minutes; a whole board far longer than a few lines. A run that stops changing ends
// after the idle limit in ./sourcer/client.ts.
const TIMEOUT_MS = (Number(process.env.NEXT_PUBLIC_SOURCER_TIMEOUT_S) || 3600) * 1000;

/**
 * Streams the offers of a real sourcing run, one item per BOM line as soon as its line has a
 * priced offer in stock, and again whenever its plans change. An item is `provisional` until the
 * line's verdict is OK or the run ended. Lines without a value are not sent, and lines the run
 * cannot price never get an item: nothing is invented. `options.onProgress` gets the run's state
 * on every change; without a configured backend it reports `unreachable` and yields nothing.
 *
 * A new run builds `options.buildQty` boards (default 1; each part is bought once for all of them) and is
 * delivered to `options.destination`. `options.runId` names the run; with
 * `options.resume` the stream re-attaches to that existing run instead of starting a new (paid)
 * one, and reports `missing` when the backend has no such run. A new run costs credits per line; without
 * one the backend refuses it and the stream reports `no_credits`.
 */
export async function* sourceBom(
  lines: BomLine[],
  signal: AbortSignal | undefined,
  options: { destination: string; buildQty?: number; onProgress?: (p: RunProgress) => void; runId?: string; resume?: boolean },
): AsyncGenerator<SourcedItem> {
  const live = pickLiveLines(lines);
  let startedAt = Date.now();
  const report = (p: RunProgress) => {
    if (!signal?.aborted) options.onProgress?.(p);
  };
  if (!sourcerConfigured || live.length === 0) {
    report(runProgressOf(null, live, { runId: options.runId, startedAt, status: sourcerConfigured ? "complete" : "unreachable" }));
    return;
  }
  report(runProgressOf(null, live, { runId: options.runId, startedAt, status: "connecting" }));
  const sent = new Map<string, string>(); // line id -> offers last yielded, as JSON
  let last: RunProgress | null = null;
  try {
    const rates: Rates = await fetchRates(signal);
    const watch = watchRun("board", bomCsv(live), Date.now() + TIMEOUT_MS, signal, {
      destination: options.destination,
      buildQty: options.buildQty,
      runId: options.runId,
      resume: options.resume,
      // Back to "connecting" until the replayed rows arrive; the next document clears it.
      onReconnecting: () =>
        report(last ? { ...last, status: "connecting" } : runProgressOf(null, live, { runId: options.runId, startedAt, status: "connecting" })),
    });
    for await (const { runId, doc, queueAhead, createdAt, queries } of watch) {
      if (options.resume) startedAt = createdAt;
      last = runProgressOf(doc, live, { runId, startedAt, queueAhead, queries, rates });
      report(last);
      for (const line of live) {
        const found = docLineFor(doc, line);
        if (!found) continue;
        const offers = plansFor(found, Date.now(), rates);
        if (!offers) continue;
        const provisional = !isFinal(found, doc.run.status);
        const key = JSON.stringify([offers, provisional]);
        if (sent.get(line.id) === key) continue;
        sent.set(line.id, key);
        yield { lineId: line.id, runId, runLineId: found.line_id, provisional, offers };
      }
    }
  } catch (error) {
    if (signal?.aborted) return;
    if (error instanceof RunNotFoundError) {
      report(runProgressOf(null, live, { runId: options.runId, startedAt, status: "missing" }));
      return;
    }
    // The backend refused to queue the run: the customer has no credit left (nothing was charged).
    if (error instanceof Error && error.message.includes(NO_CREDITS)) {
      report(runProgressOf(null, live, { runId: options.runId, startedAt, status: "no_credits" }));
      return;
    }
    console.warn("Sourcing backend unavailable:", error);
    report(last ? { ...last, status: "unreachable" } : runProgressOf(null, live, { startedAt, status: "unreachable" }));
  }
}

// ---- the landing page's simulation ------------------------------------------------------

const SIMULATED_DELAY_MS = 150;

function rnd(key: string, salt: string): number {
  let x = 2166136261;
  for (const ch of key + "|" + salt) {
    x ^= ch.charCodeAt(0);
    x = Math.imul(x, 16777619);
  }
  return (x >>> 0) / 4294967296;
}

function basePrice(line: BomLine): number {
  const r = rnd(line.id, "price");
  const big = /1210|2220|1812|2512/.test(line.pkg) ? 8 : 1;
  switch (line.category) {
    case "Capacitor":
      return (0.004 + r * 0.03) * big;
    case "Resistor":
      return (0.002 + r * 0.01) * big;
    case "Inductor":
      return 0.08 + r * 0.4;
    case "Diode":
      return 0.05 + r * 0.3;
    case "IC":
      return 0.6 + r * 9;
    case "Connector":
      return 0.3 + r * 2.2;
    case "Transistor":
      return 1.5 + r * 3;
    default:
      return 0.2 + r;
  }
}

function simulatedOffers(line: BomLine): Record<Mode, Offer> {
  const base = basePrice(line);
  const eu = rnd(line.id, "eu") < 0.5;
  const offer = (supplier: string, origin: string, carrier: string, unitPrice: number, leadDays: number): Offer => ({
    supplier, origin, carrier, broker: false, unitPrice, leadDays, buyQty: line.qty, needQty: line.qty, total: unitPrice * line.qty,
  });
  return {
    cheapest: offer("LCSC", "CN", "Standard air", base * 0.62, 9 + Math.floor(rnd(line.id, "c-days") * 8)),
    best: offer(eu ? "TME" : "DigiKey", eu ? "PL" : "US", "Priority", base, 4 + Math.floor(rnd(line.id, "b-days") * 3)),
    fastest: offer("Mouser", "US", "Express", base * 1.38, 1 + Math.floor(rnd(line.id, "f-days") * 2)),
  };
}

/** Simulated offers for every line, one at a time: the landing page's example only. */
export async function* simulateBom(lines: BomLine[], signal?: AbortSignal): AsyncGenerator<SourcedItem> {
  for (const line of lines) {
    await new Promise((resolve) => setTimeout(resolve, SIMULATED_DELAY_MS));
    if (signal?.aborted) return;
    yield { lineId: line.id, offers: simulatedOffers(line) };
  }
}
