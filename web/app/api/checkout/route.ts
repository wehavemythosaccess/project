import { createHash } from "node:crypto";

// Creem checkout for the whole BOM. One one-time product ("Mnemos order") is
// charged with a per-order `custom_price`. Runs against Creem's test API unless
// CREEM_API_BASE says otherwise.
//
// Env: CREEM_API_KEY, CREEM_PRODUCT_ID, optional CREEM_API_BASE.
// Without them the route answers 503 and the UI falls back to a demo order.
//
// The amount comes from the client because prices are still mocked client-side.
// Once sourcing is server-side, compute the total here instead of trusting it.

const API_BASE = process.env.CREEM_API_BASE ?? "https://test-api.creem.io";
const MIN_CENTS = 100;
const MAX_CENTS = 99_999_999;

export async function POST(request: Request) {
  const apiKey = process.env.CREEM_API_KEY;
  const productId = process.env.CREEM_PRODUCT_ID;
  if (!apiKey || !productId) {
    return Response.json({ error: "Creem is not configured." }, { status: 503 });
  }

  const body = await request.json().catch(() => null);
  const amountCents = Math.round(Number(body?.amountCents));
  if (!Number.isFinite(amountCents) || amountCents < MIN_CENTS || amountCents > MAX_CENTS) {
    return Response.json({ error: "Order total is outside what Creem accepts." }, { status: 400 });
  }

  const response = await fetch(`${API_BASE}/v1/checkouts`, {
    method: "POST",
    headers: { "x-api-key": apiKey, "Content-Type": "application/json" },
    body: JSON.stringify({
      product_id: productId,
      units: 1,
      custom_price: amountCents,
      success_url: new URL("/", request.url).toString(),
      metadata: { lines: Number(body?.lines) || 0, mode: String(body?.mode ?? "") },
    }),
  });
  const checkout = await response.json().catch(() => null);
  if (!response.ok || !checkout?.checkout_url) {
    return Response.json({ error: "Creem did not create a checkout." }, { status: 502 });
  }
  return Response.json({ url: checkout.checkout_url });
}

/** Verifies the signature Creem appends to the success redirect. */
export async function GET(request: Request) {
  const apiKey = process.env.CREEM_API_KEY;
  if (!apiKey) return Response.json({ paid: false }, { status: 503 });

  const params = new URL(request.url).searchParams;
  const signature = params.get("signature");
  const parts: string[] = [];
  for (const [key, value] of params) {
    if (key !== "signature" && value !== "" && value !== "null") parts.push(`${key}=${value}`);
  }
  parts.push(`salt=${apiKey}`);
  const expected = createHash("sha256").update(parts.join("|")).digest("hex");
  return Response.json({ paid: signature !== null && signature === expected });
}
