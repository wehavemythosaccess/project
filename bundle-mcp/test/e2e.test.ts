// End to end: serve a fake site (minified bundle + lazy chunks + real API),
// scan it, start the generated MCP server over stdio and call its tools.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { readFile, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { crawl } from "../src/crawl.ts";
import { analyze } from "../src/extract.ts";
import { fromHar } from "../src/har.ts";
import { browserScan, DEFAULT_CDP } from "../src/browser.ts";
import type { Manifest } from "../src/manifest.ts";

const here = dirname(fileURLToPath(import.meta.url));
const fixture = join(here, "fixture");
let site: Server;
let origin = "";
let manifest: Manifest;
const seen: { method: string; url: string; body: string; cookie?: string }[] = [];

before(async () => {
  site = createServer(async (req, res) => {
    const url = new URL(req.url!, "http://x");
    let body = "";
    for await (const c of req) body += c;
    if (url.pathname.startsWith("/api/") || url.pathname === "/graphql") {
      seen.push({ method: req.method!, url: req.url!, body, cookie: req.headers.cookie });
      res.setHeader("content-type", "application/json");
      const m = url.pathname.match(/^\/api\/users\/(\w+)$/);
      if (m && req.method === "GET") return res.end(JSON.stringify({ id: m[1], name: "Ada", expand: url.searchParams.get("expand") }));
      if (url.pathname === "/graphql") return res.end(JSON.stringify({ data: { echo: JSON.parse(body) } }));
      return res.end(JSON.stringify({ ok: true, method: req.method, path: url.pathname }));
    }
    if (url.pathname === "/blocked") {
      res.setHeader("content-type", "text/html");
      return res.end("<html><head><title>Just a moment...</title></head><body>checking your browser</body></html>");
    }
    const file = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
    try {
      const data = await readFile(join(fixture, file));
      res.setHeader("content-type", file.endsWith(".js") ? "text/javascript" : "text/html");
      res.end(data);
    } catch {
      res.statusCode = 404;
      res.end("not found");
    }
  });
  await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
  const addr = site.address() as { port: number };
  origin = `http://127.0.0.1:${addr.port}`;
  const result = await crawl(origin + "/");
  manifest = analyze(result.assets, result.pageUrl, result.origin);
});

after(() => site.close());

const find = (method: string, url: string) => manifest.endpoints.find((e) => e.method === method && e.url === url);

test("crawls scripts, preloads, inline code and webpack chunks", () => {
  const files = manifest.files.map((f) => f.replace(origin, ""));
  for (const f of ["/static/main.js", "/static/vendor.js", "/static/chunks/42.a1b2c3d4.js", "/static/chunks/77.deadbeef.js", "/#inline-1"]) {
    assert.ok(files.includes(f), `missing ${f} in ${files.join(", ")}`);
  }
});

test("extracts endpoints with methods, params, query and body keys", () => {
  const user = find("GET", "/api/users/{userId}");
  assert.ok(user, "GET /api/users/{userId}");
  assert.deepEqual(user.pathParams, ["userId"]);
  assert.deepEqual(user.query, ["expand"]);

  const notes = find("POST", "/api/users/{param1}/notes");
  assert.ok(notes, "POST notes");
  assert.deepEqual(notes.bodyKeys, ["title", "text"]);

  assert.ok(find("DELETE", "/api/users/{id}"), "axios-style delete");
  assert.ok(find("PUT", "/api/settings/{param1}"), "xhr.open");
  assert.ok(find("POST", "/api/telemetry"), "sendBeacon");
  assert.ok(find("GET", "/api/session"), "inline fetch");
  assert.ok(find("PATCH", "/api/dev/{param1}"), "code inside eval()");
  assert.ok(find("GET", "/api/pricing"), "trailing query-string hole is dropped");
  assert.deepEqual(find("GET", "/api/search")?.query, ["q", "limit"]);
  assert.deepEqual(find("GET", "/api/orders")?.query, ["page", "status"]);
  const health = find("GET", "/api/v1/health.json");
  assert.ok(health?.methodGuessed, "loose literal is kept with a guessed method");
  assert.deepEqual(manifest.baseUrls, ["https://api.shop.test/v2"]);
});

test("ignores client routes, assets and third-party links", () => {
  const urls = manifest.endpoints.map((e) => e.url);
  for (const bad of ["/users/:id", "/about", "/static/logo.svg", "https://reactjs.org/link/foo"]) assert.ok(!urls.includes(bad), bad);
});

test("finds graphql operations and their endpoint", () => {
  assert.equal(manifest.graphqlEndpoint, "/graphql");
  const get = manifest.graphql.find((g) => g.name === "GetProduct");
  assert.deepEqual(get?.variables, [
    { name: "id", type: "ID!" },
    { name: "currency", type: "String" },
  ]);
  assert.equal(manifest.graphql.find((g) => g.name === "AddToCart")?.type, "mutation");
});

test("serves the manifest as MCP tools that hit the real API", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bundle-mcp-"));
  const file = join(dir, "site.mcp.json");
  await writeFile(file, JSON.stringify(manifest));
  const client = new Client({ name: "test", version: "0" });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [join(here, "../src/cli.ts"), "serve", file, "-H", "Cookie: sid=abc"],
      stderr: "ignore",
    }),
  );
  try {
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name);
    for (const n of ["get_api_users_by_userid", "post_api_users_by_param1_notes", "graphql_get_product", "http_request"]) {
      assert.ok(names.includes(n), `tool ${n} in ${names.join(", ")}`);
    }

    const r1: any = await client.callTool({ name: "get_api_users_by_userid", arguments: { userId: "7", query: { expand: "orders" } } });
    assert.equal(r1.isError, false);
    assert.match(r1.content[0].text, /HTTP 200/);
    assert.match(r1.content[0].text, /"id":"7","name":"Ada","expand":"orders"/);
    assert.equal(seen.at(-1)?.cookie, "sid=abc", "-H header is forwarded");

    await client.callTool({ name: "post_api_users_by_param1_notes", arguments: { param1: "7", body: { title: "t", text: "x" } } });
    assert.deepEqual(seen.at(-1), { method: "POST", url: "/api/users/7/notes", body: '{"title":"t","text":"x"}', cookie: "sid=abc" });

    const r3: any = await client.callTool({ name: "graphql_get_product", arguments: { variables: { id: "p1" } } });
    assert.match(r3.content[0].text, /"operationName":"GetProduct"/);

    const r4: any = await client.callTool({ name: "http_request", arguments: { method: "PATCH", path: "/api/anything", body: { a: 1 } } });
    assert.match(r4.content[0].text, /"method":"PATCH","path":"\/api\/anything"/);
  } finally {
    await client.close();
  }
});

test("--read-only hides writes", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bundle-mcp-"));
  const file = join(dir, "site.mcp.json");
  await writeFile(file, JSON.stringify(manifest));
  const client = new Client({ name: "test", version: "0" });
  await client.connect(
    new StdioClientTransport({ command: process.execPath, args: [join(here, "../src/cli.ts"), "serve", file, "--read-only"], stderr: "ignore" }),
  );
  try {
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name);
    assert.ok(names.includes("get_api_users_by_userid"));
    assert.ok(!names.some((n) => n.startsWith("post_") || n.startsWith("delete_") || n === "graphql_add_to_cart"), names.join(", "));
    const r: any = await client.callTool({ name: "http_request", arguments: { method: "DELETE", path: "/api/users/1" } });
    assert.equal(r.isError, true);
    assert.match(r.content[0].text, /read-only/);
  } finally {
    await client.close();
  }
});

test("a bot-wall page fails with a hint instead of 0 endpoints", async () => {
  await assert.rejects(crawl(origin + "/blocked"), /bot-wall page.*--har/);
});

test("--har: reads scripts and the API calls the browser made", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bundle-mcp-"));
  const file = join(dir, "site.har");
  const js = await readFile(join(fixture, "static/main.js"), "utf8");
  const entry = (url: string, extra: object) => ({ request: { method: "GET", url }, response: { status: 200, content: {} }, ...extra });
  await writeFile(
    file,
    JSON.stringify({
      log: {
        entries: [
          entry("https://shop.test/c/?q=x", { _resourceType: "document", response: { content: { mimeType: "text/html", text: "<script>fetch('/api/inline')</script>" } } }),
          entry("https://shop.test/static/main.js", { _resourceType: "script", response: { content: { mimeType: "application/javascript", text: Buffer.from(js).toString("base64"), encoding: "base64" } } }),
          {
            _resourceType: "xhr",
            request: { method: "POST", url: "https://shop.test/api/cart/8f14e45f-ceea-467a-9575-a7c3a8b1f2d1/items?currency=CHF&lang=en", postData: { mimeType: "application/json", text: '{"partNumber":"STM32F405","qty":10}' } },
          },
          entry("https://api.shop.test/v2/stock/12345", { _resourceType: "fetch" }),
          entry("https://shop.test/cdn-cgi/challenge-platform/h/g/abc", { _resourceType: "xhr" }),
          entry("https://shop.test/dlNdqNbAYlz6/SGtB3OYz_d/Ll/uwEwphSrVfmLbf/PRc4N0sKYQk", { _resourceType: "xhr" }),
          entry("https://tracker.example.net/collect?v=1", { _resourceType: "xhr" }),
        ],
      },
    }),
  );
  const har = fromHar(file);
  assert.equal(har.origin, "https://shop.test");
  const m = analyze(har.assets, har.pageUrl, har.origin, har.observed);
  const by = (method: string, url: string) => m.endpoints.find((e) => e.method === method && e.url === url);
  const cart = by("POST", "/api/cart/{id}/items");
  assert.ok(cart, m.endpoints.map((e) => `${e.method} ${e.url}`).join(", "));
  assert.deepEqual(cart.query, ["currency", "lang"]);
  assert.deepEqual(cart.bodyKeys, ["partNumber", "qty"]);
  assert.deepEqual(cart.via, ["observed"]);
  assert.ok(by("GET", "https://api.shop.test/v2/stock/{id}"), "same-site API host kept, id templated");
  assert.ok(by("GET", "/api/users/{userId}"), "bundle analysis still runs on HAR scripts");
  assert.ok(by("GET", "/api/inline"), "inline scripts from the HAR document");
  const urls = m.endpoints.map((e) => e.url).join(" ");
  assert.doesNotMatch(urls, /cdn-cgi|dlNdqNbAYlz6|tracker/, "bot-wall sensors and third parties are dropped");
});

// Needs a Chrome with remote debugging (bundle-mcp chrome); skipped otherwise.
const chrome = await fetch(DEFAULT_CDP + "/json/version").then((r) => r.ok).catch(() => false);

test("--browser: scans through Chrome and serves calls from a tab", { skip: !chrome && "no Chrome DevTools on :9222" }, async () => {
  const entries = await browserScan(origin + "/", { settleMs: 500 });
  const { fromEntries } = await import("../src/har.ts");
  const rec = fromEntries(entries);
  const m = analyze(rec.assets, rec.pageUrl, rec.origin, rec.observed);
  const session = m.endpoints.find((e) => e.url === "/api/session");
  assert.ok(session?.via.includes("observed"), "the inline fetch was recorded as a real call");
  assert.ok(m.endpoints.find((e) => e.url === "/api/users/{userId}"), "bundle chunks were analysed");

  const dir = await mkdtemp(join(tmpdir(), "bundle-mcp-"));
  const file = join(dir, "site.mcp.json");
  await writeFile(file, JSON.stringify(m));
  const client = new Client({ name: "test", version: "0" });
  await client.connect(
    new StdioClientTransport({ command: process.execPath, args: [join(here, "../src/cli.ts"), "serve", file, "--browser"], stderr: "ignore" }),
  );
  try {
    const before = seen.length;
    const r: any = await client.callTool({ name: "post_api_users_by_param1_notes", arguments: { param1: "9", body: { title: "from chrome" } } });
    assert.match(r.content[0].text, /HTTP 200/);
    const hit = seen.slice(before).find((s) => s.url === "/api/users/9/notes");
    assert.deepEqual(hit && { method: hit.method, body: hit.body }, { method: "POST", body: '{"title":"from chrome"}' });
  } finally {
    await client.close();
    const tabs: { id: string; url: string }[] = await (await fetch(DEFAULT_CDP + "/json/list")).json();
    for (const t of tabs) if (t.url.startsWith(origin)) await fetch(`${DEFAULT_CDP}/json/close/${t.id}`);
  }
});
