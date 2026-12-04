// COPY of sourcer-backend/module/src/pricing.ts, made by sourcer-backend/scripts/generate-bindings.sh.
// Do not edit here: change the original and run the script again.

// Pricing rules shared by every place that turns a sourcing run into prices: the module (MCP quotes,
// orders created through the web routes) and the web app (the quote shown while a run streams).
// This file is the only source; web/lib/sourcer/pricing.ts is a copy made by
// sourcer-backend/scripts/sync-web.sh. Pure functions, no imports, so both sides can use it as is.

export type Mode = 'cheapest' | 'best' | 'fastest';
export const MODES: Mode[] = ['cheapest', 'best', 'fastest'];
export const DAY = 86_400_000;

/** The parts of a run document line (sourcer-backend/schema/sourcing-run.schema.json) the rules read. */
export interface PricedOffer {
  seller: string;
  seller_class: string;
  stock: number | null;
  currency: string;
  unit_price_at_need: number | null;
  /** Smallest quantity the seller sells, and the quantity the backend would order. */
  moq?: number | null;
  order_qty?: number | null;
  delivery?: { basis?: string | null; eta_earliest?: string | null; ships_from?: string | null } | null;
  links?: { source_url?: string | null } | null;
  /** Seller order code as printed on the offer page; may be null or hold several codes. */
  supplier_pn?: string | null;
  /** Manufacturer part number of the part this offer sells. */
  offered_mpn?: string | null;
}

export interface PricedLine {
  line_id: number;
  mpn: string;
  need_qty: number;
  verdict?: { verdict: string; best?: { seller: string } | null } | null;
  offers: PricedOffer[];
  alternatives?: { mpn: string; offers?: PricedOffer[] | null }[] | null;
}

/** One offer as a price in EUR with an arrival date. */
export interface PlanOffer {
  supplier: string;
  /** Where the part ships from, e.g. "DE". */
  origin: string;
  /** "Broker" and the delivery basis, e.g. "Broker · In stock". */
  carrier: string;
  broker: boolean;
  /** EUR per piece. */
  unitPrice: number;
  /** Calendar days from today to the earliest arrival. */
  leadDays: number;
  /** The seller's own price when it is not in EUR. */
  quoted?: { price: number; currency: string };
  url?: string;
  /** The seller's own order number, unvalidated. */
  orderCode?: string;
  /** Manufacturer part number of the offered part. */
  mpn?: string;
}

/** EUR value of one unit of each currency, e.g. { USD: 0.92 }. EUR itself is implied. */
export type Rates = Record<string, number>;

export const TERMINAL_RUN = ['complete', 'partial', 'failed', 'cancelled'];
const STANDARD = ['standard', 'standard_via_aggregator'];
/** Fastest and best never cost more than this many times the cheapest offer of the line. */
export const OUTLIER = 3;

const BASIS: Record<string, string> = {
  in_stock: 'In stock',
  incoming_stock: 'Incoming stock',
  factory_lead_time: 'Factory lead time',
};

/** Mouser order numbers look like "595-DRV8353SRTAT": a 2-4 digit prefix, a dash, no spaces. */
export const MOUSER_PN = /^\d{2,4}-\S{1,56}$/;
export const isMouserOrderCode = (supplier: string, code: string | undefined) =>
  supplier === 'Mouser' && code !== undefined && MOUSER_PN.test(code);

/** Part category by the letter of the reference designator. */
export const CATEGORY: Record<string, string> = {
  C: 'Capacitor', R: 'Resistor', L: 'Inductor', D: 'Diode', U: 'IC', J: 'Connector', P: 'Connector', Q: 'Transistor', Y: 'Crystal', X: 'Crystal',
};
/** Passives are searched by value and package, not by part number. */
export const GENERIC = ['Capacitor', 'Resistor', 'Inductor'];
export const isGeneric = (category: string) => GENERIC.includes(category);
/** The part term sent to a run: the value for real part numbers, "<value> <package>" for passives. */
export const partTerm = (value: string, pkg: string, category: string) =>
  isGeneric(category) && pkg ? `${value} ${pkg}` : value;

/** ECB daily reference rates (eurofxref-daily.xml) as EUR per unit of currency. */
export function parseEcbRates(xml: string): { date: string | null; rates: Rates } {
  const rates: Rates = {};
  for (const [, currency, rate] of xml.matchAll(/currency='([A-Z]{3})' rate='([\d.]+)'/g)) {
    if (Number(rate) > 0) rates[currency] = 1 / Number(rate);
  }
  return { date: xml.match(/time='(\d{4}-\d{2}-\d{2})'/)?.[1] ?? null, rates };
}

export function toOffer(offer: PricedOffer, today: number, rates: Rates): PlanOffer | null {
  const price = offer.unit_price_at_need;
  const rate = offer.currency === 'EUR' ? 1 : rates[offer.currency];
  if (price == null || !rate) return null; // no price, or a currency we have no rate for
  const eta = offer.delivery?.eta_earliest ? Date.parse(offer.delivery.eta_earliest) : NaN;
  if (Number.isNaN(eta)) return null; // without an arrival date the line cannot be planned
  const broker = !STANDARD.includes(offer.seller_class);
  return {
    supplier: offer.seller,
    origin: offer.delivery?.ships_from ?? 'Unknown',
    carrier: [broker ? 'Broker' : '', BASIS[offer.delivery?.basis ?? ''] ?? ''].filter(Boolean).join(' · '),
    broker,
    unitPrice: price * rate,
    leadDays: Math.max(0, Math.ceil((eta - today) / DAY)),
    quoted: offer.currency === 'EUR' ? undefined : { price, currency: offer.currency },
    url: offer.links?.source_url ?? undefined,
    orderCode: offer.supplier_pn?.trim() || undefined,
    mpn: offer.offered_mpn?.trim() || undefined,
  };
}

/**
 * One offer per plan for a line, or null when nothing can be bought.
 * Standard distributors with a price and enough stock come first; only when there are none do
 * brokers and marketplaces count. Offers whose minimum order is above the need only count when
 * there is nothing else. Cheapest = lowest EUR unit price, fastest = earliest arrival, best = the
 * seller the verdict names (falling back to the cheapest); fastest and best never cost more than
 * OUTLIER times the cheapest.
 */
export function plansFor(line: PricedLine, today: number, rates: Rates): Record<Mode, PlanOffer> | null {
  const inStock = line.offers.filter((o) => o.stock != null && o.stock >= line.need_qty);
  // A reel or tray whose smallest order is larger than the need is not a price for this quantity.
  const fits = (o: PricedOffer) => Math.max(o.order_qty ?? 0, o.moq ?? 0) <= line.need_qty;
  const price = (group: PricedOffer[]) => {
    const exact = group.filter(fits);
    return (exact.length ? exact : group).map((o) => toOffer(o, today, rates)).filter((o): o is PlanOffer => o !== null);
  };
  let offers = price(inStock.filter((o) => STANDARD.includes(o.seller_class)));
  if (offers.length === 0) offers = price(inStock);
  if (offers.length === 0) return null;

  const cheapest = [...offers].sort((a, b) => a.unitPrice - b.unitPrice)[0];
  // Misread pages and broker mark-ups show up as prices far above the rest.
  const sane = offers.filter((o) => o.unitPrice <= cheapest.unitPrice * OUTLIER);
  const fastest = [...sane].sort((a, b) => a.leadDays - b.leadDays || a.unitPrice - b.unitPrice)[0];
  const named = line.verdict?.best?.seller;
  return { cheapest, fastest, best: sane.find((o) => o.supplier === named) ?? cheapest };
}

/** The cheapest offer of an alternative part that has the needed quantity in stock, in EUR. */
export function altOffer(alt: { mpn: string; offers?: PricedOffer[] | null }, needQty: number, today: number, rates: Rates): PlanOffer | undefined {
  let best: PlanOffer | undefined;
  for (const o of alt.offers ?? []) {
    if (o.stock != null && o.stock < needQty) continue;
    const offer = toOffer(o, today, rates);
    if (offer && (!best || offer.unitPrice < best.unitPrice)) best = offer;
  }
  // The seller's page may not name the part it sells: it is the alternative.
  return best && { ...best, mpn: best.mpn ?? alt.mpn };
}

/**
 * Whether a line's plans are final: a verdict other than OK is not, because broker offers and
 * alternatives arrive after it. A finished run is final either way.
 */
export const isFinal = (line: PricedLine, runStatus: string) =>
  TERMINAL_RUN.includes(runStatus) || line.verdict?.verdict === 'OK';

/** One line of an order built from a run, priced on the server. */
export interface PlannedLine {
  lineId: number;
  part: string;
  qty: number;
  offer: PlanOffer;
  /** The alternative part ordered instead of `part`, if the customer chose one. */
  replacedBy?: string;
}

/**
 * The order for a run document in one plan: every final, priced line, with the alternatives the
 * customer picked (`picks`: run line id -> alternative MPN) in place of their part. Lines without
 * a price are left out and listed in `unpriced`: nothing is ever charged at an invented price.
 */
export function planOrder(
  lines: PricedLine[],
  runStatus: string,
  mode: Mode,
  picks: Record<string, string>,
  today: number,
  rates: Rates,
): { lines: PlannedLine[]; unpriced: string[]; totalEur: number } {
  const out: PlannedLine[] = [];
  const unpriced: string[] = [];
  for (const line of lines) {
    const pick = picks[String(line.line_id)];
    const alt = pick ? line.alternatives?.find((a) => a.mpn === pick) : undefined;
    const altPriced = alt ? altOffer(alt, line.need_qty, today, rates) : undefined;
    const plan = isFinal(line, runStatus) ? plansFor(line, today, rates) : null;
    const offer = altPriced ?? plan?.[mode];
    if (!offer) {
      unpriced.push(line.mpn);
      continue;
    }
    out.push({ lineId: line.line_id, part: line.mpn, qty: line.need_qty, offer, ...(altPriced ? { replacedBy: alt!.mpn } : {}) });
  }
  const totalEur = Math.round(out.reduce((s, l) => s + l.offer.unitPrice * l.qty, 0) * 100) / 100;
  return { lines: out, unpriced, totalEur };
}
