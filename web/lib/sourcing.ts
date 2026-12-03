import { fetchDoc, fetchRates, sourcerConfigured, startRun } from "./sourcer/client";
import { bomCsv, docLineFor, isFinished, pickLiveLines, plansFor, type Rates, type RunDoc } from "./sourcer/doc";
import type { BomLine, Mode, Offer, SourcedItem } from "./types";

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

/** Simulated offers for a line; also used server-side by the MCP tools (lib/agent/quote.ts). */
export function mockOffers(line: BomLine): Record<Mode, Offer> {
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

const POLL_MS = 3000;
const MAX_LIVE_LINES = Number(process.env.NEXT_PUBLIC_SOURCER_MAX_LINES) || 8;
// A run takes minutes. Past this, lines without a result keep simulated offers.
const TIMEOUT_MS = (Number(process.env.NEXT_PUBLIC_SOURCER_TIMEOUT_S) || 600) * 1000;

/**
 * Streams sourced items, one per BOM line, in the order they become available.
 *
 * With `NEXT_PUBLIC_SOURCER_URL` set, up to MAX_LIVE_LINES lines go through the real
 * sourcing run and come back with `source: "live"`; every other line, and any line the
 * run cannot price in time, gets simulated offers. Without it everything is simulated.
 */
export async function* sourceBom(
  lines: BomLine[],
  signal?: AbortSignal,
): AsyncGenerator<SourcedItem> {
  const mock = (line: BomLine): SourcedItem => ({ lineId: line.id, offers: mockOffers(line) });

  let live: BomLine[] = [];
  let runId = "";
  let rates: Rates = {};
  if (sourcerConfigured) {
    try {
      live = pickLiveLines(lines, MAX_LIVE_LINES);
      rates = await fetchRates(signal);
      runId = await startRun("board", bomCsv(live), signal);
    } catch (error) {
      if (signal?.aborted) return;
      console.warn("Sourcing backend unavailable, using simulated offers:", error);
      live = [];
    }
  }

  for (const line of lines) {
    if (live.includes(line)) continue;
    await sleep(MOCK_DELAY_MS);
    if (signal?.aborted) return;
    yield mock(line);
  }

  const pending = new Set(live);
  const deadline = Date.now() + TIMEOUT_MS;
  let doc: RunDoc | null = null;
  while (pending.size > 0 && Date.now() < deadline) {
    try {
      doc = await fetchDoc(runId, signal);
    } catch (error) {
      if (signal?.aborted) return;
      console.warn("Sourcing run could not be read, retrying:", error);
    }
    if (signal?.aborted) return;
    if (doc) {
      const finished = isFinished(doc);
      for (const line of [...pending]) {
        const found = docLineFor(doc, line);
        // A verdict other than OK is not final: broker offers and alternatives arrive after it.
        if (!found || !(finished || found.verdict?.verdict === "OK")) continue;
        const offers = plansFor(found, Date.now(), rates);
        if (!offers) continue;
        pending.delete(line);
        yield { lineId: line.id, source: "live", offers };
      }
      if (finished) break;
    }
    await sleep(POLL_MS);
    if (signal?.aborted) return;
  }

  for (const line of pending) yield mock(line);
}

/** Below this reliability a shipment is shown as late in the tracking view (mock rule). */
export const LATE_BELOW = 80;
