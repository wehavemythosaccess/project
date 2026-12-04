// What the browser and POST /api/part-risk exchange. Shared by both sides; no server imports.

import type { LineProgress } from "../types";

/** The request body. With a run id the server reads every offer of the line from the run itself. */
export interface PartRiskRequest {
  runId?: string;
  runLineId?: number;
  line: { val: string; pkg?: string; category?: string; qty?: number; refs?: string[] };
  progress?: LineProgress;
}

export type RiskSeverity = "high" | "medium" | "low";

/** The risk worker's categories (sourcer-backend/CONTRACT.md, "Dashboard"). */
export const RISK_CATEGORIES = [
  "no_source",
  "single_source",
  "broker_only",
  "thin_stock",
  "price",
  "lead_time",
  "lifecycle",
  "no_alternative",
  "data_quality",
  "late_delivery",
  "supplier_reliability",
  "other",
] as const;
export type RiskCategory = (typeof RISK_CATEGORIES)[number];

export interface RiskFinding {
  category: RiskCategory;
  severity: RiskSeverity;
  /** 0..100, higher is riskier. */
  score: number;
  headline: string;
  detail: string;
  action?: string;
}

export interface PartRiskResult {
  /** "low" | "medium" | "high" overall. */
  verdict: RiskSeverity;
  /** 0..100, higher is riskier. */
  score: number;
  summary: string;
  availability: string;
  stockOutRisk: string;
  makerTrackRecord: string;
  findings: RiskFinding[];
  sources: { title: string; url: string }[];
  model?: string;
}

/** One line of the NDJSON stream the route answers with. */
export type PartRiskEvent =
  | { type: "step"; step: number; of: number; label: string }
  | { type: "result"; result: PartRiskResult }
  | { type: "error"; error: string };

/** One seller's offer for the line, as the run read it. */
export interface FactOffer {
  seller: string;
  /** "distributor", "broker", "manufacturer", ... as the run classes the seller. */
  sellerClass: string;
  stock: number | null;
  unitPrice: number | null;
  currency: string;
  moq?: number;
  /** The seller sells only multiples of this. */
  orderMultiple?: number;
  /** Pieces bought for the whole need from this offer (MOQ, multiple, cheaper break), and their price. */
  buyQty?: number;
  /** buyQty x unitPrice, in `currency`. */
  total?: number;
  eta?: string;
  shipsFrom?: string;
  basis?: string;
  url?: string;
  offeredMpn?: string;
  supplierPn?: string;
}

export interface FactAlternative {
  mpn: string;
  manufacturer?: string;
  dropIn: string;
  package?: string;
  differences?: string;
  compatibility?: string;
  sellers: number;
  stock: number;
}

/** Everything known about one part: what GET /api/part-risk answers and what the agent starts from. */
export interface LineFacts {
  part: string;
  needQty: number;
  category?: string;
  pkg?: string;
  refs?: string[];
  manufacturer?: string;
  orderableMpn?: string;
  package?: string;
  function?: string;
  lifecycle?: string;
  datasheetUrl?: string;
  productUrl?: string;
  verdict?: string;
  best?: string;
  offers: FactOffer[];
  alternatives: FactAlternative[];
  /** False when the run could not be read and the facts come from the browser only. */
  fromRun: boolean;
}
