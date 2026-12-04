// Keenable SELECT as the risk agent's web search and fallback page reader, server-side only.
// MCP over HTTP (JSON-RPC): initialize, notifications/initialized, then tools/call "select" with SQL.
// Mirrors sourcer-backend/worker/sourcer/keenable.py; SQL rules in sourcer-backend/CONTRACT.md.
//
// WEB_SEARCH returns up to 10 pages per input row, each with its text, so one query can search
// several phrases (one row per phrase) and the agent gets page excerpts instead of snippets.
// Keenable charges 0.10 USD per successful query; the agent caps its queries (QUERY_BUDGET).
//
// Env: KEENABLE_API_KEYS, comma-separated (the worker's variable); one key is picked per query.

const URL = "https://select.keenable.ai/mcp";
const PROTOCOL_VERSION = "2025-06-18";
const TIMEOUT_MS = 90_000;
/** Characters of page text per search hit: keeps the response under Keenable's ~50,000-character limit. */
const HIT_CHARS = 1_500;
const MAX_HITS = 18;
const FETCH_CHARS = 12_000;

/** Queries one analysis may make at most (0.10 USD each). */
export const QUERY_BUDGET = 4;
export const QUERY_COST_USD = 0.1;

const keys = () =>
  (process.env.KEENABLE_API_KEYS ?? "")
    .split(",")
    .map((k) => k.trim())
    .filter(Boolean);

export const keenableConfigured = () => keys().length > 0;

export interface KeenableHit {
  title: string;
  url: string;
  /** The page's text, at most HIT_CHARS. */
  content: string;
}

/** A SQL string literal: quotes doubled, control characters and the length cut. */
const lit = (s: string, max = 300) => `'${s.replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, max).replace(/'/g, "''")}'`;

async function rpc(key: string, method: string, params: unknown, id: number | null, sid: string | null, signal: AbortSignal) {
  const res = await fetch(URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "X-API-Key": key,
      ...(sid && { "Mcp-Session-Id": sid }),
    },
    body: JSON.stringify({ jsonrpc: "2.0", method, ...(params !== undefined && { params }), ...(id !== null && { id }) }),
    signal,
  });
  const session = res.headers.get("mcp-session-id") ?? sid;
  const raw = await res.text();
  if (res.status === 401 || res.status === 403) throw new Error(`Keenable rejected the key (${res.status})`);
  if (res.status === 402) throw new Error("the Keenable key is out of credits");
  if (!res.ok) throw new Error(`Keenable answered ${res.status}`);
  if (id === null) return { msg: null, session };
  if ((res.headers.get("content-type") ?? "").startsWith("text/event-stream")) {
    // Split on \n only: page text may hold U+2028 and similar, which must not cut a JSON line.
    const msgs = raw
      .split("\n")
      .map((l) => l.replace(/\r$/, ""))
      .filter((l) => l.startsWith("data:") && l.slice(5).trim())
      .map((l) => {
        try {
          return JSON.parse(l.slice(5));
        } catch {
          return null;
        }
      })
      .filter((m) => m && m.id === id);
    return { msg: msgs.at(-1) ?? null, session };
  }
  return { msg: JSON.parse(raw), session };
}

/** Runs one SELECT and answers its rows (the preview's sample rows if the result was too large). */
async function select(sql: string, signal?: AbortSignal): Promise<Record<string, unknown>[]> {
  const list = keys();
  if (!list.length) throw new Error("Keenable is not configured");
  const key = list[Math.floor(Math.random() * list.length)];
  const s = AbortSignal.any([AbortSignal.timeout(TIMEOUT_MS), ...(signal ? [signal] : [])]);
  const init = await rpc(
    key,
    "initialize",
    { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: "part-risk", version: "1.0" } },
    1,
    null,
    s,
  );
  await rpc(key, "notifications/initialized", undefined, null, init.session, s);
  const { msg } = await rpc(key, "tools/call", { name: "select", arguments: { query: sql, show_preview: false } }, 3, init.session, s);
  if (!msg) throw new Error("Keenable sent no answer");
  const result = msg.result ?? {};
  if (msg.error || result.isError) {
    const text = msg.error?.message ?? (result.content ?? []).map((c: { text?: string }) => c.text ?? "").join(" ");
    throw new Error(`Keenable query failed: ${String(text || "unknown error").slice(0, 200)}`);
  }
  const meta = result._meta?.webql_result;
  if (!meta) throw new Error("Keenable answered without a result set");
  return (meta.rows ?? meta.preview?.sample_rows ?? []) as Record<string, unknown>[];
}

const str = (v: unknown) => (typeof v === "string" ? v : v == null ? "" : String(v));

/** Searches up to three phrases in one query (one charged query). */
export async function keenableSearch(phrases: string[], signal?: AbortSignal): Promise<KeenableHit[]> {
  const list = phrases.map((p) => p.trim()).filter(Boolean).slice(0, 3);
  if (!list.length) return [];
  const sql = `SELECT url, title, left(content, ${HIT_CHARS}) AS body
FROM (
  SELECT UNNEST(WEB_SEARCH(q), recursive := true)
  FROM (SELECT q FROM (VALUES ${list.map((p) => `(${lit(p)})`).join(", ")}) AS v(q))
)
LIMIT ${MAX_HITS}`;
  const rows = await select(sql, signal);
  const seen = new Set<string>();
  const hits: KeenableHit[] = [];
  for (const r of rows) {
    const url = str(r.url);
    if (!/^https?:\/\//.test(url) || seen.has(url)) continue;
    seen.add(url);
    hits.push({ url, title: str(r.title).trim() || url, content: str(r.body ?? r.content).replace(/\s+/g, " ").trim() });
  }
  return hits;
}

/** Reads one page through Keenable (for sites that refuse our own fetch). */
export async function keenableFetch(url: string, signal?: AbortSignal): Promise<string> {
  const sql = `SELECT left(content, ${FETCH_CHARS}) AS body
FROM (SELECT UNNEST(WEB_FETCH(u), recursive := true) FROM (SELECT ${lit(url, 1000)} AS u))`;
  const rows = await select(sql, signal);
  return str(rows[0]?.body ?? rows[0]?.content).trim();
}
