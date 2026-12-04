// Shared contract between the demo UI and the sourcing integrations.
// Changing these shapes is a cross-lane change: announce it in the team channel.

import type { Mode, PlanOffer } from "./sourcer/pricing";

export type { Mode };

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

/**
 * One offer priced in EUR with an arrival date, as the shared pricing rules (./sourcer/pricing.ts)
 * make it from a run, or as the landing demo simulates it.
 */
export type Offer = PlanOffer;

/** What the sourcing stream emits: one BOM line with an offer per mode. */
export interface SourcedItem {
  lineId: string;
  /** Sourcing run the offers came from. Absent on the landing demo's simulated items. */
  runId?: string;
  /** The run's line this BOM line went into; lines with the same part share one and are bought once. */
  runLineId?: number;
  /** Offers read before the line's verdict is final: they may still change. */
  provisional?: boolean;
  offers: Record<Mode, Offer>;
}

/** Where one BOM line stands in a live sourcing run. */
export interface LineProgress {
  /** The run's line (`line_id` of the run document) this BOM line went into. */
  runLineId?: number;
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
  /** Alternatives asked for after the run: status of the newest request that covers the line. */
  altSearch?: "queued" | "running" | "done" | "failed";
  /** Alternatives can still be asked for: a part number (not a generic passive), none found, not searched yet. */
  altEligible?: boolean;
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
  /** Pages the run read about the part. */
  urls?: string[];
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
  /** Boards the run buys parts for; every line's need is qty per board x boards. Absent until the run is read. */
  buildQty?: number;
  status: "connecting" | "queued" | "running" | "complete" | "partial" | "failed" | "cancelled" | "unreachable" | "missing" | "no_credits";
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
