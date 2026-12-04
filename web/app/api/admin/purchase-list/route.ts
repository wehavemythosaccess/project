import { getProfile, requireAdminOrToken, type Profile } from "@/lib/account";
import { backendFailure } from "@/lib/api";
import { ALL, listOrders, type OrderJson } from "@/lib/sourcer/server";
import { usersById } from "@/lib/users";

// Admin: what we still have to buy from suppliers, for ordering by hand.
// Auth: an admin Clerk session, or `Authorization: Bearer $ADMIN_API_TOKEN`.
//
//   GET                       { generatedAt, orders: [...], parts: [...] }
//     orders: paid / ordering orders that still have open lines, with customer and ship-to address
//     parts:  open lines summed per supplier + supplier part number, with the orders they belong to
//   GET ?format=csv           parts as CSV (supplier, supplier_pn, mpn, qty, ...)
//   GET ?format=csv&view=lines one CSV row per open order line
//   ?status=paid,ordering     order statuses to include (default paid,ordering)
//   ?lines=pending,failed     line statuses that count as open (default pending,failed)

const csvCell = (v: unknown) => {
  const s = String(v ?? "");
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const csv = (rows: unknown[][]) => rows.map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
const list = (value: string | null, fallback: string[]) =>
  value ? value.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean) : fallback;

export interface PurchaseList {
  generatedAt: string;
  orders: PurchaseOrder[];
  parts: Part[];
}

export interface PurchaseOrder {
  id: string;
  status: string;
  board: string;
  placed_at: string;
  paid_cents: number;
  currency: string;
  destination: string;
  customer: { id: string; name: string; email: string };
  ship_to: Profile | null;
  lines: {
    key: string;
    status: string;
    supplier: string;
    supplier_pn: string;
    mpn: string;
    part: string;
    qty: number;
    unit_price_eur: number;
    source_url: string;
    detail: string;
  }[];
}

export interface Part {
  supplier: string;
  supplier_pn: string;
  mpn: string;
  part: string;
  qty: number;
  unit_price_eur: number;
  total_eur: number;
  source_url: string;
  orders: { order_id: string; line_key: string; qty: number }[];
}

export async function GET(request: Request) {
  const admin = await requireAdminOrToken(request);
  if (admin instanceof Response) return admin;
  const url = new URL(request.url);
  const statuses = list(url.searchParams.get("status"), ["paid", "ordering"]);
  const open = list(url.searchParams.get("lines"), ["pending", "failed"]);

  let orders: OrderJson[];
  try {
    orders = (await listOrders(ALL, 1000))
      .filter((o) => statuses.includes(o.status))
      .map((o) => ({ ...o, lines: o.lines.filter((l) => open.includes(l.status)) }))
      .filter((o) => o.lines.length > 0)
      .sort((a, b) => a.placed_at.localeCompare(b.placed_at));
  } catch (error) {
    return backendFailure(error);
  }

  const owners = [...new Set(orders.map((o) => o.owner_id))];
  const [users, profiles] = await Promise.all([
    usersById(owners),
    Promise.all(owners.map(async (id) => [id, await getProfile(id).catch(() => null)] as const)).then(
      (rows) => new Map<string, Profile | null>(rows),
    ),
  ]);

  const parts = new Map<string, Part>();
  for (const o of orders) {
    for (const l of o.lines) {
      const id = `${l.supplier}\u0000${l.supplier_pn || l.mpn}`;
      const p = parts.get(id) ?? {
        supplier: l.supplier,
        supplier_pn: l.supplier_pn,
        mpn: l.mpn,
        part: l.part,
        qty: 0,
        unit_price_eur: l.unit_price_eur,
        total_eur: 0,
        source_url: l.source_url,
        orders: [],
      };
      p.qty += l.qty;
      p.total_eur = Math.round((p.total_eur + l.qty * l.unit_price_eur) * 100) / 100;
      p.orders.push({ order_id: o.id, line_key: l.key, qty: l.qty });
      parts.set(id, p);
    }
  }
  const partList = [...parts.values()].sort((a, b) => a.supplier.localeCompare(b.supplier) || a.supplier_pn.localeCompare(b.supplier_pn));

  const orderList: PurchaseOrder[] = orders.map((o) => {
    const user = users.get(o.owner_id);
    return {
      id: o.id,
      status: o.status,
      board: o.board,
      placed_at: o.placed_at,
      paid_cents: o.paid_cents,
      currency: o.currency,
      destination: o.destination,
      customer: { id: o.owner_id, name: user?.name ?? "", email: user?.email ?? "" },
      // The customer's current default address (not a snapshot from when the order was placed).
      ship_to: profiles.get(o.owner_id) ?? null,
      lines: o.lines.map((l) => ({
        key: l.key,
        status: l.status,
        supplier: l.supplier,
        supplier_pn: l.supplier_pn,
        mpn: l.mpn,
        part: l.part,
        qty: l.qty,
        unit_price_eur: l.unit_price_eur,
        source_url: l.source_url,
        detail: l.detail,
      })),
    };
  });

  if (url.searchParams.get("format") === "csv") {
    const body =
      url.searchParams.get("view") === "lines"
        ? csv([
            ["order_id", "order_status", "placed_at", "customer", "email", "line_key", "line_status", "supplier", "supplier_pn", "mpn", "part", "qty", "unit_price_eur", "source_url"],
            ...orderList.flatMap((o) =>
              o.lines.map((l) => [o.id, o.status, o.placed_at, o.customer.name, o.customer.email, l.key, l.status, l.supplier, l.supplier_pn, l.mpn, l.part, l.qty, l.unit_price_eur, l.source_url]),
            ),
          ])
        : csv([
            ["supplier", "supplier_pn", "mpn", "part", "qty", "unit_price_eur", "total_eur", "orders", "source_url"],
            ...partList.map((p) => [p.supplier, p.supplier_pn, p.mpn, p.part, p.qty, p.unit_price_eur, p.total_eur, [...new Set(p.orders.map((x) => x.order_id))].join(" "), p.source_url]),
          ]);
    return new Response(body, {
      headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": 'attachment; filename="purchase-list.csv"', "Cache-Control": "no-store" },
    });
  }

  return Response.json(
    { generatedAt: new Date().toISOString(), orders: orderList, parts: partList } satisfies PurchaseList,
    { headers: { "Cache-Control": "no-store" } },
  );
}
