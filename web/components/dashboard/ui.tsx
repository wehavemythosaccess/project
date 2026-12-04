"use client";

import Link from "next/link";
import { Fragment, useState } from "react";
import { day, eurAmount } from "@/lib/format";
import {
  DAY,
  completeBy,
  isOpen,
  lineStatus,
  lineTotal,
  orderTotal,
  type Bucket,
  type LineStatus,
  type Order,
} from "@/lib/orders";

// Building blocks of the control center pages. Amounts use the report style of lib/format.ts.
export const eur = eurAmount;
export { day, pct } from "@/lib/format";

export function PageHead({ title, note, children }: { title: string; note?: string; children?: React.ReactNode }) {
  return (
    <header className="page-head">
      <div>
        <h1>{title}</h1>
        {note && <p className="muted">{note}</p>}
      </div>
      {children}
    </header>
  );
}

/** Trend of one measure over the last weeks; the tile's value and note carry the numbers. */
function Sparkline({ series }: { series: number[] }) {
  const min = Math.min(...series);
  const span = Math.max(...series) - min || 1;
  const points = series.map((v, i) => `${(i / (series.length - 1)) * 70 + 1},${23 - ((v - min) / span) * 20}`);
  return (
    <svg className="spark" width="72" height="26" viewBox="0 0 72 26" aria-hidden>
      <polyline points={points.join(" ")} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}

export function Stat({
  label,
  value,
  note,
  tone,
  series,
}: {
  label: string;
  value: string;
  note?: string;
  tone?: "bad" | "good";
  /** The same measure per week, oldest first. */
  series?: number[];
}) {
  return (
    <div className="stat">
      <p className="stat-label">{label}</p>
      <div className="stat-row">
        <p className={`stat-value${tone ? ` ${tone}` : ""}`}>{value}</p>
        {series && series.length > 1 && <Sparkline series={series} />}
      </div>
      {note && <p className="muted small">{note}</p>}
    </div>
  );
}

const STATUS_LABEL: Record<LineStatus, string> = {
  delivered: "Delivered",
  on_track: "On track",
  late: "Late",
  rescued: "Rescued",
  pending: "Awaiting payment",
  dropped: "Not ordered",
};

/** Status as marker shape plus label, so it never depends on colour alone. */
export function Tag({ kind, children }: { kind: LineStatus | "fix" | "opportunity" | "off" | "on"; children?: React.ReactNode }) {
  const look = kind === "pending" || kind === "dropped" ? "off" : kind;
  return <span className={`tag ${look}`}>{children ?? STATUS_LABEL[kind as LineStatus]}</span>;
}

/** Tag kind for a backend order status. */
export const orderStatusKind = (status: string): "on_track" | "delivered" | "late" | "off" =>
  status === "ordered" ? "delivered" : status === "paid" || status === "ordering" ? "on_track" : status === "failed" ? "late" : "off";

export function Card({ title, note, action, children }: { title?: string; note?: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="card">
      {(title || action) && (
        <div className="card-head">
          <div>
            {title && <h2>{title}</h2>}
            {note && <p className="muted small">{note}</p>}
          </div>
          {action}
        </div>
      )}
      <div className="card-body">{children}</div>
    </section>
  );
}

/** Horizontal bars for one measure: one hue, every bar labelled with its value. */
export function BarList({
  rows,
  format,
  max,
}: {
  rows: { name: string; sub?: string; value: number; tip: string }[];
  format: (value: number) => string;
  max?: number;
}) {
  const top = max ?? Math.max(...rows.map((r) => r.value), 1);
  return (
    <div className="barlist">
      {rows.map((row) => (
        <div key={row.name} className="barlist-row" data-tip={row.tip}>
          <span className="barlist-name">
            {row.name}
            {row.sub && <span className="muted small"> {row.sub}</span>}
          </span>
          <span className="barlist-track">
            <span className="barlist-fill" style={{ width: `${(row.value / top) * 100}%` }} />
          </span>
          <span className="barlist-value">{format(row.value)}</span>
        </div>
      ))}
    </div>
  );
}

export const bucketRows = (buckets: Bucket[]) =>
  buckets.map((b) => ({ name: b.name, value: b.value, tip: `${eur(b.value)} across ${b.lines} lines` }));

/** Vertical bars for a short time series, value on top of each bar. */
export function ColumnChart({ columns }: { columns: { label: string; value: number; tip: string }[] }) {
  const peak = Math.max(...columns.map((c) => c.value), 1);
  const step = 10 ** Math.floor(Math.log10(peak));
  const top = Math.ceil(peak / (step / 2)) * (step / 2);
  return (
    <div className="columns" role="img" aria-label="Order volume per week">
      {[1, 0.5].map((f) => (
        <span key={f} className="gridline" style={{ bottom: `${f * 100}%` }}>
          {eur(top * f)}
        </span>
      ))}
      {columns.map((c) => (
        <div key={c.label} className="column" data-tip={c.tip}>
          <span className="column-value">{eur(c.value)}</span>
          <span className="column-bar" style={{ height: `${(c.value / top) * 100}%` }} />
          <span className="column-label muted small">{c.label}</span>
        </div>
      ))}
    </div>
  );
}

/**
 * Orders with their lines on click. `detail` links each order to its own page (admin); live orders
 * show their backend status under the delivery state.
 */
export function OrdersTable({ orders, now, detail }: { orders: Order[]; now: number; detail?: (order: Order) => string }) {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <div className="table-scroll">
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
          {orders.map((order) => {
            const statuses = order.lines.map((l) => lineStatus(l, order, now));
            const delivered = statuses.filter((s) => s === "delivered").length;
            const late = statuses.filter((s) => s === "late").length;
            const inTransit = statuses.some(isOpen);
            const eta = completeBy(order);
            const unpaid = order.source === "live" && statuses.length > 0 && statuses.every((s) => s === "pending" || s === "dropped");
            return (
              <Fragment key={order.id}>
                <tr className="clickable" aria-expanded={open === order.id} onClick={() => setOpen(open === order.id ? null : order.id)}>
                  <td>
                    {detail ? (
                      <Link className="link" href={detail(order)} onClick={(e) => e.stopPropagation()}>
                        <strong>{order.id}</strong>
                      </Link>
                    ) : (
                      <strong>{order.id}</strong>
                    )}
                  </td>
                  <td>
                    {order.customer}
                    {order.destination && <span className="sub">{order.destination}</span>}
                  </td>
                  <td>{order.board || "–"}</td>
                  <td>{order.placedAt ? day(order.placedAt) : "–"}</td>
                  <td className="cap">{order.mode}</td>
                  <td className="num">{eur(orderTotal(order))}</td>
                  <td>
                    <span className="meter" aria-hidden>
                      <span style={{ width: `${order.lines.length ? (delivered / order.lines.length) * 100 : 0}%` }} />
                    </span>
                    {delivered} / {order.lines.length}
                  </td>
                  <td>{eta && !unpaid ? day(eta) : "–"}</td>
                  <td>
                    {order.status && (unpaid || !inTransit) && order.source === "live" ? (
                      <Tag kind={orderStatusKind(order.status)}>{order.status}</Tag>
                    ) : late ? (
                      <Tag kind="late">{late} late</Tag>
                    ) : inTransit ? (
                      <Tag kind="on_track" />
                    ) : (
                      <Tag kind="delivered" />
                    )}
                    {order.status && order.source === "live" && inTransit && <span className="sub">{order.status}</span>}
                  </td>
                </tr>
                {open === order.id &&
                  order.lines.map((line, i) => (
                    <tr key={line.index} className="subrow">
                      <td />
                      <td colSpan={2}>
                        {line.part}
                        <span className="sub">
                          × {line.qty} · {line.category}
                        </span>
                      </td>
                      <td colSpan={2}>
                        {line.supplier}
                        {(line.origin || line.carrier) && (
                          <span className="sub">{[line.origin, line.carrier].filter(Boolean).join(" · ")}</span>
                        )}
                      </td>
                      <td className="num">{eur(lineTotal(line))}</td>
                      <td>{line.delayDays > 0 ? `+${line.delayDays} d` : isOpen(statuses[i]) || statuses[i] === "delivered" ? "On time" : "–"}</td>
                      <td>{day(order.placedAt + (line.leadDays + line.delayDays) * DAY)}</td>
                      <td>
                        <Tag kind={statuses[i]} />
                      </td>
                    </tr>
                  ))}
              </Fragment>
            );
          })}
          {orders.length === 0 && (
            <tr>
              <td colSpan={9} className="muted">
                No orders match.
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
