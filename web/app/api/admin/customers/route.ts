import { getCustomer, isTeam, unauthorized, type CustomerRecord } from "@/lib/account";
import { db, ensureSchema } from "@/lib/db";

// Team side: every customer with their boards and orders. Only for emails in ADMIN_EMAILS.
export async function GET() {
  const viewer = await getCustomer();
  if (!viewer) return unauthorized();
  if (!isTeam(viewer)) {
    return Response.json({ error: "This account is not on the team list." }, { status: 403 });
  }
  await ensureSchema();
  const sql = db();
  const [boards, orders] = await Promise.all([
    sql`select id, user_id, user_email, user_name, name, parts, lines, uploads,
               updated_at as "updatedAt" from boards order by updated_at desc`,
    sql`select id, user_id, user_email, user_name, board_name as "boardName", mode,
               total_cents as "totalCents", paid, placed_at as "placedAt", lines
        from orders order by placed_at desc`,
  ]);
  const customers = new Map<string, CustomerRecord>();
  const of = (row: Record<string, unknown>) => {
    const id = String(row.user_id);
    let record = customers.get(id);
    if (!record) {
      record = { id, email: String(row.user_email), name: String(row.user_name), boards: [], orders: [] };
      customers.set(id, record);
    }
    return record;
  };
  for (const { user_id, user_email, user_name, ...board } of boards) {
    of({ user_id, user_email, user_name }).boards.push(board as CustomerRecord["boards"][number]);
  }
  for (const { user_id, user_email, user_name, ...order } of orders) {
    of({ user_id, user_email, user_name }).orders.push(order as CustomerRecord["orders"][number]);
  }
  return Response.json({ customers: [...customers.values()] });
}
