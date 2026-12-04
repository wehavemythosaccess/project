// Drive a real Chrome over the DevTools protocol (CDP) for sites behind bot
// walls (Cloudflare, Akamai, DataDome, PerimeterX). A real browser passes the
// challenge once; scanning records what it loads, and serving runs each API
// call as fetch() inside a tab on that site, with its cookies and session.
//
//   bundle-mcp chrome                  # Chrome with --remote-debugging-port=9222
//   bundle-mcp scan <url> --browser
//   bundle-mcp serve <manifest> --browser

import { spawn } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { HarEntry } from "./har.ts";

export const DEFAULT_CDP = "http://127.0.0.1:9222";
const WALL_TITLE = /just a moment|attention required|access (to this page )?(has been )?denied|are you a (human|robot)|captcha|pardon our interruption/i;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Target {
  id: string;
  type: string;
  url: string;
  webSocketDebuggerUrl: string;
}

/** Minimal CDP client over Node's built-in WebSocket. */
class Cdp {
  private ws: WebSocket;
  private next = 0;
  private pending = new Map<number, { ok: (v: any) => void; fail: (e: Error) => void }>();
  private handlers = new Map<string, ((p: any) => void)[]>();

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id != null) {
        const p = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) p?.fail(new Error(`${msg.error.message} (${msg.error.code})`));
        else p?.ok(msg.result);
      } else {
        for (const h of this.handlers.get(msg.method) ?? []) h(msg.params);
      }
    });
  }

  static async connect(url: string): Promise<Cdp> {
    const ws = new WebSocket(url);
    await new Promise<void>((ok, fail) => {
      ws.addEventListener("open", () => ok(), { once: true });
      ws.addEventListener("error", () => fail(new Error(`cannot connect to ${url}`)), { once: true });
    });
    return new Cdp(ws);
  }

  send<T = any>(method: string, params: object = {}): Promise<T> {
    const id = ++this.next;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((ok, fail) => this.pending.set(id, { ok, fail }));
  }

  on(method: string, fn: (p: any) => void) {
    this.handlers.set(method, [...(this.handlers.get(method) ?? []), fn]);
  }

  close() {
    this.ws.close();
  }
}

async function http<T>(cdp: string, path: string, method = "GET"): Promise<T> {
  let res: Response;
  try {
    res = await fetch(cdp.replace(/\/+$/, "") + path, { method });
  } catch {
    throw new Error(`no Chrome DevTools endpoint at ${cdp}. Start one with: bundle-mcp chrome`);
  }
  if (!res.ok) throw new Error(`${method} ${path} -> HTTP ${res.status}: ${await res.text()}`);
  return res.json() as Promise<T>;
}

const newTab = (cdp: string, url: string) => http<Target>(cdp, `/json/new?${encodeURI(url)}`, "PUT");
const closeTab = (cdp: string, id: string) => http(cdp, `/json/close/${id}`).catch(() => {});

async function evaluate<T>(c: Cdp, expression: string): Promise<T> {
  const r = await c.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value as T;
}

/** Wait until a bot-wall interstitial has turned into the real page. */
async function waitPastWall(c: Cdp, maxMs: number, log: (m: string) => void) {
  const start = Date.now();
  let warned = false;
  let reloads = 0;
  while (Date.now() - start < maxMs) {
    const title = await evaluate<string>(c, "document.title").catch(() => "");
    if (!WALL_TITLE.test(title)) return;
    if (!warned) log(`bot check "${title}" in the browser, waiting (solve it in the Chrome window if it asks)`);
    warned = true;
    // Akamai/PerimeterX block the first visit, set their cookie from the block
    // page, and let the next load through: reload like a person would.
    if (Date.now() - start > 6000 * (reloads + 1) && reloads < 2) {
      reloads++;
      await c.send("Page.reload").catch(() => {});
      await sleep(3000);
    }
    await sleep(1000);
  }
  throw new Error("still on the bot-check page; solve it in the Chrome window and run again");
}

/** Load the page in a fresh tab and record what it loads, as HAR entries. */
export async function browserScan(
  url: string,
  opts: { cdp?: string; settleMs?: number; log?: (m: string) => void } = {},
): Promise<HarEntry[]> {
  const cdp = opts.cdp ?? DEFAULT_CDP;
  const log = opts.log ?? (() => {});
  const tab = await newTab(cdp, "about:blank");
  const c = await Cdp.connect(tab.webSocketDebuggerUrl);
  const reqs = new Map<string, { entry: HarEntry; done: boolean }>();
  let lastActivity = Date.now();
  try {
    c.on("Network.requestWillBeSent", (p) => {
      lastActivity = Date.now();
      const type = String(p.type ?? "").toLowerCase();
      reqs.set(p.requestId, {
        done: false,
        entry: {
          _resourceType: type,
          request: { method: p.request.method, url: p.request.url, postData: p.request.postData ? { text: p.request.postData, mimeType: p.request.headers?.["Content-Type"] ?? p.request.headers?.["content-type"] } : undefined },
          response: { content: {} },
        },
      });
    });
    c.on("Network.responseReceived", (p) => {
      lastActivity = Date.now();
      const r = reqs.get(p.requestId);
      if (r) r.entry.response = { status: p.response.status, content: { mimeType: p.response.mimeType } };
    });
    c.on("Network.loadingFinished", (p) => {
      lastActivity = Date.now();
      const r = reqs.get(p.requestId);
      if (r) r.done = true;
    });
    await c.send("Network.enable", { maxResourceBufferSize: 50e6, maxTotalBufferSize: 400e6 });
    await c.send("Page.enable");
    log(`browser: loading ${url}`);
    await c.send("Page.navigate", { url });
    await waitPastWall(c, 60_000, log);
    // Let lazy chunks and the first API calls happen: wait for 2.5 s of network quiet (max 25 s).
    const settle = opts.settleMs ?? 2500;
    const end = Date.now() + 25_000;
    while (Date.now() < end && Date.now() - lastActivity < settle) await sleep(250);
    await sleep(settle);

    const pageUrl = await evaluate<string>(c, "location.href");
    const html = await evaluate<string>(c, "document.documentElement.outerHTML");
    const entries: HarEntry[] = [{ _resourceType: "document", request: { method: "GET", url: pageUrl }, response: { content: { mimeType: "text/html", text: html } } }];
    const scripts = new Map<string, HarEntry>();
    for (const [id, r] of reqs) {
      const t = r.entry._resourceType;
      if (t === "script") {
        if (r.done) {
          try {
            const body = await c.send<{ body: string; base64Encoded: boolean }>("Network.getResponseBody", { requestId: id });
            r.entry.response!.content = { mimeType: "application/javascript", text: body.body, encoding: body.base64Encoded ? "base64" : undefined };
          } catch {}
        }
        scripts.set(r.entry.request.url, r.entry);
      } else if (t === "xhr" || t === "fetch") {
        entries.push(r.entry);
      }
    }
    // Scripts from before a bot-wall redirect, or whose body Chrome already
    // dropped: list what the page has and fetch the missing ones from inside it.
    const listed = await evaluate<string[]>(
      c,
      `[...new Set([...[...document.scripts].map(s => s.src), ...performance.getEntriesByType("resource").filter(e => e.initiatorType === "script" || e.initiatorType === "link" && /\\.m?js(\\?|$)/.test(e.name)).map(e => e.name)].filter(Boolean))]`,
    ).catch(() => [] as string[]);
    for (const u of listed) if (!scripts.has(u)) scripts.set(u, { _resourceType: "script", request: { method: "GET", url: u }, response: { content: {} } });
    const missing = [...scripts.values()].filter((e) => !e.response?.content?.text).map((e) => e.request.url);
    if (missing.length) {
      const bodies = await evaluate<(string | null)[]>(
        c,
        `Promise.all(${JSON.stringify(missing)}.map(u => fetch(u, { credentials: "include" }).then(r => r.ok ? r.text() : null).catch(() => null)))`,
      ).catch(() => missing.map(() => null));
      missing.forEach((u, i) => {
        if (bodies[i]) scripts.get(u)!.response = { content: { mimeType: "application/javascript", text: bodies[i]! } };
      });
    }
    for (const e of scripts.values()) if (e.response?.content?.text) entries.push(e);
    log(`browser: ${entries.filter((e) => e._resourceType === "script").length} scripts, ${entries.filter((e) => e._resourceType === "xhr" || e._resourceType === "fetch").length} API calls recorded`);
    return entries;
  } finally {
    c.close();
    await closeTab(cdp, tab.id);
  }
}

export interface Reply {
  status: number;
  statusText: string;
  url: string;
  type: string;
  text: string;
}

// Headers the page cannot set (the browser owns them) or that would break the request.
const FORBIDDEN = /^(cookie|user-agent|host|origin|referer|content-length|connection|accept-encoding|sec-.*|proxy-.*)$/i;

/** Run one request as fetch() inside a tab on the target site. */
export async function browserFetch(
  cdp: string,
  origin: string,
  req: { method: string; url: string; headers: Record<string, string>; body?: string },
): Promise<Reply> {
  // Exact origin, not just the same site: fetch() from another origin (other
  // subdomain or port) would be a CORS request the API may refuse.
  const targets = await http<Target[]>(cdp, "/json/list");
  let tab = targets.find((t) => t.type === "page" && /^https?:/.test(t.url) && new URL(t.url).origin === origin);
  let fresh = false;
  if (!tab) {
    tab = await newTab(cdp, origin + "/");
    fresh = true;
  }
  const c = await Cdp.connect(tab.webSocketDebuggerUrl);
  try {
    if (fresh) {
      await sleep(3000);
      await waitPastWall(c, 60_000, () => {});
    }
    const headers = Object.fromEntries(Object.entries(req.headers).filter(([k]) => !FORBIDDEN.test(k)));
    const init = JSON.stringify({ method: req.method, headers, body: req.body, credentials: "include" });
    return await evaluate<Reply>(
      c,
      `(async () => { const r = await fetch(${JSON.stringify(req.url)}, ${init});
        return { status: r.status, statusText: r.statusText, url: r.url, type: r.headers.get("content-type") || "", text: await r.text() }; })()`,
    );
  } finally {
    c.close();
  }
}

/** Start Chrome with remote debugging and its own profile (Chrome refuses CDP on the default one). */
export function launchChrome(opts: { port?: number; url?: string; log?: (m: string) => void } = {}) {
  const port = opts.port ?? 9222;
  const log = opts.log ?? (() => {});
  const candidates =
    process.platform === "darwin"
      ? ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Chromium.app/Contents/MacOS/Chromium", "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser", "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"]
      : process.platform === "win32"
        ? [join(process.env.PROGRAMFILES ?? "C:\\Program Files", "Google/Chrome/Application/chrome.exe"), join(process.env["PROGRAMFILES(X86)"] ?? "C:\\Program Files (x86)", "Google/Chrome/Application/chrome.exe")]
        : ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser"];
  const bin = process.env.CHROME_PATH ?? candidates.find((p) => existsSync(p));
  if (!bin) throw new Error("Chrome not found; set CHROME_PATH");
  const profile = join(homedir(), ".cache", "bundle-mcp", "chrome-profile");
  mkdirSync(profile, { recursive: true });
  const child = spawn(bin, [`--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", ...(opts.url ? [opts.url] : [])], {
    detached: true,
    stdio: "ignore",
  });
  child.unref();
  log(`Chrome started (pid ${child.pid}) with DevTools on http://127.0.0.1:${port}, profile ${profile}`);
  log("Log in to the site in that window if its API needs your account. Leave it open while the MCP server runs.");
}
