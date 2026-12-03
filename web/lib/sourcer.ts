import type { BomLine, Mode, Offer } from "./types";

// Adapter between the demo and the sourcing backend's run document
// (sourcer-backend/schema/sourcing-run.schema.json). Pure functions only: the
// transport that produces the documents plugs in separately.
// Open points with the sourcing lane are marked "ASSUMED"; see the team channel.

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
}

/** A real offer: priced in the seller's currency, with no reliability index yet. */
export type RealOffer = Omit<Offer, "reliability"> & {
  /** ISO currency code of `unitPrice`; the backend converts nothing. */
  currency: string;
  /** The seller page the numbers were read from. */
  url: string | null;
};

const TERMINAL = new Set(["complete", "partial", "failed"]);
export const isFinished = (doc: RunDoc) => TERMINAL.has(doc.run.status);

const BASIS: Record<string, string> = {
  in_stock: "In stock",
  factory_lead: "Factory lead time",
  incoming: "Incoming stock",
};

function cell(value: string | number): string {
  const text = String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/**
 * The BOM as the CSV the backend's `upload_bom_csv` reducer takes.
 * ASSUMED: a placement file has no manufacturer part numbers, so `mpn` carries the
 * value (a real part number for ICs, a generic value for passives). Row n is line n.
 */
export function bomCsv(lines: BomLine[]): string {
  const rows = lines.map((l) => [l.val, l.qty, `${l.pkg} ${l.category}`].map(cell).join(","));
  return ["mpn,qty,description", ...rows].join("\n");
}

/** ASSUMED: `line_id` is the 1-based row number of the uploaded CSV. */
export const docLineFor = (doc: RunDoc, index: number) => doc.lines.find((l) => l.line_id === index + 1);

const DAY = 86_400_000;

function toOffer(offer: RunOffer, today: number): RealOffer {
  const eta = offer.delivery?.eta_earliest ? Date.parse(offer.delivery.eta_earliest) : NaN;
  const basis = offer.delivery?.basis ?? "";
  return {
    supplier: offer.seller,
    origin: offer.delivery?.ships_from ?? "Unknown",
    carrier: BASIS[basis] ?? basis,
    unitPrice: offer.unit_price_at_need as number,
    leadDays: Number.isNaN(eta) ? NaN : Math.max(0, Math.ceil((eta - today) / DAY)),
    currency: offer.currency,
    url: offer.links?.source_url ?? null,
  };
}

/**
 * One offer per plan for a document line, or null when the line cannot be bought yet.
 * Only standard distributors with a price at the needed quantity and enough stock count;
 * brokers are ignored. Cheapest = lowest unit price, fastest = earliest arrival,
 * best = the seller the backend's verdict names (falling back to the cheapest).
 * Offers are compared within one currency: the one the cheapest candidate uses.
 */
export function plansFor(line: RunLine, today: number): Record<Mode, RealOffer> | null {
  const usable = line.offers.filter(
    (o) =>
      o.seller_class === "standard" &&
      o.unit_price_at_need != null &&
      o.stock != null &&
      o.stock >= line.need_qty,
  );
  if (usable.length === 0) return null;

  const currency = usable[0].currency;
  const offers = usable.filter((o) => o.currency === currency).map((o) => toOffer(o, today));
  const byPrice = [...offers].sort((a, b) => a.unitPrice - b.unitPrice);
  const byArrival = offers.filter((o) => !Number.isNaN(o.leadDays)).sort((a, b) => a.leadDays - b.leadDays || a.unitPrice - b.unitPrice);
  const cheapest = byPrice[0];
  const named = line.verdict?.best?.seller;

  return {
    cheapest,
    fastest: byArrival[0] ?? cheapest,
    best: offers.find((o) => o.supplier === named) ?? cheapest,
  };
}
