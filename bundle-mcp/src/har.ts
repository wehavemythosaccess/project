// Read a browser HAR export instead of crawling. This is the way past bot
// walls (Cloudflare, Akamai, PerimeterX): the browser already passed them,
// and the HAR holds both the JS it loaded and the API calls it really made.
//
// Chrome/Edge/Firefox: DevTools -> Network -> reload, click around ->
// right-click -> "Save all as HAR with content".

import { readFileSync } from "node:fs";
import type { Asset } from "./crawl.ts";
import { siteOf } from "./crawl.ts";

export interface Observed {
  method: string;
  url: string;
  /** Raw request body, if any. */
  body?: string;
  contentType?: string;
}

export interface HarResult {
  pageUrl: string;
  origin: string;
  assets: Asset[];
  observed: Observed[];
}

export interface HarEntry {
  request: { method: string; url: string; postData?: { mimeType?: string; text?: string } };
  response?: { status?: number; content?: { mimeType?: string; text?: string; encoding?: string } };
  _resourceType?: string;
}

export function fromHar(file: string, opts: { allOrigins?: boolean; pageUrl?: string } = {}): HarResult {
  const har = JSON.parse(readFileSync(file, "utf8"));
  const entries: HarEntry[] = har?.log?.entries ?? [];
  if (!entries.length) throw new Error(`${file}: no entries (is it a HAR file?)`);
  return fromEntries(entries, opts);
}

/** Shared by HAR files and `scan --browser`, which records the same shape over CDP. */
export function fromEntries(entries: HarEntry[], opts: { allOrigins?: boolean; pageUrl?: string } = {}): HarResult {
  const isDoc = (e: HarEntry) => e._resourceType === "document" || /text\/html/.test(e.response?.content?.mimeType ?? "");
  const pageUrl = opts.pageUrl ?? (entries.find(isDoc) ?? entries[0]).request.url;
  const origin = new URL(pageUrl).origin;
  const site = siteOf(new URL(pageUrl).hostname);
  const sameSite = (u: string) => {
    if (opts.allOrigins) return true;
    try {
      return siteOf(new URL(u).hostname) === site;
    } catch {
      return false;
    }
  };

  const assets: Asset[] = [];
  const observed: Observed[] = [];
  const seen = new Set<string>();
  for (const e of entries) {
    const url = e.request.url;
    if (!/^https?:/.test(url) || !sameSite(url)) continue;
    const content = e.response?.content;
    const mime = content?.mimeType ?? "";
    const text = content?.text == null ? undefined : content.encoding === "base64" ? Buffer.from(content.text, "base64").toString("utf8") : content.text;
    const type = e._resourceType ?? "";

    if (type === "script" || /javascript|ecmascript/.test(mime)) {
      if (text && !seen.has(url)) {
        seen.add(url);
        assets.push({ url, code: text });
      }
    } else if (isDoc(e)) {
      let n = 0;
      for (const m of (text ?? "").matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
        if (/\bsrc\s*=/.test(m[1]) || !m[2].trim()) continue;
        if (/type\s*=\s*["']?(?!module|text\/javascript|application\/javascript)[\w/+-]+/i.test(m[1])) continue;
        assets.push({ url: `${url}#inline-${++n}`, code: m[2] });
      }
    } else if (type === "xhr" || type === "fetch" || (!type && /json|xml|text\/plain/.test(mime))) {
      observed.push({ method: e.request.method.toUpperCase(), url, body: e.request.postData?.text, contentType: e.request.postData?.mimeType });
    }
  }
  return { pageUrl, origin, assets, observed };
}
