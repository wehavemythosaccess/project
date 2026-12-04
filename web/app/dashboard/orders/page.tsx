"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { Card, Empty, OrderTag, PageHead, Pending, ms, orderTotalCents, useApi } from "@/components/workspace/ui";
import { cents, dateTime } from "@/lib/format";
import type { OrderJson } from "@/lib/sourcer/server";

// The signed-in customer's orders, newest first. Each row opens the order with its timeline.

export default function Orders() {
  const router = useRouter();
  const [orders] = useApi<{ orders: OrderJson[] }>("/api/orders");
  const href = (o: OrderJson) => `/dashboard/orders/${encodeURIComponent(o.id)}`;

  return (
    <>
      <PageHead title="Orders" note="Every order on your account, with its payment and supplier state">
        <Link className="btn" href="/dashboard/order">
          New order
        </Link>
      </PageHead>
      <Card>
        <Pending loaded={orders} />
        {orders.state === "ok" &&
          (orders.data.orders.length ? (
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Order</th>
                    <th>Board</th>
                    <th>Placed</th>
                    <th>Status</th>
                    <th className="ws-num">Total</th>
                    <th className="ws-num">Lines</th>
                    <th>Mouser order</th>
                  </tr>
                </thead>
                <tbody>
                  {orders.data.orders.map((o) => (
                    <tr key={o.id} className="clickable" onClick={() => router.push(href(o))}>
                      <td className="ws-mono">
                        <Link href={href(o)} onClick={(e) => e.stopPropagation()}>
                          {o.id}
                        </Link>
                      </td>
                      <td>
                        {o.board || "–"}
                        <span className="sub cap">{o.mode}</span>
                      </td>
                      <td>{ms(o.placed_at) ? dateTime(ms(o.placed_at)) : "–"}</td>
                      <td>
                        <OrderTag status={o.status} />
                      </td>
                      <td className="ws-num">{cents(orderTotalCents(o))}</td>
                      <td className="ws-num">{o.lines.length}</td>
                      <td className="ws-mono">{o.supplier_order_id || "–"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty text="No orders yet. Source a board, pick a plan and place your first order." />
          ))}
      </Card>
    </>
  );
}
