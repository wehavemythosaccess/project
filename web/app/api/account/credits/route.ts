import { getCustomer, getPlan, unauthorized } from "@/lib/account";
import { CreemError, createCreditsCheckout, isConfigured } from "@/lib/creem";
import { grantSignupCredits } from "@/lib/creditPurchase";
import { creditsFor } from "@/lib/credits";
import { BackendError, backendConfigured, getCredits } from "@/lib/sourcer/server";

// Credits of the signed-in customer (one credit = one cent). The sourcing backend keeps the balance
// and charges it per line when it queues a run.
//   GET                   { balance, purchased, spent }; a new account gets its free signup credits first
//   POST { credits: n }   { url } of a Creem checkout that charges n credits and books creditsFor(n)
//                         (volume bonus, Arctic Express promo); the webhook adds them once paid

export async function GET() {
  const customer = await getCustomer();
  if (!customer) return unauthorized();
  if (!backendConfigured()) return Response.json({ error: "The sourcing backend is not configured." }, { status: 503 });
  try {
    return Response.json(await grantSignupCredits(customer.id, await getCredits(customer.id)));
  } catch (error) {
    const status = error instanceof BackendError ? error.status : 502;
    return Response.json({ error: error instanceof Error ? error.message : "The sourcing backend could not be reached." }, { status });
  }
}

export async function POST(request: Request) {
  const customer = await getCustomer();
  if (!customer) return unauthorized();
  if (!isConfigured()) return Response.json({ error: "Payments are not configured on this deployment." }, { status: 503 });
  const paid = Number((await request.json().catch(() => null))?.credits);
  const credits = Number.isInteger(paid) ? creditsFor(paid) : NaN;
  try {
    const plan = await getPlan(customer.id);
    const url = await createCreditsCheckout(
      paid,
      credits,
      new URL(`/dashboard/credits?bought=${credits}`, request.url).toString(),
      customer.id,
      customer.email,
      plan.creemCustomerId || undefined,
    );
    return Response.json({ url });
  } catch (error) {
    if (error instanceof CreemError && error.status === 400) return Response.json({ error: error.message }, { status: 400 });
    return Response.json({ error: error instanceof CreemError ? error.message : "Creem could not be reached." }, { status: 502 });
  }
}
