import type { BomLine, Mode, Offer, SourcedItem } from "./types";

// Simulated offers for the landing page's example. Nothing here talks to a server.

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
