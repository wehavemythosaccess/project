import { getCustomer, unauthorized, type OrderLineRecord } from "@/lib/account";
import { db, ensureSchema } from "@/lib/db";

// Records an order the customer placed in the demo.
// The figures come from the browser, like the checkout amount; they are a record, not proof of payment.
export async function POST(request: Request) {
  const customer = await getCustomer();
  if (!customer) return unauthorized();
  const body = await request.json().catch(() => null);
  const id = typeof body?.id === "string" ? body.id.slice(0, 40) : "";
  const boardName = typeof body?.boardName === "string" ? body.boardName.slice(0, 120) : "";
  const mode = ["cheapest", "best", "fastest"].includes(body?.mode) ? body.mode : "";
  const totalCents = Math.round(Number(body?.totalCents));
  const raw: unknown = body?.lines;
  if (!id || !boardName || !mode || !Number.isFinite(totalCents) || totalCents < 0 || !Array.isArray(raw) || raw.length > 2000) {
    return Response.json({ error: "Incomplete order." }, { status: 400 });
  }
  const lines: OrderLineRecord[] = raw.map((line) => ({
    part: String(line?.part ?? "").slice(0, 120),
    qty: Number(line?.qty) || 0,
    supplier: String(line?.supplier ?? "").slice(0, 60),
    unitPrice: Number(line?.unitPrice) || 0,
    leadDays: Number(line?.leadDays) || 0,
  }));
  await ensureSchema();
  // Ids are scoped per customer so one customer cannot overwrite another's order.
  await db()`
    insert into orders (id, user_id, user_email, user_name, board_name, mode, total_cents, paid, lines)
    values (${`${id}-${customer.id.slice(-6)}`}, ${customer.id}, ${customer.email}, ${customer.name},
            ${boardName}, ${mode}, ${totalCents}, ${body?.paid === true}, ${JSON.stringify(lines)}::jsonb)
    on conflict (id) do update set paid = orders.paid or excluded.paid`;
  return Response.json({ ok: true });
}
