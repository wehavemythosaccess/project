import type { Order, OrderLine } from "../orders";
import { sourcerToken } from "./auth";

// Orders recorded in the sourcing database (tables `purchase_order` and `purchase_order_line`),
// mapped to the dashboard's order shape. Fields the database does not have get neutral values.

const BASE = process.env.NEXT_PUBLIC_SOURCER_URL?.replace(/\/$/, "");
const DB = process.env.NEXT_PUBLIC_SOURCER_DB || "sourcer";
const THROTTLE_MS = 300;

interface OrderRow {
  id: string;
  runId: string;
  board: string;
  mode: string;
  status: string;
  placedAt: { toDate(): Date };
}
interface LineRow {
  orderId: string;
  lineIndex: number;
  part: string;
  qty: number;
  supplier: string;
  unitPriceEur: number;
  leadDays: number;
}

/** Maps database rows to dashboard orders. Test orders (`SO-TEST…`) are skipped. */
export function mapOrders(orderRows: OrderRow[], lineRows: LineRow[]): Order[] {
  const byOrder = new Map<string, LineRow[]>();
  for (const l of lineRows) byOrder.set(l.orderId, [...(byOrder.get(l.orderId) ?? []), l]);
  return orderRows
    .filter((o) => !o.id.startsWith("SO-TEST"))
    .map((o): Order => ({
      id: o.id,
      customer: "Dashboard",
      board: o.board,
      destination: "",
      placedAt: o.placedAt.toDate().getTime(),
      mode: o.mode as Order["mode"],
      source: "live",
      status: o.status,
      runId: o.runId || undefined,
      lines: (byOrder.get(o.id) ?? [])
        .sort((a, b) => a.lineIndex - b.lineIndex)
        .map((l): OrderLine => ({
          part: l.part,
          category: "Other",
          qty: l.qty,
          supplier: l.supplier,
          origin: "",
          carrier: "",
          unitPrice: l.unitPriceEur,
          leadDays: l.leadDays,
          delayDays: 0,
          rescued: false,
        })),
    }))
    .sort((a, b) => b.placedAt - a.placedAt);
}

/** Calls `onChange` with all database orders whenever they change. Never throws; returns a disconnect function. */
export function watchOrders(onChange: (orders: Order[]) => void): () => void {
  if (!BASE) return () => {};
  let stopped = false;
  let disconnect = () => {};
  (async () => {
    try {
      const [{ DbConnection }, token] = await Promise.all([import("./module_bindings"), sourcerToken()]);
      if (stopped) return;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let applied = false;
      const conn = DbConnection.builder()
        .withUri(BASE.replace(/^http/, "ws"))
        .withDatabaseName(DB)
        .withToken(token)
        .onConnectError(() => {})
        .onDisconnect(() => {})
        .build();
      const emit = () => {
        timer = undefined;
        if (stopped || !applied) return;
        try {
          onChange(mapOrders([...conn.db.purchaseOrder.iter()] as OrderRow[], [...conn.db.purchaseOrderLine.iter()] as LineRow[]));
        } catch {}
      };
      const bump = () => {
        timer ??= setTimeout(emit, THROTTLE_MS);
      };
      for (const t of [conn.db.purchaseOrder, conn.db.purchaseOrderLine]) {
        t.onInsert(bump);
        t.onUpdate(bump);
        t.onDelete(bump);
      }
      conn
        .subscriptionBuilder()
        .onApplied(() => {
          applied = true;
          bump();
        })
        .onError(() => {})
        .subscribe(["SELECT * FROM purchase_order", "SELECT * FROM purchase_order_line"]);
      disconnect = () => {
        if (timer) clearTimeout(timer);
        try {
          conn.disconnect();
        } catch {}
      };
      if (stopped) disconnect();
    } catch {}
  })();
  return () => {
    stopped = true;
    disconnect();
  };
}
