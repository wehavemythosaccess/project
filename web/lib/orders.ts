import { countryName } from "./countries";
import { DAY } from "./format";
import type { OrderJson } from "./sourcer/server";
import type { Mode } from "./types";

// Orders as the control center reads them, from either source:
//   "live"     real orders of the sourcing backend (GET /api/admin/orders), converted by fromOrderJson,
//   "example"  the fictional orders of lib/sample.ts, shown on /example and the landing page.
// The analysis below (supplier stats, money, tracking) works the same on both.

export { DAY };

export interface OrderLine {
  /** Line index within the order; rescue keys are `<order id>:<index>`. */
  index: number;
  part: string;
  category: string;
  qty: number;
  supplier: string;
  /** Where the line ships from, e.g. "Shenzhen, CN"; empty when unknown. */
  origin: string;
  /** Empty for live orders: no carrier tracking yet. */
  carrier: string;
  /** EUR per piece. */
  unitPrice: number;
  /** Days from order to the promised delivery. */
  leadDays: number;
  /** Days the line is (or was) past its promised date; 0 = on time. */
  delayDays: number;
  /** The late line was reordered by express. */
  rescued: boolean;
  /** Live lines: the backend's line status (pending, ordered, delivered, skipped, failed). */
  state?: string;
  /** Live lines: the supplier's order number of the part. */
  supplierPn?: string;
}

export interface Order {
  id: string;
  customer: string;
  board: string;
  destination: string;
  /** Epoch ms. */
  placedAt: number;
  mode: Mode | string;
  source: "example" | "live";
  /** Live orders: placed, priced, paid, ordering, ordered, failed, cancelled. */
  status?: string;
  /** Live orders: the sourcing run the order was built from. */
  runId?: string;
  /** Live orders: the customer's account id. */
  ownerId?: string;
  lines: OrderLine[];
}

export type LineStatus = "delivered" | "on_track" | "late" | "rescued" | "pending" | "dropped";

/** Order statuses that mean the customer paid and the parts are being bought or on their way. */
export const PAID_STATUSES = ["paid", "ordering", "ordered"];
const CLOSED_LINES = ["delivered", "skipped", "failed"];

/** Orders that count in stats, money, spending and supplier reports: paid or later. Example orders always count. */
export const counts = (order: Order) => order.source === "example" || PAID_STATUSES.includes(order.status ?? "");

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
export const RESCUE_PREMIUM = 0.38;
export const RESCUE_FEE = 18;

/** Charts cover the last eight weeks. */
export const WEEKS = 8;

export const lineKey = (order: Order, line: OrderLine) => `${order.id}:${line.index}`;

export function lineStatus(line: OrderLine, order: Order, now: number): LineStatus {
  if (line.rescued) return "rescued";
  if (line.state !== undefined) {
    if (line.state === "delivered") return "delivered";
    if (line.state === "skipped" || line.state === "failed") return "dropped";
    if (order.status === "cancelled" || order.status === "failed") return "dropped";
    if (!PAID_STATUSES.includes(order.status ?? "")) return "pending";
    return line.delayDays > 0 ? "late" : "on_track";
  }
  if (now >= order.placedAt + (line.leadDays + line.delayDays) * DAY) return "delivered";
  return line.delayDays > 0 ? "late" : "on_track";
}

/** True while the line still has to arrive. */
export const isOpen = (status: LineStatus) => status === "on_track" || status === "late";

export const lineTotal = (line: OrderLine) => line.unitPrice * line.qty;
export const rescueCost = (line: OrderLine) => lineTotal(line) * RESCUE_PREMIUM + RESCUE_FEE;
export const orderTotal = (order: Order) => order.lines.reduce((sum, l) => sum + lineTotal(l), 0);

/** The date the order is complete by (epoch ms), or null without lines. */
export function completeBy(order: Order): number | null {
  if (!order.lines.length) return null;
  return Math.max(...order.lines.map((l) => order.placedAt + (l.leadDays + l.delayDays) * DAY));
}

// ---- Live orders --------------------------------------------------------------------------

/**
 * A backend order as the control center shows it. A line of a paid order that has not arrived
 * (nor been skipped or failed) is late by the whole days past `placed_at + lead_days`.
 */
export function fromOrderJson(o: OrderJson, customer: string, rescued: Set<string>, now: number): Order {
  const placedAt = Date.parse(o.placed_at) || 0;
  const paid = PAID_STATUSES.includes(o.status);
  return {
    id: o.id,
    customer,
    board: o.board,
    destination: o.destination ? countryName(o.destination) : "",
    placedAt,
    mode: o.mode,
    source: "live",
    status: o.status,
    runId: o.run_id,
    ownerId: o.owner_id,
    lines: o.lines.map((l) => {
      const open = paid && !CLOSED_LINES.includes(l.status);
      const due = placedAt + l.lead_days * DAY;
      return {
        index: l.line_index,
        part: l.part || l.mpn,
        category: l.category || "Other",
        qty: l.qty,
        supplier: l.supplier || "Unknown",
        supplierPn: l.supplier_pn,
        origin: l.origin,
        carrier: "",
        unitPrice: l.unit_price_eur,
        leadDays: l.lead_days,
        delayDays: open ? Math.max(0, Math.floor((now - due) / DAY)) : 0,
        rescued: rescued.has(`${o.id}:${l.line_index}`),
        state: l.status,
      };
    }),
  };
}

// ---- Analysis -----------------------------------------------------------------------------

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
    for (const line of order.lines) groups.set(line.supplier, [...(groups.get(line.supplier) ?? []), line]);
  }
  return [...groups.entries()]
    .map(([supplier, lines]) => {
      const late = lines.filter((l) => l.delayDays > 0);
      const rescued = lines.filter((l) => l.rescued);
      const partCounts = new Map<string, number>();
      for (const l of late) partCounts.set(l.part, (partCounts.get(l.part) ?? 0) + 1);
      return {
        supplier,
        origin: lines.find((l) => l.origin)?.origin ?? "",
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

// ---- Money --------------------------------------------------------------------------------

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
      const name = key(order, line) || "Unknown";
      const bucket = buckets.get(name) ?? { name, value: 0, lines: 0 };
      bucket.value += lineTotal(line);
      bucket.lines += 1;
      buckets.set(name, bucket);
    }
  }
  return [...buckets.values()].sort((a, b) => b.value - a.value);
}

/** Orders grouped by the week they were placed in, oldest week first. */
export function byWeek(orders: Order[], now: number): Order[][] {
  return Array.from({ length: WEEKS }, (_, i) => {
    const end = now - (WEEKS - 1 - i) * 7 * DAY;
    return orders.filter((o) => o.placedAt > end - 7 * DAY && o.placedAt <= end);
  });
}

/** Order volume per week, oldest first; `start` is the first day of each week (epoch ms). */
export function weeklySpend(orders: Order[], now: number) {
  return byWeek(orders, now).map((inWeek, i) => ({
    start: now - (WEEKS - i) * 7 * DAY,
    orders: inWeek.length,
    value: inWeek.reduce((sum, o) => sum + orderTotal(o), 0),
  }));
}

export interface LateLine {
  key: string;
  order: Order;
  line: OrderLine;
}

/** Lines tracked late that have not arrived and have not been rescued, worst first. */
export function lateLines(orders: Order[], now: number): LateLine[] {
  return orders
    .flatMap((order) => order.lines.map((line) => ({ key: lineKey(order, line), order, line })))
    .filter(({ order, line }) => lineStatus(line, order, now) === "late")
    .sort((a, b) => b.line.delayDays - a.line.delayDays);
}
