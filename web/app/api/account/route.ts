import { clerkClient } from "@clerk/nextjs/server";
import { getCustomer, getPlan, getProfile, isTeam, listAddresses, saveCompany, unauthorized, type BoardSummary } from "@/lib/account";
import { checkCompany, hasErrors } from "@/lib/address";
import { backendFailure } from "@/lib/api";
import { cancelSubscription } from "@/lib/creem";
import { db, dbConfigured, ensureSchema } from "@/lib/db";
import { backendConfigured, deleteAccount } from "@/lib/sourcer/server";

// The signed-in customer's account.
//   GET                   { customer, isAdmin, profile, addresses, plan, boards }
//   PATCH { profile }     saves the company and VAT id (`profile.company`, `profile.vatId`); 400 with
//                         { error, fields } when they are invalid. Addresses: /api/account/addresses.
//   DELETE { confirm }    deletes the account: boards, profile and plan here, runs and API keys in the
//                         sourcing backend (orders stay there for the books, without an owner), and
//                         the Clerk user. `confirm` must be the account's email.

export async function GET() {
  const customer = await getCustomer();
  if (!customer) return unauthorized();
  let boards: BoardSummary[] = [];
  if (dbConfigured()) {
    await ensureSchema();
    boards = (await db()`
      select id, name, parts, lines, uploads, updated_at as "updatedAt"
      from boards where user_id = ${customer.id} order by updated_at desc`) as BoardSummary[];
  }
  return Response.json({
    customer: { name: customer.name, email: customer.email },
    isAdmin: isTeam(customer),
    addresses: await listAddresses(customer.id),
    profile: await getProfile(customer.id),
    plan: await getPlan(customer.id),
    boards,
  });
}

export async function PATCH(request: Request) {
  const customer = await getCustomer();
  if (!customer) return unauthorized();
  if (!dbConfigured()) return Response.json({ error: "Accounts are not stored on this deployment (DATABASE_URL)." }, { status: 503 });
  const { company, errors } = checkCompany((await request.json().catch(() => null))?.profile);
  if (hasErrors(errors)) return Response.json({ error: "Check the highlighted fields.", fields: errors }, { status: 400 });
  await saveCompany(customer.id, company);
  return Response.json({ profile: await getProfile(customer.id) });
}

export async function DELETE(request: Request) {
  const customer = await getCustomer();
  if (!customer) return unauthorized();
  const body = await request.json().catch(() => null);
  if (typeof body?.confirm !== "string" || body.confirm.trim().toLowerCase() !== customer.email.toLowerCase()) {
    return Response.json({ error: "Type the account's email address to confirm." }, { status: 400 });
  }
  try {
    const plan = await getPlan(customer.id);
    if (plan.creemSubscriptionId && !["cancelled", "expired", "none"].includes(plan.status)) {
      await cancelSubscription(plan.creemSubscriptionId).catch((e) => console.warn("subscription not cancelled", e));
    }
    const removed = backendConfigured() ? await deleteAccount(customer.id) : { runs: 0, orders: 0 };
    if (dbConfigured()) {
      await ensureSchema();
      const sql = db();
      await sql`delete from boards where user_id = ${customer.id}`;
      await sql`delete from orders where user_id = ${customer.id}`;
      await sql`delete from profiles where user_id = ${customer.id}`;
      await sql`delete from subscriptions where user_id = ${customer.id}`;
      await sql`delete from usage_events where user_id = ${customer.id}`;
    }
    await (await clerkClient()).users.deleteUser(customer.id);
    return Response.json({ deleted: true, ...removed });
  } catch (error) {
    return backendFailure(error);
  }
}
