"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { Card, Empty, OrderTag, PageHead, Pending, RunTag, ms, orderTotalCents, useApi } from "@/components/workspace/ui";
import { cents, dateTime } from "@/lib/format";
import type { OrderJson, RunSummary } from "@/lib/sourcer/server";

// The signed-in customer's orders, newest first. Each row opens the order with its timeline.
// Above them, the sourcing runs not ordered yet: a run goes on in the backend after the order
// page is left, and its row opens the run's own page (/dashboard/runs/<id>).

const RUN_ACTIVE = new Set(["queued", "pending", "running"]);
const at = (iso: string | null) => (ms(iso) ? dateTime(ms(iso)) : "–");

export default function Orders() {
  const router = useRouter();
  const [orders] = useApi<{ orders: OrderJson[] }>("/api/orders");
  const [runs, reloadRuns] = useApi<{ runs: RunSummary[] }>("/api/runs");
  const href = (o: OrderJson) => `/dashboard/orders/${encodeURIComponent(o.id)}`;
  const runHref = (r: RunSummary) => `/dashboard/runs/${encodeURIComponent(r.run_id)}`;

  const ordered = new Set(orders.state === "ok" ? orders.data.orders.map((o) => o.run_id) : []);
  const open = runs.state === "ok" && orders.state === "ok" ? runs.data.runs.filter((r) => !ordered.has(r.run_id)).slice(0, 10) : [];
  const active = open.some((r) => RUN_ACTIVE.has(r.status));

  // While a run is going, its status here follows it.
  useEffect(() => {
    if (!active) return;
    const t = window.setInterval(reloadRuns, 10_000);
    return () => window.clearInterval(t);
  }, [active, reloadRuns]);

  return (
    <>
      <PageHead title="Orders" note="Every order on your account, with its payment and supplier state">
        <Link className="btn" href="/dashboard/order">
          New order
        </Link>
      </PageHead>
      {open.length > 0 && (
        <Card title="Sourcing runs" note="Boards still being sourced or not ordered yet. Open one to see it again and order it.">
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>Board</th>
                  <th>Status</th>
                  <th className="ws-num">Lines</th>
                  <th>Started</th>
                  <th>Finished</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {open.map((r) => (
                  <tr key={r.run_id} className="clickable" onClick={() => router.push(runHref(r))}>
                    <td>
                      {r.bom_name || "Untitled board"}
                      <span className="sub ws-mono">{r.run_id}</span>
                    </td>
                    <td>
                      <RunTag run={r} />
                    </td>
                    <td className="ws-num">{r.n_lines}</td>
                    <td>{at(r.created_at)}</td>
                    <td>{at(r.finished_at)}</td>
                    <td>
                      <Link className="btn-s" href={runHref(r)} onClick={(e) => e.stopPropagation()}>
                        Open
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
      <Card title={open.length > 0 ? "Orders" : undefined}>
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
