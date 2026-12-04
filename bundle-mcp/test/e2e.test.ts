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
