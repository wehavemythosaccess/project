import type { Mode } from "./types";

// Orders for the team dashboard. `getOrders` is the seam: today it returns
// generated sample orders plus the orders placed in the demo on this browser.
// A real backend replaces what happens inside it and keeps the shapes below.

export interface OrderLine {
  part: string;
  category: string;
  qty: number;
  supplier: string;
  /** Where the line ships from, e.g. "Shenzhen, CN". */
  origin: string;
  carrier: string;
  /** EUR per piece. */
  unitPrice: number;
  /** Days from order to the promised delivery. */
  leadDays: number;
  /** Days the line arrives (or is tracked to arrive) after the promise; 0 = on time. */
  delayDays: number;
  /** The late line was reordered by express. */
  rescued: boolean;
}

export interface Order {
  id: string;
  customer: string;
  board: string;
  destination: string;
  /** Epoch ms. */
  placedAt: number;
  mode: Mode;
  /** "sample" orders are generated; "demo" orders were placed in the demo on this browser. */
  source: "sample" | "demo" | "live";
  /** Order status in the sourcing database (placed, priced, paid, ordering, ordered, failed, cancelled); live orders only. */
  status?: string;
  /** Sourcing run the order was built from; live orders only. */
  runId?: string;
  lines: OrderLine[];
}

export type LineStatus = "delivered" | "on_track" | "late" | "rescued";

export const DAY = 86_400_000;
const STORE_KEY = "sourcery-orders";
const RESCUE_KEY = "sourcery-rescues";
const SETTINGS_KEY = "sourcery-settings";

/** Controls the team sets on the System page. */
export interface Settings {
  /** Sourcery margin on order volume, in percent. */
  marginPct: number;
  /** On-time share below which a supplier gets "fix" advice, in percent. */
  onTimeTarget: number;
  /** Suppliers with fewer lines than this get no advice. */
  minLines: number;
  /** The rescue rule reorders lines tracked this many days late or more. */
  autoRescueDays: number;
}

export const DEFAULT_SETTINGS: Settings = {
  marginPct: 8,
  onTimeTarget: 90,
  minLines: 8,
  autoRescueDays: 3,
};
/** What a rescue costs on top of the original line: express premium plus a flat courier fee. */
const RESCUE_PREMIUM = 0.38;
const RESCUE_FEE = 18;

export function lineStatus(line: OrderLine, order: Order, now: number): LineStatus {
  if (line.rescued) return "rescued";
  if (now >= order.placedAt + (line.leadDays + line.delayDays) * DAY) return "delivered";
  return line.delayDays > 0 ? "late" : "on_track";
}

export const lineTotal = (line: OrderLine) => line.unitPrice * line.qty;
export const rescueCost = (line: OrderLine) => lineTotal(line) * RESCUE_PREMIUM + RESCUE_FEE;
export const orderTotal = (order: Order) => order.lines.reduce((sum, l) => sum + lineTotal(l), 0);

// ---- Sample data -----------------------------------------------------------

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

// Fictional customers and boards, for the sample orders only.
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
/** Sample orders cover the last eight weeks. */
export const WEEKS = 8;
const SAMPLE_DAYS_AGO = [
  55, 52, 50, 48, 45, 43, 41, 38, 36, 34, 31, 29, 27, 24, 22, 20, 19, 17, 15, 14, 12, 10, 9, 8,
  6, 5, 4, 3, 2, 1,
];

function sampleOrders(now: number): Order[] {
  return SAMPLE_DAYS_AGO.map((daysAgo, index) => {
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
      source: "sample",
      lines,
    };
  });
}

// ---- Orders placed in the demo --------------------------------------------

function storedOrders(): Order[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORE_KEY) ?? "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/** Saves an order placed in the demo (replaces an earlier version with the same id). */
export function saveOrder(order: Order) {
  const others = storedOrders().filter((o) => o.id !== order.id);
  localStorage.setItem(STORE_KEY, JSON.stringify([...others, order].slice(-20)));
}

function storedSet(key: string): Set<string> {
  try {
    const parsed = JSON.parse(localStorage.getItem(key) ?? "[]");
    return new Set(Array.isArray(parsed) ? parsed : []);
  } catch {
    return new Set();
  }
}

/** Reorders late lines by express. Each key is `<order id>:<line index>`. */
export function rescueLines(keys: string[]) {
  localStorage.setItem(RESCUE_KEY, JSON.stringify([...storedSet(RESCUE_KEY), ...keys]));
}

/** All orders, newest first, with the rescues made from the dashboard applied. */
export async function getOrders(now: number): Promise<Order[]> {
  const rescues = storedSet(RESCUE_KEY);
  return [...storedOrders(), ...sampleOrders(now)]
    .map((order) => ({
      ...order,
      lines: order.lines.map((line, i) => ({
        ...line,
        category: line.category ?? "Other",
        rescued: line.rescued || (line.delayDays > 0 && rescues.has(`${order.id}:${i}`)),
      })),
    }))
    .sort((a, b) => b.placedAt - a.placedAt);
}

export function loadSettings(): Settings {
  try {
    return { ...DEFAULT_SETTINGS, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? "{}") };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export function saveSettings(settings: Settings) {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
}

/** Forgets demo orders, dashboard rescues and settings stored in this browser. */
export function resetLocalData() {
  for (const key of [STORE_KEY, RESCUE_KEY, SETTINGS_KEY]) localStorage.removeItem(key);
}

// ---- Analysis --------------------------------------------------------------

export interface SupplierStats {
  supplier: string;
  origin: string;
  lines: number;
  lateLines: number;
  rescuedLines: number;
  /** Share of lines that kept their promised date, 0..1. */
  onTime: number;
  avgLeadDays: number;
  /** Average delay of the late lines, in days. */
  avgDelayDays: number;
  spend: number;
  /** What customers paid to rescue this supplier's late lines. */
  rescueSpend: number;
  /** Late parts, most frequent first. */
  lateParts: string[];
}

export function supplierStats(orders: Order[]): SupplierStats[] {
  const groups = new Map<string, OrderLine[]>();
  for (const order of orders) {
    for (const line of order.lines) {
      groups.set(line.supplier, [...(groups.get(line.supplier) ?? []), line]);
    }
  }
  return [...groups.entries()]
    .map(([supplier, lines]) => {
      const late = lines.filter((l) => l.delayDays > 0);
      const rescued = late.filter((l) => l.rescued);
      const partCounts = new Map<string, number>();
      for (const l of late) partCounts.set(l.part, (partCounts.get(l.part) ?? 0) + 1);
      return {
        supplier,
        origin: lines[0].origin,
        lines: lines.length,
        lateLines: late.length,
        rescuedLines: rescued.length,
        onTime: 1 - late.length / lines.length,
        avgLeadDays: lines.reduce((s, l) => s + l.leadDays, 0) / lines.length,
        avgDelayDays: late.length ? late.reduce((s, l) => s + l.delayDays, 0) / late.length : 0,
        spend: lines.reduce((s, l) => s + lineTotal(l), 0),
        rescueSpend: rescued.reduce((s, l) => s + rescueCost(l), 0),
        lateParts: [...partCounts.entries()].sort((a, b) => b[1] - a[1]).map(([part]) => part),
      };
    })
    .sort((a, b) => b.onTime - a.onTime);
}

export interface Advice {
  supplier: string;
  kind: "fix" | "opportunity";
  headline: string;
  detail: string;
}

/** Rule-based advice for suppliers, derived only from the numbers in `stats`. */
export function supplierAdvice(stats: SupplierStats[], settings: Settings): Advice[] {
  const advice: Advice[] = [];
  const credible = stats.filter((s) => s.lines >= settings.minLines);
  const fastest = [...credible].sort((a, b) => a.avgLeadDays - b.avgLeadDays)[0];
  const rescuesTotal = stats.reduce((sum, s) => sum + s.rescuedLines, 0);
  const pct = (v: number) => `${Math.round(v * 100)}%`;
  const eur = (v: number) => `€${Math.round(v)}`;

  for (const s of credible) {
    if (s.onTime < settings.onTimeTarget / 100) {
      const parts = s.lateParts.slice(0, 3).join(", ");
      advice.push({
        supplier: s.supplier,
        kind: "fix",
        headline: `${s.lateLines} of ${s.lines} lines missed their date`,
        detail:
          `Late lines from ${s.origin} arrive ${s.avgDelayDays.toFixed(1)} days after the promise on average. ` +
          `Customers reordered ${s.rescuedLines} of them by express, which cost ${eur(s.rescueSpend)}. ` +
          `Most affected: ${parts}. Either quote ${Math.ceil(s.avgDelayDays)} more days on these parts, ` +
          `or hold them closer to the customers.`,
      });
    }
    if (fastest && s !== fastest && s.avgLeadDays - fastest.avgLeadDays >= 5) {
      advice.push({
        supplier: s.supplier,
        kind: "opportunity",
        headline: `A regional hub would cut ${Math.round(s.avgLeadDays - fastest.avgLeadDays)} days`,
        detail:
          `Orders ship from ${s.origin} in ${s.avgLeadDays.toFixed(1)} days on average, against ` +
          `${fastest.avgLeadDays.toFixed(1)} days for ${fastest.supplier}. All orders in this data are delivered in Europe, ` +
          `so stock in the EU would close most of that gap and keep the ${eur(s.spend)} of spend that currently accepts the wait.`,
      });
    }
    if (s.onTime >= 0.95 && rescuesTotal > 0 && s === fastest) {
      const rescueValue = stats.reduce((sum, x) => sum + x.rescueSpend, 0);
      advice.push({
        supplier: s.supplier,
        kind: "opportunity",
        headline: `${rescuesTotal} rescue orders are yours to win`,
        detail:
          `${pct(s.onTime)} of your ${s.lines} lines arrived on time. Customers spent ${eur(rescueValue)} on express ` +
          `reorders after other suppliers slipped. Guaranteed stock on the parts that slip most often would route those reorders to you.`,
      });
    }
  }
  return advice;
}

// ---- Money -----------------------------------------------------------------

export interface Economics {
  /** What customers ordered through Sourcery. */
  volume: number;
  /** Sourcery margin on that volume. */
  margin: number;
  /** Express reorders, which Sourcery pays for under the delivery guarantee. */
  rescueCost: number;
  net: number;
}

export function economics(orders: Order[], settings: Settings): Economics {
  const lines = orders.flatMap((o) => o.lines);
  const volume = lines.reduce((sum, l) => sum + lineTotal(l), 0);
  const margin = (volume * settings.marginPct) / 100;
  const cost = lines.filter((l) => l.rescued).reduce((sum, l) => sum + rescueCost(l), 0);
  return { volume, margin, rescueCost: cost, net: margin - cost };
}

export interface Bucket {
  name: string;
  value: number;
  lines: number;
}

/** Order volume grouped by any property of an order or line, largest first. */
export function spendBy(orders: Order[], key: (order: Order, line: OrderLine) => string): Bucket[] {
  const buckets = new Map<string, Bucket>();
  for (const order of orders) {
    for (const line of order.lines) {
      const name = key(order, line);
      const bucket = buckets.get(name) ?? { name, value: 0, lines: 0 };
      bucket.value += lineTotal(line);
      bucket.lines += 1;
      buckets.set(name, bucket);
    }
  }
  return [...buckets.values()].sort((a, b) => b.value - a.value);
}

/** Order volume per week, oldest first; `start` is the first day of each week (epoch ms). */
/** Orders grouped by the week they were placed in, oldest week first. */
export function byWeek(orders: Order[], now: number): Order[][] {
  return Array.from({ length: WEEKS }, (_, i) => {
    const end = now - (WEEKS - 1 - i) * 7 * DAY;
    return orders.filter((o) => o.placedAt > end - 7 * DAY && o.placedAt <= end);
  });
}

export function weeklySpend(orders: Order[], now: number) {
  return Array.from({ length: WEEKS }, (_, i) => {
    const end = now - (WEEKS - 1 - i) * 7 * DAY;
    const start = end - 7 * DAY;
    const inWeek = orders.filter((o) => o.placedAt > start && o.placedAt <= end);
    return { start, orders: inWeek.length, value: inWeek.reduce((sum, o) => sum + orderTotal(o), 0) };
  });
}

export interface LateLine {
  key: string;
  order: Order;
  line: OrderLine;
}

/** Lines tracked late that have not arrived and have not been rescued, worst first. */
export function lateLines(orders: Order[], now: number): LateLine[] {
  return orders
    .flatMap((order) =>
      order.lines.map((line, i) => ({ key: `${order.id}:${i}`, order, line })),
    )
    .filter(({ order, line }) => lineStatus(line, order, now) === "late")
    .sort((a, b) => b.line.delayDays - a.line.delayDays);
}
