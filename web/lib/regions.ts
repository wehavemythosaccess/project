import { lineTotal, rescueCost, type Order } from "./orders";

// Where a supplier's orders go and how they do there: the data behind the supplier map.
// A region is the customer's city. Everything is computed from the orders alone.

/** [latitude, longitude] of the customer cities in the sample orders and the demo. */
const PLACES: Record<string, [number, number]> = {
  "Zürich, CH": [47.38, 8.54],
  "Zurich, CH": [47.38, 8.54],
  "Munich, DE": [48.14, 11.58],
  "Oslo, NO": [59.91, 10.75],
  "Copenhagen, DK": [55.68, 12.57],
  "Lyon, FR": [45.76, 4.84],
};

/** Logistics cities a supply center could go to. */
const CENTERS: [name: string, lat: number, lon: number][] = [
  ["Rotterdam, NL", 51.92, 4.48],
  ["Frankfurt, DE", 50.11, 8.68],
  ["Hamburg, DE", 53.55, 9.99],
  ["Leipzig, DE", 51.34, 12.37],
  ["Milan, IT", 45.46, 9.19],
];

/** Where suppliers ship from, when that is on the map. */
export const ORIGINS: Record<string, [number, number]> = {
  "Łódź, PL": [51.76, 19.46],
};

/** Ground delivery from a center: one day to pick and pack, then 600 km a day. */
const KM_PER_DAY = 600;
/** A center is suggested only when it saves at least this many days on average. */
const MIN_DAYS_SAVED = 3;

export interface RegionView {
  name: string;
  lat: number;
  lon: number;
  lines: number;
  spend: number;
  /** Average days from order to arrival, delays included. */
  days: number;
  /** Share of lines that missed their date, 0..1. */
  lateShare: number;
  /** What customers paid above the cheapest offer for the same parts, express reorders included; 0.2 = 20% more. */
  premium: number;
}

export interface CenterPlan {
  name: string;
  lat: number;
  lon: number;
  /** Distance to the farthest region it serves, in km. */
  reachKm: number;
  regions: { name: string; km: number; daysNow: number; daysWith: number }[];
  /** Days saved per order line, averaged over all lines. */
  daysSaved: number;
  /** Order volume of the regions it serves. */
  spend: number;
}

export function distanceKm(lat1: number, lon1: number, lat2: number, lon2: number) {
  const rad = Math.PI / 180;
  const a =
    Math.sin(((lat2 - lat1) * rad) / 2) ** 2 +
    Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(((lon2 - lon1) * rad) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(a));
}

/** One entry per region the supplier delivered to, largest volume first. Regions without known coordinates are left out. */
export function regionViews(orders: Order[], supplier: string): RegionView[] {
  const cheapest = new Map<string, number>();
  for (const order of orders) {
    for (const l of order.lines) cheapest.set(l.part, Math.min(cheapest.get(l.part) ?? Infinity, l.unitPrice));
  }

  const groups = new Map<string, { lines: number; spend: number; days: number; late: number; paid: number; floor: number }>();
  for (const order of orders) {
    for (const l of order.lines) {
      if (l.supplier !== supplier) continue;
      const g = groups.get(order.destination) ?? { lines: 0, spend: 0, days: 0, late: 0, paid: 0, floor: 0 };
      g.lines += 1;
      g.spend += lineTotal(l);
      g.days += l.leadDays + l.delayDays;
      g.late += l.delayDays > 0 ? 1 : 0;
      g.paid += lineTotal(l) + (l.rescued ? rescueCost(l) : 0);
      g.floor += (cheapest.get(l.part) ?? l.unitPrice) * l.qty;
      groups.set(order.destination, g);
    }
  }

  return [...groups.entries()]
    .filter(([name]) => name in PLACES)
    .map(([name, g]) => ({
      name,
      lat: PLACES[name][0],
      lon: PLACES[name][1],
      lines: g.lines,
      spend: g.spend,
      days: g.days / g.lines,
      lateShare: g.late / g.lines,
      premium: g.floor > 0 ? g.paid / g.floor - 1 : 0,
    }))
    .sort((a, b) => b.spend - a.spend);
}

/** The center that saves the most delivery days across the supplier's regions, or null when none is worth it. */
export function centerPlan(regions: RegionView[]): CenterPlan | null {
  const totalLines = regions.reduce((sum, r) => sum + r.lines, 0);
  if (!totalLines) return null;

  let best: CenterPlan | null = null;
  for (const [name, lat, lon] of CENTERS) {
    const served = regions.map((r) => {
      const km = distanceKm(lat, lon, r.lat, r.lon);
      return { name: r.name, km, daysNow: r.days, daysWith: Math.min(r.days, 1 + Math.ceil(km / KM_PER_DAY)), lines: r.lines };
    });
    const daysSaved = served.reduce((sum, r) => sum + (r.daysNow - r.daysWith) * r.lines, 0) / totalLines;
    if (!best || daysSaved > best.daysSaved) {
      best = {
        name,
        lat,
        lon,
        reachKm: Math.max(...served.map((r) => r.km)),
        regions: served.map(({ lines: _lines, ...r }) => r),
        daysSaved,
        spend: regions.reduce((sum, r) => sum + r.spend, 0),
      };
    }
  }
  return best && best.daysSaved >= MIN_DAYS_SAVED ? best : null;
}
