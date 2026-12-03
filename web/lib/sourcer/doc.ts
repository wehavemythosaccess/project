import type { BomLine, Mode, Offer } from "../types";

// Adapter between the demo and the sourcing backend's run document
// (sourcer-backend/schema/sourcing-run.schema.json, contract in sourcer-backend/CONTRACT.md).
// Pure functions only; the HTTP calls live in ./client.ts.

/** The parts of the run document this adapter reads. Unknown properties are ignored. */
export interface RunDoc {
  run: { run_id: string; status: string };
  lines: RunLine[];
}

export interface RunLine {
  line_id: number;
  mpn: string;
  need_qty: number;
  verdict?: { verdict: string; best?: { seller: string } | null } | null;
  offers: RunOffer[];
}

export interface RunOffer {
  seller: string;
  seller_class: string;
  stock: number | null;
  currency: string;
  unit_price_at_need: number | null;
  delivery?: { basis?: string | null; eta_earliest?: string | null; ships_from?: string | null } | null;
  links?: { source_url?: string | null } | null;
  /** Seller order code as printed on the offer page; may be null or hold several codes. */
  supplier_pn?: string | null;
  /** Manufacturer part number of the part this offer sells. */
  offered_mpn?: string | null;
}

/** EUR value of one unit of each currency, e.g. { USD: 0.92 }. EUR itself is implied. */
export type Rates = Record<string, number>;

const TERMINAL = new Set(["complete", "partial", "failed"]);
export const isFinished = (doc: RunDoc) => TERMINAL.has(doc.run.status);

const STANDARD = new Set(["standard", "standard_via_aggregator"]);
const GENERIC = new Set(["Capacitor", "Resistor", "Inductor"]);
// A live line costs about a dozen paid queries, so the parts that are hardest to buy go first.
const PRIORITY = ["IC", "Transistor", "Connector"];

const BASIS: Record<string, string> = {
  in_stock: "In stock",
  incoming_stock: "Incoming stock",
  factory_lead_time: "Factory lead time",
};

/** The part term sent for a line: the value for real part numbers, "<value> <package>" for passives. */
export const partTerm = (line: BomLine) => (GENERIC.has(line.category) ? `${line.val} ${line.pkg}` : line.val);

/** Up to `max` lines for the real run, ICs first. Part terms must be unique: the backend merges equal ones. */
export function pickLiveLines(lines: BomLine[], max: number): BomLine[] {
  const rank = (l: BomLine) => {
    const i = PRIORITY.indexOf(l.category);
    return i === -1 ? PRIORITY.length : i;
  };
  const seen = new Set<string>();
  return [...lines]
    .sort((a, b) => rank(a) - rank(b))
    .filter((l) => {
      const key = partTerm(l).toLowerCase();
      if (!l.val.trim() || seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, max);
}

function cell(value: string | number): string {
  const text = String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** The lines as the CSV that `upload_bom_csv` takes: header `mpn,qty,description,kind`. */
export function bomCsv(lines: BomLine[]): string {
  const rows = lines.map((l) =>
    [partTerm(l), l.qty, l.category, GENERIC.has(l.category) ? "generic" : ""].map(cell).join(","),
  );
  return ["mpn,qty,description,kind", ...rows].join("\n");
}

/** The document line for one of ours: the backend echoes the part term in `mpn`. */
export const docLineFor = (doc: RunDoc, line: BomLine) =>
  doc.lines.find((l) => l.mpn.toLowerCase() === partTerm(line).toLowerCase());

const DAY = 86_400_000;

function toOffer(offer: RunOffer, today: number, rates: Rates): Offer | null {
  const price = offer.unit_price_at_need;
  const rate = offer.currency === "EUR" ? 1 : rates[offer.currency];
  if (price == null || !rate) return null; // no price, or a currency we have no rate for
  const eta = offer.delivery?.eta_earliest ? Date.parse(offer.delivery.eta_earliest) : NaN;
  if (Number.isNaN(eta)) return null; // without an arrival date the line cannot be planned
  const basis = offer.delivery?.basis ?? "";
  const broker = !STANDARD.has(offer.seller_class);
  return {
    supplier: offer.seller,
    origin: offer.delivery?.ships_from ?? "Unknown",
    carrier: [broker ? "Broker" : "", BASIS[basis] ?? ""].filter(Boolean).join(" · "),
    unitPrice: price * rate,
    leadDays: Math.max(0, Math.ceil((eta - today) / DAY)),
    quoted: offer.currency === "EUR" ? undefined : { price, currency: offer.currency },
    url: offer.links?.source_url ?? undefined,
    orderCode: offer.supplier_pn?.trim() || undefined,
    mpn: offer.offered_mpn?.trim() || undefined,
  };
}

/**
 * One offer per plan for a document line, or null when nothing can be bought.
 * Standard distributors with a price and enough stock come first. Only when there are
 * none do brokers and marketplaces count, and their offers are labelled "Broker".
 * Cheapest = lowest unit price in EUR, fastest = earliest arrival,
 * best = the seller the backend's verdict names (falling back to the cheapest).
 */
export function plansFor(line: RunLine, today: number, rates: Rates): Record<Mode, Offer> | null {
  const inStock = line.offers.filter((o) => o.stock != null && o.stock >= line.need_qty);
  const price = (group: RunOffer[]) => group.map((o) => toOffer(o, today, rates)).filter((o): o is Offer => o !== null);
  let offers = price(inStock.filter((o) => STANDARD.has(o.seller_class)));
  if (offers.length === 0) offers = price(inStock);
  if (offers.length === 0) return null;

  const cheapest = [...offers].sort((a, b) => a.unitPrice - b.unitPrice)[0];
  const fastest = [...offers].sort((a, b) => a.leadDays - b.leadDays || a.unitPrice - b.unitPrice)[0];
  const named = line.verdict?.best?.seller;
  return { cheapest, fastest, best: offers.find((o) => o.supplier === named) ?? cheapest };
}
