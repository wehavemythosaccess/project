// The risk agent: a JSON-mode loop on Verda. Each turn the model answers one action:
//   {"action":"search","queries":[...]} web search, 1-3 phrases; answers titles, URLs and excerpts
//   {"action":"fetch","url":"..."}      reads a page or PDF (datasheets) as text
//   {"action":"final", ...result}       the assessment (PartRiskResult fields)
// JSON actions instead of native tool calls, so it works with any model Verda serves.
//
// Search backend: Brave when BRAVE_SEARCH_API_KEY is set, else Keenable SELECT when KEENABLE_API_KEYS
// is set (all phrases of one search in one query, at most QUERY_BUDGET queries per analysis,
// 0.10 USD each; page text comes with each hit), else the keyless DuckDuckGo/Wikipedia path.
// Pages are read with our own fetch; when a site refuses it, through Keenable if budget is left.

import { chatJson, parseJsonObject, type ChatMessage } from "./inference";
import { factsPrompt } from "./facts";
import { keenableConfigured, keenableFetch, keenableSearch, QUERY_BUDGET, QUERY_COST_USD } from "./keenable";
import { BlockedUrl, fetchUrl, mouserConfigured, mouserLookup, webSearch } from "./tools";
import { RISK_CATEGORIES, type LineFacts, type PartRiskResult, type RiskFinding, type RiskSeverity } from "./types";

export const MAX_TOOL_STEPS = 8;
/** Steps the progress bar counts: reading the facts, the tool steps, writing the assessment. */
export const TOTAL_STEPS = MAX_TOOL_STEPS + 2;
const DEADLINE_MS = 220_000;
const RESULT_CHARS = 7_000;
/** Search actions per analysis, whatever the backend. */
const MAX_SEARCHES = 4;
const EXCERPT_CHARS = 500;

const SYSTEM = `You are a supply-chain risk analyst for electronic components. You assess one part of a customer's bill of materials before they order a small batch of boards.

Assess:
1. Availability across suppliers: how many independent authorized distributors stock it, whether stock covers the need, broker-only supply, price spread.
2. Stock-out risk: how likely the part goes out of stock or onto allocation in the next months (lifecycle status, NRND/EOL/last-time-buy notices, thin or concentrated stock, long factory lead times, recent shortages of this part family).
3. The manufacturer's track record: how reliable the maker is as a source (size, history of discontinuations or allocations, second sources, acquisitions, quality issues).
Use the web to check what the facts do not tell you: the datasheet and product page (lifecycle, ordering codes), distributor pages, PCN/EOL notices, news about the maker.

Reply with exactly one JSON object per turn and nothing else. Choose one action:
{"action":"search","queries":["<phrase>", "<optional second phrase>", "<optional third phrase>"]}   at most __SEARCHES__ searches in total, so put related phrases into one search
{"action":"fetch","url":"<http(s) URL to read; PDFs work>"}
__MOUSER__{"action":"final","verdict":"low|medium|high","score":0-100,"summary":"<2-3 sentences>","availability":"<1-3 sentences>","stockOutRisk":"<1-3 sentences>","makerTrackRecord":"<1-3 sentences>","findings":[{"category":"${RISK_CATEGORIES.join("|")}","severity":"high|medium|low","score":0-100,"headline":"<short>","detail":"<1-2 sentences with the evidence>","action":"<what the buyer should do>"}],"sources":[{"title":"...","url":"..."}]}

Rules: score is risk, 100 = certain trouble. Base every claim on the facts or on pages you read; say when something is unknown instead of guessing. List in sources only URLs you actually read or that search results showed. Do not repeat a search or fetch you already made. Search results include an excerpt of each page; fetch a page only when you need more of it. Prefer the datasheet URL from the facts when there is one. Be efficient: usually 3-6 tool steps are enough.`;

const MOUSER_ACTION = `{"action":"mouser","mpn":"<manufacturer part number>"}   live stock, lifecycle, factory lead time and on-order quantities at Mouser
`;

/** The page text around the first phrase word that holds a digit (a part number), else its start. */
function excerpt(content: string, phrases: string[]): string {
  const terms = phrases.flatMap((p) => p.split(/\s+/)).filter((t) => /\d/.test(t) && t.length >= 3);
  const lower = content.toLowerCase();
  const at = terms.map((t) => lower.indexOf(t.toLowerCase())).filter((i) => i >= 0).sort((a, b) => a - b)[0] ?? 0;
  const start = Math.max(0, at - EXCERPT_CHARS / 4);
  return (start ? "…" : "") + content.slice(start, start + EXCERPT_CHARS) + (start + EXCERPT_CHARS < content.length ? "…" : "");
}

export type StepFn = (step: number, label: string) => void;

const host = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url.slice(0, 60);
  }
};

const clamp = (n: unknown, d = 50) => (typeof n === "number" && Number.isFinite(n) ? Math.max(0, Math.min(100, Math.round(n))) : d);
const sev = (v: unknown, score: number): RiskSeverity =>
  v === "high" || v === "medium" || v === "low" ? v : score >= 67 ? "high" : score >= 34 ? "medium" : "low";
const text = (v: unknown, max = 1200) => (typeof v === "string" ? v.trim().slice(0, max) : "");

function toResult(raw: Record<string, unknown>, seen: Map<string, string>, model: string): PartRiskResult {
  const score = clamp(raw.score);
  const findings: RiskFinding[] = (Array.isArray(raw.findings) ? raw.findings : [])
    .filter((f): f is Record<string, unknown> => Boolean(f) && typeof f === "object")
    .slice(0, 12)
    .map((f) => {
      const s = clamp(f.score);
      const category = (RISK_CATEGORIES as readonly string[]).includes(f.category as string) ? (f.category as RiskFinding["category"]) : "other";
      return { category, severity: sev(f.severity, s), score: s, headline: text(f.headline, 160), detail: text(f.detail, 800), action: text(f.action, 400) || undefined };
    })
    .filter((f) => f.headline)
    .sort((a, b) => b.score - a.score);
  const sources: { title: string; url: string }[] = [];
  const add = (url: string, title: string) => {
    if (/^https?:\/\//.test(url) && !sources.some((s) => s.url === url) && sources.length < 12) sources.push({ url, title: title || host(url) });
  };
  for (const s of Array.isArray(raw.sources) ? raw.sources : []) {
    const url = text((s as { url?: unknown })?.url, 1000);
    if (seen.has(url)) add(url, text((s as { title?: unknown })?.title, 200) || seen.get(url)!);
  }
  if (!sources.length) for (const [url, title] of seen) add(url, title);
  return {
    verdict: sev(raw.verdict, score),
    score,
    summary: text(raw.summary) || "No summary given.",
    availability: text(raw.availability) || "Unknown.",
    stockOutRisk: text(raw.stockOutRisk) || "Unknown.",
    makerTrackRecord: text(raw.makerTrackRecord) || "Unknown.",
    findings,
    sources,
    model,
  };
}

export async function analyzePart(facts: LineFacts, onStep: StepFn, signal?: AbortSignal): Promise<PartRiskResult> {
  const started = Date.now();
  const messages: ChatMessage[] = [
    { role: "system", content: SYSTEM.replace("__MOUSER__", mouserConfigured() ? MOUSER_ACTION : "").replace("__SEARCHES__", String(MAX_SEARCHES)) },
    {
      role: "user",
      content: `Facts from our sourcing run (${new Date().toISOString().slice(0, 10)}):\n${factsPrompt(facts)}\n\nYou have at most ${MAX_TOOL_STEPS} tool steps. Start.`,
    },
  ];
  /** URL -> title of every page read or search result shown; only these may be cited. */
  const seen = new Map<string, string>();
  const done = new Set<string>();
  /** Page text that came with search hits, by URL: the fallback when a fetch fails. */
  const pages = new Map<string, string>();
  const keenable = !process.env.BRAVE_SEARCH_API_KEY && keenableConfigured();
  let searches = 0;
  let keenableQueries = 0;
  let model = "";
  onStep(1, "Reading the offers and the part's identity");

  for (let step = 0; ; step++) {
    const last = step >= MAX_TOOL_STEPS || Date.now() - started > DEADLINE_MS;
    if (last) {
      onStep(TOTAL_STEPS, "Writing the assessment");
      messages.push({ role: "user", content: 'No more tool steps. Reply now with the {"action":"final", ...} object.' });
    }
    const reply = await chatJson(messages, { signal, maxTokens: last ? 6000 : 3000 });
    model = reply.model;
    const action = parseJsonObject(reply.content);
    messages.push({ role: "assistant", content: reply.content.slice(0, 4000) });
    if (!action) {
      if (last) throw new Error("The model did not answer with an assessment.");
      messages.push({ role: "user", content: "That was not one JSON object. Reply with exactly one JSON object." });
      continue;
    }
    if (action.action === "final" || last) {
      if (action.action !== "final" && !("findings" in action)) throw new Error("The model did not answer with an assessment.");
      onStep(TOTAL_STEPS, "Writing the assessment");
      if (keenableQueries) console.info(`part-risk: ${keenableQueries} Keenable queries, ${(keenableQueries * QUERY_COST_USD).toFixed(2)} USD`);
      return toResult(action, seen, model);
    }
    const phrases = (Array.isArray(action.queries) ? action.queries : [action.query])
      .filter((q): q is string => typeof q === "string" && Boolean(q.trim()))
      .map((q) => q.trim().slice(0, 200))
      .slice(0, 3);
    const key = `${action.action}:${action.action === "search" ? phrases.join("|") : String(action.url ?? action.mpn ?? "")}`;
    let result: string;
    if (done.has(key)) {
      result = "You already did that. Choose something else or give the final answer.";
    } else if (action.action === "search" && phrases.length && (searches >= MAX_SEARCHES || (keenable && keenableQueries >= QUERY_BUDGET))) {
      result = "The search budget is used up. Fetch a known URL or give the final answer.";
    } else if (action.action === "search" && phrases.length) {
      done.add(key);
      searches++;
      onStep(step + 2, `Searching the web: ${phrases.join(" · ").slice(0, 90)}`);
      try {
        let hits: { title: string; url: string; snippet?: string; content?: string }[];
        if (keenable) {
          keenableQueries++;
          hits = await keenableSearch(phrases, signal);
        } else {
          hits = [];
          for (const q of phrases) for (const h of await webSearch(q, signal)) if (!hits.some((x) => x.url === h.url)) hits.push(h);
        }
        hits = hits.slice(0, 15);
        for (const h of hits) {
          if (!seen.has(h.url)) seen.set(h.url, h.title);
          if (h.content) pages.set(h.url, h.content);
        }
        result = hits.length
          ? hits.map((h, i) => `${i + 1}. ${h.title}\n   ${h.url}\n   ${h.content ? excerpt(h.content, phrases) : h.snippet}`).join("\n")
          : "No results.";
        const left = Math.min(MAX_SEARCHES - searches, keenable ? QUERY_BUDGET - keenableQueries : Infinity);
        result += `\n(${left} searches left)`;
      } catch (e) {
        result = `Search failed: ${e instanceof Error ? e.message : e}. Try fetching a known URL instead (e.g. the datasheet or a distributor search page).`;
      }
    } else if (action.action === "fetch" && typeof action.url === "string" && action.url.trim()) {
      done.add(key);
      onStep(step + 2, `${/\.pdf($|\?)/i.test(action.url) || /datasheet/i.test(action.url) ? "Reading the datasheet" : "Reading"} on ${host(action.url)}`);
      try {
        const page = await fetchUrl(action.url, signal);
        seen.set(page.url, page.title || host(page.url));
        seen.set(action.url, page.title || host(page.url));
        result = `${page.kind.toUpperCase()} ${page.url}${page.title ? ` "${page.title}"` : ""}\n${page.text.slice(0, RESULT_CHARS)}`;
      } catch (e) {
        result = `Fetch failed: ${e instanceof Error ? e.message : e}.`;
        const cached = pages.get(action.url);
        if (keenable && keenableQueries < QUERY_BUDGET && !(e instanceof BlockedUrl)) {
          keenableQueries++;
          const text = await keenableFetch(action.url, signal).catch(() => "");
          if (text) {
            seen.set(action.url, seen.get(action.url) ?? host(action.url));
            result = `PAGE ${action.url} (read through Keenable)\n${text.slice(0, RESULT_CHARS)}`;
          }
        }
        if (result.startsWith("Fetch failed") && cached) result += ` The search showed this much of the page:\n${cached}`;
      }
    } else if (action.action === "mouser" && mouserConfigured() && typeof action.mpn === "string" && action.mpn.trim()) {
      done.add(key);
      onStep(step + 2, `Checking live stock at Mouser: ${action.mpn.slice(0, 40)}`);
      try {
        result = await mouserLookup(action.mpn, signal);
        seen.set(`https://www.mouser.com/c/?q=${encodeURIComponent(action.mpn.trim())}`, `Mouser: ${action.mpn.trim()}`);
      } catch (e) {
        result = `Mouser lookup failed: ${e instanceof Error ? e.message : e}.`;
      }
    } else {
      result = 'Unknown action. Use "search", "fetch"' + (mouserConfigured() ? ', "mouser"' : "") + ' or "final".';
    }
    if (signal?.aborted) throw new Error("Cancelled.");
    messages.push({ role: "user", content: `Tool result (step ${step + 1} of ${MAX_TOOL_STEPS}):\n${result}` });
  }
}
