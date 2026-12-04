// The risk agent's two tools, server-side only: a web search and a guarded page/PDF fetch.
//
// Env: optional BRAVE_SEARCH_API_KEY (Brave Search API); without it the search uses DuckDuckGo's
// HTML endpoint, which needs no key but may refuse requests from data-center IPs.

import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { unzlibSync } from "fflate";

const UA = "Mozilla/5.0 (compatible; part-risk/1.0)";
const MAX_TEXT = 12_000;
const MAX_BYTES = 8_000_000;
const TIMEOUT_MS = 15_000;

export interface SearchHit {
  title: string;
  url: string;
  snippet: string;
}

const decodeEntities = (s: string) =>
  s
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)));

const stripTags = (s: string) => decodeEntities(s.replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim();

export async function webSearch(query: string, signal?: AbortSignal): Promise<SearchHit[]> {
  const q = query.slice(0, 300);
  const timeout = AbortSignal.any([AbortSignal.timeout(TIMEOUT_MS), ...(signal ? [signal] : [])]);
  const brave = process.env.BRAVE_SEARCH_API_KEY;
  if (brave) {
    const res = await fetch(`https://api.search.brave.com/res/v1/web/search?count=8&q=${encodeURIComponent(q)}`, {
      headers: { Accept: "application/json", "X-Subscription-Token": brave },
      signal: timeout,
    });
    if (!res.ok) throw new Error(`search answered ${res.status}`);
    const data = await res.json();
    return ((data?.web?.results ?? []) as { title?: string; url?: string; description?: string }[])
      .filter((r) => r.url)
      .slice(0, 8)
      .map((r) => ({ title: stripTags(r.title ?? ""), url: r.url!, snippet: stripTags(r.description ?? "") }));
  }
  // GET first; DuckDuckGo sometimes answers one method with its bot check and the other with results.
  let html = "";
  for (const method of ["GET", "POST"] as const) {
    const res = await fetch(`https://html.duckduckgo.com/html/${method === "GET" ? `?q=${encodeURIComponent(q)}` : ""}`, {
      method,
      headers: { "User-Agent": UA, ...(method === "POST" && { "Content-Type": "application/x-www-form-urlencoded" }) },
      body: method === "POST" ? new URLSearchParams({ q }).toString() : undefined,
      signal: timeout,
    });
    html = res.ok ? await res.text() : "";
    if (res.status === 200 && html.includes("result__a")) break;
  }
  const hits: SearchHit[] = [];
  const re = /<a[^>]+class="result__a"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?(?:class="result__snippet"[^>]*>([\s\S]*?)<\/a>)?/g;
  for (const m of html.matchAll(re)) {
    let url = decodeEntities(m[1]);
    const redirect = url.match(/[?&]uddg=([^&]+)/);
    if (redirect) url = decodeURIComponent(redirect[1]);
    if (url.startsWith("//")) url = `https:${url}`;
    if (!/^https?:\/\//.test(url) || /duckduckgo\.com\/y\.js/.test(url)) continue; // ads
    hits.push({ title: stripTags(m[2]), url, snippet: stripTags(m[3] ?? "") });
    if (hits.length >= 8) break;
  }
  if (!hits.length && (!html || /anomaly|captcha/i.test(html))) {
    const wiki = await wikipediaSearch(q, timeout).catch(() => []);
    if (wiki.length) return wiki;
    throw new Error("the web search refused the request and Wikipedia had nothing");
  }
  return hits;
}

/** Keyless fallback: Wikipedia's search API, good for a maker's history, weak for part numbers. */
async function wikipediaSearch(q: string, signal: AbortSignal): Promise<SearchHit[]> {
  const res = await fetch(
    `https://en.wikipedia.org/w/api.php?action=query&list=search&format=json&srlimit=6&srsearch=${encodeURIComponent(q)}`,
    { headers: { "User-Agent": UA }, signal },
  );
  if (!res.ok) return [];
  const data = await res.json();
  return ((data?.query?.search ?? []) as { title: string; snippet?: string }[]).map((r) => ({
    title: `${r.title} (Wikipedia; the web search was unavailable)`,
    url: `https://en.wikipedia.org/wiki/${encodeURIComponent(r.title.replace(/ /g, "_"))}`,
    snippet: stripTags(r.snippet ?? ""),
  }));
}

// ---- Mouser part lookup ------------------------------------------------------------------------

export const mouserConfigured = () => Boolean(process.env.MOUSER_SEARCH_API_KEY);

interface MouserPart {
  Manufacturer?: string;
  ManufacturerPartNumber?: string;
  Description?: string;
  LifecycleStatus?: string | null;
  Availability?: string | null;
  AvailabilityInStock?: string | null;
  AvailabilityOnOrder?: { Quantity?: number; Date?: string }[] | null;
  FactoryStock?: string | null;
  LeadTime?: string | null;
  Min?: string | null;
  DataSheetUrl?: string | null;
  ProductDetailUrl?: string | null;
  SuggestedReplacement?: string | null;
  PriceBreaks?: { Quantity?: number; Price?: string; Currency?: string }[] | null;
}

/** Live stock, lifecycle, lead time and price breaks at Mouser for a manufacturer part number. */
export async function mouserLookup(mpn: string, signal?: AbortSignal): Promise<string> {
  const key = process.env.MOUSER_SEARCH_API_KEY;
  if (!key) throw new Error("the Mouser lookup is not configured");
  const res = await fetch(`https://api.mouser.com/api/v1/search/partnumber?apiKey=${encodeURIComponent(key)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ SearchByPartRequest: { mouserPartNumber: mpn.trim().slice(0, 40), partSearchOptions: "None" } }),
    signal: AbortSignal.any([AbortSignal.timeout(TIMEOUT_MS), ...(signal ? [signal] : [])]),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data) throw new Error(`Mouser answered ${res.status}`);
  const parts = (data.SearchResults?.Parts ?? []) as MouserPart[];
  if (!parts.length) return `Mouser lists no part matching ${mpn}.`;
  return parts
    .slice(0, 5)
    .map((p) =>
      [
        `${p.ManufacturerPartNumber} by ${p.Manufacturer}: ${p.Description ?? ""}`,
        `  lifecycle: ${p.LifecycleStatus || "active/not stated"}; ${p.Availability ?? "availability unknown"}; in stock ${p.AvailabilityInStock ?? "0"}` +
          `${p.FactoryStock ? `; factory stock ${p.FactoryStock}` : ""}; factory lead time ${p.LeadTime ?? "?"}; MOQ ${p.Min ?? "?"}`,
        p.AvailabilityOnOrder?.length && `  on order: ${p.AvailabilityOnOrder.map((o) => `${o.Quantity} due ${o.Date?.slice(0, 10)}`).join(", ")}`,
        p.PriceBreaks?.length && `  prices: ${p.PriceBreaks.slice(0, 5).map((b) => `${b.Quantity}+ ${b.Price}`).join(", ")}`,
        p.SuggestedReplacement && `  suggested replacement: ${p.SuggestedReplacement}`,
        p.DataSheetUrl && `  datasheet: ${p.DataSheetUrl}`,
        p.ProductDetailUrl && `  page: ${p.ProductDetailUrl}`,
      ]
        .filter(Boolean)
        .join("\n"),
    )
    .join("\n");
}

// ---- fetch_url -----------------------------------------------------------------------------

function privateV4(ip: string): boolean {
  const [a, b] = ip.split(".").map(Number);
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  );
}

function privateIp(ip: string): boolean {
  if (isIP(ip) === 4) return privateV4(ip);
  const v6 = ip.toLowerCase();
  const mapped = v6.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return privateV4(mapped[1]);
  return v6 === "::" || v6 === "::1" || /^f[cd]/.test(v6) || /^fe[89ab]/.test(v6) || v6.startsWith("ff");
}

/** A URL the guard refuses (not public, not http(s)); no other path may read it either. */
export class BlockedUrl extends Error {}

/** Throws unless the URL is http(s) on the default ports and its host resolves to public addresses only. */
async function assertPublic(url: URL) {
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new BlockedUrl("only http and https URLs");
  if (url.port && url.port !== "80" && url.port !== "443") throw new BlockedUrl("only the default ports");
  if (url.username || url.password) throw new BlockedUrl("no credentials in URLs");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (/^localhost$|\.localhost$|\.local$|\.internal$/i.test(host)) throw new BlockedUrl("not a public host");
  const addrs = isIP(host) ? [{ address: host }] : await lookup(host, { all: true });
  if (!addrs.length || addrs.some((a) => privateIp(a.address))) throw new BlockedUrl("not a public host");
}

async function readCapped(res: Response, signal: AbortSignal): Promise<Uint8Array> {
  if (!res.body) return new Uint8Array();
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (!signal.aborted) {
    const { value, done } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.byteLength;
    if (size >= MAX_BYTES) {
      await reader.cancel().catch(() => {});
      break;
    }
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}

export interface FetchedPage {
  url: string;
  kind: "html" | "pdf" | "text";
  title?: string;
  text: string;
}

/** Fetches a public page or PDF as plain text, at most MAX_TEXT characters. */
export async function fetchUrl(raw: string, signal?: AbortSignal): Promise<FetchedPage> {
  const timeout = AbortSignal.any([AbortSignal.timeout(TIMEOUT_MS), ...(signal ? [signal] : [])]);
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new BlockedUrl("not a valid URL");
  }
  let res: Response | undefined;
  for (let hop = 0; hop < 4; hop++) {
    await assertPublic(url);
    res = await fetch(url, {
      headers: { "User-Agent": UA, Accept: "text/html,application/pdf,text/plain;q=0.9,*/*;q=0.5" },
      redirect: "manual",
      signal: timeout,
    });
    const next = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
    if (!next) break;
    await res.body?.cancel().catch(() => {});
    url = new URL(next, url);
    res = undefined;
  }
  if (!res) throw new Error("too many redirects");
  if (!res.ok) throw new Error(`the page answered ${res.status}`);
  const type = res.headers.get("content-type") ?? "";
  const bytes = await readCapped(res, timeout);
  const isPdf = /pdf/i.test(type) || (bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46);
  if (isPdf) {
    const text = pdfText(bytes);
    return {
      url: url.href,
      kind: "pdf",
      text: text || "(The PDF's text could not be extracted; it may be scanned or use embedded font encodings.)",
    };
  }
  const body = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  if (/html|xml/i.test(type) || /^\s*</.test(body)) {
    const title = body.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1];
    return { url: url.href, kind: "html", title: title ? stripTags(title) : undefined, text: htmlText(body) };
  }
  return { url: url.href, kind: "text", text: body.replace(/\s+/g, " ").slice(0, MAX_TEXT) };
}

function htmlText(html: string): string {
  const cleaned = html
    .replace(/<(script|style|noscript|svg|template|iframe)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(br|\/p|\/div|\/li|\/tr|\/h\d|\/td|\/th)[^>]*>/gi, "\n");
  return decodeEntities(cleaned.replace(/<[^>]+>/g, " "))
    .replace(/[ \t\f\v]+/g, " ")
    .replace(/\s*\n\s*/g, "\n")
    .replace(/\n{2,}/g, "\n")
    .trim()
    .slice(0, MAX_TEXT);
}

// ---- best-effort PDF text --------------------------------------------------------------------
// Inflates FlateDecode content streams and reads the literal strings of Tj/TJ operators. Enough
// for most datasheets' headings, ordering tables and lifecycle notes; fonts with custom encodings
// come out empty and are skipped.

const latin1 = new TextDecoder("latin1");

function pdfLiteral(s: string, at: number): [string, number] {
  let out = "";
  let depth = 1;
  let i = at;
  while (i < s.length && depth > 0) {
    const c = s[i];
    if (c === "\\") {
      const n = s[i + 1];
      const esc: Record<string, string> = { n: "\n", r: "", t: " ", b: "", f: "", "(": "(", ")": ")", "\\": "\\" };
      if (n in esc) {
        out += esc[n];
        i += 2;
      } else if (/[0-7]/.test(n)) {
        const oct = s.slice(i + 1, i + 4).match(/^[0-7]{1,3}/)![0];
        out += String.fromCharCode(parseInt(oct, 8));
        i += 1 + oct.length;
      } else i += 2;
      continue;
    }
    if (c === "(") depth++;
    else if (c === ")" && --depth === 0) break;
    out += c;
    i++;
  }
  return [out, i + 1];
}

function contentText(content: string): string {
  let out = "";
  for (const block of content.matchAll(/BT([\s\S]*?)ET/g)) {
    const body = block[1];
    let line = "";
    for (let i = 0; i < body.length; i++) {
      const c = body[i];
      if (c === "(") {
        const [str, next] = pdfLiteral(body, i + 1);
        line += str;
        i = next - 1;
      } else if (c === "]" || (c === "T" && (body[i + 1] === "*" || body[i + 1] === "d" || body[i + 1] === "D"))) {
        line += " ";
      } else if (c === "-" && /^-\d{3,}/.test(body.slice(i, i + 5))) {
        line += " "; // a wide negative kern inside TJ is a word gap
      }
    }
    out += line.replace(/\s+/g, " ").trim() + "\n";
  }
  return out;
}

export function pdfText(bytes: Uint8Array): string {
  const raw = latin1.decode(bytes);
  let text = "";
  const re = /<<([\s\S]{0,600}?)>>\s*stream\r?\n/g;
  for (const m of raw.matchAll(re)) {
    if (text.length >= MAX_TEXT) break;
    const dict = m[1];
    if (/\/Subtype\s*\/(Image|XML)|\/Type\s*\/(XRef|ObjStm|EmbeddedFile)|\/Length1/.test(dict)) continue;
    const start = m.index! + m[0].length;
    const end = raw.indexOf("endstream", start);
    if (end < 0) continue;
    let content: string;
    if (/\/FlateDecode/.test(dict)) {
      if (/\/Filter\s*\[[^\]]*\/[A-Z]\w+\s+\/[A-Z]/.test(dict)) continue; // chained filters
      try {
        content = latin1.decode(unzlibSync(bytes.subarray(start, end)));
      } catch {
        continue;
      }
    } else if (/\/Filter/.test(dict)) continue;
    else content = raw.slice(start, end);
    const chunk = contentText(content);
    // Keep chunks that read as text, not glyph ids.
    const printable = chunk.replace(/[^\x20-\x7e\n -ÿ]/g, "").length;
    if (chunk.trim() && printable / chunk.length > 0.85) text += chunk;
  }
  return text.replace(/[^\S\n]+/g, " ").replace(/\n{2,}/g, "\n").trim().slice(0, MAX_TEXT);
}
