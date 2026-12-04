// Countries a customer can ship to: every ISO 3166-1 alpha-2 country. The sourcing backend's transit
// model (sourcer-backend/worker/sourcer/sql/t0_transit.sql) has one profile for EU destinations and no
// customs time, duty or import VAT, so runs to countries outside the EU are priced as if they were in it.

const CODES =
  "AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ " +
  "CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR " +
  "GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO " +
  "JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR " +
  "MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO " +
  "RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV " +
  "TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS XK YE YT ZA ZM ZW";

/** EU members: the destinations the transit model covers. */
export const EU = new Set(
  "AT BE BG HR CY CZ DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE".split(" "),
);

const names = new Intl.DisplayNames(["en"], { type: "region" });

export const COUNTRIES: Record<string, string> = Object.fromEntries(
  CODES.split(" ").map((code) => [code, names.of(code) ?? code]),
);

/** Used until the customer picks a country; the same default as the module (access.ts). */
export const DEFAULT_COUNTRY = "DE";

export const isCountry = (code: unknown): code is string => typeof code === "string" && code in COUNTRIES;
export const countryName = (code: string) => COUNTRIES[code] ?? code;
