import { getCustomer, unauthorized } from "@/lib/account";
import { db, ensureSchema } from "@/lib/db";

type Context = { params: Promise<{ id: string }> };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// One saved board with its placements, to open it in the demo again.
export async function GET(_: Request, { params }: Context) {
  const customer = await getCustomer();
  if (!customer) return unauthorized();
  const { id } = await params;
  if (!UUID.test(id)) return Response.json({ error: "Unknown board." }, { status: 404 });
  await ensureSchema();
  const [board] = await db()`
    select name, placements from boards where id = ${id} and user_id = ${customer.id}`;
  if (!board) return Response.json({ error: "Unknown board." }, { status: 404 });
  return Response.json(board);
}

export async function DELETE(_: Request, { params }: Context) {
  const customer = await getCustomer();
  if (!customer) return unauthorized();
  const { id } = await params;
  if (!UUID.test(id)) return Response.json({ error: "Unknown board." }, { status: 404 });
  await ensureSchema();
  await db()`delete from boards where id = ${id} and user_id = ${customer.id}`;
  return Response.json({ ok: true });
}
