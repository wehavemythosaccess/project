// Countries Sourcery delivers to: the EU, which is what the sourcing backend's transit model covers
// (sourcer-backend/worker/sourcer/sql/t0_transit.sql, one profile for all EU destinations).

export const COUNTRIES: Record<string, string> = {
  AT: "Austria", BE: "Belgium", BG: "Bulgaria", HR: "Croatia", CY: "Cyprus", CZ: "Czechia", DK: "Denmark",
  EE: "Estonia", FI: "Finland", FR: "France", DE: "Germany", GR: "Greece", HU: "Hungary", IE: "Ireland",
  IT: "Italy", LV: "Latvia", LT: "Lithuania", LU: "Luxembourg", MT: "Malta", NL: "Netherlands", PL: "Poland",
  PT: "Portugal", RO: "Romania", SK: "Slovakia", SI: "Slovenia", ES: "Spain", SE: "Sweden",
};

/** Used until the customer picks a country; the same default as the module (access.ts). */
export const DEFAULT_COUNTRY = "DE";

export const isCountry = (code: unknown): code is string => typeof code === "string" && code in COUNTRIES;
export const countryName = (code: string) => COUNTRIES[code] ?? code;
