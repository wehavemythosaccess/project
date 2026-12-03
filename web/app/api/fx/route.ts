import { connection } from "next/server";
import { ecbRates } from "@/lib/fx";

// ECB euro reference rates, so offers quoted in other currencies can be totalled in EUR.
// Returns { date, eurPer: { USD: 0.92, ... } }: the EUR value of one unit of each currency.

export async function GET() {
  await connection();
  try {
    return Response.json(await ecbRates(), { headers: { "Cache-Control": "public, s-maxage=3600" } });
  } catch {
    return Response.json({ error: "Exchange rates are unavailable" }, { status: 502 });
  }
}
