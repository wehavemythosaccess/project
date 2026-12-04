import type { BomLine, LineProgress, RunProgress, StageActivity } from "../types";
import { altOffer, isGeneric, partTerm as termOf, TERMINAL_RUN, type PricedLine, type PricedOffer, type Rates } from "./pricing";

export type { Rates } from "./pricing";

// Adapter between the order page and the sourcing backend's run document
// (sourcer-backend/schema/sourcing-run.schema.json, contract in sourcer-backend/CONTRACT.md).
// Pure functions only; the backend connection lives in ./client.ts, the pricing rules in ./pricing.ts.

/** The parts of the run document this adapter reads. Unknown properties are ignored. */
export interface RunDoc {
  run: {
    run_id: string;
    status: string;
    queries_ok?: number | null;
    /** Boards the run buys parts for (need_qty = qty per board x build_qty). */
    build_qty?: number | null;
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

export type RunOffer = PricedOffer;

export interface RunLine extends PricedLine {
  identity?: RunIdentity | null;
  /** Stage -> status of its rows for this line ("paging", "done", "stale"). */
  progress?: Record<string, string> | null;
  alternatives?: RunAlternative[] | null;
  kind?: string | null;
  /** Status of the newest alternatives request for the line (request_alternatives), null when none. */
  alt_search?: string | null;
}

export interface RunAlternative {
  mpn: string;
  manufacturer?: string | null;
  drop_in: string;
  package?: string | null;
  differences?: string | null;
  compatibility?: string | null;
  urls?: string[] | null;
  offers?: RunOffer[] | null;
}

export const isFinished = (doc: RunDoc) => TERMINAL_RUN.includes(doc.run.status);

const ALT_SEARCH = new Set(["queued", "running", "done", "failed"]);
/** An alternatives request still waits or runs for this line. */
export const altPending = (s?: string | null) => s === "queued" || s === "running";
/** Some line of the run waits for alternatives asked for after the run. */
export const altsPending = (doc: RunDoc) => doc.lines.some((l) => altPending(l.alt_search));

/** The part term sent for a line: the value for real part numbers, "<value> <package>" for passives. */
export const partTerm = (line: BomLine) => termOf(line.val, line.pkg, line.category);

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
  const rows = lines.map((l) => [partTerm(l), l.qty, l.category, isGeneric(l.category) ? "generic" : ""].map(cell).join(","));
  return ["mpn,qty,description,kind", ...rows].join("\n");
}

/** The document line for one of ours: the backend echoes the trimmed part term in `mpn`. */
export const docLineFor = (doc: RunDoc, line: BomLine) =>
  doc.lines.find((l) => l.mpn.toLowerCase() === partTerm(line).trim().toLowerCase());

const STATUSES = new Set<RunProgress["status"]>(["queued", "running", "complete", "partial", "failed", "cancelled"]);
const text = (v: string | null | undefined) => (v && v.trim() ? v.trim() : undefined);
/** A list without its empty entries; undefined when nothing is left. */
const texts = (v: (string | null)[] | null | undefined) => {
  const kept = (v ?? []).map(text).filter((t): t is string => Boolean(t));
  return kept.length ? kept : undefined;
};

/** Where one document line stands, given the run status. Missing line: not yet in the run. */
export function lineProgress(
  found: RunLine | undefined,
  runStatus: string,
  rates: Rates = {},
  today = Date.now(),
): LineProgress {
  const terminal = TERMINAL_RUN.includes(runStatus);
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
    runLineId: found?.line_id,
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
          urls: texts(a.urls),
          offer: altOffer(a, found.need_qty, today, rates),
        }))
      : undefined,
    altSearch: found?.alt_search && ALT_SEARCH.has(found.alt_search) ? (found.alt_search as LineProgress["altSearch"]) : undefined,
    altEligible: found
      ? found.kind !== "generic" && nAlternatives === 0 && !altPending(found.alt_search) && found.alt_search !== "done"
      : false,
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
    buildQty: doc?.run.build_qty != null ? Number(doc.run.build_qty) : undefined,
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
