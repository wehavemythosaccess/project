// Keenable search for the part chat: the spec DeepSeek wrote becomes a one-line sourcing run of kind
// `generic` (the same path a BOM line such as "100nF 0402" takes: S1G/S2G find up to 3 part numbers on
// LCSC, S3/S4 price them). That path matches a value and a package code, so it fits resistors,
// capacitors, inductors and LEDs; a dedicated kind for every other part is planned in issue #96.
// A run costs one credit, like any other.

import { DEFAULT_COUNTRY, isCountry } from "../countries";
import { NO_CREDITS } from "../credits";
import { watchRun } from "../sourcer/client";
import { TERMINAL_RUN, type PricedOffer } from "../sourcer/pricing";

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
  status: "starting" | "queued" | "running" | "done" | "failed" | "no_credits";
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

/**
 * Starts the run and streams its state until it ends. `term` is the spec's one-line summary,
 * `qty` the parts per board that will get this part.
 */
export async function* searchSpec(
  label: string,
  term: string,
  description: string,
  qty: number,
  signal: AbortSignal,
): AsyncGenerator<SearchState> {
  const short = shortTerm(term, description);
  let state: SearchState = { status: "starting", runId: "", queries: 0, candidates: [], term: short.term };
  yield state;
  const csv = ["mpn,qty,description,kind", [short.term, Math.max(1, qty), short.description, "generic"].map(csvCell).join(",")].join("\n");
  try {
    const deadline = Date.now() + 30 * 60 * 1000;
    for await (const { runId, doc, queueAhead, queries } of watchRun(label, csv, deadline, signal, { destination: await destination() })) {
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
        term: short.term,
        error: ended ? `The search run ended as ${doc.run.status}.` : undefined,
      };
      yield state;
      if (done) return;
    }
  } catch (e) {
    if (signal.aborted) return;
    const message = e instanceof Error ? e.message : "The search failed.";
    yield { ...state, status: message.includes(NO_CREDITS) ? "no_credits" : "failed", error: message };
  }
}
