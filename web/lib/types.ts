// Shared contract between the demo UI and the sourcing integrations.
// Changing these shapes is a cross-lane change: announce it in the team channel.

export type Mode = "cheapest" | "best" | "fastest";

/** One physical part on the board, from a KiCad placement file. Units: mm, degrees. */
export interface Placement {
  ref: string;
  val: string;
  pkg: string;
  x: number;
  y: number;
  rot: number;
  side: "top" | "bottom";
}

/** One line of the bill of materials: all placements sharing value and package. */
export interface BomLine {
  id: string;
  val: string;
  pkg: string;
  category: string;
  refs: string[];
  qty: number;
}

export interface Offer {
  supplier: string;
  /** Where the part ships from, e.g. "Shenzhen, CN". */
  origin: string;
  carrier: string;
  /** Price per piece in EUR. */
  unitPrice: number;
  /** Calendar days from order to delivery. */
  leadDays: number;
  /** Reliability index, 0 (never arrives on time) to 100 (always does). Live offers have none yet. */
  reliability?: number;
  /** The seller's own price when it is not in EUR; `unitPrice` is then converted at the day's ECB rate. */
  quoted?: { price: number; currency: string };
  /** The seller page the offer was read from. */
  url?: string;
  /** The seller's own order number, e.g. Mouser "595-DRV8353SRTAT". Live offers only, unvalidated. */
  orderCode?: string;
  /** Manufacturer part number of the offered part. Live offers only. */
  mpn?: string;
}

/** What the sourcing stream emits: one BOM line with an offer per mode. */
export interface SourcedItem {
  lineId: string;
  /** "live" when the offers come from a real sourcing run. Absent means simulated. */
  source?: "live" | "simulated";
  /** Sourcing run the live offers came from. Live items only. */
  runId?: string;
  /** Live offers read before the line's verdict is final: they may still change. */
  provisional?: boolean;
  offers: Record<Mode, Offer>;
}

/** Where one BOM line stands in a live sourcing run. */
export interface LineProgress {
  phase:
    | "queued"
    | "identifying"
    | "identified"
    | "searching"
    | "offers"
    | "verdict"
    | "alternatives"
    | "done"
    | "no_data"
    | "failed";
  manufacturer?: string;
  orderableMpn?: string;
  package?: string;
  function?: string;
  lifecycle?: string;
  datasheetUrl?: string;
  productUrl?: string;
  nOffers: number;
  nSellers: number;
  verdict?: string;
  /** Seller the verdict names as the best buy. */
  best?: string;
  nAlternatives: number;
  /** What the run found as replacements, best fit first. Absent before there are any. */
  alternatives?: Alternative[];
}

/** A replacement the run suggests for a part, mostly one that is obsolete. */
export interface Alternative {
  mpn: string;
  manufacturer?: string;
  /** "drop_in": same part in other packing; "drop_in_check": same footprint, check the differences;
   *  "unverified": found, not checked; "not_drop_in": differs in package or function. */
  dropIn: string;
  package?: string;
  /** What differs from the original, as the part's pages state it. */
  differences?: string;
  compatibility?: string;
  /** The cheapest offer for it in the quantity needed, priced in EUR with an arrival date. Absent: it cannot be bought yet. */
  offer?: Offer;
}

/** The alternatives chosen to replace a part on the order, by BOM line id. */
export type ChosenAlternatives = Record<string, { mpn: string; offer: Offer }>;

/** The state of a live sourcing run, reported while it streams. */
export interface StageActivity {
  stage: string;
  label: string;
  running: number;
  done: number;
  failed: number;
}

export interface RunProgress {
  runId?: string;
  status: "connecting" | "queued" | "running" | "complete" | "partial" | "failed" | "cancelled" | "unreachable" | "missing";
  /** Runs queued or running before ours, while ours waits. */
  queueAhead?: number;
  startedAt: number;
  queriesOk: number;
  shards: { label: string; status: string }[];
  /** Query activity per pipeline step, in pipeline order. */
  activity: StageActivity[];
  /** What is running now, as a sentence. */
  current?: string;
  /** Keyed by BomLine.id. */
  lines: Record<string, LineProgress>;
}
