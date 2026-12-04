import { getCustomer, unauthorized } from "@/lib/account";
import { bookCreditsCheckout } from "@/lib/creditPurchase";
import { CreemError, getCheckout, isConfigured } from "@/lib/creem";
import { backendConfigured } from "@/lib/sourcer/server";

// POST /api/account/credits/confirm { checkoutId }
// The credits page calls this on the return from Creem (?checkout_id=…). The checkout is read from
// Creem itself, never taken from the request, and booked like the webhook does (once per checkout
// id), so credits arrive even when the webhook does not reach this deployment.
//   200 { credited, balance, credits } or { credited: false, reason }

export async function POST(request: Request) {
  const customer = await getCustomer();
  if (!customer) return unauthorized();
  if (!isConfigured() || !backendConfigured()) return Response.json({ error: "Payments are not configured on this deployment." }, { status: 503 });
  const checkoutId = (await request.json().catch(() => null))?.checkoutId;
  if (typeof checkoutId !== "string" || !/^[\w-]{4,100}$/.test(checkoutId)) return Response.json({ error: "checkoutId is missing." }, { status: 400 });
  try {
    const checkout = await getCheckout(checkoutId);
    if (checkout.metadata?.userId !== customer.id) return Response.json({ error: "This checkout belongs to another account." }, { status: 403 });
    return Response.json(await bookCreditsCheckout(checkout));
  } catch (error) {
    console.error(JSON.stringify({ at: "credits/confirm", checkoutId, error: error instanceof Error ? error.message : String(error) }));
    const status = error instanceof CreemError && error.status === 404 ? 404 : 502;
    return Response.json({ error: error instanceof Error ? error.message : "Creem could not be reached." }, { status });
  }
}
