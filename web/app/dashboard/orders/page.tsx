"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useDashboard } from "@/components/dashboard/store";
import { Card, OrdersTable, PageHead } from "@/components/dashboard/ui";
import { lineStatus } from "@/lib/orders";
import { deleteSession, isUnfinished, listSessions, sessionStateLabel, type OrderSession } from "@/lib/session";

const TAG: Partial<Record<OrderSession["status"], string>> = {
  complete: "on",
  partial: "on",
  ordered: "delivered",
  running: "on_track",
  failed: "late",
  missing: "late",
  unreachable: "late",
};

/** Boards uploaded on the order page whose sourcing runs are kept in this browser (lib/session.ts). */
function BoardsInSourcing() {
  const [sessions, setSessions] = useState<OrderSession[]>([]);
  useEffect(() => {
    let stale = false;
    const load = () => listSessions().then((all) => !stale && setSessions(all));
    load();
    // The order page updates the records while its run streams.
    const timer = setInterval(load, 5000);
    return () => {
      stale = true;
      clearInterval(timer);
    };
  }, []);
  if (sessions.length === 0) return null;
  const remove = async (s: OrderSession) => {
    if (isUnfinished(s) && !window.confirm("This removes the board from this browser; its sourcing run keeps going.")) return;
    await deleteSession(s.id);
    setSessions((prev) => prev.filter((x) => x.id !== s.id));
  };
  return (
    <div style={{ marginBottom: 16 }}>
      <Card
        title="Boards in sourcing"
        note={`${sessions.length} ${sessions.length === 1 ? "board" : "boards"} uploaded in this browser · click one to open it`}
      >
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Board</th>
                <th>Created</th>
                <th className="num">Lines</th>
                <th>State</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {sessions.map((s) => (
                <tr key={s.id}>
                  <td>
                    <Link href={`/dashboard/order?run=${encodeURIComponent(s.id)}`}>
                      <strong>{s.name}</strong>
                    </Link>
                    {s.bomFile && <span className="sub">BOM: {s.bomFile}</span>}
                  </td>
                  <td>
                    {new Date(s.createdAt).toLocaleString("en-GB", {
                      day: "2-digit",
                      month: "short",
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                  </td>
                  <td className="num">
                    {s.lines.length}
                    {s.priced != null && s.status !== "ordered" && <span className="sub">{s.priced} priced</span>}
                  </td>
                  <td>
                    <span className={`tag ${TAG[s.status] ?? ""}`}>{sessionStateLabel(s)}</span>
                  </td>
                  <td className="num">
                    <button className="btn-s danger" onClick={() => remove(s)}>
                      Remove
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}

const FILTERS = ["All", "Late", "In transit", "Delivered"] as const;

export default function Orders() {
  const { now, orders, query, setQuery } = useDashboard();
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>("All");

  const visible = orders.filter((order) => {
    const statuses = order.lines.map((l) => lineStatus(l, order, now));
    const done = statuses.every((s) => s === "delivered");
    const matchesFilter =
      filter === "Late" ? statuses.includes("late") : filter === "In transit" ? !done : filter === "Delivered" ? done : true;
    const text = `${order.id} ${order.customer} ${order.board} ${order.lines.map((l) => l.part + l.supplier).join(" ")}`;
    return matchesFilter && text.toLowerCase().includes(query.trim().toLowerCase());
  });

  return (
    <>
      <PageHead title="Orders" note={`${visible.length} of ${orders.length} orders · click a row for its lines`} />
      <BoardsInSourcing />
      <div className="toolbar">
        <div className="seg" role="tablist" aria-label="Filter orders">
          {FILTERS.map((f) => (
            <button key={f} role="tab" aria-selected={filter === f} onClick={() => setFilter(f)}>
              {f}
            </button>
          ))}
        </div>
        {query && (
          <button className="chip" onClick={() => setQuery("")} title="Clear search">
            Search: {query} <span aria-hidden>×</span>
          </button>
        )}
      </div>
      <Card>
        <OrdersTable orders={visible} now={now} />
      </Card>
    </>
  );
}
