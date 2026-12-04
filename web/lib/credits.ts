// Run credits as customers see them. Shared by the Creem client (lib/creem.ts), the checkout route,
// the webhook and the credits page; no secrets here. The balance itself lives in the sourcing
// backend (sourcer-backend/module/src/credits.ts), which charges RUN_COST for every run it queues.

export const CREDIT = {
  name: "Sourcery run credit",
  description: "One sourcing run of a whole board: every line priced at every supplier, with delivery to your country.",
  priceCents: 500,
};

/** Credits one sourcing run costs. Keep equal to RUN_COST in the module. */
export const RUN_COST = 1;

/** Free credits a new account gets once, on its first visit to the workspace (lib/creditPurchase.ts). */
export const SIGNUP_CREDITS = 3;

/** Start of the backend's error when a run is refused for want of a credit (module credits.ts). */
export const NO_CREDITS = "No credits left";

/** Packs offered on the credits page; any whole number from 1 to MAX_CREDITS can be bought. */
export const CREDIT_PACKS = [1, 5, 10, 25] as const;
export const MAX_CREDITS = 100;

