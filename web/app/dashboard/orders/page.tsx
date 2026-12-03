"use client";

import { useState } from "react";
import { useDashboard } from "@/components/dashboard/store";
import { Card, OrdersTable, PageHead } from "@/components/dashboard/ui";
import { lineStatus } from "@/lib/orders";

const FILTERS = ["All", "Late", "In transit", "Delivered"] as const;

export default function Orders() {
  const { now, orders } = useDashboard();
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>("All");
  const [query, setQuery] = useState("");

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
      <div className="toolbar">
        <div className="seg" role="tablist" aria-label="Filter orders">
          {FILTERS.map((f) => (
            <button key={f} role="tab" aria-selected={filter === f} onClick={() => setFilter(f)}>
              {f}
            </button>
          ))}
        </div>
        <input
          type="search"
          placeholder="Search order, customer, part or supplier"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          aria-label="Search orders"
        />
      </div>
      <Card>
        <OrdersTable orders={visible} now={now} />
      </Card>
    </>
  );
}
