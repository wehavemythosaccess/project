import { getCustomer, unauthorized } from "@/lib/account";
import { db, ensureSchema } from "@/lib/db";

// Saves a board the customer loaded in the demo. Loading the same name again updates it.
export async function POST(request: Request) {
  const customer = await getCustomer();
  if (!customer) return unauthorized();
  const body = await request.json().catch(() => null);
  const name = typeof body?.name === "string" ? body.name.trim().slice(0, 120) : "";
  const placements: unknown = body?.placements;
  const lines = Number(body?.lines);
  if (!name || !Array.isArray(placements) || placements.length === 0 || placements.length > 5000) {
    return Response.json({ error: "A board needs a name and 1 to 5000 placements." }, { status: 400 });
  }
  await ensureSchema();
  const sql = db();
  const [row] = await sql`
    insert into boards (user_id, user_email, user_name, name, placements, parts, lines)
    values (${customer.id}, ${customer.email}, ${customer.name}, ${name},
            ${JSON.stringify(placements)}::jsonb, ${placements.length},
            ${Number.isFinite(lines) ? Math.round(lines) : 0})
    on conflict (user_id, name) do update
      set placements = excluded.placements, parts = excluded.parts, lines = excluded.lines,
          user_email = excluded.user_email, user_name = excluded.user_name,
          uploads = boards.uploads + 1, updated_at = now()
    returning id`;
  return Response.json({ id: row.id });
}
