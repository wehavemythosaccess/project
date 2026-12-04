import { requireAdmin } from "@/lib/account";
import { backendFailure } from "@/lib/api";
import { CreemError, isConfigured, refundOrder } from "@/lib/creem";
import { getOrder, setOrderStatus } from "@/lib/sourcer/server";

// Admin: refunds a paid order in full through Creem and cancels it. { orderId }.
export async function POST(request: Request) {
  const admin = await requireAdmin();
  if (admin instanceof Response) return admin;
  if (!isConfigured()) return Response.json({ error: "Creem is not configured." }, { status: 503 });
  const orderId = (await request.json().catch(() => null))?.orderId;
  if (typeof orderId !== "string") return Response.json({ error: "orderId is required." }, { status: 400 });
  try {
    const order = await getOrder(orderId);
    if (!order) return Response.json({ error: "Unknown order." }, { status: 404 });
    if (!order.payment_id) return Response.json({ error: "This order has no recorded Creem payment." }, { status: 409 });
    const refund = await refundOrder(order.payment_id);
    const updated = await setOrderStatus(order.id, {
      status: "cancelled", actor: "admin", force: true, detail: `Refunded in full via Creem (${refund.status}) by ${admin.email}.`,
    });
    return Response.json({ refund, order: updated });
  } catch (error) {
    if (error instanceof CreemError) return Response.json({ error: error.message }, { status: error.status === 404 ? 404 : 502 });
    return backendFailure(error);
  }
}
