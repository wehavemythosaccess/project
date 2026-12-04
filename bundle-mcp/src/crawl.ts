// Find and download every JS file a page loads: <script> tags, preloads,
// inline scripts, and the lazy chunks those scripts reference.

export interface Asset {
  url: string;
  code: string;
}

export interface CrawlOptions {
  maxFiles?: number;
  headers?: Record<string, string>;
  /** Also follow scripts on unrelated domains (analytics, CDNs). Off by default. */
  allOrigins?: boolean;
  log?: (msg: string) => void;
}

export interface CrawlResult {
  pageUrl: string;
  origin: string;
  assets: Asset[];
}

const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36";

const STATIC_EXT = /\.(css|png|jpe?g|gif|svg|webp|avif|ico|woff2?|ttf|otf|eot|mp4|webm|mp3|wav|map|json|txt|wasm)(\?|$)/i;

export async function crawl(start: string, opts: CrawlOptions = {}): Promise<CrawlResult> {
  const maxFiles = opts.maxFiles ?? 400;
  const log = opts.log ?? (() => {});
  const headers = { "user-agent": UA, ...opts.headers };

  const res = await retry(() => fetch(start, { headers, redirect: "follow", signal: AbortSignal.timeout(30_000) }));
  if (!res.ok) throw new Error(`GET ${start} -> HTTP ${res.status}`);
  const pageUrl = res.url || start;
  const origin = new URL(pageUrl).origin;
  const html = await res.text();
  log(`page ${pageUrl} (${html.length} bytes)`);

  const assets: Asset[] = [];
  const seen = new Set<string>();
  const queue: string[] = [];
  let publicPath: string | undefined;
  if (html.includes("/_next/")) publicPath = origin + "/_next/";

  const allowed = (u: string) => {
    if (opts.allOrigins) return true;
    try {
      return siteOf(new URL(u).hostname) === siteOf(new URL(pageUrl).hostname);
    } catch {
      return false;
    }
  };
  const enqueue = (u: string | undefined) => {
    if (!u) return;
    const clean = u.split("#")[0];
    if (seen.has(clean) || STATIC_EXT.test(clean) || !allowed(clean)) return;
    seen.add(clean);
    queue.push(clean);
  };

  // External scripts and preloads.
  for (const tag of html.match(/<(script|link)\b[^>]*>/gi) ?? []) {
    const attrs = parseAttrs(tag);
    if (tag.toLowerCase().startsWith("<script")) {
      if (attrs.src) enqueue(resolve(attrs.src, pageUrl));
    } else {
      const rel = (attrs.rel ?? "").toLowerCase();
      const isScript = rel.includes("modulepreload") || ((rel.includes("preload") || rel.includes("prefetch")) && attrs.as === "script");
      if (isScript && attrs.href) enqueue(resolve(attrs.href, pageUrl));
    }
  }

  // Inline scripts (skip JSON blobs and templates).
  let inline = 0;
  for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    const attrs = parseAttrs(`<script ${m[1]}>`);
    if (attrs.src) continue;
    const type = (attrs.type ?? "").toLowerCase();
    if (type && !/^(module|text\/javascript|application\/javascript)$/.test(type)) continue;
    if (!m[2].trim()) continue;
    const url = `${pageUrl}#inline-${++inline}`;
    assets.push({ url, code: m[2] });
    for (const ref of chunkRefs(m[2], pageUrl, publicPath)) enqueue(ref);
  }

  // Breadth-first over scripts and the chunks they mention.
  const concurrency = 8;
  while (queue.length && assets.length < maxFiles) {
    const batch = queue.splice(0, Math.min(concurrency, maxFiles - assets.length));
    const got = await Promise.all(batch.map((u) => get(u, headers)));
    for (let i = 0; i < batch.length; i++) {
      const code = got[i];
      if (code == null) continue;
      assets.push({ url: batch[i], code });
      const pp = code.match(/\.p\s*=\s*"([^"]*\/)"/);
      if (pp && !publicPath) publicPath = resolve(pp[1], batch[i]);
      for (const ref of chunkRefs(code, batch[i], publicPath)) enqueue(ref);
    }
    log(`fetched ${assets.length} files, ${queue.length} queued`);
  }
  if (queue.length) log(`stopped at --max-files ${maxFiles}; ${queue.length} files not scanned`);
  return { pageUrl, origin, assets };
}

async function get(url: string, headers: Record<string, string>): Promise<string | null> {
  try {
    const res = await retry(() => fetch(url, { headers, signal: AbortSignal.timeout(20_000) }));
    if (!res.ok) return null;
    const type = res.headers.get("content-type") ?? "";
    if (type && !/javascript|ecmascript|text\/plain|octet-stream/.test(type)) return null;
    return await res.text();
  } catch {
    return null;
  }
}

/** GETs are safe to repeat: one retry on connection errors. */
async function retry<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch {
    return fn();
  }
}

/** Script URLs referenced from JS: string literals ending in .js plus webpack chunk maps. */
export function chunkRefs(code: string, scriptUrl: string, publicPath?: string): string[] {
  const out = new Set<string>();
  const base = (p: string) => {
    if (/^https?:\/\//.test(p) || p.startsWith("/") || p.startsWith(".")) return resolve(p, scriptUrl);
    return resolve(p, publicPath ?? scriptUrl);
  };
  const add = (p: string) => {
    const u = base(p);
    if (u) out.add(u);
    // Unknown webpack publicPath: also try the site root ("static/chunks/x.js" from /static/main.js).
    if (!publicPath && !/^(https?:|\/|\.)/.test(p)) {
      const r = resolve("/" + p, scriptUrl);
      if (r) out.add(r);
    }
  };

  for (const m of code.matchAll(/["'`]((?:https?:\/\/|\.{0,2}\/)?[\w\-.@~/]*?[\w\-]\.m?js)["'`]/g)) {
    const p = m[1];
    if (p.length > 300 || /^[\w-]+\.m?js$/.test(p) && !/[a-f0-9]{6,}|chunk/i.test(p)) continue; // "foo.js" in prose
    if (p.includes("node_modules")) continue;
    add(p);
  }

  // webpack: "static/chunks/" + e + "." + {12:"ab12cd",...}[e] + ".js"
  // optionally with a name map: ({12:"pages/x"}[e] || e)
  const wp = /"([\w\-./]*)"\s*\+\s*(?:\(\s*\{([^{}]*)\}\s*\[\s*\w+\s*\]\s*\|\|\s*\w+\s*\)|\w+)\s*\+\s*"([.\-])"\s*\+\s*\{([^{}]*)\}\s*\[\s*\w+\s*\]\s*\+\s*"(\.m?js)"/g;
  for (const m of code.matchAll(wp)) {
    const [, prefix, namesRaw, sep, hashesRaw, ext] = m;
    const names = parseMap(namesRaw ?? "");
    for (const [id, hash] of Object.entries(parseMap(hashesRaw))) {
      add(`${prefix}${names[id] ?? id}${sep}${hash}${ext}`);
    }
  }
  return [...out];
}

function parseMap(raw: string): Record<string, string> {
  const map: Record<string, string> = {};
  for (const m of raw.matchAll(/["']?([\w\-./]+)["']?\s*:\s*["']([^"']+)["']/g)) map[m[1]] = m[2];
  return map;
}

function parseAttrs(tag: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  for (const m of tag.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)) {
    attrs[m[1].toLowerCase()] = decodeEntities(m[2] ?? m[3] ?? m[4] ?? "");
  }
  return attrs;
}

function decodeEntities(s: string) {
  return s.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#x2F;/gi, "/").replace(/&#39;/g, "'");
}

function resolve(p: string, base: string): string | undefined {
  try {
    const u = new URL(p, base);
    return /^https?:$/.test(u.protocol) ? u.href : undefined;
  } catch {
    return undefined;
  }
}

/** Rough registrable domain: last two labels (three for co.uk-style). */
export function siteOf(host: string): string {
  if (/^[\d.]+$/.test(host) || host === "localhost") return host;
  const parts = host.split(".");
  const n = parts.length >= 3 && parts[parts.length - 2].length <= 3 && parts[parts.length - 1].length === 2 ? 3 : 2;
  return parts.slice(-n).join(".");
}
