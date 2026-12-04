import { eur0, pct } from "./format";
import {
  byWeek,
  lineStatus,
  lineTotal,
  rescueCost,
  spendBy,
  type Bucket,
  type LineStatus,
  type Order,
  type OrderLine,
  type Settings,
  type SupplierStats,
} from "./orders";

// Supplier advice and the consulting report for one supplier, built only from the order data.
// One rule set (recommendationsFor) feeds both the Advice page and the report. Customers appear
// by region, peers without their names.

export interface Recommendation {
  supplier: string;
  kind: "fix" | "opportunity";
  title: string;
  /** What in the data leads to it. */
  evidence: string;
  /** What the supplier should do. */
  action: string;
  /** Estimated value in EUR over the period of the data. */
  value: number;
  /** How `value` was computed, in plain words. */
  basis: string;
}

export interface SlippedLine {
  orderId: string;
  placedAt: number;
  part: string;
  qty: number;
  /** Where the customer is; the customer itself is not named. */
  region: string;
  delayDays: number;
  status: LineStatus;
  value: number;
  /** What the express reorder cost on top, 0 when the line was not rescued. */
  rescueCost: number;
}

export interface SupplierReport {
  stats: SupplierStats;
  /** 1 = best on-time share. */
  rank: number;
  of: number;
  /** Median of the other suppliers. */
  peerOnTime: number;
  peerLeadDays: number;
  fastestLeadDays: number;
  /** On-time share of everyone, best first; `you` marks this supplier, peers are lettered. */
  benchmark: { name: string; you: boolean; onTime: number; lines: number }[];
  byCategory: Bucket[];
  byRegion: Bucket[];
  /** Spend per week, oldest first. */
  weekly: number[];
  slipped: SlippedLine[];
  recommendations: Recommendation[];
  /** Sum of the recommendation values. */
  totalValue: number;
}

const median = (values: number[]) => {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

const sum = (lines: OrderLine[], value: (l: OrderLine) => number = lineTotal) => lines.reduce((total, l) => total + value(l), 0);

/** The supplier with the shortest lead time among those with enough lines to judge (all, if none has). */
function fastestOf(stats: SupplierStats[], settings: Settings): SupplierStats | undefined {
  const credible = stats.filter((s) => s.lines >= settings.minLines);
  return [...(credible.length ? credible : stats)].sort((a, b) => a.avgLeadDays - b.avgLeadDays)[0];
}

/** The rules: what one supplier should change, with an estimated value each, largest first. */
export function recommendationsFor(orders: Order[], stats: SupplierStats[], settings: Settings, supplier: string): Recommendation[] {
  const you = stats.find((s) => s.supplier === supplier);
  const fastest = fastestOf(stats, settings);
  if (!you || !fastest) return [];
  const ownLines = orders.flatMap((o) => o.lines.filter((l) => l.supplier === supplier));
  const own = orders.map((o) => ({ ...o, lines: o.lines.filter((l) => l.supplier === supplier) })).filter((o) => o.lines.length);
  const otherLines = orders.flatMap((o) => o.lines.filter((l) => l.supplier !== supplier).map((line) => ({ line, order: o })));
  const out: Recommendation[] = [];

  // 1. Dates that are not kept cost the lines customers reorder elsewhere.
  const rescued = ownLines.filter((l) => l.rescued);
  const belowTarget = you.onTime < settings.onTimeTarget / 100;
  if (you.lateLines > 0 && (belowTarget || rescued.length > 0)) {
    const days = Math.max(1, Math.ceil(you.avgDelayDays));
    out.push({
      supplier,
      kind: belowTarget ? "fix" : "opportunity",
      title: `Quote ${days} more day${days === 1 ? "" : "s"} on the parts that slip`,
      evidence:
        `${you.lateLines} of ${you.lines} lines missed their date, by ${you.avgDelayDays.toFixed(1)} days on average. ` +
        `Most affected: ${you.lateParts.slice(0, 3).join(", ")}.`,
      action:
        "Quote the longer date on these parts, or hold them closer to the customers. A kept date counts for more in our index than a short one.",
      value: sum(rescued),
      basis: `Value of the ${rescued.length} late lines customers reordered elsewhere by express.`,
    });
  }

  // 2. A lead-time gap loses the orders placed for speed.
  const gap = you.avgLeadDays - fastest.avgLeadDays;
  if (you !== fastest && gap >= 5) {
    const parts = new Set(ownLines.map((l) => l.part));
    const contested = otherLines.filter(({ line, order }) => order.mode !== "cheapest" && parts.has(line.part));
    const regions = spendBy(own, (o) => o.destination);
    out.push({
      supplier,
      kind: "opportunity",
      title: `A regional hub would cut ${Math.round(gap)} days`,
      evidence:
        `Lines ship${you.origin ? ` from ${you.origin}` : ""} in ${you.avgLeadDays.toFixed(1)} days on average; the fastest supplier needs ${fastest.avgLeadDays.toFixed(1)}. ` +
        `Your largest region is ${regions[0]?.name ?? "Europe"}.`,
      action: "Stock your most-ordered parts near that region. Orders placed as best or fastest would then consider you.",
      value: sum(contested.map((c) => c.line)),
      basis: `Spend on parts you also sell, in orders placed as best or fastest, that went to faster suppliers (${contested.length} lines).`,
    });
  }

  // 3. A reliable, fast supplier can take the express reorders others cause.
  const rescuedElsewhere = otherLines.filter(({ line }) => line.rescued).map((c) => c.line);
  if (you.onTime >= 0.95 && gap <= 2 && rescuedElsewhere.length) {
    out.push({
      supplier,
      kind: "opportunity",
      title: `${rescuedElsewhere.length} rescue orders are yours to win`,
      evidence:
        `${pct(you.onTime)} of your ${you.lines} lines arrived on time, and you deliver in ${you.avgLeadDays.toFixed(1)} days. ` +
        `Other suppliers slipped on ${rescuedElsewhere.length} lines that customers reordered by express.`,
      action: "Guarantee stock on the parts that slip most often. Our rescue rule then routes those reorders to you first.",
      value: sum(rescuedElsewhere, (l) => lineTotal(l) + rescueCost(l)),
      basis: "What customers paid for express reorders of other suppliers' late lines.",
    });
  }
  return out.sort((a, b) => b.value - a.value);
}

/** Advice for every supplier with at least `settings.minLines` lines, largest value first. */
export function supplierAdvice(orders: Order[], stats: SupplierStats[], settings: Settings): Recommendation[] {
  return stats
    .filter((s) => s.lines >= settings.minLines)
    .flatMap((s) => recommendationsFor(orders, stats, settings, s.supplier))
    .sort((a, b) => b.value - a.value);
}

export function supplierReport(orders: Order[], stats: SupplierStats[], settings: Settings, supplier: string, now: number): SupplierReport | null {
  const you = stats.find((s) => s.supplier === supplier);
  if (!you) return null;
  const others = stats.filter((s) => s !== you);
  const fastest = fastestOf(stats, settings) ?? you;
  const own = orders.map((o) => ({ ...o, lines: o.lines.filter((l) => l.supplier === supplier) })).filter((o) => o.lines.length);

  const slipped: SlippedLine[] = own
    .flatMap((order) =>
      order.lines
        .filter((l) => l.delayDays > 0)
        .map((l) => ({
          orderId: order.id,
          placedAt: order.placedAt,
          part: l.part,
          qty: l.qty,
          region: order.destination,
          delayDays: l.delayDays,
          status: lineStatus(l, order, now),
          value: lineTotal(l),
          rescueCost: l.rescued ? rescueCost(l) : 0,
        })),
    )
    .sort((a, b) => b.delayDays - a.delayDays);

  const recommendations = recommendationsFor(orders, stats, settings, supplier);
  const ranked = [...stats].sort((a, b) => b.onTime - a.onTime);
  let letter = 0;

  return {
    stats: you,
    rank: ranked.indexOf(you) + 1,
    of: stats.length,
    peerOnTime: median(others.map((s) => s.onTime)),
    peerLeadDays: median(others.map((s) => s.avgLeadDays)),
    fastestLeadDays: fastest.avgLeadDays,
    benchmark: ranked.map((s) => ({
      name: s === you ? s.supplier : `Peer ${"ABCDEFGHIJKLMNOPQRSTUVWXYZ"[letter++] ?? letter}`,
      you: s === you,
      onTime: s.onTime,
      lines: s.lines,
    })),
    byCategory: spendBy(own, (_, l) => l.category),
    byRegion: spendBy(own, (o) => o.destination),
    weekly: byWeek(own, now).map((week) => sum(week.flatMap((o) => o.lines))),
    slipped,
    recommendations,
    totalValue: recommendations.reduce((total, r) => total + r.value, 0),
  };
}

/** The report as plain text, to paste into an email to the supplier. `basis` says what data it covers. */
export function reportText(report: SupplierReport, basis: string): string {
  const s = report.stats;
  return [
    `Sourcery report for ${s.supplier}${s.origin ? ` (${s.origin})` : ""}`,
    `Based on ${s.lines} order lines. ${basis}`,
    "",
    "Where you stand",
    `- On time: ${pct(s.onTime)} of lines (peer median ${pct(report.peerOnTime)}), rank ${report.rank} of ${report.of}`,
    `- Lead time: ${s.avgLeadDays.toFixed(1)} days (peer median ${report.peerLeadDays.toFixed(1)}, fastest ${report.fastestLeadDays.toFixed(1)})`,
    `- Late lines: ${s.lateLines}, of which ${s.rescuedLines} were reordered elsewhere by express`,
    `- Order volume: ${eur0(s.spend)}`,
    "",
    "What we recommend",
    ...(report.recommendations.length
      ? report.recommendations.flatMap((r, i) => [
          `${i + 1}. ${r.title} (estimated ${eur0(r.value)})`,
          `   Why: ${r.evidence}`,
          `   Do: ${r.action}`,
          `   Estimate: ${r.basis}`,
        ])
      : ["Nothing to change: you are within target on every measure."]),
    "",
    "Peers are anonymous and customers are shown by region only.",
  ].join("\n");
}
