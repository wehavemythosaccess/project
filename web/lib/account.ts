import { auth, currentUser } from "@clerk/nextjs/server";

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
  const allowed = (process.env.ADMIN_EMAILS ?? "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  return customer.email !== "" && allowed.includes(customer.email.toLowerCase());
}

export const unauthorized = () => Response.json({ error: "Sign in first." }, { status: 401 });

// Shapes shared by the API routes and the pages that read them.

export interface BoardSummary {
  id: string;
  name: string;
  parts: number;
  lines: number;
  uploads: number;
  updatedAt: string;
}

export interface OrderLineRecord {
  part: string;
  qty: number;
  supplier: string;
  unitPrice: number;
  leadDays: number;
}

export interface OrderRecord {
  id: string;
  boardName: string;
  mode: string;
  totalCents: number;
  paid: boolean;
  placedAt: string;
  lines: OrderLineRecord[];
}

export interface CustomerRecord {
  id: string;
  email: string;
  name: string;
  boards: BoardSummary[];
  orders: OrderRecord[];
}
