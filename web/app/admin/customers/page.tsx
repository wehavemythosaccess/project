"use client";

import Link from "next/link";
import { Fragment, useEffect, useState } from "react";
import type { CustomerRecord } from "@/app/api/admin/customers/route";
import { Card, PageHead, Stat, Tag, orderStatusKind } from "@/components/dashboard/ui";
import { countryName } from "@/lib/countries";
import { cents, day } from "@/lib/format";
import { PAID_STATUSES } from "@/lib/orders";

// Admin: every account with its boards, sourcing runs, orders and plan.

const date = (iso: string | number | null | undefined) => {
  const ms = typeof iso === "number" ? iso : iso ? Date.parse(iso) : NaN;
  return Number.isFinite(ms) ? day(ms) : "–";
};
const paidCents = (c: CustomerRecord) => c.orders.filter((o) => PAID_STATUSES.includes(o.status)).reduce((s, o) => s + (o.paid_cents || o.charged_cents), 0);
const planKind = (plan: string) => (plan === "active" || plan === "trialing" ? "on" : "off");

export default function Customers() {
  const [customers, setCustomers] = useState<CustomerRecord[] | null>(null);
  const [problem, setProblem] = useState("");
  const [open, setOpen] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/admin/customers", { cache: "no-store" })
      .then(async (r) => {
        const data = await r.json().catch(() => null);
        if (!r.ok) throw new Error(data?.error ?? `The server answered ${r.status}.`);
        setCustomers(data.customers);
      })
      .catch((e) => setProblem(e instanceof Error ? e.message : String(e)));
  }, []);

  const head = <PageHead title="Customers" note="Accounts with their boards, sourcing runs, orders and plan" />;
  if (!customers) return <>{head}<p className="muted">{problem ? `Could not load the customers: ${problem}` : "Loading…"}</p></>;

  const orders = customers.flatMap((c) => c.orders);
  const paid = orders.filter((o) => PAID_STATUSES.includes(o.status));
  const plans = customers.filter((c) => planKind(c.plan) === "on").length;
  const sorted = [...customers].sort((a, b) => b.orders.length - a.orders.length || b.runs.length - a.runs.length || (b.createdAt ?? 0) - (a.createdAt ?? 0));

  return (
    <>
      {head}
      <div className="stats">
        <Stat label="Accounts" value={String(customers.length)} />
        <Stat label="Sourcing runs" value={String(customers.reduce((n, c) => n + c.runs.length, 0))} note={`${customers.reduce((n, c) => n + c.boards.length, 0)} boards saved`} />
        <Stat label="Orders" value={String(orders.length)} note={`${paid.length} paid or later`} />
        <Stat label="Paid" value={cents(paid.reduce((s, o) => s + (o.paid_cents || o.charged_cents), 0))} note="paid, ordering and ordered orders" />
        <Stat label="Monitoring plans" value={String(plans)} note="active or trialing" />
      </div>
      <Card title="Accounts" note={customers.length ? "Click an account for its boards, runs and orders" : undefined}>
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Customer</th>
                <th>Company</th>
                <th>Plan</th>
                <th className="num">Runs</th>
                <th className="num">Orders</th>
                <th className="num">Paid</th>
                <th>Signed up</th>
              </tr>
            </thead>
            <tbody>
              {sorted.map((c) => (
                <Fragment key={c.id}>
                  <tr className="clickable" aria-expanded={open === c.id} onClick={() => setOpen(open === c.id ? null : c.id)}>
                    <td>
                      <strong>{c.name || c.email || c.id}</strong>
                      {c.email && <span className="sub">{c.email}</span>}
                    </td>
                    <td>
                      {c.company || "–"}
                      {c.country && <span className="sub">{countryName(c.country)}</span>}
                    </td>
                    <td>
                      <Tag kind={planKind(c.plan)}>{c.plan}</Tag>
                    </td>
                    <td className="num">{c.runs.length}</td>
                    <td className="num">{c.orders.length}</td>
                    <td className="num">{cents(paidCents(c))}</td>
                    <td>{date(c.createdAt)}</td>
                  </tr>
                  {open === c.id && (
                    <>
                      {c.orders.map((o) => (
                        <tr key={o.id} className="subrow">
                          <td>
                            Order ·{" "}
                            <Link className="link" href={`/admin/orders/${encodeURIComponent(o.id)}`}>
                              {o.id}
                            </Link>
                            <span className="sub">
                              {o.board || "No board name"} · {o.mode} · {o.lines.length} lines
                            </span>
                          </td>
                          <td colSpan={2}>
                            <Tag kind={orderStatusKind(o.status)}>{o.status}</Tag>
                          </td>
                          <td />
                          <td />
                          <td className="num">{cents(o.paid_cents || o.charged_cents || o.total_cents)}</td>
                          <td>{date(o.placed_at)}</td>
                        </tr>
                      ))}
                      {c.runs.map((r) => (
                        <tr key={r.run_id} className="subrow">
                          <td>
                            Run · {r.bom_name || r.run_id}
                            <span className="sub">
                              {r.n_lines} lines · {r.build_qty} boards · via {r.source}
                              {r.destination ? ` · to ${countryName(r.destination)}` : ""}
                            </span>
                          </td>
                          <td colSpan={2}>{r.status}</td>
                          <td />
                          <td />
                          <td />
                          <td>{date(r.created_at)}</td>
                        </tr>
                      ))}
                      {c.boards.map((b) => (
                        <tr key={b.id} className="subrow">
                          <td>
                            Board · {b.name}
                            <span className="sub">
                              {b.parts} parts · {b.lines} lines · loaded {b.uploads}×
                            </span>
                          </td>
                          <td colSpan={5} />
                          <td>{date(b.updatedAt)}</td>
                        </tr>
                      ))}
                      {!c.orders.length && !c.runs.length && !c.boards.length && (
                        <tr className="subrow">
                          <td colSpan={7} className="muted">
                            No boards, runs or orders yet.
                          </td>
                        </tr>
                      )}
                    </>
                  )}
                </Fragment>
              ))}
              {customers.length === 0 && (
                <tr>
                  <td colSpan={7} className="muted">
                    No accounts yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </Card>
    </>
  );
}
