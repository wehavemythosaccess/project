// Static analysis of minified JS: find the HTTP calls a bundle makes.
//
// Strong signals (method usually known): fetch(), axios-style .get/.post/...,
// xhr.open(), new Request(), sendBeacon(), request({url, method}).
// Weak signal: any other string that looks like an API path ("/api/...",
// "/v2/...", "https://api.example.com/..."), recorded with a guessed method.

import { parse, type Node } from "acorn";
import type { Endpoint, GraphQLOperation, Manifest } from "./manifest.ts";
import type { Asset } from "./crawl.ts";
import type { Observed } from "./har.ts";

type N = any; // acorn's ESTree nodes; typed loosely on purpose

type Piece = string | { param: string };

const HTTP_METHODS = new Set(["get", "post", "put", "patch", "delete", "head", "options"]);
const STATIC_EXT = /\.(js|mjs|css|png|jpe?g|gif|svg|webp|avif|ico|woff2?|ttf|otf|eot|mp4|webm|mp3|wav|map|html?|md|txt|wasm)$/i;
const APIISH = /(^|\/)(api|apis|v\d+(\.\d+)?|graphql|gql|rest|rpc|trpc|ajax|_api|backend|services?|json)(\/|$|\.)/i;
const NOISE_HOSTS =
  /(^|\.)(w3\.org|schema\.org|reactjs\.org|react\.dev|github\.com|githubusercontent\.com|mozilla\.org|googletagmanager\.com|google-analytics\.com|doubleclick\.net|sentry\.io|sentry-cdn\.com|segment\.(io|com)|mixpanel\.com|hotjar\.com|intercom\.io|stripe\.com|facebook\.(com|net)|twitter\.com|x\.com|youtube\.com|vimeo\.com|fonts\.googleapis\.com|gstatic\.com|cloudflare\.com|jsdelivr\.net|unpkg\.com|npmjs\.(com|org)|nextjs\.org|vercel\.com|example\.(com|org))$/i;
const GQL_HEAD = /^\s*(query|mutation|subscription)\s+([A-Za-z_]\w*)\s*(\(([^)]*)\))?\s*\{/;
const BASE_KEY = /^(base_?url|api_?(url|base|host|root|endpoint|origin)|endpoint|server_?url)$/i;

interface Hit {
  method?: string;
  pieces: Piece[];
  via: string;
  strict: boolean; // false = loose literal, needs to look API-like
  query?: string[];
  bodyKeys?: string[];
}

export function analyze(assets: Asset[], site: string, origin: string, observed: Observed[] = []): Manifest {
  const endpoints = new Map<string, Endpoint>();
  const graphql = new Map<string, GraphQLOperation>();
  const baseUrls = new Set<string>();

  for (const asset of assets) {
    const hits: Hit[] = [];
    const ast = tryParse(asset.code);
    if (ast) {
      scanAst(ast, hits, (op) => addGql(graphql, op, asset.url), (u) => baseUrls.add(u));
    } else {
      // Unparseable (JSONP wrappers, syntax we do not know): fall back to string literals.
      for (const m of asset.code.matchAll(/(["'`])((?:https?:)?\/[^"'`\s<>]{1,300})\1/g)) {
        hits.push({ pieces: [m[2]], via: "literal", strict: false });
      }
    }
    for (const hit of hits) addEndpoint(endpoints, hit, asset.url, origin.startsWith("https://"));
  }

  // Calls the browser really made (HAR input): method, query and body are facts.
  for (const o of observed) {
    const hit = observedHit(o, origin);
    if (hit) addEndpoint(endpoints, hit, "observed", origin.startsWith("https://"));
  }

  // Loose hits that also exist with a known method are folded into that entry.
  for (const [key, ep] of endpoints) {
    if (!ep.methodGuessed) continue;
    const known = [...endpoints.values()].find((o) => o !== ep && !o.methodGuessed && o.url === ep.url);
    if (known) {
      merge(known, ep);
      endpoints.delete(key);
    }
  }

  const list = [...endpoints.values()].sort((a, b) => a.url.localeCompare(b.url) || a.method.localeCompare(b.method));
  const gqlUrl = list.find((e) => /graphql|gql/i.test(e.url) && e.method === "POST")?.url ?? list.find((e) => /graphql/i.test(e.url))?.url;
  return {
    tool: "bundle-mcp",
    version: 1,
    site,
    origin,
    scannedAt: new Date().toISOString(),
    files: assets.map((a) => a.url),
    baseUrls: [...baseUrls].sort(),
    graphqlEndpoint: graphql.size ? (gqlUrl ?? "/graphql") : gqlUrl,
    endpoints: list,
    graphql: [...graphql.values()].sort((a, b) => a.name.localeCompare(b.name)),
  };
}

function tryParse(code: string): Node | null {
  for (const sourceType of ["module", "script"] as const) {
    try {
      return parse(code, {
        ecmaVersion: "latest",
        sourceType,
        allowHashBang: true,
        allowReturnOutsideFunction: true,
        allowImportExportEverywhere: true,
        allowAwaitOutsideFunction: true,
      });
    } catch {}
  }
  return null;
}

function scanAst(ast: Node, hits: Hit[], onGql: (op: Omit<GraphQLOperation, "sources">) => void, onBase: (u: string) => void) {
  const consumed = new WeakSet<object>();

  const take = (expr: N, touched: Set<N>) => {
    for (const n of touched) consumed.add(n);
    return expr;
  };

  visit(ast, (node: N) => {
    switch (node.type) {
      case "CallExpression":
      case "NewExpression":
        handleCall(node);
        break;
      case "Property":
        if (keyName(node) && BASE_KEY.test(keyName(node)!) && isStr(node.value) && /^https?:\/\//.test(node.value.value)) {
          onBase(node.value.value.replace(/\/+$/, ""));
        }
        break;
      case "TaggedTemplateExpression":
      case "TemplateLiteral":
      case "Literal":
      case "BinaryExpression": {
        if (consumed.has(node)) break;
        if (node.type === "BinaryExpression" && node.operator !== "+") break;
        if (node.type === "TaggedTemplateExpression") {
          const text = node.quasi.quasis.map((q: N) => q.value.cooked ?? "").join(" ");
          gql(text);
          for (const q of node.quasi.quasis) consumed.add(q);
          consumed.add(node.quasi);
          break;
        }
        const touched = new Set<N>();
        const pieces = urlOf(node, touched);
        take(node, touched);
        if (!pieces) break;
        const text = pieces.map((p) => (typeof p === "string" ? p : "")).join("");
        if (gql(text)) break;
        hits.push({ pieces, via: "literal", strict: false });
        break;
      }
    }
  });

  function gql(text: string): boolean {
    const m = text.match(GQL_HEAD);
    if (!m) return false;
    const vars = [...(m[4] ?? "").matchAll(/\$(\w+)\s*:\s*([\w!\[\]]+)/g)].map((v) => ({ name: v[1], type: v[2] }));
    onGql({ name: m[2], type: m[1] as GraphQLOperation["type"], document: text.trim(), variables: vars });
    return true;
  }

  function handleCall(node: N) {
    const callee = node.callee;
    const args: N[] = node.arguments ?? [];
    const prop = callee?.type === "MemberExpression" && !callee.computed ? callee.property.name : undefined;
    const name = callee?.type === "Identifier" ? callee.name : prop;
    const isNew = node.type === "NewExpression";

    // webpack dev builds wrap every module in eval("..."): scan the string as code.
    if (name === "eval" && callee.type === "Identifier" && isStr(args[0])) {
      consumed.add(args[0]);
      const inner = tryParse(args[0].value);
      if (inner) scanAst(inner, hits, onGql, onBase);
      return;
    }

    const urlArg = (i: number, via: string, method?: string, extra?: Partial<Hit>) => {
      const arg = args[i];
      if (!arg) return false;
      const touched = new Set<N>();
      const pieces = urlOf(arg, touched);
      if (!pieces || !pieces.some((p) => typeof p === "string" && /[/?]/.test(p))) return false;
      take(arg, touched);
      hits.push({ pieces, via, method, strict: true, ...extra });
      return true;
    };

    // fetch(url, init) / new Request(url, init)
    if ((name === "fetch" && !isNew) || (name === "Request" && isNew)) {
      const init = objectArg(args[1]);
      urlArg(0, "fetch", init ? strProp(init, "method") ?? "GET" : "GET", {
        bodyKeys: init ? bodyKeysOf(propValue(init, "body")) : undefined,
      });
      return;
    }
    // xhr.open("POST", url)
    if (prop === "open" && isStr(args[0]) && HTTP_METHODS.has(args[0].value.toLowerCase())) {
      urlArg(1, "xhr", args[0].value);
      return;
    }
    // navigator.sendBeacon(url, data)
    if (prop === "sendBeacon") {
      urlArg(0, "beacon", "POST");
      return;
    }
    // new EventSource(url)
    if (isNew && name === "EventSource") {
      urlArg(0, "eventsource", "GET");
      return;
    }
    // api.get(url, config) / api.post(url, data, config)
    if (prop && HTTP_METHODS.has(prop) && !isNew) {
      const hasBody = ["post", "put", "patch"].includes(prop);
      const config = objectArg(args[hasBody ? 2 : 1]);
      urlArg(0, "axios", prop.toUpperCase(), {
        bodyKeys: hasBody ? bodyKeysOf(args[1]) : undefined,
        query: config ? objectKeys(propValue(config, "params")) : undefined,
      });
      return;
    }
    // axios({url, method, data, params}) / $.ajax({url, type}) / client.request({...})
    const cfg = objectArg(args[0]);
    if (cfg && propValue(cfg, "url")) {
      const touched = new Set<N>();
      const pieces = urlOf(propValue(cfg, "url"), touched);
      if (pieces) {
        take(propValue(cfg, "url"), touched);
        hits.push({
          pieces,
          via: "request-object",
          method: strProp(cfg, "method") ?? strProp(cfg, "type"),
          strict: true,
          bodyKeys: bodyKeysOf(propValue(cfg, "data") ?? propValue(cfg, "body")),
          query: objectKeys(propValue(cfg, "params")),
        });
      }
    }
  }
}

/** Evaluate a string-building expression into literal pieces and named holes. */
function urlOf(node: N, touched: Set<N>): Piece[] | null {
  const out: Piece[] = [];
  let sawString = false;

  const hole = (n: N) => out.push({ param: nameOf(n) ?? "" });

  const walk = (n: N, top: boolean): boolean => {
    if (!n) return false;
    touched.add(n);
    if (n.type === "Literal" && typeof n.value === "string") {
      out.push(n.value);
      sawString = true;
      return true;
    }
    if (n.type === "TemplateLiteral") {
      n.quasis.forEach((q: N, i: number) => {
        touched.add(q);
        out.push(q.value.cooked ?? q.value.raw);
        if (n.expressions[i]) {
          if (!walkInner(n.expressions[i])) hole(n.expressions[i]);
        }
      });
      sawString = true;
      return true;
    }
    if (n.type === "BinaryExpression" && n.operator === "+") {
      if (!walk(n.left, false)) hole(n.left);
      if (!walk(n.right, false)) hole(n.right);
      return true;
    }
    // "a".concat(x, "b") is how Babel/SWC compile template literals
    if (n.type === "CallExpression" && n.callee.type === "MemberExpression" && !n.callee.computed && n.callee.property.name === "concat") {
      if (!walk(n.callee.object, false)) return top ? false : false;
      for (const a of n.arguments) if (!walk(a, false)) hole(a);
      return true;
    }
    return false;
  };
  // Nested pieces inside a template keep their own strings but only if they are string-ish.
  const walkInner = (n: N) =>
    (n.type === "Literal" && typeof n.value === "string") || n.type === "TemplateLiteral" || (n.type === "BinaryExpression" && n.operator === "+")
      ? walk(n, false)
      : false;

  if (!walk(node, true) || !sawString) return null;
  // merge adjacent strings
  const merged: Piece[] = [];
  for (const p of out) {
    const last = merged[merged.length - 1];
    if (typeof p === "string" && typeof last === "string") merged[merged.length - 1] = last + p;
    else if (p !== "") merged.push(p);
  }
  return merged;
}

function nameOf(n: N): string | undefined {
  if (!n) return undefined;
  switch (n.type) {
    case "Identifier":
      return n.name;
    case "MemberExpression":
      return n.computed ? nameOf(n.property) : n.property.name;
    case "CallExpression":
      return nameOf(n.arguments[0]) ?? nameOf(n.callee);
    case "ChainExpression":
      return nameOf(n.expression);
    case "LogicalExpression":
      return nameOf(n.left);
    case "AwaitExpression":
      return nameOf(n.argument);
    default:
      return undefined;
  }
}

function addEndpoint(map: Map<string, Endpoint>, hit: Hit, source: string, httpsPage: boolean) {
  const shaped = shape(hit.pieces, hit.strict);
  if (!shaped) return;
  // An https page cannot call http (mixed content), so the browser really hits https.
  if (httpsPage) shaped.url = shaped.url.replace(/^http:\/\//i, "https://");
  const method = (hit.method ?? "GET").toUpperCase();
  const guessed = !hit.method;
  const key = `${guessed ? "?" : method} ${shaped.url.replace(/\{[^}]+\}/g, "{}")}`;
  const ep: Endpoint = {
    method,
    methodGuessed: guessed,
    url: shaped.url,
    pathParams: shaped.pathParams,
    query: uniq([...shaped.query, ...(hit.query ?? [])]),
    bodyKeys: uniq(hit.bodyKeys ?? []),
    via: [hit.via],
    sources: [source],
  };
  const prev = map.get(key);
  if (prev) merge(prev, ep);
  else map.set(key, ep);
}

function merge(into: Endpoint, from: Endpoint) {
  into.query = uniq([...into.query, ...from.query]);
  into.bodyKeys = uniq([...into.bodyKeys, ...from.bodyKeys]);
  into.via = uniq([...into.via, ...from.via]);
  into.sources = uniq([...into.sources, ...from.sources]).slice(0, 8);
}

/** Turn pieces into a URL template, or reject them as not an API call. */
export function shape(pieces: Piece[], strict: boolean): { url: string; pathParams: string[]; query: string[] } | null {
  let ps = [...pieces];
  // `${API_BASE}/users` -> "/users": the leading hole is a base URL we cannot know.
  if (typeof ps[0] !== "string") {
    if (typeof ps[1] === "string" && ps[1].startsWith("/")) ps = ps.slice(1);
    else return null;
  }
  // "/api/pricing" + qs, or "/page/" + id + qs: a trailing hole glued to the
  // previous piece (no "/" before it) is a query string or suffix, not a path part.
  while (ps.length > 1 && typeof ps[ps.length - 1] !== "string") {
    const prev = ps[ps.length - 2];
    if (typeof prev === "string" && prev.endsWith("/")) break;
    if (typeof prev === "string" && /[?&=]$/.test(prev)) break;
    ps = ps.slice(0, -1);
  }

  const names = new Map<string, number>();
  const params: string[] = [];
  let text = "";
  for (const p of ps) {
    if (typeof p === "string") {
      text += p;
      continue;
    }
    let base = p.param.replace(/[^\w]/g, "");
    if (base.length <= 2 && base.toLowerCase() !== "id") base = "param";
    const n = (names.get(base) ?? 0) + 1;
    names.set(base, n);
    const name = n === 1 && base !== "param" ? base : `${base}${n}`;
    params.push(name);
    text += `{${name}}`;
  }

  text = text.trim();
  if (text.startsWith("//")) text = "https:" + text;
  const absolute = /^https?:\/\//i.test(text);
  if (!absolute && !text.startsWith("/")) {
    if (!strict || !/^[\w-]+(\/|$|\?)/.test(text) || text.includes(" ")) return null;
    text = "/" + text;
  }
  if (text.length > 300 || /[\s<>"'\\]/.test(text) || text.includes("{}") || text.includes("{{")) return null;

  const [pathPart, qs = ""] = splitOnce(text, "?");
  let path = pathPart.replace(/#.*$/, "");
  if (!absolute) path = path.replace(/\/{2,}/g, "/");
  const query: string[] = [];
  const pathParams: string[] = [];
  for (const name of params) {
    if (path.includes(`{${name}}`)) pathParams.push(name);
  }
  for (const pair of qs.split("&")) {
    const k = pair.split("=")[0];
    if (/^[\w.\-\[\]]+$/.test(k)) query.push(k);
  }

  let host = "";
  let pathname = path;
  if (absolute) {
    const m = path.match(/^https?:\/\/([^/{]+)(.*)$/i);
    if (!m) return null; // host is a placeholder
    host = m[1];
    pathname = m[2] || "/";
    if (NOISE_HOSTS.test(host) || host.includes("*")) return null;
    if (!host.includes(".") && !/^localhost(:\d+)?$/.test(host)) return null; // fetch("https://a") feature probes
  }
  if (STATIC_EXT.test(pathname.replace(/\{[^}]+\}$/, ""))) return null;
  if (/\/:[a-z]/i.test(pathname) && !strict) return null; // client router pattern "/users/:id"
  if (!strict) {
    const apiish = APIISH.test(pathname) || /\.json$/.test(pathname) || /^api[.-]/i.test(host);
    if (!apiish) return null;
    if (/^\/((api|v\d+)\/?)*$/i.test(pathname)) return null; // bare base URL or prefix constant
  }
  if (pathname === "/" && !absolute) return null;
  return { url: path, pathParams, query };
}

/** Cloudflare challenge, Akamai Bot Manager sensor and similar traffic, not site APIs. */
function isBotWallPath(path: string): boolean {
  if (/^\/(cdn-cgi|akam|_Incapsula_Resource|_sec)\//i.test(path)) return true;
  // Akamai sensor URLs: several random mixed-case segments, e.g. /dlNdqNbAYlz6/SGtB3OYz_d/Ll/uwEwphSrVfmLbf/…
  const random = path.split("/").filter((seg) => /[a-z]/.test(seg) && /[A-Z]/.test(seg) && /[A-Z][a-z]*[A-Z]|\d/.test(seg) && !/^[A-Z]?[a-z]+([A-Z][a-z]+)+$/.test(seg));
  return random.length >= 3;
}

const ID_SEGMENT = /^(\d+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{16,}|(?=[^/]*\d)(?=[^/]*[a-z])[\w-]{20,})$/i;

/** A recorded request -> a hit: ids in the path become {id}, query values are dropped. */
function observedHit(o: Observed, origin: string): Hit | null {
  let u: URL;
  try {
    u = new URL(o.url);
  } catch {
    return null;
  }
  if (isBotWallPath(u.pathname)) return null;
  // Same origin stays relative so it merges with what the bundle analysis found and follows --base.
  const pieces: Piece[] = u.origin === origin ? [] : [u.origin];
  for (const seg of u.pathname.split("/").slice(1)) {
    pieces.push("/");
    if (ID_SEGMENT.test(decodeURIComponent(seg))) pieces.push({ param: "id" });
    else pieces.push(seg);
  }
  let bodyKeys: string[] = [];
  if (o.body) {
    try {
      const json = JSON.parse(o.body);
      if (json && typeof json === "object" && !Array.isArray(json)) bodyKeys = Object.keys(json);
    } catch {
      if (/x-www-form-urlencoded/.test(o.contentType ?? "")) bodyKeys = [...new URLSearchParams(o.body).keys()];
    }
  }
  return { method: o.method, pieces, via: "observed", strict: true, query: [...new Set(u.searchParams.keys())], bodyKeys };
}

function addGql(map: Map<string, GraphQLOperation>, op: Omit<GraphQLOperation, "sources">, source: string) {
  const prev = map.get(op.name);
  if (prev) prev.sources = uniq([...prev.sources, source]).slice(0, 8);
  else map.set(op.name, { ...op, sources: [source] });
}

// --- small AST helpers -------------------------------------------------------

function visit(node: N, fn: (n: N) => void) {
  const stack: N[] = [node];
  while (stack.length) {
    const n = stack.pop();
    fn(n);
    const kids: N[] = [];
    for (const key in n) {
      if (key === "loc" || key === "start" || key === "end") continue;
      const v = n[key];
      if (Array.isArray(v)) {
        for (const c of v) if (c && typeof c.type === "string") kids.push(c);
      } else if (v && typeof v.type === "string") kids.push(v);
    }
    // keep source order (stack is LIFO)
    for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]);
  }
}

const isStr = (n: N) => n?.type === "Literal" && typeof n.value === "string";
const objectArg = (n: N) => (n?.type === "ObjectExpression" ? n : undefined);

function keyName(p: N): string | undefined {
  if (p.type !== "Property") return undefined;
  if (p.key.type === "Identifier" && !p.computed) return p.key.name;
  if (isStr(p.key)) return p.key.value;
  return undefined;
}
function propValue(obj: N, name: string): N | undefined {
  return obj?.properties?.find((p: N) => keyName(p) === name)?.value;
}
function strProp(obj: N, name: string): string | undefined {
  const v = propValue(obj, name);
  return isStr(v) && HTTP_METHODS.has(v.value.toLowerCase()) ? v.value.toUpperCase() : undefined;
}
function objectKeys(n: N): string[] | undefined {
  if (n?.type !== "ObjectExpression") return undefined;
  return n.properties.map(keyName).filter(Boolean) as string[];
}
/** JSON.stringify({a, b}) or a plain object literal -> ["a", "b"]. */
function bodyKeysOf(n: N): string[] | undefined {
  if (!n) return undefined;
  if (n.type === "ObjectExpression") return objectKeys(n);
  if (n.type === "CallExpression" && nameOf(n.callee) === "stringify") return objectKeys(n.arguments[0]);
  return undefined;
}

const uniq = <T,>(xs: T[]) => [...new Set(xs)];

function splitOnce(s: string, sep: string): [string, string?] {
  const i = s.indexOf(sep);
  return i < 0 ? [s] : [s.slice(0, i), s.slice(i + 1)];
}
