"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { useDashboard } from "@/components/dashboard/store";
import { Card, PageHead, Tag, orderStatusKind } from "@/components/dashboard/ui";
import { countryName } from "@/lib/countries";
import { cents, dateTime, eur } from "@/lib/format";
import { isMouserOrderCode } from "@/lib/sourcer/pricing";
import type { OrderJson } from "@/lib/sourcer/server";

// Admin: one order with its lines, events and payment, the status override and the refund.

const ORDER_STATUSES = ["placed", "priced", "paid", "ordering", "ordered", "failed", "cancelled"];
const LINE_STATUSES = ["pending", "ordered", "delivered", "skipped", "failed"];

const time = (iso: string | null | undefined) => (iso && Date.parse(iso) ? dateTime(Date.parse(iso)) : "–");
const money = (value: number | null | undefined) => (value ? cents(value) : "–");

async function post<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.error ?? `The server answered ${res.status}.`);
  return data as T;
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="muted small">{label}</dt>
      <dd>{children || "–"}</dd>
    </div>
  );
}

function Override({ order, onSaved }: { order: OrderJson; onSaved: (order: OrderJson) => void }) {
  const [status, setStatus] = useState(order.status);
  const [detail, setDetail] = useState("");
  const [supplierOrderId, setSupplierOrderId] = useState(order.supplier_order_id);
  const [lines, setLines] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");

  const changedLines = Object.entries(lines)
    .filter(([key, s]) => order.lines.find((l) => l.key === key)?.status !== s)
    .map(([key, s]) => ({ key, status: s, supplierOrderId: supplierOrderId || undefined }));

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setProblem("");
    try {
      const { order: saved } = await post<{ order: OrderJson }>(`/api/admin/orders/${encodeURIComponent(order.id)}`, {
        status,
        detail,
        supplierOrderId: supplierOrderId !== order.supplier_order_id ? supplierOrderId : undefined,
        lines: changedLines.length ? changedLines : undefined,
      });
      setDetail("");
      setLines({});
      onSaved(saved);
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card title="Override" note="Sets any status, also out of a final one. Recorded as a team event with your email.">
      <form className="override" onSubmit={save}>
        <div className="fields">
          <label>
            <span>Order status</span>
            <select value={status} onChange={(e) => setStatus(e.target.value)}>
              {ORDER_STATUSES.map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
          </label>
          <label>
            <span>Supplier order id</span>
            <input value={supplierOrderId} onChange={(e) => setSupplierOrderId(e.target.value)} maxLength={200} placeholder="e.g. the Mouser order number" />
          </label>
          <label className="wide">
            <span>Reason</span>
            <input value={detail} onChange={(e) => setDetail(e.target.value)} maxLength={900} placeholder="Shown to the customer in the order's events" />
          </label>
        </div>
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Line</th>
                <th>Now</th>
                <th>Set to</th>
              </tr>
            </thead>
            <tbody>
              {order.lines.map((l) => (
                <tr key={l.key}>
                  <td>
                    {l.line_index + 1}. {l.part || l.mpn}
                  </td>
                  <td>{l.status}</td>
                  <td>
                    <select value={lines[l.key] ?? l.status} onChange={(e) => setLines((prev) => ({ ...prev, [l.key]: e.target.value }))}>
                      {LINE_STATUSES.map((s) => (
                        <option key={s}>{s}</option>
                      ))}
                    </select>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="override-actions">
          <button className="btn" disabled={busy}>
            {busy ? "Saving…" : `Save${changedLines.length ? ` (${changedLines.length} line${changedLines.length === 1 ? "" : "s"})` : ""}`}
          </button>
          {problem && <span className="notice-line">{problem}</span>}
        </div>
      </form>
    </Card>
  );
}

export default function AdminOrder() {
  const id = decodeURIComponent(String(useParams<{ id: string }>().id ?? ""));
  const { customers, reload } = useDashboard();
  const [order, setOrder] = useState<OrderJson | null>(null);
  const [problem, setProblem] = useState("");
  const [refunding, setRefunding] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/admin/orders/${encodeURIComponent(id)}`, { cache: "no-store" });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error ?? `The server answered ${res.status}.`);
      setOrder(data.order);
      setProblem("");
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
    }
  }, [id]);

  useEffect(() => {
    load();
  }, [load]);

  const saved = (next: OrderJson) => {
    setOrder(next);
    reload();
  };

  const refund = async () => {
    if (!order || !window.confirm(`Refund ${money(order.paid_cents)} for order ${order.id} in full through Creem and cancel the order? This cannot be undone.`)) return;
    setRefunding(true);
    try {
      saved((await post<{ order: OrderJson }>("/api/creem/refund", { orderId: order.id })).order);
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
    } finally {
      setRefunding(false);
    }
  };

  const back = (
    <Link className="link" href="/admin/orders">
      ← All orders
    </Link>
  );

  if (!order) {
    return (
      <>
        {back}
        <PageHead title={`Order ${id}`} />
        <p className="muted">{problem || "Loading…"}</p>
      </>
    );
  }

  const customer = customers[order.owner_id];
  const manual = order.lines.filter((l) => !isMouserOrderCode(l.supplier, l.supplier_pn)).length;

  return (
    <>
      {back}
      <PageHead title={`Order ${order.id}`} note={`${order.board || "No board name"} · placed ${time(order.placed_at)} · updated ${time(order.updated_at)}`}>
        <div className="report-actions">
          <Tag kind={orderStatusKind(order.status)}>{order.status}</Tag>
          {order.payment_id && (
            <button className="btn-s danger" onClick={refund} disabled={refunding}>
              {refunding ? "Refunding…" : "Refund"}
            </button>
          )}
        </div>
      </PageHead>
      {problem && (
        <p className="notice-line" role="alert">
          {problem}
        </p>
      )}
      {order.detail && <p className="muted">{order.detail}</p>}

      <div className="grid-2">
        <Card title="Customer and delivery">
          <dl className="kv">
            <Field label="Customer">
              {order.owner_id ? (customer ? `${customer.name}${customer.email ? ` · ${customer.email}` : ""}` : "Unknown account") : "Deleted account"}
            </Field>
            <Field label="Account id">{order.owner_id && <code>{order.owner_id}</code>}</Field>
            <Field label="Destination">{order.destination ? countryName(order.destination) : ""}</Field>
            <Field label="Priority">{order.mode}</Field>
            <Field label="Placed through">{order.source}</Field>
            <Field label="Sourcing run">{order.run_id && <code>{order.run_id}</code>}</Field>
          </dl>
        </Card>
        <Card title="Payment and supplier">
          <dl className="kv">
            <Field label="Lines total">{money(order.total_cents)}</Field>
            <Field label="Charged">{money(order.charged_cents)}</Field>
            <Field label="Paid">{money(order.paid_cents)}</Field>
            <Field label="Promo code">{order.promo_code && `${order.promo_code} (−${order.discount_pct}%)`}</Field>
            <Field label="Mouser cart">{order.cart_key ? `${money(order.cart_total_cents)} · ${order.cart_key}` : ""}</Field>
            <Field label="Outside the cart">{money(order.extra_cents)}</Field>
            <Field label="Creem checkout">{order.checkout_id && <code>{order.checkout_id}</code>}</Field>
            <Field label="Creem payment">{order.payment_id && <code>{order.payment_id}</code>}</Field>
            <Field label="Supplier order">{order.supplier_order_id && <code>{order.supplier_order_id}</code>}</Field>
          </dl>
        </Card>
      </div>

      <Card title="Lines" note={manual ? `${manual} of ${order.lines.length} lines have no Mouser order number: the team orders them by hand.` : `${order.lines.length} lines`}>
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Part</th>
                <th className="num">Qty</th>
                <th>Supplier</th>
                <th className="num">Unit</th>
                <th className="num">Line</th>
                <th className="num">Lead</th>
                <th>Status</th>
                <th>Supplier order</th>
              </tr>
            </thead>
            <tbody>
              {order.lines.map((l) => (
                <tr key={l.key}>
                  <td>
                    <strong>{l.part || l.mpn}</strong>
                    <span className="sub">
                      {[l.mpn !== l.part ? l.mpn : "", l.category].filter(Boolean).join(" · ")}
                    </span>
                  </td>
                  <td className="num">{l.qty}</td>
                  <td>
                    {l.source_url ? (
                      <a className="link" href={l.source_url} target="_blank" rel="noreferrer">
                        {l.supplier || "Unknown"}
                      </a>
                    ) : (
                      l.supplier || "Unknown"
                    )}{" "}
                    {!isMouserOrderCode(l.supplier, l.supplier_pn) && <Tag kind="off">manual</Tag>}
                    <span className="sub">{[l.supplier_pn, l.origin].filter(Boolean).join(" · ")}</span>
                  </td>
                  <td className="num">{eur(l.unit_price_eur)}</td>
                  <td className="num">{eur(l.unit_price_eur * l.qty)}</td>
                  <td className="num">{l.lead_days} d</td>
                  <td>
                    {l.status}
                    {l.detail && <span className="sub">{l.detail}</span>}
                  </td>
                  <td>{l.supplier_order_id ? <code>{l.supplier_order_id}</code> : "–"}</td>
                </tr>
              ))}
              {order.lines.length === 0 && (
                <tr>
                  <td colSpan={8} className="muted">
                    This order has no lines.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </Card>

      <Card title="Events" note="Newest first">
        <ol className="timeline">
          {[...(order.events ?? [])].reverse().map((e, i) => (
            <li key={`${e.at}-${i}`}>
              <span className="muted small">
                {time(e.at)} · {e.actor}
              </span>
              <p>
                <strong>{e.status}</strong> {e.detail}
              </p>
            </li>
          ))}
          {!order.events?.length && <li className="muted">No events recorded.</li>}
        </ol>
      </Card>

      <Override key={order.updated_at} order={order} onSaved={saved} />
    </>
  );
}
