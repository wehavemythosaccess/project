// Keenable search for the part chat: the spec DeepSeek wrote becomes a one-line sourcing run. The line
// is uploaded as kind `generic` with a description "spec:{queries, words}"; the worker routes such lines
// to S1Q/S2Q, which search DigiKey with the chat's phrases and pick up to 3 part numbers, and prices them
// like BOM part numbers (sourcer-backend/CONTRACT.md, "Spec lines"; issue #96). A one-line run costs
// like any one-line run (runCost(1)); until the backend knows spec lines the run may find nothing.

import { DEFAULT_COUNTRY, isCountry } from "../countries";
import { NO_CREDITS, runCost } from "../credits";
import { RunNotFoundError, watchRun } from "../sourcer/client";
import { TERMINAL_RUN, type PricedOffer } from "../sourcer/pricing";

/** Credits of one search: a one-line run. */
export const SEARCH_COST = runCost(1);

export interface Candidate {
  mpn: string;
  /** Lowest unit price at the needed quantity among offers in stock (else among all). */
  unitPrice: number | null;
  currency: string;
  stock: number;
  seller: string;
  url: string | null;
  supplierPn: string | null;
  offers: number;
}

export interface SearchState {
  /** `missing`: the backend has no run with this id (never started, or expired). */
  status: "starting" | "queued" | "running" | "done" | "failed" | "no_credits" | "missing";
  runId: string;
  queries: number;
  candidates: Candidate[];
  /** The run's own status once it ended (complete, partial, failed, cancelled) and the line's verdict. */
  runStatus?: string;
  verdict?: string;
  /** What was sent as the line's part term. */
  term?: string;
  error?: string;
}

// The shape of a generic BOM line that the backend's search reads well (see guessKind in
// sourcer-backend/module/src/csv.ts and S1G): a value, then short qualifiers such as the package
// code, tolerance, voltage and dielectric. Long prose makes the LCSC searches find nothing.
const VALUE = /^\d+(?:[.,]\d+)?(?:[pnuµm]?[fh]|[kmg]?ohm|[kmg]?Ω|ω|[rkmgpnuµ])$|^\d+[rkmgpnuµ]\d+$/i;
const QUALIFIER = /^(?:(?:01005|0201|0402|0603|0805|1206|1210|1812|2010|2512)|±?\d+(?:\.\d+)?%|\d+(?:\.\d+)?v|x7r|x5r|x7s|x6s|np0|c0g|y5v)$/i;
const KIND = /resistor|capacitor|inductor|ferrite|\bled\b|diode/i;

/** "10k 0201 1% thick film chip resistor 1/20 W" -> term "10k 0201 1%", kind word "resistor". */
export function shortTerm(summary: string, category: string): { term: string; description: string } {
  // "1 uF" -> "1uF", "25 V" -> "25V", "1 %" -> "1%"; a package code before a word stays apart.
  const tokens = summary
    .replace(/(\d)\s+(?=(?:[pnuµm]?[fh]|[kmg]?ohm|[kmg]?Ω|ω|v|%|[kmr])(?![a-z]))/gi, "$1")
    .split(/[\s,;]+/)
    .filter(Boolean);
  const value = tokens.find((t) => VALUE.test(t));
  const kept = tokens.filter((t) => t !== value && QUALIFIER.test(t)).slice(0, 4);
  const kind = (summary.match(KIND) ?? category.match(KIND) ?? [""])[0].toLowerCase();
  if (!value) return { term: summary.trim(), description: category };
  return { term: [value, ...kept].join(" "), description: kind || category };
}

const csvCell = (v: string | number) => {
  const s = String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

async function destination(): Promise<string> {
  try {
    const r = await fetch("/api/account");
    const a = r.ok ? await r.json() : null;
    return isCountry(a?.profile?.country) ? a.profile.country : DEFAULT_COUNTRY;
  } catch {
    return DEFAULT_COUNTRY;
  }
}

const norm = (mpn: string) => mpn.toUpperCase().replace(/[\s-]/g, "");

/** Offers of a run line grouped by the part they sell, best first: enough stock, then price. */
export function candidatesOf(offers: PricedOffer[], need: number): Candidate[] {
  const groups = new Map<string, PricedOffer[]>();
  for (const o of offers) {
    const mpn = (o.offered_mpn ?? "").trim();
    if (!mpn) continue;
    const k = norm(mpn);
    groups.set(k, [...(groups.get(k) ?? []), o]);
  }
  const out: Candidate[] = [];
  for (const group of groups.values()) {
    const priced = group.filter((o) => o.unit_price_at_need != null);
    const inStock = priced.filter((o) => (o.stock ?? 0) >= need);
    const best = [...(inStock.length ? inStock : priced)].sort((a, b) => (a.unit_price_at_need ?? 0) - (b.unit_price_at_need ?? 0))[0] ?? group[0];
    out.push({
      mpn: (best.offered_mpn ?? "").trim(),
      unitPrice: best.unit_price_at_need ?? null,
      currency: best.currency,
      stock: Math.max(0, ...group.map((o) => o.stock ?? 0)),
      seller: best.seller,
      url: best.links?.source_url ?? null,
      supplierPn: best.supplier_pn ?? null,
      offers: group.length,
    });
  }
  return out
    .sort((a, b) => Number(b.stock >= need) - Number(a.stock >= need) || (a.unitPrice ?? Infinity) - (b.unitPrice ?? Infinity))
    .slice(0, 3);
}

/** The part of a chat spec the search reads. */
export interface SearchSpec {
  summary: string;
  category: string;
  package: string;
  queries: string[];
}

/** What the worker searches for a spec line: phrases, and the tokens a matching product shows. */
export function specSearch(spec: SearchSpec) {
  const short = shortTerm(spec.summary, spec.category);
  const squash = (t: string) => t.toLowerCase().replace(/\s+/g, "").replace(/[µμ]/g, "u");
  const words = new Set<string>();
  for (const t of short.term.split(" ")) if (t !== short.term) words.add(squash(t));
  if (spec.package) words.add(squash(spec.package.split(/\s/)[0]));
  // Parts without a value (ICs, connectors): the summary's tokens that carry a number, e.g. 60V, QFN-40.
  for (const t of spec.summary.split(/[\s,;()]+/)) if (/\d/.test(t) && t.length >= 2) words.add(squash(t));
  const queries = spec.queries.filter((q) => q.trim()).slice(0, 3);
  return {
    term: short.term,
    queries: queries.length ? queries : [spec.summary],
    words: [...words].filter(Boolean).slice(0, 12),
  };
}

/** The CSV of the one-line run for a spec: kind generic, the short term as mpn, the search in the description. */
export function specCsv(spec: SearchSpec, qty: number): { term: string; csv: string } {
  const search = specSearch(spec);
  const description = "spec:" + JSON.stringify({ queries: search.queries, words: search.words });
  const csv = ["mpn,qty,description,kind", [search.term, Math.max(1, qty), description, "generic"].map(csvCell).join(",")].join("\n");
  return { term: search.term, csv };
}

/**
 * Starts the run `options.runId` for the spec and streams its state until it ends. `qty` is the
 * parts per board that will get this part. With `options.resume` it watches that run, which was
 * started earlier (a reload), and never starts or charges a new one.
 */
export async function* searchSpec(
  label: string,
  spec: SearchSpec,
  qty: number,
  signal: AbortSignal,
  options: { runId: string; resume?: boolean },
): AsyncGenerator<SearchState> {
  const { runId, resume = false } = options;
  const { term, csv } = specCsv(spec, qty);
  let state: SearchState = { status: "starting", runId, queries: 0, candidates: [], term };
  yield state;
  try {
    const deadline = Date.now() + 30 * 60 * 1000;
    const to = resume ? "" : await destination();
    for await (const { doc, queueAhead, queries } of watchRun(label, csv, deadline, signal, { destination: to, runId, resume })) {
      const line = doc.lines[0];
      const done = TERMINAL_RUN.includes(doc.run.status);
      const ended = doc.run.status === "failed" || doc.run.status === "cancelled";
      state = {
        status: ended ? "failed" : done ? "done" : queueAhead > 0 || doc.run.status === "queued" ? "queued" : "running",
        runId,
        queries: queries.length,
        candidates: line ? candidatesOf(line.offers ?? [], line.need_qty || qty) : [],
        runStatus: doc.run.status,
        verdict: line?.verdict?.verdict ?? undefined,
        term,
        error: ended ? `The search run ended as ${doc.run.status}.` : undefined,
      };
      yield state;
      if (done) return;
    }
    // Stopped watching before the run ended (idle or deadline): the run may still finish.
    if (!signal.aborted) yield { ...state, status: "failed", error: "The search run stopped reporting. Close the part and open it again to check on it." };
  } catch (e) {
    if (signal.aborted) return;
    if (e instanceof RunNotFoundError) {
      yield { ...state, status: "missing", error: "This search run is not in the sourcing backend (it never started, or it expired)." };
      return;
    }
    const message = e instanceof Error ? e.message : "The search failed.";
    yield { ...state, status: message.includes(NO_CREDITS) ? "no_credits" : "failed", error: message };
  }
}
