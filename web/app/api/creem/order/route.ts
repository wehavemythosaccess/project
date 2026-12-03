import { isConfigured, isTestMode, portalLink, verifyRedirect } from "@/lib/creem";

// The return from a Creem checkout: verifies the signed redirect and, for a paid
// order, hands back the link to Creem's customer portal.

export async function GET(request: Request) {
  if (!isConfigured()) return Response.json({ paid: false }, { status: 503 });
  const params = new URL(request.url).searchParams;
  if (!verifyRedirect(params)) return Response.json({ paid: false });

  const customerId = params.get("customer_id");
  return Response.json({
    paid: true,
    orderId: params.get("order_id"),
    subscriptionId: params.get("subscription_id"),
    portalUrl: customerId ? await portalLink(customerId) : null,
    testMode: isTestMode(),
  });
}
