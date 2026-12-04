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
  /** The seller sells only multiples of this quantity (reel, tray, "multiples of 10"); null when not stated. */
  order_multiple?: number | null;
  /** Pieces on one full reel when the offer is sold as full reels only. */
  full_reel_qty?: number | null;
  /** Quantity breaks: from `qty` pieces on, each costs `price` (offer currency). */
  price_breaks?: { qty: number | null; price: number | null }[] | null;
  delivery?: { basis?: string | null; eta_earliest?: string | null; ships_from?: string | null } | null;
  links?: { source_url?: string | null; buy_url?: string | null; search_url?: string | null } | null;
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
  /** EUR per piece at `buyQty`. */
  unitPrice: number;
  /** Pieces bought from the seller: the need, raised to the MOQ, the order multiple or a cheaper break. */
  buyQty: number;
  /** Pieces the boards need (one order line for the whole need). */
  needQty: number;
  /** EUR paid for the line: unitPrice x buyQty. Plans are compared on this, not on unitPrice. */
  total: number;
  /** Calendar days from today to the earliest arrival. */
  leadDays: number;
  /** The seller's own price when it is not in EUR. */
  quoted?: { price: number; currency: string };
  /** The page the offer was read from. */
  url?: string;
  /** The seller's add-to-cart or order page, when the offer page named one. */
  buyUrl?: string;
  /** A search for the part on the seller's site, when known. */
  searchUrl?: string;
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

/** What buying a line's whole need from one offer comes to, in the offer's currency. */
export interface Buy {
  /** Pieces bought: at least the need, the MOQ and the smallest break, a multiple of the order multiple. */
  qty: number;
  /** Price per piece at `qty`. */
  unitPrice: number;
  /** qty x unitPrice. */
  total: number;
}

const count = (v: number | null | undefined) => (v != null && Number.isFinite(v) && v >= 1 ? Math.floor(v) : null);

/**
 * The quantity to buy from one offer for `need` pieces, and its price. Every board's parts are
 * bought together: one order line for the whole need, so the MOQ, the order multiple and the price
 * breaks apply once. The start is the largest of the need, the MOQ (unknown: 1) and the smallest
 * break, rounded up to the order multiple (else the full reel quantity, else 1). Each larger break,
 * rounded up the same way and not above a known stock, is tried too: buying more costs less when
 * its total is lower (need 90 at 0.10 = 9.00, 100 at 0.05 = 5.00: buy 100). The lowest total wins,
 * on a tie the larger quantity. The unit price is the price of the largest break at or below the
 * quantity; an offer without breaks keeps `fallbackPrice` (unit_price_at_need). Null: no price.
 * Mirrors s3_offers_norm.sql (order_qty, unit_price_at_need).
 */
export function buyQuantity(
  need: number,
  terms: {
    moq?: number | null;
    orderMultiple?: number | null;
    fullReelQty?: number | null;
    breaks?: { qty: number | null; price: number | null }[] | null;
    stock?: number | null;
    fallbackPrice?: number | null;
  },
): Buy | null {
  const breaks = (terms.breaks ?? [])
    .filter((b): b is { qty: number; price: number } => count(b.qty) !== null && b.price != null && b.price > 0)
    .map((b) => ({ qty: Math.floor(b.qty), price: b.price }))
    .sort((a, b) => a.qty - b.qty || a.price - b.price);
  const mult = count(terms.orderMultiple) ?? count(terms.fullReelQty) ?? 1;
  const up = (q: number) => Math.ceil(q / mult) * mult;
  const base = up(Math.max(Math.ceil(need), count(terms.moq) ?? 1, breaks[0]?.qty ?? 1));
  if (breaks.length === 0) {
    const p = terms.fallbackPrice;
    return p != null && p > 0 ? { qty: base, unitPrice: p, total: base * p } : null;
  }
  const stock = terms.stock ?? null;
  const tries = new Set([base]);
  for (const b of breaks) if (b.qty > base && (stock === null || up(b.qty) <= stock)) tries.add(up(b.qty));
  let best: Buy | null = null;
  for (const qty of tries) {
    let unitPrice: number | null = null;
    for (const b of breaks) if (b.qty <= qty) unitPrice = b.price; // sorted: the last one is the largest break
    if (unitPrice === null) continue;
    const total = qty * unitPrice;
    const [t, bt] = [Math.round(total * 1e6), best ? Math.round(best.total * 1e6) : Infinity];
    if (!best || t < bt || (t === bt && qty > best.qty)) best = { qty, unitPrice, total };
  }
  return best;
}

/** One offer priced for buying `needQty` pieces, in EUR, or null when it has no price or no rate. */
export function toOffer(offer: PricedOffer, needQty: number, today: number, rates: Rates): PlanOffer | null {
  const rate = offer.currency === 'EUR' ? 1 : rates[offer.currency];
  const buy = buyQuantity(needQty, {
    moq: offer.moq,
    orderMultiple: offer.order_multiple,
    fullReelQty: offer.full_reel_qty,
    breaks: offer.price_breaks,
    stock: offer.stock,
    fallbackPrice: offer.unit_price_at_need,
  });
  if (!buy || !rate) return null; // no price, or a currency we have no rate for
  const price = buy.unitPrice;
  const eta = offer.delivery?.eta_earliest ? Date.parse(offer.delivery.eta_earliest) : NaN;
  if (Number.isNaN(eta)) return null; // without an arrival date the line cannot be planned
  const broker = !STANDARD.includes(offer.seller_class);
  return {
    supplier: offer.seller,
    origin: offer.delivery?.ships_from ?? 'Unknown',
    carrier: [broker ? 'Broker' : '', BASIS[offer.delivery?.basis ?? ''] ?? ''].filter(Boolean).join(' · '),
    broker,
    unitPrice: price * rate,
    buyQty: buy.qty,
    needQty,
    total: price * rate * buy.qty,
    leadDays: Math.max(0, Math.ceil((eta - today) / DAY)),
    quoted: offer.currency === 'EUR' ? undefined : { price, currency: offer.currency },
    url: offer.links?.source_url || undefined,
    buyUrl: offer.links?.buy_url || undefined,
    searchUrl: offer.links?.search_url || undefined,
    orderCode: offer.supplier_pn?.trim() || undefined,
    mpn: offer.offered_mpn?.trim() || undefined,
  };
}

/** Whether the seller has the stock for what would be bought; unknown stock counts as not enough. */
const stocked = (o: PricedOffer, p: PlanOffer) => o.stock != null && o.stock >= p.buyQty;

/**
 * One offer per plan for a line, or null when nothing can be bought.
 * Every offer is priced for the line's whole need: what is bought (MOQ, order multiple, a cheaper
 * larger break, see buyQuantity) times its unit price, in EUR. Standard distributors with a price
 * and the stock for that quantity come first; only when there are none do brokers and marketplaces
 * count. Cheapest = lowest EUR total, fastest = earliest arrival, best = the seller the verdict names
 * (falling back to the cheapest); fastest and best never cost more than OUTLIER times the cheapest.
 */
export function plansFor(line: PricedLine, today: number, rates: Rates): Record<Mode, PlanOffer> | null {
  const price = (group: PricedOffer[]) =>
    group
      .map((o) => [o, toOffer(o, line.need_qty, today, rates)] as const)
      .filter((x): x is readonly [PricedOffer, PlanOffer] => x[1] !== null && stocked(x[0], x[1]))
      .map(([, p]) => p);
  let offers = price(line.offers.filter((o) => STANDARD.includes(o.seller_class)));
  if (offers.length === 0) offers = price(line.offers);
  if (offers.length === 0) return null;

  const cheapest = [...offers].sort((a, b) => a.total - b.total || a.leadDays - b.leadDays)[0];
  // Misread pages and broker mark-ups show up as prices far above the rest.
  const sane = offers.filter((o) => o.total <= cheapest.total * OUTLIER);
  const fastest = [...sane].sort((a, b) => a.leadDays - b.leadDays || a.total - b.total)[0];
  const named = line.verdict?.best?.seller;
  const best = [...sane].sort((a, b) => a.total - b.total).find((o) => o.supplier === named) ?? cheapest;
  return { cheapest, fastest, best };
}

/** The cheapest offer of an alternative part for the needed quantity, in EUR (unknown stock is allowed). */
export function altOffer(alt: { mpn: string; offers?: PricedOffer[] | null }, needQty: number, today: number, rates: Rates): PlanOffer | undefined {
  let best: PlanOffer | undefined;
  for (const o of alt.offers ?? []) {
    const offer = toOffer(o, needQty, today, rates);
    if (!offer || (o.stock != null && o.stock < offer.buyQty)) continue;
    if (!best || offer.total < best.total) best = offer;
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
  /** Pieces bought from the supplier (offer.buyQty). */
  qty: number;
  /** Pieces the boards need. */
  needQty: number;
  offer: PlanOffer;
  /** The alternative part ordered instead of `part`, if the customer chose one. */
  replacedBy?: string;
}

/**
 * The order for a run document in one plan: every final, priced line, each bought as one line of
 * its whole need from one seller (see buyQuantity), with the alternatives the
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
    out.push({
      lineId: line.line_id, part: line.mpn, qty: offer.buyQty, needQty: line.need_qty, offer,
      ...(altPriced ? { replacedBy: alt!.mpn } : {}),
    });
  }
  // What is paid: the bought quantity at its unit price, never the unit price times the need.
  const totalEur = Math.round(out.reduce((s, l) => s + l.offer.unitPrice * l.qty, 0) * 100) / 100;
  return { lines: out, unpriced, totalEur };
}
