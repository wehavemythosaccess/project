"use client";

import { UserButton } from "@clerk/nextjs";
import Link from "next/link";
import { Fragment, useCallback, useEffect, useState } from "react";
import { Card, PageHead, Stat, Tag, eur } from "@/components/dashboard/ui";
import type { BoardSummary, OrderRecord } from "@/lib/account";

interface Account {
  customer: { name: string; email: string };
  boards: BoardSummary[];
  orders: OrderRecord[];
}

const date = (iso: string) =>
  new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "short", year: "numeric" }).format(new Date(iso));

const DAY = 86_400_000;

/** When the slowest line of an order is due. */
const dueAt = (order: OrderRecord) =>
  new Date(order.placedAt).getTime() + Math.max(0, ...order.lines.map((l) => l.leadDays)) * DAY;

export default function AccountPage() {
  const [account, setAccount] = useState<Account | null>(null);
  const [error, setError] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [now, setNow] = useState(0); // set when the data arrives; the clock is not read while rendering

  const load = useCallback(() => {
    fetch("/api/account")
      .then(async (r) => {
        if (!r.ok) throw new Error((await r.json().catch(() => null))?.error ?? "Could not load your account.");
        return r.json();
      })
      .then((data) => {
        setNow(Date.now());
        setAccount(data);
      })
      .catch((e) => setError(e.message));
  }, []);

  useEffect(load, [load]);

  const remove = async (board: BoardSummary) => {
    if (!window.confirm(`Delete the saved board "${board.name}"? Your orders stay. This cannot be undone.`)) return;
    await fetch(`/api/account/boards/${board.id}`, { method: "DELETE" });
    load();
  };

  const orders = account?.orders ?? [];
  const boards = account?.boards ?? [];
  const spent = orders.reduce((sum, o) => sum + o.totalCents, 0) / 100;
  const inTransit = orders.filter((o) => dueAt(o) > now).length;

  return (
    <div className="app solo">
      <header className="top">
        <Link href="/" className="top-brand" title="Back to the site">
          <span className="mark" aria-hidden>
            S
          </span>
          Sourcery
        </Link>
        <Link className="btn" href="/dashboard/order">
          New order
        </Link>
        <UserButton />
      </header>
      <main className="content">
        <div className="page">
          <PageHead
            title="My orders"
            note={account ? `Signed in as ${account.customer.name || account.customer.email}` : undefined}
          />
          {error && <p className="muted">{error}</p>}
          {!account && !error && <p className="muted">Loading…</p>}
          {account && (
            <>
              <div className="stats">
                <Stat label="Orders" value={String(orders.length)} note="placed with this account" />
                <Stat label="In transit" value={String(inTransit)} note="not yet due" />
                <Stat label="Total ordered" value={eur(spent)} note="across all orders" />
                <Stat label="Saved boards" value={String(boards.length)} note="ready to order again" />
              </div>

              <Card title="Orders" note={orders.length ? "Click an order for its lines" : undefined}>
                {orders.length === 0 ? (
                  <div className="account-empty">
                    <p className="muted">No orders yet. Load a board in the demo and place your first one.</p>
                    <Link className="btn" href="/dashboard/order">
                      Order a board
                    </Link>
                  </div>
                ) : (
                  <div className="table-scroll">
                    <table>
                      <thead>
                        <tr>
                          <th>Order</th>
                          <th>Board</th>
                          <th>Placed</th>
                          <th>Priority</th>
                          <th className="num">Lines</th>
                          <th className="num">Total</th>
                          <th>Complete by</th>
                          <th>Payment</th>
                          <th>Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {orders.map((order) => (
                          <Fragment key={order.id}>
                            <tr
                              className="clickable"
                              aria-expanded={open === order.id}
                              onClick={() => setOpen(open === order.id ? null : order.id)}
                            >
                              <td>
                                <strong>{order.id}</strong>
                              </td>
                              <td>{order.boardName}</td>
                              <td>{date(order.placedAt)}</td>
                              <td className="cap">{order.mode}</td>
                              <td className="num">{order.lines.length}</td>
                              <td className="num">{eur(order.totalCents / 100)}</td>
                              <td>{date(new Date(dueAt(order)).toISOString())}</td>
                              <td>
                                <Tag kind={order.paid ? "on" : "off"}>{order.paid ? "Paid via Creem" : "Demo, not charged"}</Tag>
                              </td>
                              <td>{dueAt(order) > now ? <Tag kind="on_track">In transit</Tag> : <Tag kind="delivered" />}</td>
                            </tr>
                            {open === order.id &&
                              order.lines.map((line, i) => (
                                <tr key={i} className="subrow">
                                  <td />
                                  <td colSpan={2}>
                                    {line.part}
                                    <span className="sub">× {line.qty}</span>
                                  </td>
                                  <td colSpan={2}>{line.supplier}</td>
                                  <td className="num">{eur(line.unitPrice * line.qty)}</td>
                                  <td colSpan={3}>
                                    {date(new Date(new Date(order.placedAt).getTime() + line.leadDays * DAY).toISOString())}
                                  </td>
                                </tr>
                              ))}
                          </Fragment>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </Card>

              <Card title="Saved boards" note="Every board you load in the demo while signed in">
                {boards.length === 0 ? (
                  <p className="muted">No boards yet.</p>
                ) : (
                  <div className="table-scroll">
                    <table>
                      <thead>
                        <tr>
                          <th>Board</th>
                          <th className="num">Parts</th>
                          <th className="num">BOM lines</th>
                          <th className="num">Times loaded</th>
                          <th>Last used</th>
                          <th />
                        </tr>
                      </thead>
                      <tbody>
                        {boards.map((board) => (
                          <tr key={board.id}>
                            <td>
                              <strong>{board.name}</strong>
                            </td>
                            <td className="num">{board.parts}</td>
                            <td className="num">{board.lines}</td>
                            <td className="num">{board.uploads}</td>
                            <td>{date(board.updatedAt)}</td>
                            <td>
                              <div className="row-actions">
                                <Link className="btn-s" href={`/?board=${board.id}#demo`}>
                                  Order again
                                </Link>
                                <button className="btn-s danger" onClick={() => remove(board)}>
                                  Delete
                                </button>
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </Card>
              <p className="muted small">
                Prices and delivery dates come from the demo and are simulated. Tracking per line is not connected yet.
              </p>
            </>
          )}
        </div>
      </main>
    </div>
  );
}
