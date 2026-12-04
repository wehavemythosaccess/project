import { auth, currentUser } from "@clerk/nextjs/server";
import { adminEmails } from "./config";
import { DEFAULT_COUNTRY } from "./countries";
import { db, dbConfigured, ensureSchema } from "./db";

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
