import { fetchRates, RunNotFoundError, sourcerConfigured, watchRun } from "./sourcer/client";
import { bomCsv, docLineFor, isFinished, pickLiveLines, plansFor, runProgressOf, type Rates } from "./sourcer/doc";
import type { BomLine, Mode, Offer, RunProgress, SourcedItem } from "./types";

export type { LineProgress, RunProgress } from "./types";

// The sourcing stream behind the demo. Real offers come from the sourcing backend
// (./sourcer); everything else is simulated here. Keep the signature of `sourceBom`.
// The UI only relies on: items arrive one at a time, one per BOM line.

const MOCK_DELAY_MS = 150;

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

function mockOffers(line: BomLine): Record<Mode, Offer> {
  const base = basePrice(line);
  const eu = rnd(line.id, "eu") < 0.5;
  return {
    cheapest: {
      supplier: "LCSC",
      origin: "Shenzhen, CN",
      carrier: "Standard air",
      unitPrice: base * 0.62,
      leadDays: 9 + Math.floor(rnd(line.id, "c-days") * 8),
      reliability: 58 + Math.floor(rnd(line.id, "c-rel") * 35),
    },
    best: {
      supplier: eu ? "TME" : "DigiKey",
      origin: eu ? "Łódź, PL" : "Thief River Falls, US",
      carrier: "Priority",
      unitPrice: base,
      leadDays: 4 + Math.floor(rnd(line.id, "b-days") * 3),
      reliability: 76 + Math.floor(rnd(line.id, "b-rel") * 23),
    },
    fastest: {
      supplier: "Mouser",
      origin: "Mansfield, US",
      carrier: "DHL Express",
      unitPrice: base * 1.38,
      leadDays: 1 + Math.floor(rnd(line.id, "f-days") * 2),
      reliability: 93 + Math.floor(rnd(line.id, "f-rel") * 7),
    },
  };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// A run takes minutes. Past this, lines without a result keep simulated offers.
// A whole board takes far longer than a few lines; a run that stops changing ends after the idle limit.
const TIMEOUT_MS = (Number(process.env.NEXT_PUBLIC_SOURCER_TIMEOUT_S) || 3600) * 1000;

/**
 * Streams sourced items, one per BOM line, in the order they become available.
 *
 * With `NEXT_PUBLIC_SOURCER_URL` set, every line with a value goes into one real sourcing run,
 * whose rows arrive over a SpacetimeDB subscription. A line comes back with `source: "live"` as
 * soon as it has a priced offer in stock, `provisional` until its verdict is OK or the run ended,
 * and again whenever its plans change. `options.onProgress` gets the run's state on every change.
 * Lines without a value, and any line the run cannot price, end with simulated offers
 * (`source: "simulated"`). Without the backend everything is simulated.
 *
 * Unless `options.live` is true, the sourcing backend is never contacted and every line gets
 * simulated offers, as when it is not configured.
 *
 * `options.runId` names the run; with `options.resume` the stream re-attaches to that existing
 * run instead of starting a new (paid) one, and reports `missing` when the backend has no such run.
 * A run that ended cancelled or missing gets no simulated offers for its unpriced lines.
 */
export async function* sourceBom(
  lines: BomLine[],
  signal?: AbortSignal,
  options?: { live?: boolean; onProgress?: (p: RunProgress) => void; runId?: string; resume?: boolean },
): AsyncGenerator<SourcedItem> {
  const isLive = Boolean(options?.live && sourcerConfigured);
  const mock = (line: BomLine): SourcedItem =>
    isLive ? { lineId: line.id, source: "simulated", offers: mockOffers(line) } : { lineId: line.id, offers: mockOffers(line) };

  const live = isLive ? pickLiveLines(lines) : [];
  for (const line of lines) {
    if (live.includes(line)) continue;
    if (!isLive) await sleep(MOCK_DELAY_MS);
    if (signal?.aborted) return;
    yield mock(line);
  }
  if (live.length === 0) return;

  let startedAt = Date.now();
  const report = (p: RunProgress) => {
    if (!signal?.aborted) options?.onProgress?.(p);
  };
  report(runProgressOf(null, live, { runId: options?.runId, startedAt, status: "connecting" }));
  const sent = new Map<string, string>(); // line id -> offers last yielded, as JSON
  let last: RunProgress | null = null;
  try {
    const rates: Rates = await fetchRates(signal);
    const watch = watchRun("board", bomCsv(live), Date.now() + TIMEOUT_MS, signal, {
      runId: options?.runId,
      resume: options?.resume,
    });
    for await (const { runId, doc, queueAhead, createdAt, queries } of watch) {
      if (options?.resume) startedAt = createdAt;
      last = runProgressOf(doc, live, { runId, startedAt, queueAhead, queries, rates });
      report(last);
      const finished = isFinished(doc);
      for (const line of live) {
        const found = docLineFor(doc, line);
        if (!found) continue;
        const offers = plansFor(found, Date.now(), rates);
        if (!offers) continue;
        // A verdict other than OK is not final: broker offers and alternatives arrive after it.
        const provisional = !(finished || found.verdict?.verdict === "OK");
        const key = JSON.stringify([offers, provisional]);
        if (sent.get(line.id) === key) continue;
        sent.set(line.id, key);
        yield { lineId: line.id, source: "live", runId, provisional, offers };
      }
    }
  } catch (error) {
    if (signal?.aborted) return;
    if (error instanceof RunNotFoundError) {
      report(runProgressOf(null, live, { runId: options?.runId, startedAt, status: "missing" }));
      return;
    }
    console.warn("Sourcing backend unavailable, using simulated offers:", error);
    report(last ? { ...last, status: "unreachable" } : runProgressOf(null, live, { startedAt, status: "unreachable" }));
  }
  if (signal?.aborted || last?.status === "cancelled") return;
  for (const line of live) {
    if (!sent.has(line.id)) yield mock(line);
  }
}

/** Below this reliability a shipment is shown as late in the tracking view (mock rule). */
export const LATE_BELOW = 80;
