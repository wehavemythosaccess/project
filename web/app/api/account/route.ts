import { clerkClient } from "@clerk/nextjs/server";
import { EMPTY_PROFILE, getCustomer, getPlan, getProfile, isTeam, unauthorized, type BoardSummary, type Profile } from "@/lib/account";
import { backendFailure } from "@/lib/api";
import { isCountry } from "@/lib/countries";
import { cancelSubscription } from "@/lib/creem";
import { db, dbConfigured, ensureSchema } from "@/lib/db";
import { backendConfigured, deleteAccount, saveProfile } from "@/lib/sourcer/server";

// The signed-in customer's account.
//   GET                   { customer, isAdmin, profile, plan, boards }
//   PATCH { profile }     saves company and delivery address; the country also goes to the sourcing
//                         backend, which prices MCP runs for it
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
    profile: await getProfile(customer.id),
    plan: await getPlan(customer.id),
    boards,
  });
}

const FIELDS: [keyof Profile, number][] = [
  ["company", 120], ["vatId", 40], ["contact", 120], ["phone", 40], ["address1", 160], ["address2", 160],
  ["postalCode", 20], ["city", 80],
];

export async function PATCH(request: Request) {
  const customer = await getCustomer();
  if (!customer) return unauthorized();
  if (!dbConfigured()) return Response.json({ error: "Accounts are not stored on this deployment (DATABASE_URL)." }, { status: 503 });
  const raw = (await request.json().catch(() => null))?.profile ?? {};
  const profile: Profile = { ...EMPTY_PROFILE };
  for (const [key, max] of FIELDS) profile[key] = typeof raw[key] === "string" ? raw[key].trim().slice(0, max) : "";
  if (!isCountry(raw.country)) return Response.json({ error: "Pick a delivery country in the EU." }, { status: 400 });
  profile.country = raw.country;
  await ensureSchema();
  await db()`
    insert into profiles (user_id, company, vat_id, contact, phone, address1, address2, postal_code, city, country)
    values (${customer.id}, ${profile.company}, ${profile.vatId}, ${profile.contact}, ${profile.phone}, ${profile.address1},
            ${profile.address2}, ${profile.postalCode}, ${profile.city}, ${profile.country})
    on conflict (user_id) do update set company = excluded.company, vat_id = excluded.vat_id, contact = excluded.contact,
      phone = excluded.phone, address1 = excluded.address1, address2 = excluded.address2,
      postal_code = excluded.postal_code, city = excluded.city, country = excluded.country, updated_at = now()`;
  if (backendConfigured()) await saveProfile(customer.id, profile.country).catch((e) => console.warn("profile not sent to the backend", e));
  return Response.json({ profile });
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
