#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { crawl } from "./crawl.ts";
import { analyze } from "./extract.ts";
import { serve } from "./server.ts";
import type { Manifest } from "./manifest.ts";

const USAGE = `bundle-mcp: turn a website's JS bundle into an MCP server

  bundle-mcp <url>                      scan, write <host>.mcp.json, print how to add it to your agent
  bundle-mcp scan <url> [-o file]       scan only, write the manifest
  bundle-mcp serve <manifest.json>      run the MCP server on stdio

scan options
  -o, --out <file>        manifest path (default <host>.mcp.json)
      --max-files <n>     stop after n JS files (default 400)
      --all-origins       also scan scripts on unrelated domains
  -H, --header "K: V"     send this header while crawling (repeatable)

serve options
      --base <url>        where relative paths go (default: the scanned origin)
  -H, --header "K: V"     send with every API call, e.g. -H "Cookie: session=…" (repeatable)
      --read-only         expose only GET endpoints and GraphQL queries
      --include <regex>   expose only endpoints whose "METHOD url" matches
  env BUNDLE_MCP_HEADERS  JSON object of extra headers, merged with -H
`;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    out: { type: "string", short: "o" },
    "max-files": { type: "string" },
    "all-origins": { type: "boolean" },
    header: { type: "string", short: "H", multiple: true },
    base: { type: "string" },
    "read-only": { type: "boolean" },
    include: { type: "string" },
    help: { type: "boolean", short: "h" },
  },
});

const log = (m: string) => process.stderr.write(m + "\n");

function headers(): Record<string, string> {
  const h: Record<string, string> = {};
  if (process.env.BUNDLE_MCP_HEADERS) Object.assign(h, JSON.parse(process.env.BUNDLE_MCP_HEADERS));
  for (const line of values.header ?? []) {
    const i = line.indexOf(":");
    if (i > 0) h[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
  }
  return h;
}

async function scan(url: string): Promise<{ manifest: Manifest; file: string }> {
  if (!/^https?:\/\//.test(url)) url = "https://" + url;
  const result = await crawl(url, {
    maxFiles: values["max-files"] ? Number(values["max-files"]) : undefined,
    allOrigins: values["all-origins"],
    headers: headers(),
    log,
  });
  const manifest = analyze(result.assets, result.pageUrl, result.origin);
  const file = resolve(values.out ?? `${new URL(result.origin).hostname}.mcp.json`);
  writeFileSync(file, JSON.stringify(manifest, null, 2) + "\n");
  log(`\n${manifest.endpoints.length} endpoints, ${manifest.graphql.length} GraphQL operations from ${manifest.files.length} files -> ${file}`);
  for (const ep of manifest.endpoints.slice(0, 40)) log(`  ${ep.method.padEnd(6)} ${ep.url}${ep.methodGuessed ? "  (method guessed)" : ""}`);
  if (manifest.endpoints.length > 40) log(`  … ${manifest.endpoints.length - 40} more in the manifest`);
  for (const op of manifest.graphql.slice(0, 20)) log(`  GQL    ${op.type} ${op.name}`);
  return { manifest, file };
}

async function main() {
  const [cmd, arg] = positionals;
  if (values.help || !cmd) return void process.stdout.write(USAGE);

  if (cmd === "serve") {
    if (!arg) throw new Error("serve needs a manifest path");
    const manifest = JSON.parse(readFileSync(arg, "utf8")) as Manifest;
    return serve(manifest, {
      base: values.base,
      headers: headers(),
      readOnly: values["read-only"],
      include: values.include ? new RegExp(values.include, "i") : undefined,
    });
  }

  if (cmd === "scan") {
    if (!arg) throw new Error("scan needs a URL");
    await scan(arg);
    return;
  }

  // bundle-mcp <url>
  const { manifest, file } = await scan(cmd);
  const name = new URL(manifest.origin).hostname.replace(/^www\./, "").replace(/\W+/g, "-");
  const cli = fileURLToPath(import.meta.url);
  log(`\nAdd it to your agent:\n  claude mcp add ${name} -- node ${cli} serve ${file}`);
  log(`  codex mcp add ${name} -- node ${cli} serve ${file}`);
  log(`Logged-in APIs: append -H "Cookie: …" or -H "Authorization: Bearer …" after the manifest path.`);
}

main().catch((err) => {
  log(`bundle-mcp: ${err.message}`);
  process.exit(1);
});
