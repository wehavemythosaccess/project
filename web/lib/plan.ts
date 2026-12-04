// The monitoring plan as customers see it. Shared by the Creem client (lib/creem.ts), which creates
// the product from it, and the account page, which shows it; no secrets here.

export const PLAN = {
  name: "Sourcery Monitor",
  description:
    "Continuous supply-chain monitoring for your boards: delivery tracking, risk alerts and automatic rescue orders.",
  priceCents: 4900,
  trialDays: 14,
};
