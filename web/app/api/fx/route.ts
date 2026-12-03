import { connection } from "next/server";

// ECB euro reference rates, so offers quoted in other currencies can be totalled in EUR.
// Returns { date, eurPer: { USD: 0.92, ... } }: the EUR value of one unit of each currency.

const SOURCE = "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml";

export async function GET() {
  await connection();
  try {
    const xml = await (await fetch(SOURCE, { signal: AbortSignal.timeout(5000) })).text();
    const date = xml.match(/time='(\d{4}-\d{2}-\d{2})'/)?.[1] ?? null;
    const eurPer: Record<string, number> = {};
    // The feed lists units of currency per euro; invert it.
    for (const [, currency, rate] of xml.matchAll(/currency='([A-Z]{3})' rate='([\d.]+)'/g)) {
      if (Number(rate) > 0) eurPer[currency] = 1 / Number(rate);
    }
    if (!date || Object.keys(eurPer).length === 0) throw new Error("no rates in the feed");
    return Response.json({ date, eurPer }, { headers: { "Cache-Control": "public, s-maxage=3600" } });
  } catch {
    return Response.json({ error: "Exchange rates are unavailable" }, { status: 502 });
  }
}
