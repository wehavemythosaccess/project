// Finds datasheets for the fit check by part number, server-side only.
//
// A replacement from a sourcing run mostly carries distributor pages, and those refuse a request
// from the sandbox. So before a check the server looks the datasheet up itself: at Mouser (when
// MOUSER_SEARCH_API_KEY is set) and with the web search of the risk agent (lib/partRisk/tools.ts).
// The links go in front of the part's own; the script in the sandbox reads the first that answers.

import type { FitPart } from "@/lib/fit";
import { webSearch, type SearchHit } from "@/lib/partRisk/tools";

const TIMEOUT_MS = 9_000;
/** How many links one part takes into the sandbox, found and own together. */
export const MAX_SHEET_URLS = 8;
// Sites that answer a sandbox with a bot check or wrap the PDF in a viewer page: tried last.
const WALLED = /(^|\.)(digikey|mouser|arrow|farnell|newark|element14|rs-online|rsdelivers|lcsc|octopart|findchips|alldatasheet|datasheetcatalog|datasheet4u|ebay|amazon|aliexpress)\./i;

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
const hostOf = (url: string) => {
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
};
const isPdf = (url: string) => /\.pdf($|[?#])/i.test(url);

/** The start of the part number that a datasheet's name shares with it: "DMN6068SE-13" → "dmn6068". */
const keyOf = (mpn: string) => norm(mpn).slice(0, 7);

/**
 * Orders search hits for one part, the likeliest datasheet first, and drops the rest:
 * a hit counts when its link or title names the part and it is a PDF or calls itself a datasheet.
 */
export function pickSheets(mpn: string, hits: SearchHit[]): string[] {
  const key = keyOf(mpn);
  if (key.length < 4) return [];
  const scored: { url: string; score: number }[] = [];
  for (const hit of hits) {
    if (!/^https?:\/\//i.test(hit.url) || hit.url.length >= 600) continue;
    const inUrl = norm(hit.url).includes(key);
    if (!inUrl && !norm(hit.title).includes(key)) continue;
    const pdf = isPdf(hit.url);
    if (!pdf && !/data-?sheet/i.test(hit.url + " " + hit.title)) continue;
    const score = (pdf ? 4 : 0) + (inUrl ? 2 : 0) + (WALLED.test(hostOf(hit.url)) ? -8 : 0);
    scored.push({ url: hit.url, score });
  }
  return scored.sort((a, b) => b.score - a.score).map((s) => s.url);
}

/** The datasheet link Mouser has for the part; "" without a key or a match. */
async function mouserSheet(mpn: string, signal: AbortSignal): Promise<string> {
  const key = process.env.MOUSER_SEARCH_API_KEY;
  if (!key) return "";
  const res = await fetch(`https://api.mouser.com/api/v1/search/partnumber?apiKey=${encodeURIComponent(key)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ SearchByPartRequest: { mouserPartNumber: mpn.slice(0, 40), partSearchOptions: "None" } }),
    signal,
  });
  if (!res.ok) return "";
  const data = (await res.json().catch(() => null)) as {
    SearchResults?: { Parts?: { ManufacturerPartNumber?: string; DataSheetUrl?: string | null }[] };
  } | null;
  const parts = data?.SearchResults?.Parts ?? [];
  const exact = parts.find((p) => norm(p.ManufacturerPartNumber ?? "") === norm(mpn) && p.DataSheetUrl);
  const url = (exact ?? parts.find((p) => p.DataSheetUrl))?.DataSheetUrl ?? "";
  return /^https?:\/\//i.test(url) && url.length < 600 ? url : "";
}

/**
 * The part with datasheet links found by its number in front of its own links, PDFs first.
 * Never throws: a search that fails or runs out of time leaves the part as it came.
 */
export async function withSheets(part: FitPart): Promise<FitPart> {
  const own = part.urls ?? [];
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  const query = [part.mpn, part.manufacturer, "datasheet pdf"].filter(Boolean).join(" ");
  const [hits, mouser] = await Promise.all([
    webSearch(query, signal).catch((e) => {
      console.error("fit-check: datasheet search", part.mpn, e instanceof Error ? e.message : e);
      return [] as SearchHit[];
    }),
    mouserSheet(part.mpn, signal).catch(() => ""),
  ]);
  const found = pickSheets(part.mpn, hits);
  // Mouser's link sits on its own site, behind the found ones that are not walled.
  const open = found.filter((u) => !WALLED.test(hostOf(u)));
  const walled = found.filter((u) => WALLED.test(hostOf(u)));
  const ordered = [...own.filter(isPdf), ...open, ...(mouser ? [mouser] : []), ...own.filter((u) => !isPdf(u)), ...walled];
  return { ...part, urls: [...new Set(ordered)].slice(0, MAX_SHEET_URLS) };
}
