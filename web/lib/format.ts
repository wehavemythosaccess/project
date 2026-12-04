// Formatters used across the app. EUR amounts below one euro keep three decimals (passives).

export const DAY = 86_400_000;

export const eur = (value: number) =>
  new Intl.NumberFormat("en-IE", {
    style: "currency",
    currency: "EUR",
    minimumFractionDigits: Math.abs(value) < 1 && value !== 0 ? 3 : 2,
    maximumFractionDigits: Math.abs(value) < 1 && value !== 0 ? 3 : 2,
  }).format(value);

/** Whole euros, e.g. "€1,234". */
export const eur0 = (value: number) =>
  new Intl.NumberFormat("en-IE", { style: "currency", currency: "EUR", maximumFractionDigits: 0 }).format(value);

export const cents = (value: number) => eur(value / 100);

export const pct = (value: number) => `${Math.round(value * 100)}%`;

/** "04 Dec" */
export const day = (ms: number) => new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "short" }).format(ms);

/** "04 Dec, 09:15" */
export const dateTime = (ms: number) =>
  new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }).format(ms);

/** The date `days` after `from`, as "04 Dec". */
export const dateIn = (from: number, days: number) => day(from + days * DAY);

/** Report amounts: cents below €1,000, whole euros above. */
export const eurAmount = (value: number) =>
  new Intl.NumberFormat("en-IE", {
    style: "currency",
    currency: "EUR",
    maximumFractionDigits: Math.abs(value) >= 1000 ? 0 : 2,
  }).format(value);
