import { requireAdmin } from "@/lib/account";
import { backendFailure } from "@/lib/api";
import { ALL, listOrders } from "@/lib/sourcer/server";
import { usersById } from "@/lib/users";

// Admin: every order with its lines and events, plus the customers' names: { orders, customers }.
export async function GET() {
  const admin = await requireAdmin();
  if (admin instanceof Response) return admin;
  try {
    const orders = await listOrders(ALL, 1000);
    const users = await usersById(orders.map((o) => o.owner_id));
    return Response.json({ orders, customers: Object.fromEntries(users) });
  } catch (error) {
    return backendFailure(error);
  }
}
