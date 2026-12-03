"use client";

import { Fragment, useEffect, useMemo, useState } from "react";
import {
  DAY,
  getOrders,
  lineStatus,
  lineTotal,
  orderTotal,
  supplierAdvice,
  supplierStats,
  type LineStatus,
  type Order,
} from "@/lib/orders";

const STATUS_LABEL: Record<LineStatus, string> = {
  delivered: "Delivered",
  on_track: "On track",
  late: "Late",
  rescued: "Rescued",
};

const FILTERS = ["all", "late", "in transit", "delivered"] as const;
type Filter = (typeof FILTERS)[number];

const eur = (value: number) =>
  new Intl.NumberFormat("en-IE", {
    style: "currency",
    currency: "EUR",
    maximumFractionDigits: value >= 1000 ? 0 : 2,
  }).format(value);
const pct = (value: number) => `${Math.round(value * 100)}%`;
const day = (ms: number) =>
  new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "short" }).format(new Date(ms));

function Status({ status }: { status: LineStatus }) {
  return <span className={`status-tag ${status}`}>{STATUS_LABEL[status]}</span>;
}

export default function Dashboard() {
  const [now, setNow] = useState(0);
  const [orders, setOrders] = useState<Order[]>([]);
  const [filter, setFilter] = useState<Filter>("all");
  const [open, setOpen] = useState<string | null>(null);

  useEffect(() => {
    const at = Date.now();
    getOrders(at).then((result) => {
      setNow(at);
      setOrders(result);
    });
  }, []);

  const rows = useMemo(
    () =>
      orders.map((order) => {
        const counts: Record<LineStatus, number> = { delivered: 0, on_track: 0, late: 0, rescued: 0 };
        for (const line of order.lines) counts[lineStatus(line, order, now)] += 1;
        const eta = Math.max(...order.lines.map((l) => order.placedAt + (l.leadDays + l.delayDays) * DAY));
        return { order, counts, eta, done: counts.delivered === order.lines.length };
      }),
    [orders, now],
  );
  const stats = useMemo(() => supplierStats(orders), [orders]);
  const advice = useMemo(() => supplierAdvice(stats), [stats]);

  if (!now) return <p className="label dim dash-loading">Loading orders…</p>;

  const allLines = orders.flatMap((o) => o.lines);
  const lateNow = rows.reduce((sum, r) => sum + r.counts.late, 0);
  const inTransit = rows.reduce((sum, r) => sum + r.counts.on_track + r.counts.late, 0);
  const onTime = allLines.filter((l) => l.delayDays === 0).length / allLines.length;
  const rescued = allLines.filter((l) => l.rescued).length;
  const spend = orders.reduce((sum, o) => sum + orderTotal(o), 0);

  const visible = rows.filter(({ counts, done }) =>
    filter === "late"
      ? counts.late > 0
      : filter === "in transit"
        ? !done
        : filter === "delivered"
          ? done
          : true,
  );

  return (
    <div className="dash">
      <section className="tiles" aria-label="Key figures">
        {[
          ["Open orders", String(rows.filter((r) => !r.done).length), `of ${orders.length} in the last 4 weeks`],
          ["Lines in transit", String(inTransit), `${lateNow} tracked late`],
          ["On-time lines", pct(onTime), `${allLines.length} lines ordered`],
          ["Rescue orders", String(rescued), "late lines reordered by express"],
          ["Order volume", eur(spend), "last 4 weeks"],
        ].map(([label, value, note]) => (
          <div key={label} className="tile">
            <p className="label dim">{label}</p>
            <p className="tile-value">{value}</p>
            <p className="label dim">{note}</p>
          </div>
        ))}
      </section>

      <section>
        <div className="dash-head">
          <h2 className="display-s">Orders</h2>
          <div className="filters" role="tablist" aria-label="Filter orders">
            {FILTERS.map((f) => (
              <button
                key={f}
                role="tab"
                aria-selected={filter === f}
                className={`chip label${filter === f ? " on" : ""}`}
                onClick={() => setFilter(f)}
              >
                {f}
              </button>
            ))}
          </div>
        </div>
        <div className="table-wrap" data-lenis-prevent>
          <table>
            <thead>
              <tr>
                <th>Order</th>
                <th>Customer</th>
                <th>Board</th>
                <th>Placed</th>
                <th>Priority</th>
                <th className="num">Total</th>
                <th>Delivered</th>
                <th>Complete by</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {visible.map(({ order, counts, eta, done }) => (
                <Fragment key={order.id}>
                  <tr
                    className={`order-row${counts.late ? " late" : ""}`}
                    onClick={() => setOpen(open === order.id ? null : order.id)}
                    aria-expanded={open === order.id}
                  >
                    <td>
                      {order.id}
                      {order.source === "demo" && <span className="sub">From the demo</span>}
                    </td>
                    <td>
                      {order.customer}
                      <span className="sub">{order.destination}</span>
                    </td>
                    <td>{order.board}</td>
                    <td>{day(order.placedAt)}</td>
                    <td>{order.mode}</td>
                    <td className="num">{eur(orderTotal(order))}</td>
                    <td>
                      <span className="meter" aria-hidden>
                        <span style={{ width: pct(counts.delivered / order.lines.length) }} />
                      </span>
                      {counts.delivered} / {order.lines.length}
                    </td>
                    <td>{day(eta)}</td>
                    <td>
                      {done ? (
                        <Status status="delivered" />
                      ) : counts.late ? (
                        <span className="status-tag late">{counts.late} late</span>
                      ) : (
                        <Status status="on_track" />
                      )}
                    </td>
                  </tr>
                  {open === order.id &&
                    order.lines.map((line, i) => (
                      <tr key={`${order.id}-${i}`} className="line-row">
                        <td />
                        <td colSpan={2}>
                          {line.part}
                          <span className="sub">× {line.qty}</span>
                        </td>
                        <td colSpan={2}>
                          {line.supplier}
                          <span className="sub">
                            {line.origin} · {line.carrier}
                          </span>
                        </td>
                        <td className="num">{eur(lineTotal(line))}</td>
                        <td>{line.delayDays > 0 ? `+${line.delayDays} d` : "On time"}</td>
                        <td>{day(order.placedAt + (line.leadDays + line.delayDays) * DAY)}</td>
                        <td>
                          <Status status={lineStatus(line, order, now)} />
                        </td>
                      </tr>
                    ))}
                </Fragment>
              ))}
              {visible.length === 0 && (
                <tr>
                  <td colSpan={9} className="dim">
                    No orders match this filter.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      <section>
        <div className="dash-head">
          <h2 className="display-s">Suppliers</h2>
          <p className="label dim">Share of lines delivered on the promised date</p>
        </div>
        <div className="bars" role="img" aria-label="On-time share by supplier, also listed in the table below">
          {stats.map((s) => (
            <div
              key={s.supplier}
              className="bar-row"
              data-tip={`${s.lines - s.lateLines} of ${s.lines} lines on time · ${s.lateLines} late`}
            >
              <span className="bar-label">
                {s.supplier}
                <span className="sub">{s.origin}</span>
              </span>
              <span className="bar-track">
                <span className="bar-fill" style={{ width: pct(s.onTime) }} />
              </span>
              <span className="bar-value">{pct(s.onTime)}</span>
            </div>
          ))}
        </div>
        <div className="table-wrap" data-lenis-prevent>
          <table>
            <thead>
              <tr>
                <th>Supplier</th>
                <th>Ships from</th>
                <th className="num">Lines</th>
                <th className="num">On time</th>
                <th className="num">Late</th>
                <th className="num">Avg lead</th>
                <th className="num">Avg delay</th>
                <th className="num">Rescued</th>
                <th className="num">Spend</th>
              </tr>
            </thead>
            <tbody>
              {stats.map((s) => (
                <tr key={s.supplier}>
                  <td>{s.supplier}</td>
                  <td>{s.origin}</td>
                  <td className="num">{s.lines}</td>
                  <td className="num">{pct(s.onTime)}</td>
                  <td className="num">{s.lateLines}</td>
                  <td className="num">{s.avgLeadDays.toFixed(1)} d</td>
                  <td className="num">{s.lateLines ? `${s.avgDelayDays.toFixed(1)} d` : "–"}</td>
                  <td className="num">{s.rescuedLines}</td>
                  <td className="num">{eur(s.spend)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section>
        <div className="dash-head">
          <h2 className="display-s">Advice for suppliers</h2>
          <p className="label dim">Derived by fixed rules from the orders above</p>
        </div>
        <ul className="advice">
          {advice.map((a) => (
            <li key={a.supplier + a.headline}>
              <p className="label">
                {a.supplier} <span className={`status-tag ${a.kind}`}>{a.kind === "fix" ? "Fix" : "Opportunity"}</span>
              </p>
              <h3>{a.headline}</h3>
              <p className="advice-detail">{a.detail}</p>
            </li>
          ))}
          {advice.length === 0 && <li className="dim">No advice: every supplier is within target.</li>}
        </ul>
      </section>

      <p className="notice label dim">
        Sample data: customers and their orders are generated. Orders you place in the demo on
        this browser appear here too. There is no login on this page yet.
      </p>
    </div>
  );
}
