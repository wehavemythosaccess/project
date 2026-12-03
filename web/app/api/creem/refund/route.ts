import { CreemError, isConfigured, isTestMode, refundOrder, verifyRedirect } from "@/lib/creem";

// Money-back guarantee: refunds an order in full through Creem. The caller proves
// it paid for the order by sending back the signed query string Creem appended to
// the success redirect. Enabled against Creem's test API only, until the server
// tracks which orders really ran late.

export async function POST(request: Request) {
  if (!isConfigured()) return Response.json({ error: "Creem is not configured." }, { status: 503 });
  if (!isTestMode()) {
    return Response.json({ error: "Refunds from the demo are test-mode only." }, { status: 403 });
  }

  const body = await request.json().catch(() => null);
  const params = new URLSearchParams(String(body?.receipt ?? ""));
  const orderId = params.get("order_id");
  if (!orderId || !verifyRedirect(params)) {
    return Response.json({ error: "This order could not be verified." }, { status: 400 });
  }

  try {
    return Response.json(await refundOrder(orderId));
  } catch (error) {
    const status = error instanceof CreemError && error.status === 404 ? 404 : 502;
    const message = error instanceof CreemError ? error.message : "Creem did not refund the order.";
    return Response.json({ error: message }, { status });
  }
}
