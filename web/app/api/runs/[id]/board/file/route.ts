import { getCustomer, unauthorized } from "@/lib/account";
import { db, ensureSchema } from "@/lib/db";

type Context = { params: Promise<{ id: string }> };

const RUN_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// The uploaded file of a run's board (see ../route.ts), owner only.
export async function GET(_: Request, { params }: Context) {
  const customer = await getCustomer();
  if (!customer) return unauthorized();
  const { id } = await params;
  if (!RUN_ID.test(id)) return Response.json({ error: "Unknown run." }, { status: 404 });
  await ensureSchema();
  const [row] = await db()`
    select encode(file, 'base64') as data, file_name from run_boards
    where run_id = ${id} and user_id = ${customer.id} and file is not null`;
  if (!row) return Response.json({ error: "This run has no stored file." }, { status: 404 });
  return new Response(Buffer.from(row.data as string, "base64"), {
    headers: {
      "Content-Type": "application/octet-stream",
      "Content-Disposition": `attachment; filename="${String(row.file_name ?? "board").replace(/["\\\r\n]/g, "")}"`,
      "Cache-Control": "private, no-store",
    },
  });
}
