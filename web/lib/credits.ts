// Credits as customers see them. One credit is one cent. Shared by the Creem client (lib/creem.ts),
// the checkout route, the webhook, the credits page and the order page; no secrets here. The balance
// itself lives in the sourcing backend (sourcer-backend/module/src/credits.ts), which charges
// LINE_COST for every line of a run it queues.

/** Credits are sold in units of this many: Creem charges at least 1 EUR. */
export const CREDIT_UNIT = 100;

export const CREDIT = {
  /** The Creem product: one unit of CREDIT_UNIT credits. */
  name: "100 Sourcery credits",
  description: "Credits pay for what Sourcery searches for you: every component of a board, priced at every supplier, and risk analyses of single parts.",
  priceCents: 1,
};

/** Credits one BOM line of a sourcing run costs: one component searched. Keep equal to LINE_COST in the module. */
export const LINE_COST = 50;
/** Credits a line costs that was sourced in the last day and is answered from the cache. Keep equal to the module. */
export const CACHED_LINE_COST = 5;
/** Credits one part risk analysis costs (app/api/part-risk). */
export const ANALYSIS_COST = 50;

/** What a run of `lines` components costs at most; cached lines make it cheaper. */
export const runCost = (lines: number) => lines * LINE_COST;

/** Free credits a new account gets once, on its first visit to the workspace (lib/creditPurchase.ts). */
export const SIGNUP_CREDITS = 500;

/** Start of the backend's error when something is refused for want of credits (module credits.ts). */
export const NO_CREDITS = "No credits left";

/** Packs offered on the credits page; any multiple of CREDIT_UNIT up to MAX_CREDITS can be bought. */
export const CREDIT_PACKS = [500, 2000, 5000, 10000] as const;
export const MAX_CREDITS = 10000;

/** Whether `n` credits can be bought in one checkout. */
export const buyable = (n: number) => Number.isInteger(n) && n >= CREDIT_UNIT && n <= MAX_CREDITS && n % CREDIT_UNIT === 0;

/** A credit (5 EUR, one run) of the pricing before 2026-12-04, in today's credits and cents. */
export const OLD_CREDIT = { credits: 500, priceCents: 500, max: 100 };

const nf = new Intl.NumberFormat("en-US");
/** "1,500 credits", "1 credit". */
export const creditsText = (n: number) => `${nf.format(n)} ${n === 1 ? "credit" : "credits"}`;
