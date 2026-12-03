import type { Alternative, BomLine, LineProgress, Mode, Offer, RunProgress, StageActivity } from "../types";

// Adapter between the demo and the sourcing backend's run document
// (sourcer-backend/schema/sourcing-run.schema.json, contract in sourcer-backend/CONTRACT.md).
// Pure functions only; the backend connection lives in ./client.ts.

/** The parts of the run document this adapter reads. Unknown properties are ignored. */
export interface RunDoc {
  run: {
    run_id: string;
    status: string;
    queries_ok?: number | null;
    shards?: { label: string; status: string }[] | null;
  };
  lines: RunLine[];
}

export interface RunIdentity {
  orderable_mpn?: string | null;
  manufacturer?: string | null;
  package?: string | null;
  function?: string | null;
  lifecycle?: string | null;
  datasheet_url?: string | null;
  product_url?: string | null;
}

export interface RunLine {
  line_id: number;
  mpn: string;
  need_qty: number;
  verdict?: { verdict: string; best?: { seller: string } | null } | null;
  offers: RunOffer[];
  identity?: RunIdentity | null;
  /** Stage -> status of its rows for this line ("paging", "done", "stale"). */
  progress?: Record<string, string> | null;
  alternatives?: RunAlternative[] | null;
}

export interface RunAlternative {
  mpn: string;
  manufacturer?: string | null;
  drop_in: string;
  package?: string | null;
  differences?: string | null;
  compatibility?: string | null;
  offers?: RunOffer[] | null;
}

export interface RunOffer {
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

/** EUR value of one unit of each currency, e.g. { USD: 0.92 }. EUR itself is implied. */
export type Rates = Record<string, number>;

const TERMINAL = new Set(["complete", "partial", "failed", "cancelled"]);
export const isTerminal = (status: string) => TERMINAL.has(status);
export const isFinished = (doc: RunDoc) => TERMINAL.has(doc.run.status);

const STANDARD = new Set(["standard", "standard_via_aggregator"]);
const GENERIC = new Set(["Capacitor", "Resistor", "Inductor"]);

const BASIS: Record<string, string> = {
  in_stock: "In stock",
  incoming_stock: "Incoming stock",
  factory_lead_time: "Factory lead time",
};

/** The part term sent for a line: the value for real part numbers, "<value> <package>" for passives. */
export const partTerm = (line: BomLine) => (GENERIC.has(line.category) ? `${line.val} ${line.pkg}` : line.val);

/**
 * The lines for the real run: every line with a value. The backend merges lines with equal part
 * terms into one (adding up the quantities); `docLineFor` maps each of them back to it.
 */
export const pickLiveLines = (lines: BomLine[]) => lines.filter((l) => l.val.trim());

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

/** The document line for one of ours: the backend echoes the trimmed part term in `mpn`. */
export const docLineFor = (doc: RunDoc, line: BomLine) =>
  doc.lines.find((l) => l.mpn.toLowerCase() === partTerm(line).trim().toLowerCase());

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
 * Offers that cannot be bought in the needed quantity (minimum order above it) only count when
 * there is nothing else. Cheapest = lowest unit price in EUR, fastest = earliest arrival, best =
 * the seller the backend's verdict names (falling back to the cheapest); fastest and best never
 * cost more than three times the cheapest.
 */
export function plansFor(line: RunLine, today: number, rates: Rates): Record<Mode, Offer> | null {
  const inStock = line.offers.filter((o) => o.stock != null && o.stock >= line.need_qty);
  // A reel or tray whose smallest order is larger than the need is not a price for this quantity.
  const fits = (o: RunOffer) => Math.max(o.order_qty ?? 0, o.moq ?? 0) <= line.need_qty;
  const price = (group: RunOffer[]) => {
    const exact = group.filter(fits);
    return (exact.length ? exact : group).map((o) => toOffer(o, today, rates)).filter((o): o is Offer => o !== null);
  };
  let offers = price(inStock.filter((o) => STANDARD.has(o.seller_class)));
  if (offers.length === 0) offers = price(inStock);
  if (offers.length === 0) return null;

  const cheapest = [...offers].sort((a, b) => a.unitPrice - b.unitPrice)[0];
  // Misread pages and broker mark-ups show up as prices far above the rest: never pay more than
  // OUTLIER times the cheapest offer for speed or for the named seller.
  const sane = offers.filter((o) => o.unitPrice <= cheapest.unitPrice * OUTLIER);
  const fastest = [...sane].sort((a, b) => a.leadDays - b.leadDays || a.unitPrice - b.unitPrice)[0];
  const named = line.verdict?.best?.seller;
  return { cheapest, fastest, best: sane.find((o) => o.supplier === named) ?? cheapest };
}

const OUTLIER = 3;

const STATUSES = new Set<RunProgress["status"]>(["queued", "running", "complete", "partial", "failed", "cancelled"]);
const text = (v: string | null | undefined) => (v && v.trim() ? v.trim() : undefined);

/** The cheapest priced offer of an alternative that has the needed quantity in stock, in EUR. */
function altPrice(alt: RunAlternative, needQty: number, rates: Rates): Alternative["price"] {
  let best: NonNullable<Alternative["price"]> | undefined;
  for (const o of alt.offers ?? []) {
    const rate = o.currency === "EUR" ? 1 : rates[o.currency];
    if (o.unit_price_at_need == null || !rate || (o.stock != null && o.stock < needQty)) continue;
    const unitPrice = o.unit_price_at_need * rate;
    if (!best || unitPrice < best.unitPrice) best = { supplier: o.seller, unitPrice, url: o.links?.source_url ?? undefined };
  }
  return best;
}

/** Where one document line stands, given the run status. Missing line: not yet in the run. */
export function lineProgress(found: RunLine | undefined, runStatus: string, rates: Rates = {}): LineProgress {
  const terminal = TERMINAL.has(runStatus);
  const id = found?.identity ?? null;
  const offers = found?.offers ?? [];
  const progress = found?.progress ?? {};
  const nAlternatives = found?.alternatives?.length ?? 0;
  const verdict = found?.verdict?.verdict ?? undefined;
  let phase: LineProgress["phase"];
  if (terminal) {
    phase = offers.length > 0 ? "done" : runStatus === "failed" || runStatus === "cancelled" ? "failed" : "no_data";
  } else if (nAlternatives > 0 || progress.S5 || progress.S6 || progress.S6V) phase = "alternatives";
  else if (verdict) phase = "verdict";
  else if (offers.length > 0) phase = "offers";
  else if (progress.S3 || progress.S3B) phase = "searching";
  else if (id || progress.S1 === "done") phase = "identified"; // prelim done, even without an identity
  else if (runStatus === "running") phase = "identifying";
  else phase = "queued";
  return {
    phase,
    manufacturer: text(id?.manufacturer),
    orderableMpn: text(id?.orderable_mpn),
    package: text(id?.package),
    function: text(id?.function),
    lifecycle: text(id?.lifecycle)?.toUpperCase(),
    datasheetUrl: text(id?.datasheet_url),
    productUrl: text(id?.product_url),
    nOffers: offers.length,
    nSellers: new Set(offers.map((o) => o.seller)).size,
    verdict,
    best: text(found?.verdict?.best?.seller),
    nAlternatives,
    alternatives: found?.alternatives?.length
      ? found.alternatives.map((a) => ({
          mpn: a.mpn,
          manufacturer: text(a.manufacturer),
          dropIn: a.drop_in,
          package: text(a.package),
          differences: text(a.differences),
          compatibility: text(a.compatibility),
          price: altPrice(a, found.need_qty, rates),
        }))
      : undefined,
  };
}

/** A row of the backend's `query` table, as far as the activity summary needs it. */
export interface QueryRow {
  stage: string;
  status: string;
  shardLabel?: string | null;
}

// Pipeline order: stages sharing a label are shown as one step; `phase` indexes PHASES.
export const PHASES = ["BOM", "Identify", "Offers", "Compare", "Alternatives", "Re-check"];
const STEPS: { stages: string[]; label: string; phase: number }[] = [
  { stages: ["S0"], label: "Reading the BOM", phase: 0 },
  { stages: ["T0"], label: "Shipping routes", phase: 0 },
  { stages: ["S1A"], label: "Searching the web for each part", phase: 1 },
  { stages: ["S1"], label: "Identifying parts", phase: 1 },
  { stages: ["S1G", "S2G"], label: "Resolving generic passives", phase: 1 },
  { stages: ["S2"], label: "Choosing what to search", phase: 1 },
  { stages: ["S3R"], label: "Reading distributor pages", phase: 2 },
  { stages: ["S3"], label: "Normalising offers", phase: 2 },
  { stages: ["S4"], label: "Comparing offers", phase: 3 },
  { stages: ["S3BR", "S3B"], label: "Checking brokers", phase: 2 },
  { stages: ["S5S", "S5P", "S5X", "S5"], label: "Looking for alternatives", phase: 4 },
  { stages: ["S6C", "S6R", "S6", "S6V"], label: "Pricing alternatives", phase: 4 },
  { stages: ["S8R", "S8"], label: "Re-checking stock and price", phase: 5 },
];

/** The index in PHASES of the phase the run is in: the latest one with running queries, else the latest started. */
export function phaseOf(activity: StageActivity[]): number {
  const phaseOfStage = (stage: string) => STEPS.find((st) => st.stages.includes(stage))?.phase ?? -1;
  const running = activity.filter((a) => a.running > 0).map((a) => phaseOfStage(a.stage));
  return Math.max(-1, ...(running.length ? running : activity.map((a) => phaseOfStage(a.stage))));
}

/** Per-step counts of the run's queries, in pipeline order, plus a sentence for what runs now. */
export function activityOf(queries: QueryRow[]): { activity: StageActivity[]; current?: string; phase: number } {
  const known = new Map<string, number>();
  STEPS.forEach((st, i) => st.stages.forEach((s) => known.set(s, i)));
  const rows: (StageActivity & { keys: Set<string>; order: number; phase: number })[] = [];
  const byKey = new Map<string, (typeof rows)[number]>();
  for (const q of queries) {
    if (q.stage.startsWith("X")) continue;
    const i = known.get(q.stage);
    const key = i == null ? `?${q.stage}` : `#${i}`;
    let row = byKey.get(key);
    if (!row) {
      row = {
        stage: i == null ? q.stage : STEPS[i].stages[0],
        label: i == null ? q.stage : STEPS[i].label,
        running: 0,
        done: 0,
        failed: 0,
        keys: new Set(),
        order: i ?? STEPS.length,
        phase: i == null ? -1 : STEPS[i].phase,
      };
      byKey.set(key, row);
      rows.push(row);
    }
    if (q.status === "running" || q.status === "paging") {
      row.running++;
      if (q.shardLabel) row.keys.add(q.shardLabel);
    } else if (q.status === "done") row.done++;
    else if (q.status === "failed" || q.status === "abandoned") row.failed++;
  }
  rows.sort((a, b) => a.order - b.order);
  const active = rows.find((r) => r.running > 0);
  let current: string | undefined;
  if (active) {
    const total = active.running + active.done + active.failed;
    const keys = active.keys.size;
    current = `${active.label} · ${active.running} of ${total} ${total === 1 ? "search" : "searches"} running${
      keys > 0 ? ` on ${keys} ${keys === 1 ? "key" : "keys"}` : ""
    }`;
  }
  const phase = Math.max(-1, ...rows.map((r) => r.phase));
  return {
    activity: rows.map(({ stage, label, running, done, failed }) => ({ stage, label, running, done, failed })),
    current,
    phase,
  };
}

/** The run's progress for our BOM lines, from its document (null before it exists). */
export function runProgressOf(
  doc: RunDoc | null,
  lines: BomLine[],
  base: { runId?: string; rates?: Rates; queries?: QueryRow[]; startedAt: number; queueAhead?: number; status?: RunProgress["status"] },
): RunProgress {
  const raw = doc?.run.status ?? "queued";
  const status = base.status ?? (STATUSES.has(raw as RunProgress["status"]) ? (raw as RunProgress["status"]) : "running");
  const act = activityOf(base.queries ?? []);
  const out: Record<string, LineProgress> = {};
  for (const line of lines) out[line.id] = lineProgress(doc ? docLineFor(doc, line) : undefined, doc ? raw : "queued", base.rates);
  return {
    runId: base.runId ?? doc?.run.run_id,
    status,
    queueAhead: status === "queued" ? base.queueAhead : undefined,
    startedAt: base.startedAt,
    queriesOk: Number(doc?.run.queries_ok ?? 0),
    shards: (doc?.run.shards ?? []).map((s) => ({ label: s.label, status: s.status })),
    activity: act.activity,
    current: status === "running" ? act.current : undefined,
    lines: out,
  };
}
