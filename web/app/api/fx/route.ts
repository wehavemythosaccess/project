import { connection } from "next/server";
import { parseEcbRates } from "@/lib/sourcer/pricing";

// ECB euro reference rates, so offers quoted in other currencies can be totalled in EUR.
// Returns { date, eurPer: { USD: 0.92, ... } }: the EUR value of one unit of each currency.

const SOURCE = "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml";

export async function GET() {
  await connection();
  try {
    const xml = await (await fetch(SOURCE, { signal: AbortSignal.timeout(5000) })).text();
    const { date, rates } = parseEcbRates(xml);
    if (!date || Object.keys(rates).length === 0) throw new Error("no rates in the feed");
    return Response.json({ date, eurPer: rates }, { headers: { "Cache-Control": "public, s-maxage=3600" } });
  } catch {
    return Response.json({ error: "Exchange rates are unavailable" }, { status: 502 });
  }
}
