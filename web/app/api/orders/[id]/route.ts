import { getCustomer, unauthorized } from "@/lib/account";
import { backendFailure } from "@/lib/api";
import { getOrder, setOrderStatus } from "@/lib/sourcer/server";

// One order of the signed-in customer.
//   GET                          { order } with lines and its event timeline
//   POST { action: "cancel" }    cancels an order that is not paid yet

type Context = { params: Promise<{ id: string }> };

async function mine(id: string, userId: string) {
  const order = await getOrder(id);
  return order && order.owner_id === userId ? order : null;
}

export async function GET(_: Request, { params }: Context) {
  const customer = await getCustomer();
  if (!customer) return unauthorized();
  try {
    const order = await mine((await params).id, customer.id);
    return order ? Response.json({ order }) : Response.json({ error: "No such order on this account." }, { status: 404 });
  } catch (error) {
    return backendFailure(error);
  }
}

export async function POST(request: Request, { params }: Context) {
  const customer = await getCustomer();
  if (!customer) return unauthorized();
  const body = await request.json().catch(() => null);
  if (body?.action !== "cancel") return Response.json({ error: 'Send { action: "cancel" }.' }, { status: 400 });
  try {
    const order = await mine((await params).id, customer.id);
    if (!order) return Response.json({ error: "No such order on this account." }, { status: 404 });
    if (!["placed", "priced"].includes(order.status)) {
      return Response.json({ error: "A paid order cannot be cancelled here; contact us for a refund." }, { status: 409 });
    }
    return Response.json({ order: await setOrderStatus(order.id, { status: "cancelled", actor: "customer", detail: "Cancelled by the customer before payment." }) });
  } catch (error) {
    return backendFailure(error);
  }
}
