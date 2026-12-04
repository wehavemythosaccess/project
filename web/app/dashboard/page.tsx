"use client";

import Link from "next/link";
import {
  Card,
  Empty,
  OrderTag,
  PageHead,
  Pending,
  RunTag,
  canShip,
  ms,
  orderTotalCents,
  payable,
  useApi,
} from "@/components/workspace/ui";
import type { BoardSummary, Plan, Profile } from "@/lib/account";
import { cents, dateTime } from "@/lib/format";
import type { OrderJson, RunSummary } from "@/lib/sourcer/server";

// Overview of the signed-in customer's own work: sourcing runs, recent orders and saved boards.

interface Account {
  customer: { name: string; email: string };
  profile: Profile;
  plan: Plan;
  boards: BoardSummary[];
}

const at = (iso: string | null) => (ms(iso) ? dateTime(ms(iso)) : "–");

export default function Overview() {
  const [runs] = useApi<{ runs: RunSummary[] }>("/api/runs");
  const [orders] = useApi<{ orders: OrderJson[] }>("/api/orders");
  const [account] = useApi<Account>("/api/account");

  const name = account.state === "ok" ? account.data.customer.name : "";
  const open = orders.state === "ok" ? orders.data.orders.filter(payable) : [];

  return (
    <>
      <PageHead title={name ? `Welcome, ${name}` : "Overview"} note="Your sourcing runs, orders and saved boards">
        <Link className="btn" href="/dashboard/order">
          New order
        </Link>
      </PageHead>

      {account.state === "ok" && !canShip(account.data.profile) && (
        <div className="ws-hint">
          <span>
            Your delivery address is incomplete. Add it before you pay an order, so the parts can ship to you.
          </span>
          <Link className="btn-s" href="/dashboard/account">
            Add the address
          </Link>
        </div>
      )}

      {open.length > 0 && (
        <div className="ws-notice">
          {open.length === 1 ? "One order is" : `${open.length} orders are`} waiting for payment.{" "}
          <Link className="link" href={`/dashboard/orders/${encodeURIComponent(open[0].id)}`}>
            {open.length === 1 ? "Open it" : "Open the newest"}
          </Link>
        </div>
      )}

      <Card title="Sourcing runs" note="Every board you sent to Sourcery, newest first">
        <Pending loaded={runs} />
        {runs.state === "ok" &&
          (runs.data.runs.length ? (
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Board</th>
                    <th>Status</th>
                    <th className="ws-num">Lines</th>
                    <th className="ws-num">Boards</th>
                    <th>Ships to</th>
                    <th>Started</th>
                    <th>Finished</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {runs.data.runs.slice(0, 10).map((r) => (
                    <tr key={r.run_id}>
                      <td>
                        {r.bom_name || "Untitled board"}
                        <span className="sub ws-mono">{r.run_id}</span>
                      </td>
                      <td>
                        <RunTag run={r} />
                      </td>
                      <td className="ws-num">{r.n_lines}</td>
                      <td className="ws-num">{r.build_qty}</td>
                      <td>{r.destination || "–"}</td>
                      <td>{at(r.created_at)}</td>
                      <td>{at(r.finished_at)}</td>
                      <td>
                        <Link className="btn-s" href={`/dashboard/order?run=${encodeURIComponent(r.run_id)}`}>
                          Open
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty text="No sourcing runs yet. Upload a bill of materials and Sourcery finds offers for every line." />
          ))}
      </Card>

      <div className="grid-2">
        <Card
          title="Recent orders"
          action={
            orders.state === "ok" && orders.data.orders.length > 0 ? (
              <Link className="link" href="/dashboard/orders">
                All orders
              </Link>
            ) : undefined
          }
        >
          <Pending loaded={orders} />
          {orders.state === "ok" &&
            (orders.data.orders.length ? (
              <div className="table-scroll">
                <table className="ws-compact">
                  <thead>
                    <tr>
                      <th>Order</th>
                      <th>Status</th>
                      <th className="ws-num">Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {orders.data.orders.slice(0, 6).map((o) => (
                      <tr key={o.id}>
                        <td>
                          <Link className="link" href={`/dashboard/orders/${encodeURIComponent(o.id)}`}>
                            {o.board || o.id}
                          </Link>
                          <span className="sub">{at(o.placed_at)}</span>
                        </td>
                        <td>
                          <OrderTag status={o.status} />
                        </td>
                        <td className="ws-num">{cents(orderTotalCents(o))}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <Empty text="No orders yet. Pick a plan for a sourced board to place one." />
            ))}
        </Card>

        <Card title="Saved boards" note="Boards you uploaded, ready to source again">
          <Pending loaded={account} />
          {account.state === "ok" &&
            (account.data.boards.length ? (
              <div className="table-scroll">
                <table className="ws-compact">
                  <thead>
                    <tr>
                      <th>Board</th>
                      <th className="ws-num">Parts</th>
                      <th>Updated</th>
                    </tr>
                  </thead>
                  <tbody>
                    {account.data.boards.map((b) => (
                      <tr key={b.id}>
                        <td>
                          <Link className="link" href={`/dashboard/order?board=${encodeURIComponent(b.id)}`}>
                            {b.name || "Untitled board"}
                          </Link>
                          <span className="sub">
                            {b.lines} lines{b.uploads > 1 ? ` · uploaded ${b.uploads} times` : ""}
                          </span>
                        </td>
                        <td className="ws-num">{b.parts}</td>
                        <td>{at(b.updatedAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <Empty text="No saved boards yet. Boards you upload on the new order page are kept here." />
            ))}
        </Card>
      </div>
    </>
  );
}
