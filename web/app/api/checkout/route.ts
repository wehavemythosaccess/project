import { createCheckout } from "@/lib/checkout";
import { isConfigured, verifyRedirect } from "@/lib/creem";

// Creem checkout for the whole BOM. Request bodies and pricing: see lib/checkout.ts.

export async function POST(request: Request) {
  const body = await request.json().catch(() => null);
  const result = await createCheckout(body, new URL("/", request.url).toString());
  return Response.json(result.body, { status: result.status });
}

/** Verifies the signature Creem appends to the success redirect. */
export async function GET(request: Request) {
  if (!isConfigured()) return Response.json({ paid: false }, { status: 503 });
  return Response.json({ paid: verifyRedirect(new URL(request.url).searchParams) });
}
