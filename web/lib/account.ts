import { createHash, timingSafeEqual } from "node:crypto";
import { auth, currentUser } from "@clerk/nextjs/server";
import type { Address, AddressInput, Company } from "./address";
import { adminEmails } from "./config";
import { DEFAULT_COUNTRY } from "./countries";
import { db, dbConfigured, ensureSchema } from "./db";
import { backendConfigured, saveProfile } from "./sourcer/server";

export interface Customer {
  id: string;
  email: string;
  name: string;
}

/** The signed-in user, or null. */
export async function getCustomer(): Promise<Customer | null> {
  const { userId } = await auth();
  if (!userId) return null;
  const user = await currentUser();
  const email = user?.primaryEmailAddress?.emailAddress ?? "";
  const name = [user?.firstName, user?.lastName].filter(Boolean).join(" ") || user?.username || email;
  return { id: userId, email, name };
}

/** Team members are listed by email in ADMIN_EMAILS (comma-separated). Nobody is one by default. */
export function isTeam(customer: Customer): boolean {
  return customer.email !== "" && adminEmails().includes(customer.email.toLowerCase());
}

export const unauthorized = () => Response.json({ error: "Sign in first." }, { status: 401 });
export const forbidden = () => Response.json({ error: "This account is not on the team list." }, { status: 403 });

/** The signed-in admin, or the response to send instead. */
export async function requireAdmin(): Promise<Customer | Response> {
  const viewer = await getCustomer();
  if (!viewer) return unauthorized();
  return isTeam(viewer) ? viewer : forbidden();
}

/**
 * Like requireAdmin, but scripts may also send `Authorization: Bearer <ADMIN_API_TOKEN>`
 * (env var, at least 24 characters; token auth is off without it).
 */
export async function requireAdminOrToken(request: Request): Promise<Customer | Response> {
  const header = request.headers.get("authorization") ?? "";
  if (!header.toLowerCase().startsWith("bearer ")) return requireAdmin();
  const want = process.env.ADMIN_API_TOKEN ?? "";
  const got = header.slice(7).trim();
  const a = createHash("sha256").update(want).digest();
  const b = createHash("sha256").update(got).digest();
  if (want.length < 24 || !timingSafeEqual(a, b)) return Response.json({ error: "Invalid admin token." }, { status: 401 });
  return { id: "admin-token", email: "admin-token", name: "Admin token" };
}

// ---- profile -----------------------------------------------------------------------------

/** Company and delivery address. `country` is where orders ship and what runs price delivery to. */
export interface Profile {
  company: string;
  vatId: string;
  contact: string;
  phone: string;
  address1: string;
  address2: string;
  postalCode: string;
  city: string;
  country: string;
}

export const EMPTY_PROFILE: Profile = {
  company: "", vatId: "", contact: "", phone: "", address1: "", address2: "", postalCode: "", city: "", country: DEFAULT_COUNTRY,
};

export async function getProfile(userId: string): Promise<Profile> {
  if (!dbConfigured()) return EMPTY_PROFILE;
  await ensureSchema();
  const [row] = await db()`
    select company, vat_id as "vatId", contact, phone, address1, address2, postal_code as "postalCode", city, country
    from profiles where user_id = ${userId}`;
  return row ? { ...EMPTY_PROFILE, ...(row as Profile), country: (row.country as string) || DEFAULT_COUNTRY } : EMPTY_PROFILE;
}

/** True when the address is complete enough to ship to. */
export const canShip = (p: Profile) => Boolean(p.address1 && p.postalCode && p.city && p.country && (p.company || p.contact));

// ---- saved addresses ---------------------------------------------------------------------

const ADDRESS_COLUMNS = `id, label, contact, phone, address1, address2, postal_code as "postalCode", city, country,
  is_default as "isDefault"`;

/** The customer's saved addresses, default first. An address saved before there were several becomes the first one. */
export async function listAddresses(userId: string): Promise<Address[]> {
  if (!dbConfigured()) return [];
  await ensureSchema();
  const sql = db();
  const load = async () =>
    (await sql.query(`select ${ADDRESS_COLUMNS} from addresses where user_id = $1 order by is_default desc, created_at`, [userId])) as Address[];
  const rows = await load();
  if (rows.length > 0) return rows;
  const p = await getProfile(userId);
  if (!p.address1) return [];
  await sql`
    insert into addresses (user_id, contact, phone, address1, address2, postal_code, city, country, is_default)
    select ${userId}, ${p.contact}, ${p.phone}, ${p.address1}, ${p.address2}, ${p.postalCode}, ${p.city}, ${p.country}, true
    where not exists (select 1 from addresses where user_id = ${userId})`;
  return load();
}

export async function addAddress(userId: string, a: AddressInput): Promise<void> {
  await ensureSchema();
  await db()`
    insert into addresses (user_id, label, contact, phone, address1, address2, postal_code, city, country, is_default)
    values (${userId}, ${a.label}, ${a.contact}, ${a.phone}, ${a.address1}, ${a.address2}, ${a.postalCode}, ${a.city}, ${a.country},
            not exists (select 1 from addresses where user_id = ${userId}))`;
  await syncDefault(userId);
}

/** False when the address is not the customer's. */
export async function updateAddress(userId: string, id: string, a: AddressInput): Promise<boolean> {
  await ensureSchema();
  const rows = await db()`
    update addresses set label = ${a.label}, contact = ${a.contact}, phone = ${a.phone}, address1 = ${a.address1},
      address2 = ${a.address2}, postal_code = ${a.postalCode}, city = ${a.city}, country = ${a.country}, updated_at = now()
    where id = ${id} and user_id = ${userId} returning id`;
  if (rows.length === 0) return false;
  await syncDefault(userId);
  return true;
}

export async function makeDefault(userId: string, id: string): Promise<boolean> {
  await ensureSchema();
  const sql = db();
  const [hit] = await sql`select 1 from addresses where id = ${id} and user_id = ${userId}`;
  if (!hit) return false;
  await sql`update addresses set is_default = (id = ${id}) where user_id = ${userId}`;
  await syncDefault(userId);
  return true;
}

/** Deleting the default promotes the oldest remaining address. */
export async function deleteAddress(userId: string, id: string): Promise<boolean> {
  await ensureSchema();
  const sql = db();
  const rows = await sql`delete from addresses where id = ${id} and user_id = ${userId} returning id`;
  if (rows.length === 0) return false;
  await sql`
    update addresses set is_default = true
    where id = (select id from addresses where user_id = ${userId} order by created_at limit 1)
      and not exists (select 1 from addresses where user_id = ${userId} and is_default)`;
  await syncDefault(userId);
  return true;
}

/** Copies the default address into profiles, where orders read it, and sends its country to the sourcing backend. */
async function syncDefault(userId: string): Promise<void> {
  const sql = db();
  const [d] = (await sql.query(`select ${ADDRESS_COLUMNS} from addresses where user_id = $1 and is_default`, [userId])) as Address[];
  const a = d ?? { contact: "", phone: "", address1: "", address2: "", postalCode: "", city: "", country: DEFAULT_COUNTRY };
  await sql`
    insert into profiles (user_id, contact, phone, address1, address2, postal_code, city, country)
    values (${userId}, ${a.contact}, ${a.phone}, ${a.address1}, ${a.address2}, ${a.postalCode}, ${a.city}, ${a.country})
    on conflict (user_id) do update set contact = excluded.contact, phone = excluded.phone, address1 = excluded.address1,
      address2 = excluded.address2, postal_code = excluded.postal_code, city = excluded.city, country = excluded.country,
      updated_at = now()`;
  if (backendConfigured()) await saveProfile(userId, a.country).catch((e) => console.warn("country not sent to the backend", e));
}

export async function saveCompany(userId: string, c: Company): Promise<void> {
  await ensureSchema();
  await db()`
    insert into profiles (user_id, company, vat_id, country) values (${userId}, ${c.company}, ${c.vatId}, ${DEFAULT_COUNTRY})
    on conflict (user_id) do update set company = excluded.company, vat_id = excluded.vat_id, updated_at = now()`;
}

// ---- plan --------------------------------------------------------------------------------

export interface Plan {
  /** none | trialing | active | cancelled | past_due | ... as Creem reports it */
  status: string;
  /** From the plan or the first paid order; '' when Creem has none for this account. */
  creemCustomerId: string;
  creemSubscriptionId: string;
  currentPeriodEnd: string | null;
}

export async function getPlan(userId: string): Promise<Plan> {
  const none: Plan = { status: "none", creemCustomerId: "", creemSubscriptionId: "", currentPeriodEnd: null };
  if (!dbConfigured()) return none;
  await ensureSchema();
  const sql = db();
  const [[row], [billing]] = await Promise.all([
    sql`select status, creem_customer_id as "creemCustomerId", creem_subscription_id as "creemSubscriptionId",
               current_period_end as "currentPeriodEnd"
        from subscriptions where user_id = ${userId}`,
    sql`select creem_customer_id as "creemCustomerId" from billing where user_id = ${userId}`,
  ]);
  const plan = row ? (row as Plan) : none;
  return { ...plan, creemCustomerId: plan.creemCustomerId || ((billing?.creemCustomerId as string) ?? "") };
}

/** Remembers the customer's Creem customer id (receipts in Creem's portal). */
export async function saveCreemCustomer(userId: string, customerId: string) {
  if (!dbConfigured() || !userId || !customerId) return;
  await ensureSchema();
  await db()`
    insert into billing (user_id, creem_customer_id) values (${userId}, ${customerId})
    on conflict (user_id) do update set creem_customer_id = excluded.creem_customer_id, updated_at = now()`;
}

// Shapes shared by the API routes and the pages that read them.

export interface BoardSummary {
  id: string;
  name: string;
  parts: number;
  lines: number;
  uploads: number;
  updatedAt: string;
}
