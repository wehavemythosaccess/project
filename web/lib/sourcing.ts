import type { BomLine, Mode, Offer, SourcedItem } from "./types";

// MOCK. This file is the seam for the real integrations (Keenable, distributor
// APIs). Keep the signature of `sourceBom`; replace what happens inside it.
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

/** Streams sourced items, one per BOM line, in the order they become available. */
export async function* sourceBom(
  lines: BomLine[],
  signal?: AbortSignal,
): AsyncGenerator<SourcedItem> {
  for (const line of lines) {
    await new Promise((resolve) => setTimeout(resolve, MOCK_DELAY_MS));
    if (signal?.aborted) return;
    yield { lineId: line.id, offers: mockOffers(line) };
  }
}

/** Below this reliability a shipment is shown as late in the tracking view (mock rule). */
export const LATE_BELOW = 80;
