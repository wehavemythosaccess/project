import { requireAdmin, type BoardSummary } from "@/lib/account";
import { backendFailure } from "@/lib/api";
import { db, dbConfigured, ensureSchema } from "@/lib/db";
import { ALL, backendConfigured, listOrders, listRuns, type OrderJson, type RunSummary } from "@/lib/sourcer/server";
import { listUsers, usersById } from "@/lib/users";

// Admin: every customer with their boards, runs, orders and plan.

export interface CustomerRecord {
  id: string;
  email: string;
  name: string;
  createdAt: number | null;
  company: string;
  country: string;
  plan: string;
  boards: BoardSummary[];
  runs: RunSummary[];
  orders: OrderJson[];
}

export async function GET() {
  const admin = await requireAdmin();
  if (admin instanceof Response) return admin;
  try {
    const [runs, orders] = backendConfigured() ? await Promise.all([listRuns(ALL, 500), listOrders(ALL, 1000)]) : [[], []];
    const rows: { boards: Record<string, unknown>[]; profiles: Record<string, unknown>[]; plans: Record<string, unknown>[] } = { boards: [], profiles: [], plans: [] };
    if (dbConfigured()) {
      await ensureSchema();
      const sql = db();
      [rows.boards, rows.profiles, rows.plans] = await Promise.all([
        sql`select id, user_id, name, parts, lines, uploads, updated_at as "updatedAt" from boards order by updated_at desc`,
        sql`select user_id, company, country from profiles`,
        sql`select user_id, status from subscriptions`,
      ]);
    }
    const users = await listUsers();
    const known = new Map(users.map((u) => [u.id, u]));
    const missing = [...runs.map((r) => r.owner_id), ...orders.map((o) => o.owner_id)].filter((id) => id && !known.has(id));
    for (const [id, u] of await usersById(missing)) known.set(id, u);

    const customers = new Map<string, CustomerRecord>();
    const of = (id: string) => {
      let c = customers.get(id);
      if (!c) {
        const u = known.get(id);
        c = { id, email: u?.email ?? "", name: u?.name ?? "Deleted or unknown user", createdAt: u?.createdAt ?? null, company: "", country: "", plan: "none", boards: [], runs: [], orders: [] };
        customers.set(id, c);
      }
      return c;
    };
    for (const u of users) of(u.id);
    for (const { user_id, ...board } of rows.boards) of(String(user_id)).boards.push(board as unknown as BoardSummary);
    for (const p of rows.profiles) Object.assign(of(String(p.user_id)), { company: String(p.company ?? ""), country: String(p.country ?? "") });
    for (const p of rows.plans) of(String(p.user_id)).plan = String(p.status);
    for (const r of runs) if (r.owner_id) of(r.owner_id).runs.push(r);
    for (const o of orders) if (o.owner_id) of(o.owner_id).orders.push(o);
    return Response.json({ customers: [...customers.values()] });
  } catch (error) {
    return backendFailure(error);
  }
}
