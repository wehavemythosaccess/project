"use client";

import Link from "next/link";
import { Fragment, useEffect, useState } from "react";
import { Card, PageHead, Stat, Tag, eur } from "@/components/dashboard/ui";
import type { CustomerRecord } from "@/lib/account";

const date = (iso: string) =>
  new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "short" }).format(new Date(iso));

type State = { customers: CustomerRecord[] } | { problem: 401 | 403 | 500 } | null;

export default function Customers() {
  const [state, setState] = useState<State>(null);
  const [open, setOpen] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/admin/customers")
      .then(async (r) => (r.ok ? await r.json() : { problem: r.status === 401 || r.status === 403 ? r.status : 500 }))
      .then(setState)
      .catch(() => setState({ problem: 500 }));
  }, []);

  const head = <PageHead title="Customers" note="Real accounts: who signed in, what they uploaded and ordered" />;

  if (!state) return <>{head}<p className="muted">Loading…</p></>;

  if ("problem" in state) {
    return (
      <>
        {head}
        <Card title={state.problem === 401 ? "Sign in to see customers" : state.problem === 403 ? "Not on the team list" : "Could not load customers"}>
          {state.problem === 401 && (
            <div className="account-empty">
              <p className="muted">Customer data is only shown to signed-in team members.</p>
              <Link className="btn" href="/sign-in">
                Sign in
              </Link>
            </div>
          )}
          {state.problem === 403 && (
            <p className="muted">
              Your account is signed in but not a team member. Team members are the emails listed in the
              <code> ADMIN_EMAILS </code> environment variable of this deployment.
            </p>
          )}
          {state.problem === 500 && <p className="muted">The server could not read the database. Try again in a moment.</p>}
        </Card>
      </>
    );
  }

  const { customers } = state;
  const orders = customers.flatMap((c) => c.orders);
  const revenue = orders.reduce((sum, o) => sum + o.totalCents, 0) / 100;
  const paid = orders.filter((o) => o.paid).length;

  return (
    <>
      {head}
      <div className="stats">
        <Stat label="Customers" value={String(customers.length)} note="with a board or an order" />
        <Stat label="Boards uploaded" value={String(customers.reduce((n, c) => n + c.boards.length, 0))} />
        <Stat label="Orders" value={String(orders.length)} note={`${paid} paid via Creem`} />
        <Stat label="Order volume" value={eur(revenue)} note="paid and demo orders" />
      </div>
      <Card title="Accounts" note={customers.length ? "Click a customer for boards and orders" : undefined}>
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Customer</th>
                <th className="num">Boards</th>
                <th className="num">Orders</th>
                <th className="num">Ordered</th>
                <th>Last order</th>
              </tr>
            </thead>
            <tbody>
              {customers.map((c) => (
                <Fragment key={c.id}>
                  <tr className="clickable" aria-expanded={open === c.id} onClick={() => setOpen(open === c.id ? null : c.id)}>
                    <td>
                      <strong>{c.name || c.email}</strong>
                      <span className="sub">{c.email}</span>
                    </td>
                    <td className="num">{c.boards.length}</td>
                    <td className="num">{c.orders.length}</td>
                    <td className="num">{eur(c.orders.reduce((s, o) => s + o.totalCents, 0) / 100)}</td>
                    <td>{c.orders[0] ? date(c.orders[0].placedAt) : "–"}</td>
                  </tr>
                  {open === c.id && (
                    <>
                      {c.boards.map((b) => (
                        <tr key={b.id} className="subrow">
                          <td>
                            Board · {b.name}
                            <span className="sub">
                              {b.parts} parts · {b.lines} lines · loaded {b.uploads}×
                            </span>
                          </td>
                          <td colSpan={3} />
                          <td>{date(b.updatedAt)}</td>
                        </tr>
                      ))}
                      {c.orders.map((o) => (
                        <tr key={o.id} className="subrow">
                          <td>
                            Order · {o.id}
                            <span className="sub">
                              {o.boardName} · {o.mode} · {o.lines.length} lines
                            </span>
                          </td>
                          <td colSpan={2}>
                            <Tag kind={o.paid ? "on" : "off"}>{o.paid ? "Paid via Creem" : "Demo, not charged"}</Tag>
                          </td>
                          <td className="num">{eur(o.totalCents / 100)}</td>
                          <td>{date(o.placedAt)}</td>
                        </tr>
                      ))}
                    </>
                  )}
                </Fragment>
              ))}
              {customers.length === 0 && (
                <tr>
                  <td colSpan={5} className="muted">
                    No customer has saved a board or placed an order yet.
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
