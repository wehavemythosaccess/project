import { requireAdmin } from "@/lib/account";
import { backendFailure } from "@/lib/api";
import { getOrder, setOrderStatus } from "@/lib/sourcer/server";

// Admin: one order.
//   GET                                               { order }
//   POST { status, detail, lines?: [{key, status, supplierOrderId?}], supplierOrderId? }
//        sets the status (any status, also out of a final one) and line states; recorded as an admin event.

const LINE = ["pending", "ordered", "delivered", "skipped", "failed"];
type Context = { params: Promise<{ id: string }> };

export async function GET(_: Request, { params }: Context) {
  const admin = await requireAdmin();
  if (admin instanceof Response) return admin;
  try {
    const order = await getOrder((await params).id);
    return order ? Response.json({ order }) : Response.json({ error: "Unknown order." }, { status: 404 });
  } catch (error) {
    return backendFailure(error);
  }
}

export async function POST(request: Request, { params }: Context) {
  const admin = await requireAdmin();
  if (admin instanceof Response) return admin;
  const body = await request.json().catch(() => null);
  if (typeof body?.status !== "string") return Response.json({ error: "status is required." }, { status: 400 });
  const lines = Array.isArray(body.lines)
    ? body.lines
        .filter((l: { key?: unknown; status?: unknown }) => typeof l?.key === "string" && LINE.includes(String(l.status)))
        .map((l: { key: string; status: string; supplierOrderId?: unknown }) => ({
          key: l.key,
          status: l.status,
          supplierOrderId: typeof l.supplierOrderId === "string" ? l.supplierOrderId.slice(0, 200) : undefined,
        }))
    : undefined;
  const detail = typeof body.detail === "string" ? body.detail.slice(0, 900) : "";
  try {
    const order = await setOrderStatus((await params).id, {
      status: body.status,
      actor: "admin",
      force: true,
      lines,
      supplierOrderId: typeof body.supplierOrderId === "string" ? body.supplierOrderId.slice(0, 200) : undefined,
      detail: `${detail || "Changed by the team"} (${admin.email})`,
    });
    return Response.json({ order });
  } catch (error) {
    return backendFailure(error);
  }
}
