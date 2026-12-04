"use client";

import Link from "next/link";
import RunsTable from "@/components/workspace/RunsTable";
import {
  Card,
  Empty,
  OrderTag,
  PageHead,
  Pending,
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

      <Card
        title="Sourcing runs"
        note="Your latest boards, newest first"
        action={
          runs.state === "ok" && runs.data.runs.length > 10 ? (
            <Link className="link" href="/dashboard/runs">
              All runs
            </Link>
          ) : undefined
        }
      >
        <Pending loaded={runs} />
        {runs.state === "ok" &&
          (runs.data.runs.length ? (
            <RunsTable runs={runs.data.runs.slice(0, 10)} />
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
