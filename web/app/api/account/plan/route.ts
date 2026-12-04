import { getCustomer, getPlan, unauthorized } from "@/lib/account";
import { CreemError, cancelSubscription, createPlanCheckout, isConfigured, portalLink } from "@/lib/creem";
import { db, ensureSchema } from "@/lib/db";

// The monitoring plan of the signed-in customer (a Creem subscription, CREEM_PLAN_PRODUCT_ID).
//   POST { action: "subscribe" }  { url } of a checkout with the free trial
//   POST { action: "portal" }     { url } of Creem's customer portal: receipts, payment method, cancel
//   POST { action: "cancel" }     cancels the subscription at the end of the period

export async function POST(request: Request) {
  const customer = await getCustomer();
  if (!customer) return unauthorized();
  if (!isConfigured()) return Response.json({ error: "Payments are not configured on this deployment." }, { status: 503 });
  const action = (await request.json().catch(() => null))?.action;
  const plan = await getPlan(customer.id);
  try {
    if (action === "subscribe") {
      const url = await createPlanCheckout(new URL("/dashboard/account?plan=started", request.url).toString(), customer.id, customer.email, plan.creemCustomerId || undefined);
      return Response.json({ url });
    }
    if (action === "portal") {
      const url = plan.creemCustomerId ? await portalLink(plan.creemCustomerId) : null;
      return url ? Response.json({ url }) : Response.json({ error: "No Creem customer for this account yet." }, { status: 404 });
    }
    if (action === "cancel") {
      if (!plan.creemSubscriptionId) return Response.json({ error: "This account has no subscription." }, { status: 404 });
      await cancelSubscription(plan.creemSubscriptionId);
      await ensureSchema();
      await db()`update subscriptions set status = 'cancelled', updated_at = now() where user_id = ${customer.id}`;
      return Response.json({ status: "cancelled" });
    }
    return Response.json({ error: 'action must be "subscribe", "portal" or "cancel".' }, { status: 400 });
  } catch (error) {
    return Response.json({ error: error instanceof CreemError ? error.message : "Creem could not be reached." }, { status: 502 });
  }
}
