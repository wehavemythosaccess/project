import {
  CreemError,
  MAX_CENTS,
  MIN_CENTS,
  createOrderCheckout,
  isConfigured,
  verifyRedirect,
} from "@/lib/creem";

// Creem checkout for the whole BOM. Each order gets its own Creem product priced
// at the order total; see lib/creem.ts. Without CREEM_API_KEY the route answers
// 503 and the UI falls back to a demo order.
//
// The amount comes from the client because prices are still mocked client-side.
// Once sourcing is server-side, compute the total here instead of trusting it.

export async function POST(request: Request) {
  if (!isConfigured()) {
    return Response.json({ error: "Creem is not configured." }, { status: 503 });
  }

  const body = await request.json().catch(() => null);
  const amountCents = Math.round(Number(body?.amountCents));
  if (!Number.isFinite(amountCents) || amountCents < MIN_CENTS || amountCents > MAX_CENTS) {
    return Response.json({ error: "Order total is outside what Creem accepts." }, { status: 400 });
  }

  try {
    const checkout = await createOrderCheckout({
      amountCents,
      board: String(body?.board ?? ""),
      lines: Number(body?.lines) || 0,
      mode: String(body?.mode ?? ""),
      promoCode: typeof body?.promoCode === "string" ? body.promoCode : undefined,
      successUrl: new URL("/", request.url).toString(),
    });
    return Response.json(checkout);
  } catch (error) {
    const message =
      error instanceof CreemError ? error.message : "Creem did not create a checkout.";
    return Response.json({ error: message }, { status: 502 });
  }
}

/** Verifies the signature Creem appends to the success redirect. */
export async function GET(request: Request) {
  if (!isConfigured()) return Response.json({ paid: false }, { status: 503 });
  return Response.json({ paid: verifyRedirect(new URL(request.url).searchParams) });
}
