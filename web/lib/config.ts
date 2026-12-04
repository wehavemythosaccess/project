// Settings read from the environment in more than one place. Server-only values are read lazily,
// so client bundles never see them.

/** The sourcing backend (SpacetimeDB module `sourcer`), e.g. https://sourcer.strau.org; undefined when not configured. */
export const SOURCER_URL = process.env.NEXT_PUBLIC_SOURCER_URL?.replace(/\/$/, "") || undefined;
export const SOURCER_DB = process.env.NEXT_PUBLIC_SOURCER_DB || "sourcer";
/** The module's HTTP routes, e.g. https://sourcer.strau.org/v1/database/sourcer/route. */
export const SOURCER_ROUTES = SOURCER_URL ? `${SOURCER_URL}/v1/database/${SOURCER_DB}/route` : undefined;
/** The demo deployment (lib/demo.ts) plays recorded runs instead, so it counts as configured. */
export const sourcerConfigured = Boolean(SOURCER_URL) || process.env.NEXT_PUBLIC_DEMO !== "0";

/** Secret shared with the module's /route/agent/* and /route/web/* routes. Server only. */
export const sourcerSecret = () => process.env.SOURCER_MCP_SECRET ?? "";

/**
 * Sourcery's margin on the supplier cart, in percent. SOURCERY_MARGIN_PCT; the old name
 * MNEMOS_MARGIN_PCT is still read when the new one is unset.
 */
export const marginPct = () => Math.max(0, Number(process.env.SOURCERY_MARGIN_PCT ?? process.env.MNEMOS_MARGIN_PCT) || 0);

/**
 * Promo codes the checkout accepts, from SOURCERY_PROMO_CODES ("CODE:percent,CODE:percent",
 * e.g. "HACKATHON10:10"). None by default.
 */
export function promoCodes(): Record<string, number> {
  const out: Record<string, number> = {};
  for (const entry of (process.env.SOURCERY_PROMO_CODES ?? "").split(",")) {
    const [code, pct] = entry.split(":").map((s) => s.trim());
    const n = Number(pct);
    if (code && /^[A-Z0-9_-]{2,40}$/i.test(code) && n > 0 && n <= 100) out[code.toUpperCase()] = n;
  }
  return out;
}

/** Emails of the Sourcery team (ADMIN_EMAILS, comma-separated). Nobody by default. */
export const adminEmails = () =>
  (process.env.ADMIN_EMAILS ?? "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
