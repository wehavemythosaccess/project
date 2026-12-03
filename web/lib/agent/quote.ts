import { categoryOf } from "@/lib/board";
import { db, ensureSchema } from "@/lib/db";
import { ecbRates } from "@/lib/fx";
import { mockOffers } from "@/lib/sourcing";
import { fetchDoc, sourcerConfigured, startRun } from "@/lib/sourcer/client";
import { bomCsv, docLineFor, isFinished, pickLiveLines, plansFor, type RunDoc } from "@/lib/sourcer/doc";
import type { BomLine, Mode, Offer } from "@/lib/types";

// Server-side quotes for agents (MCP tools `source_bom` and `get_quote`).
// The same rules as the demo's sourceBom stream, split into "start" and "read" so an
// agent can come back later: up to MAX_LIVE_LINES lines go through the real sourcing
// run, every other line and every line the run cannot price in time gets simulated offers.
// Prices are computed here, never taken from the agent.

const MAX_LIVE_LINES = Number(process.env.NEXT_PUBLIC_SOURCER_MAX_LINES) || 8;
const TIMEOUT_MS = (Number(process.env.NEXT_PUBLIC_SOURCER_TIMEOUT_S) || 600) * 1000;
export const MODES: Mode[] = ["cheapest", "best", "fastest"];

/** One BOM line as an agent sends it. */
export interface AgentLineInput {
  /** Manufacturer part number, or a value like "10k" / "100nF" for passives. */
  part: string;
  /** Pieces needed in total. */
  quantity: number;
  /** Footprint or package, e.g. "0603" or "QFN-48". */
  package?: string;
  /** Capacitor, Resistor, Inductor, Diode, IC, Connector, Transistor, Crystal or Other. */
  category?: string;
  /** Reference designators, e.g. ["C1", "C4"]. */
  refs?: string[];
}

export interface QuoteLine {
  lineId: string;
  part: string;
  package: string;
  category: string;
  quantity: number;
  /** "live": real offers from the sourcing run. "simulated": demo offers. "pending": the run is still on it. */
  source: "live" | "simulated" | "pending";
  offers?: Record<Mode, Offer>;
}

export interface Quote {
  quoteId: string;
  board: string;
  /** "sourcing" while some live lines are pending; "ready" once every line has offers. */
  status: "sourcing" | "ready";
  createdAt: string;
  lines: QuoteLine[];
  /** EUR per plan over the lines that have offers. */
  totals: Record<Mode, number>;
}

/** Merges lines with the same part and package and fills in the fields BomLine needs. */
export function toBomLines(input: AgentLineInput[]): BomLine[] {
  const lines = new Map<string, BomLine>();
  for (const item of input) {
    const val = item.part.trim();
    const pkg = item.package?.trim() ?? "";
    const id = `${val}__${pkg}`;
    const refs = item.refs ?? [];
    const category = item.category?.trim() || (refs[0] ? categoryOf(refs[0]) : "Other");
    const same = lines.get(id);
    if (same) {
      same.qty += item.quantity;
      same.refs.push(...refs);
    } else {
      lines.set(id, { id, val, pkg, category, refs: [...refs], qty: item.quantity });
    }
  }
  return [...lines.values()];
}

/** Stores the BOM and starts the live sourcing run. Returns the quote id. */
export async function startQuote(userId: string, board: string, input: AgentLineInput[]): Promise<string> {
  const lines = toBomLines(input);
  let runId: string | null = null;
  let live: BomLine[] = [];
  if (sourcerConfigured) {
    try {
      live = pickLiveLines(lines, MAX_LIVE_LINES);
      runId = await startRun(board, bomCsv(live));
    } catch (error) {
      console.warn("Sourcing backend unavailable, quoting simulated offers:", error);
      live = [];
      runId = null;
    }
  }
  await ensureSchema();
  const [row] = await db()`
    insert into agent_quotes (user_id, board_name, lines, run_id, live_line_ids)
    values (${userId}, ${board}, ${JSON.stringify(lines)}::jsonb, ${runId}, ${JSON.stringify(live.map((l) => l.id))}::jsonb)
    returning id`;
  return row.id;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The quote as it stands right now, or null when it does not exist or belongs to someone else. */
export async function getQuote(userId: string, quoteId: string): Promise<Quote | null> {
  if (!UUID.test(quoteId)) return null;
  await ensureSchema();
  const [row] = await db()`
    select id, board_name, lines, run_id, live_line_ids, created_at from agent_quotes
    where id = ${quoteId}::uuid and user_id = ${userId}`;
  if (!row) return null;

  const lines = row.lines as BomLine[];
  const liveIds = new Set(row.live_line_ids as string[]);
  const createdAt = new Date(row.created_at).getTime();
  const timedOut = Date.now() > createdAt + TIMEOUT_MS;

  let doc: RunDoc | null = null;
  let rates: Record<string, number> = {};
  if (row.run_id && liveIds.size > 0) {
    [doc, rates] = await Promise.all([
      fetchDoc(row.run_id).catch((error) => {
        console.warn("Sourcing run could not be read:", error);
        return null;
      }),
      ecbRates()
        .then((r) => r.eurPer)
        .catch(() => ({})),
    ]);
  }
  const finished = doc ? isFinished(doc) : false;

  const quoted: QuoteLine[] = lines.map((line) => {
    const base = { lineId: line.id, part: line.val, package: line.pkg, category: line.category, quantity: line.qty };
    if (!liveIds.has(line.id)) return { ...base, source: "simulated", offers: mockOffers(line) };
    const found = doc ? docLineFor(doc, line) : undefined;
    // A verdict other than OK is not final: broker offers and alternatives arrive after it.
    if (found && (finished || found.verdict?.verdict === "OK")) {
      const offers = plansFor(found, Date.now(), rates);
      if (offers) return { ...base, source: "live", offers };
    }
    if (finished || timedOut) return { ...base, source: "simulated", offers: mockOffers(line) };
    return { ...base, source: "pending" };
  });

  const totals = Object.fromEntries(
    MODES.map((mode) => [
      mode,
      round2(quoted.reduce((sum, l) => sum + (l.offers ? l.offers[mode].unitPrice * l.quantity : 0), 0)),
    ]),
  ) as Record<Mode, number>;

  return {
    quoteId: row.id,
    board: row.board_name,
    status: quoted.some((l) => l.source === "pending") ? "sourcing" : "ready",
    createdAt: new Date(createdAt).toISOString(),
    lines: quoted,
    totals,
  };
}

export const round2 = (n: number) => Math.round(n * 100) / 100;
