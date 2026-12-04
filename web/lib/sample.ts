import { DAY } from "./format";
import type { Order, OrderLine } from "./orders";
import type { Mode } from "./types";

// Example orders for the public example control center (/example) and the landing page.
// Fictional customers, generated from a fixed seed, so every visitor sees the same data.

function seeded(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SUPPLIERS = {
  LCSC: { origin: "Shenzhen, CN", carrier: "Standard air", lead: [9, 16], late: 0.08, delay: [2, 9], price: 0.62 },
  DigiKey: { origin: "Thief River Falls, US", carrier: "Priority", lead: [4, 6], late: 0.03, delay: [1, 3], price: 1 },
  TME: { origin: "Łódź, PL", carrier: "Priority", lead: [3, 5], late: 0.04, delay: [1, 4], price: 1.04 },
  Mouser: { origin: "Mansfield, US", carrier: "DHL Express", lead: [1, 3], late: 0.01, delay: [1, 1], price: 1.38 },
} as const;
type SupplierName = keyof typeof SUPPLIERS;

const MODE_MIX: Record<Mode, SupplierName[]> = {
  cheapest: ["LCSC", "LCSC", "LCSC", "LCSC", "TME"],
  best: ["DigiKey", "TME", "TME", "DigiKey", "LCSC"],
  fastest: ["Mouser", "Mouser", "Mouser", "DigiKey"],
};

const PARTS: [string, number, string][] = [
  ["100nF 0201", 0.012, "Passives"],
  ["10k 0201", 0.006, "Passives"],
  ["1uF 0402", 0.02, "Passives"],
  ["22uF 2220", 0.31, "Passives"],
  ["CSD88599Q5DC", 2.9, "Power"],
  ["TMS320F28388D", 21.4, "ICs"],
  ["DF13 5-pin", 0.84, "Connectors"],
  ["MPM3804GG-Z", 3.6, "Power"],
  ["BMI088", 5.2, "Sensors"],
  ["TPD6E05U06", 0.44, "ICs"],
  ["74LVC2G17", 0.21, "ICs"],
  ["XT30PW-M", 0.92, "Connectors"],
  ["SK6805 1515", 0.17, "ICs"],
  ["THVD2450", 2.3, "ICs"],
  ["0.005R shunt", 0.58, "Passives"],
  ["ECS-TXO-2016", 1.7, "ICs"],
];

// Fictional customers and boards.
const CUSTOMERS: [string, string, string][] = [
  ["Atlas Robotics", "Zürich, CH", "Motor driver rev C"],
  ["Kestrel Aerial", "Munich, DE", "Flight controller"],
  ["Halden Motion", "Oslo, NO", "Gripper controller"],
  ["Nordlys Labs", "Copenhagen, DK", "IMU carrier"],
  ["Ferro Arm", "Lyon, FR", "Power stage"],
];

/**
 * Switzerland and Norway are outside the EU customs union: lines that do not travel by
 * express take longer to clear and slip more often. Express carriers clear customs themselves.
 */
const BORDER: Record<string, { extraDays: number; lateFactor: number }> = {
  "Zürich, CH": { extraDays: 2, lateFactor: 1.5 },
  "Oslo, NO": { extraDays: 3, lateFactor: 1.7 },
};

const MODES: Mode[] = ["cheapest", "best", "fastest"];
const DAYS_AGO = [
  55, 52, 50, 48, 45, 43, 41, 38, 36, 34, 31, 29, 27, 24, 22, 20, 19, 17, 15, 14, 12, 10, 9, 8,
  6, 5, 4, 3, 2, 1,
];

/** Thirty example orders over the last eight weeks, newest first. */
export function sampleOrders(now: number): Order[] {
  return DAYS_AGO.map((daysAgo, index): Order => {
    const rnd = seeded(1000 + daysAgo * 7);
    const between = ([lo, hi]: readonly [number, number]) => lo + Math.floor(rnd() * (hi - lo + 1));
    const [customer, destination, board] = CUSTOMERS[index % CUSTOMERS.length];
    const mode = MODES[Math.floor(rnd() * MODES.length)];
    const lines: OrderLine[] = [];
    const count = 7 + Math.floor(rnd() * 9);
    for (let i = 0; i < count; i++) {
      const [part, base, category] = PARTS[Math.floor(rnd() * PARTS.length)];
      const name = MODE_MIX[mode][Math.floor(rnd() * MODE_MIX[mode].length)];
      const supplier = SUPPLIERS[name];
      const border = supplier.carrier === "DHL Express" ? undefined : BORDER[destination];
      const late = rnd() < supplier.late * (border?.lateFactor ?? 1);
      lines.push({
        index: i,
        part,
        category,
        qty: base > 1 ? 1 + Math.floor(rnd() * 8) : 10 + Math.floor(rnd() * 190),
        supplier: name,
        origin: supplier.origin,
        carrier: supplier.carrier,
        unitPrice: base * supplier.price,
        leadDays: between(supplier.lead) + (border?.extraDays ?? 0),
        delayDays: late ? between(supplier.delay) : 0,
        rescued: late && rnd() < 0.4,
      });
    }
    return {
      id: `SO-${String(1042 + index).padStart(4, "0")}`,
      customer,
      board,
      destination,
      placedAt: now - daysAgo * DAY,
      mode,
      source: "example",
      lines,
    };
  }).sort((a, b) => b.placedAt - a.placedAt);
}
