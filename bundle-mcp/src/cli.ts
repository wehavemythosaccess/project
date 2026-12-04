#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { crawl } from "./crawl.ts";
import { analyze } from "./extract.ts";
import { fromEntries, fromHar } from "./har.ts";
import { DEFAULT_CDP, browserScan, launchChrome } from "./browser.ts";
import { serve } from "./server.ts";
import type { Manifest } from "./manifest.ts";

const USAGE = `bundle-mcp: turn a website's JS bundle into an MCP server

  bundle-mcp <url>                      scan, write <host>.mcp.json, print how to add it to your agent
  bundle-mcp scan <url> [-o file]       scan only, write the manifest
  bundle-mcp scan --har <file> [url]    scan a browser HAR export instead (gets past bot walls)
  bundle-mcp chrome [url]               start Chrome with DevTools on :9222 for --browser
  bundle-mcp serve <manifest.json>      run the MCP server on stdio

scan options
  -o, --out <file>        manifest path (default <host>.mcp.json)
      --max-files <n>     stop after n JS files (default 400)
      --all-origins       also scan scripts on unrelated domains
  -H, --header "K: V"     send this header while crawling (repeatable)
      --har <file>        read JS and real API calls from a HAR file, no crawling
      --browser           load the page in Chrome (see \`chrome\`) and record what it does; for bot-walled sites

serve options
      --base <url>        where relative paths go (default: the scanned origin)
  -H, --header "K: V"     send with every API call, e.g. -H "Cookie: session=…" (repeatable)
      --read-only         expose only GET endpoints and GraphQL queries
      --include <regex>   expose only endpoints whose "METHOD url" matches
      --browser           send every call as fetch() from a Chrome tab on the site (cookies, login, bot walls)
      --cdp <url>         Chrome DevTools endpoint for --browser and chrome (default http://127.0.0.1:9222)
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
    har: { type: "string" },
    browser: { type: "boolean" },
    cdp: { type: "string" },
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

async function scan(url: string | undefined): Promise<{ manifest: Manifest; file: string }> {
  if (url && !/^https?:\/\//.test(url)) url = "https://" + url;
  let manifest: Manifest;
  if (values.browser) {
    if (!url) throw new Error("scan --browser needs a URL");
    const entries = await browserScan(url, { cdp: values.cdp ?? DEFAULT_CDP, log });
    const rec = fromEntries(entries, { allOrigins: values["all-origins"] });
    manifest = analyze(rec.assets, rec.pageUrl, rec.origin, rec.observed);
  } else if (values.har) {
    const har = fromHar(values.har, { allOrigins: values["all-origins"], pageUrl: url });
    log(`har ${values.har}: ${har.assets.length} scripts, ${har.observed.length} recorded API calls for ${har.origin}`);
    manifest = analyze(har.assets, har.pageUrl, har.origin, har.observed);
  } else {
    if (!url) throw new Error("scan needs a URL or --har <file>");
    const result = await crawl(url, {
      maxFiles: values["max-files"] ? Number(values["max-files"]) : undefined,
      allOrigins: values["all-origins"],
      headers: headers(),
      log,
    });
    manifest = analyze(result.assets, result.pageUrl, result.origin);
  }
  const file = resolve(values.out ?? `${new URL(manifest.origin).hostname}.mcp.json`);
  writeFileSync(file, JSON.stringify(manifest, null, 2) + "\n");
  log(`\n${manifest.endpoints.length} endpoints, ${manifest.graphql.length} GraphQL operations from ${manifest.files.length} files -> ${file}`);
  for (const ep of manifest.endpoints.slice(0, 40)) {
    const note = ep.via.includes("observed") ? "  (seen in browser)" : ep.methodGuessed ? "  (method guessed)" : "";
    log(`  ${ep.method.padEnd(6)} ${ep.url}${note}`);
  }
  if (manifest.endpoints.length > 40) log(`  … ${manifest.endpoints.length - 40} more in the manifest`);
  for (const op of manifest.graphql.slice(0, 20)) log(`  GQL    ${op.type} ${op.name}`);
  return { manifest, file };
}

async function main() {
  const [cmd, arg] = positionals;
  if (values.help || (!cmd && !values.har)) return void process.stdout.write(USAGE);

  if (cmd === "serve") {
    if (!arg) throw new Error("serve needs a manifest path");
    const manifest = JSON.parse(readFileSync(arg, "utf8")) as Manifest;
    return serve(manifest, {
      base: values.base,
      headers: headers(),
      readOnly: values["read-only"],
      include: values.include ? new RegExp(values.include, "i") : undefined,
      browser: values.browser ? (values.cdp ?? DEFAULT_CDP) : undefined,
    });
  }

  if (cmd === "chrome") {
    launchChrome({ url: arg, log, port: values.cdp ? Number(new URL(values.cdp).port) : undefined });
    return;
  }

  if (cmd === "scan") {
    await scan(arg);
    return;
  }

  // bundle-mcp <url>
  const { manifest, file } = await scan(cmd);
  const name = new URL(manifest.origin).hostname.replace(/^www\./, "").replace(/\W+/g, "-");
  const cli = fileURLToPath(import.meta.url);
  const extra = values.browser ? " --browser" : "";
  log(`\nAdd it to your agent:\n  claude mcp add ${name} -- node ${cli} serve ${file}${extra}`);
  log(`  codex mcp add ${name} -- node ${cli} serve ${file}${extra}`);
  log(`Logged-in APIs: append -H "Cookie: …" or -H "Authorization: Bearer …" after the manifest path.`);
}

main().catch((err) => {
  log(`bundle-mcp: ${err.message}`);
  process.exit(1);
});
