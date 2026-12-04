import { getCustomer, getPlan, getProfile, listAddresses, unauthorized } from "@/lib/account";
import { backendFailure } from "@/lib/api";
import { db, dbConfigured, ensureSchema } from "@/lib/db";
import { backendConfigured, exportAccount } from "@/lib/sourcer/server";

// Everything stored for the signed-in customer, as one JSON download.
export async function GET() {
  const customer = await getCustomer();
  if (!customer) return unauthorized();
  try {
    let boards: unknown[] = [];
    if (dbConfigured()) {
      await ensureSchema();
      boards = await db()`select id, name, placements, parts, lines, uploads, created_at, updated_at from boards where user_id = ${customer.id}`;
    }
    const data = {
      exportedAt: new Date().toISOString(),
      account: { id: customer.id, email: customer.email, name: customer.name },
      profile: await getProfile(customer.id),
      addresses: await listAddresses(customer.id),
      plan: await getPlan(customer.id),
      boards,
      sourcing: backendConfigured() ? await exportAccount(customer.id) : null,
    };
    return new Response(JSON.stringify(data, null, 2), {
      headers: {
        "Content-Type": "application/json",
        "Content-Disposition": `attachment; filename="sourcery-export-${new Date().toISOString().slice(0, 10)}.json"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    return backendFailure(error);
  }
}
