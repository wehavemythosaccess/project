// Helpers of the module's HTTP routes (agent.ts, web_routes.ts).
import { SyncResponse } from 'spacetimedb/server';

type Any = any;

export const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new SyncResponse(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

export function queryParam(req: Any, name: string): string | null {
  const m = new RegExp(`[?&]${name}=([^&]+)`).exec(req.url || req.uri || '');
  return m ? decodeURIComponent(m[1]) : null;
}

/** The secret shared with the web app (SOURCER_MCP_SECRET), or null when it is unset or too short. */
function webSecret(ctx: Any): string | null {
  const s = ctx.env.SOURCER_MCP_SECRET;
  return typeof s === 'string' && s.length >= 24 ? s : null;
}

function sameString(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** The request comes from the web server: it carries the shared secret in `x-sourcery-secret`. */
export function fromWeb(ctx: Any, req: Any): boolean {
  const secret = webSecret(ctx);
  const given = req.headers.get('x-sourcery-secret') ?? '';
  return secret !== null && sameString(given, secret);
}

export const forbidden = () => json({ error: 'forbidden' }, 403);

export function body(req: Any): Any | null {
  try {
    const b = req.json();
    return b && typeof b === 'object' && !Array.isArray(b) ? b : null;
  } catch {
    return null;
  }
}

export const ms = (ts: Any): number => Number(ts.toMillis());
export const isoOf = (ts: Any): string | null => (ts ? new Date(ms(ts)).toISOString() : null);

// ECB reference rates (EUR value of one unit of each currency), cached for an hour per instance.
let ratesCache: { at: number; rates: Record<string, number> } | null = null;
export function ecbRates(ctx: Any, now: number, parse: (xml: string) => { rates: Record<string, number> }): Record<string, number> {
  if (ratesCache && now - ratesCache.at < 3_600_000) return ratesCache.rates;
  try {
    const res = ctx.http.fetch('https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml');
    const { rates } = parse(res.text());
    if (Object.keys(rates).length > 0) ratesCache = { at: now, rates };
    return rates;
  } catch {
    return ratesCache?.rates ?? {}; // offers in other currencies are skipped without a rate
  }
}
