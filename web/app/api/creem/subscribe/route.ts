import { CreemError, createPlanCheckout, isConfigured, verifyRedirect } from "@/lib/creem";

// Checkout for the monthly monitoring plan (a Creem subscription with a free trial).
// A signed receipt from an earlier order ties the subscription to the same customer.

export async function POST(request: Request) {
  if (!isConfigured()) return Response.json({ error: "Creem is not configured." }, { status: 503 });

  const body = await request.json().catch(() => null);
  const params = new URLSearchParams(String(body?.receipt ?? ""));
  const customerId = verifyRedirect(params) ? (params.get("customer_id") ?? undefined) : undefined;

  try {
    const url = await createPlanCheckout(new URL("/", request.url).toString(), customerId);
    return Response.json({ url });
  } catch (error) {
    const message =
      error instanceof CreemError ? error.message : "Creem did not create a checkout.";
    return Response.json({ error: message }, { status: 502 });
  }
}
