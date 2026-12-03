import { getCustomer, unauthorized, type BoardSummary, type OrderRecord } from "@/lib/account";
import { db, ensureSchema } from "@/lib/db";

// Everything the account page shows for the signed-in customer.
export async function GET() {
  const customer = await getCustomer();
  if (!customer) return unauthorized();
  await ensureSchema();
  const sql = db();
  const [boards, orders] = await Promise.all([
    sql`select id, name, parts, lines, uploads, updated_at as "updatedAt"
        from boards where user_id = ${customer.id} order by updated_at desc`,
    sql`select id, board_name as "boardName", mode, total_cents as "totalCents", paid,
               placed_at as "placedAt", lines
        from orders where user_id = ${customer.id} order by placed_at desc`,
  ]);
  return Response.json({
    customer: { name: customer.name, email: customer.email },
    boards: boards as BoardSummary[],
    orders: orders as OrderRecord[],
  });
}
