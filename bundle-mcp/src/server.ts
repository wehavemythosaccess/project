// Serve a manifest as MCP tools over stdio. One tool per endpoint, one per
// GraphQL operation, plus a generic `http_request` for anything we missed.

// The low-level Server is used on purpose: tool schemas are plain JSON Schema
// built from the manifest at runtime, which McpServer (zod-first) does not fit.
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema, type Tool } from "@modelcontextprotocol/sdk/types.js";
import type { Endpoint, GraphQLOperation, Manifest } from "./manifest.ts";
import { browserFetch, type Reply } from "./browser.ts";

export interface ServeOptions {
  /** Where relative endpoint paths go. Defaults to the scanned site's origin. */
  base?: string;
  headers?: Record<string, string>;
  /** Only expose GET/HEAD endpoints and GraphQL queries. */
  readOnly?: boolean;
  /** Only expose endpoints whose `METHOD url` matches. */
  include?: RegExp;
  maxResponseChars?: number;
  /** Chrome DevTools endpoint: send every request as fetch() from a tab on the site. */
  browser?: string;
}

interface Handler {
  tool: Tool;
  run: (args: Record<string, any>) => Promise<Reply>;
}

const MAX_NAME = 64;

export function buildTools(manifest: Manifest, opts: ServeOptions = {}): Map<string, Handler> {
  const base = opts.base ?? manifest.origin;
  const tools = new Map<string, Handler>();
  const headers = { accept: "application/json, text/plain, */*", ...opts.headers };
  const browser = opts.browser ? { cdp: opts.browser, origin: manifest.origin } : undefined;
  const send = (b: string, method: string, path: string, query: any, body: any, h: Record<string, string>) => request(b, method, path, query, body, h, browser);

  const add = (name: string, h: Omit<Handler, "tool"> & { tool: Omit<Tool, "name"> }) => {
    let n = name.slice(0, MAX_NAME);
    for (let i = 2; tools.has(n); i++) n = `${name.slice(0, MAX_NAME - String(i).length - 1)}_${i}`;
    tools.set(n, { ...h, tool: { ...h.tool, name: n } as Tool });
  };

  for (const ep of manifest.endpoints) {
    const readOnly = ep.method === "GET" || ep.method === "HEAD";
    if (opts.readOnly && !readOnly) continue;
    if (opts.include && !opts.include.test(`${ep.method} ${ep.url}`)) continue;
    add(toolName(ep), {
      tool: {
        description: describe(ep),
        inputSchema: endpointSchema(ep),
        annotations: { readOnlyHint: readOnly, destructiveHint: ep.method === "DELETE", openWorldHint: true },
      },
      run: (args) => {
        let url = ep.url;
        for (const p of ep.pathParams) url = url.replaceAll(`{${p}}`, encodeURIComponent(String(args[p] ?? "")));
        return send(base, ep.method, url, args.query, args.body, { ...headers, ...args.headers });
      },
    });
  }

  if (manifest.graphql.length) {
    const endpoint = manifest.graphqlEndpoint ?? "/graphql";
    for (const op of manifest.graphql) {
      if (opts.readOnly && op.type !== "query") continue;
      if (opts.include && !opts.include.test(`GRAPHQL ${op.name}`)) continue;
      add(`graphql_${snake(op.name)}`, {
        tool: {
          description: `GraphQL ${op.type} ${op.name} (POST ${endpoint}).\n\n${op.document.slice(0, 1500)}`,
          inputSchema: gqlSchema(op),
          annotations: { readOnlyHint: op.type === "query", openWorldHint: true },
        },
        run: (args) =>
          send(base, "POST", endpoint, undefined, { operationName: op.name, query: op.document, variables: args.variables ?? {} }, {
            ...headers,
            "content-type": "application/json",
            ...args.headers,
          }),
      });
    }
  }

  add("http_request", {
    tool: {
      description:
        `Send any HTTP request to ${base} (or an absolute URL). Use it for endpoints the scan missed or to try other methods. ` +
        `Scanned ${manifest.endpoints.length} endpoints on ${manifest.site} at ${manifest.scannedAt}.`,
      inputSchema: {
        type: "object",
        properties: {
          method: { type: "string", enum: opts.readOnly ? ["GET", "HEAD"] : ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"] },
          path: { type: "string", description: "Path like /api/users?limit=5, or an absolute URL." },
          query: { type: "object", additionalProperties: true },
          body: { description: "JSON body (object/array) or raw string." },
          headers: { type: "object", additionalProperties: { type: "string" } },
        },
        required: ["method", "path"],
      },
      annotations: { readOnlyHint: !!opts.readOnly, openWorldHint: true },
    },
    run: (args) => {
      const method = String(args.method).toUpperCase();
      if (opts.readOnly && method !== "GET" && method !== "HEAD") throw new Error(`${method} blocked: server runs with --read-only`);
      return send(base, method, String(args.path), args.query, args.body, { ...headers, ...args.headers });
    },
  });

  return tools;
}

export async function serve(manifest: Manifest, opts: ServeOptions = {}) {
  const tools = buildTools(manifest, opts);
  const host = new URL(manifest.origin).hostname;
  const server = new Server({ name: `bundle-mcp-${host}`, version: "0.1.0" }, { capabilities: { tools: {} } });
  const max = opts.maxResponseChars ?? 50_000;

  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [...tools.values()].map((t) => t.tool) }));
  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const h = tools.get(req.params.name);
    if (!h) return { isError: true, content: [{ type: "text", text: `unknown tool ${req.params.name}` }] };
    try {
      const res = await h.run(req.params.arguments ?? {});
      let body = res.text;
      if (body.length > max) body = body.slice(0, max) + `\n… truncated ${body.length - max} chars`;
      return {
        isError: res.status >= 400,
        content: [{ type: "text", text: `HTTP ${res.status} ${res.statusText}\ncontent-type: ${res.type}\nurl: ${res.url}\n\n${body}` }],
      };
    } catch (err) {
      return { isError: true, content: [{ type: "text", text: `request failed: ${(err as Error).message} ${(err as any).cause?.code ?? ""}`.trim() }] };
    }
  });

  await server.connect(new StdioServerTransport());
  process.stderr.write(`bundle-mcp: serving ${tools.size} tools for ${manifest.site} -> ${opts.base ?? manifest.origin}${opts.browser ? ` via Chrome at ${opts.browser}` : ""}\n`);
}

async function request(
  base: string,
  method: string,
  path: string,
  query: any,
  body: any,
  headers: Record<string, string>,
  browser?: { cdp: string; origin: string },
): Promise<Reply> {
  const url = new URL(/^https?:\/\//i.test(path) ? path : joinUrl(base, path.startsWith("/") ? path : "/" + path));
  if (query && typeof query === "object") {
    for (const [k, v] of Object.entries(query)) {
      if (v == null) continue;
      if (Array.isArray(v)) for (const x of v) url.searchParams.append(k, String(x));
      else url.searchParams.set(k, typeof v === "object" ? JSON.stringify(v) : String(v));
    }
  }
  const init: RequestInit = { method, headers: { ...headers }, redirect: "follow", signal: AbortSignal.timeout(60_000) };
  if (body !== undefined && method !== "GET" && method !== "HEAD") {
    if (typeof body === "string") init.body = body;
    else {
      init.body = JSON.stringify(body);
      if (!Object.keys(headers).some((k) => k.toLowerCase() === "content-type")) (init.headers as any)["content-type"] = "application/json";
    }
  }
  if (browser) {
    return browserFetch(browser.cdp, browser.origin, { method, url: url.href, headers: init.headers as Record<string, string>, body: init.body as string | undefined });
  }
  const reply = async (res: Response): Promise<Reply> => ({
    status: res.status,
    statusText: res.statusText,
    url: res.url || url.href,
    type: res.headers.get("content-type") ?? "",
    text: await res.text(),
  });
  try {
    return reply(await fetch(url, init));
  } catch (err) {
    // One retry for reads on connection errors; never replay a write.
    if (method !== "GET" && method !== "HEAD") throw err;
    return reply(await fetch(url, { ...init, signal: AbortSignal.timeout(60_000) }));
  }
}

/** Join base and path so that a base with a path prefix (https://x/api) keeps it. */
function joinUrl(base: string, path: string) {
  const b = new URL(base);
  const [p, q] = path.split(/\?(.*)/s);
  const prefix = b.pathname.replace(/\/+$/, "");
  const u = new URL(b.origin + (p.startsWith(prefix + "/") || prefix === "" ? p : prefix + p));
  if (q) u.search = q;
  return u.href;
}

function endpointSchema(ep: Endpoint): Tool["inputSchema"] {
  const properties: Record<string, any> = {};
  for (const p of ep.pathParams) properties[p] = { type: "string", description: `Path parameter {${p}}` };
  properties.query = {
    type: "object",
    description: ep.query.length ? `Query parameters seen in the bundle: ${ep.query.join(", ")}` : "Query parameters",
    properties: Object.fromEntries(ep.query.map((q) => [q, {}])),
    additionalProperties: true,
  };
  if (!["GET", "HEAD"].includes(ep.method) || ep.bodyKeys.length) {
    properties.body = {
      description: ep.bodyKeys.length ? `JSON body. Keys seen in the bundle: ${ep.bodyKeys.join(", ")}` : "JSON body or raw string",
      ...(ep.bodyKeys.length ? { type: "object", properties: Object.fromEntries(ep.bodyKeys.map((k) => [k, {}])), additionalProperties: true } : {}),
    };
  }
  properties.headers = { type: "object", description: "Extra request headers", additionalProperties: { type: "string" } };
  return { type: "object", properties, required: ep.pathParams };
}

function gqlSchema(op: GraphQLOperation): Tool["inputSchema"] {
  return {
    type: "object",
    properties: {
      variables: {
        type: "object",
        description: op.variables.length ? op.variables.map((v) => `$${v.name}: ${v.type}`).join(", ") : "No variables",
        properties: Object.fromEntries(op.variables.map((v) => [v.name, { description: v.type }])),
        required: op.variables.filter((v) => v.type.endsWith("!")).map((v) => v.name),
        additionalProperties: true,
      },
      headers: { type: "object", additionalProperties: { type: "string" } },
    },
    required: op.variables.some((v) => v.type.endsWith("!")) ? ["variables"] : [],
  };
}

function describe(ep: Endpoint): string {
  const lines = [`${ep.method} ${ep.url}`];
  if (ep.methodGuessed) lines.push("Method guessed: the URL appeared in the bundle without a visible HTTP call; try http_request with another method if this fails.");
  lines.push(`Found via ${ep.via.join(", ")} in ${ep.sources.length} file(s): ${ep.sources.slice(0, 3).join(", ")}`);
  return lines.join("\n");
}

export function toolName(ep: Endpoint): string {
  let path = ep.url;
  const m = path.match(/^https?:\/\/([^/]+)(.*)$/);
  if (m) path = `${m[1].split(".")[0]}${m[2]}`;
  const slug = path
    .replace(/\{([^}]+)\}/g, "by_$1")
    .replace(/[^A-Za-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .toLowerCase();
  return `${ep.method.toLowerCase()}_${slug || "root"}`;
}

const snake = (s: string) => s.replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/\W+/g, "_").toLowerCase();
