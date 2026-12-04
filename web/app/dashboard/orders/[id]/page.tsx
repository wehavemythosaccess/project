"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { Fragment, useCallback, useEffect, useState } from "react";
import {
  Card,
  LineTag,
  OrderTag,
  PageHead,
  canShip,
  ms,
  payable,
  problem,
  send,
  useApi,
} from "@/components/workspace/ui";
import type { Profile } from "@/lib/account";
import { countryName } from "@/lib/countries";
import { cents, dateIn, dateTime, eur } from "@/lib/format";
import { usePageRestore } from "@/lib/usePageRestore";
import type { OrderEventJson, OrderJson } from "@/lib/sourcer/server";
import { ORDERING_ENABLED, ORDERING_PAUSED } from "@/lib/ordering";

// One order of the signed-in customer: timeline, lines and payment. The order only becomes paid
// when Creem's signed webhook reaches the server; this page never marks anything paid, it reads
// the status again after the customer returns from the checkout.

const FLOW = ["placed", "priced", "paid", "ordering", "ordered"] as const;
const LABEL: Record<string, string> = {
  placed: "Placed",
  priced: "Priced",
  paid: "Paid",
  ordering: "Ordering",
  ordered: "Ordered",
  failed: "Failed",
  cancelled: "Cancelled",
};
/** Statuses that can still move on their own after a payment. */
const MOVING = ["placed", "priced", "paid", "ordering"];
const POLL_MS = 4_000;
const POLL_FOR_MS = 180_000;

const ACTOR: Record<string, string> = {
  customer: "You",
  payment: "Payment",
  supplier: "Supplier",
  admin: "Sourcery team",
  system: "Sourcery",
};

const NOT_CONFIGURED = "Payments are not configured on this deployment; the order is saved unpaid.";

function Timeline({ order, events }: { order: OrderJson; events: OrderEventJson[] }) {
  const first = (s: string) => events.find((e) => e.status === s);
  const last = (s: string) => [...events].reverse().find((e) => e.status === s);
  const stopped = order.status === "failed" || order.status === "cancelled";
  const at = FLOW.indexOf(order.status as (typeof FLOW)[number]);
  const reached = (s: string, i: number) => (stopped ? i === 0 || Boolean(first(s)) : i <= at);
  const steps: string[] = stopped ? [...FLOW.filter(reached), order.status] : [...FLOW];

  return (
    <ol className="ws-timeline">
      {steps.map((s, i) => {
        const done = stopped ? i < steps.length - 1 : reached(s, i);
        const event = s === order.status ? last(s) : first(s);
        const cls = stopped && s === order.status ? "stop" : s === order.status && s !== "ordered" ? "current" : done ? "done" : "";
        return (
          <li key={s} className={cls}>
            <strong>{LABEL[s] ?? s}</strong>
            <span className="small">{event ? dateTime(ms(event.at)) : done ? "–" : "Not yet"}</span>
          </li>
        );
      })}
    </ol>
  );
}

export default function OrderDetail() {
  const { id } = useParams<{ id: string }>();
  const [order, setOrder] = useState<OrderJson | null>(null);
  const [error, setError] = useState("");
  const [tick, setTick] = useState(0);
  const [returnedAt, setReturnedAt] = useState(0);
  const [gaveUp, setGaveUp] = useState(false);
  const [promo, setPromo] = useState("");
  // "…-redirect": Creem answered and the browser is on its way there.
  const [busy, setBusy] = useState<"" | "pay" | "pay-redirect" | "cancel" | "portal" | "portal-redirect">("");
  usePageRestore(() => setBusy(""));
  const [actionError, setActionError] = useState("");
  const [portal, setPortal] = useState(true);
  const [account] = useApi<{ profile: Profile }>("/api/account");

  const load = useCallback(async () => {
    try {
      const r = await fetch(`/api/orders/${encodeURIComponent(id)}`, { cache: "no-store" });
      const body = await r.json().catch(() => null);
      if (r.ok && body?.order) {
        setOrder(body.order);
        setError("");
      } else setError(problem(r.status, body));
    } catch {
      setError("The server could not be reached.");
    } finally {
      setTick((t) => t + 1);
    }
  }, [id]);

  // Back from the Creem checkout (?checkout_id=…&signature=…): remember it and drop the query.
  useEffect(() => {
    const query = new URLSearchParams(window.location.search);
    if (query.has("checkout_id")) {
      setReturnedAt(Date.now());
      window.history.replaceState(null, "", window.location.pathname);
    }
    load();
  }, [load]);

  // Until the webhook has moved the order on, read it again every few seconds, for a few minutes.
  useEffect(() => {
    if (!returnedAt || !order || !MOVING.includes(order.status)) return;
    if (Date.now() - returnedAt > POLL_FOR_MS) {
      setGaveUp(true);
      return;
    }
    const timer = setTimeout(load, POLL_MS);
    return () => clearTimeout(timer);
    // `tick` changes after every read, which schedules the next one.
  }, [tick, returnedAt, order, load]);

  const pay = async () => {
    if (!order) return;
    setBusy("pay");
    setActionError("");
    const r = await send<{ url: string }>("/api/checkout", "POST", { orderId: order.id, promoCode: promo.trim() || undefined });
    if (r.ok && r.body?.url) {
      setBusy("pay-redirect");
      window.location.assign(r.body.url);
      return;
    }
    setActionError(r.status === 503 ? NOT_CONFIGURED : (r.body?.error ?? "The checkout could not be created."));
    setBusy("");
  };

  const cancel = async () => {
    if (!order || !window.confirm("Cancel this order? Nothing has been paid or ordered yet. This cannot be undone.")) return;
    setBusy("cancel");
    setActionError("");
    const r = await send<{ order: OrderJson }>(`/api/orders/${encodeURIComponent(order.id)}`, "POST", { action: "cancel" });
    if (r.ok && r.body?.order) setOrder(r.body.order);
    else setActionError(r.body?.error ?? "The order could not be cancelled.");
    setBusy("");
  };

  const receipts = async () => {
    setBusy("portal");
    setActionError("");
    const r = await send<{ url: string }>("/api/account/plan", "POST", { action: "portal" });
    if (r.ok && r.body?.url) {
      setBusy("portal-redirect");
      window.location.assign(r.body.url);
      return;
    }
    if (r.status === 404 || r.status === 503) setPortal(false);
    else setActionError(r.body?.error ?? "Creem could not be reached.");
    setBusy("");
  };

  if (!order) {
    return (
      <>
        <PageHead title="Order" />
        <Card>
          {error ? (
            <div className="account-empty">
              <p className="muted">{error}</p>
              <Link className="btn-s" href="/dashboard/orders">
                Back to your orders
              </Link>
            </div>
          ) : (
            <p className="muted">Loading…</p>
          )}
        </Card>
      </>
    );
  }

  const events = [...(order.events ?? [])].sort((a, b) => ms(a.at) - ms(b.at));
  const placed = ms(order.placed_at);
  const subtotal = order.lines.reduce((sum, l) => sum + l.unit_price_eur * l.qty, 0);
  // One group per seller: each seller gets one purchase with these lines.
  const bySeller = new Map<string, typeof order.lines>();
  for (const l of order.lines) bySeller.set(l.supplier || "–", [...(bySeller.get(l.supplier || "–") ?? []), l]);
  const open = payable(order);
  const address = account.state === "ok" ? account.data.profile : null;

  return (
    <>
      <PageHead title={order.board || "Order"} note={`Order ${order.id} · ${order.mode} plan · placed ${placed ? dateTime(placed) : "–"}`}>
        <OrderTag status={order.status} />
      </PageHead>

      {returnedAt > 0 && open && (
        <div className="ws-notice">
          {gaveUp
            ? "Creem has not confirmed the payment yet. Reload this page in a few minutes to see the status."
            : "Payment received by Creem, waiting for confirmation…"}
        </div>
      )}
      {returnedAt > 0 && !open && order.paid_cents > 0 && <div className="ws-notice">Payment confirmed. Thank you.</div>}

      <Card title="Status">
        <Timeline order={order} events={events} />
        {order.detail && <p className="ws-detail">{order.detail}</p>}
        {events.length > 0 && (
          <ul className="ws-events small">
            {events.map((e, i) => (
              <li key={i}>
                <span className="muted">{dateTime(ms(e.at))}</span>
                <span>
                  {LABEL[e.status] ?? e.status} · {ACTOR[e.actor] ?? e.actor}
                </span>
                <span className="muted">{e.detail}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <div className="grid-2">
        <Card title="Payment">
          <dl className="ws-facts">
            <dt>Order total</dt>
            <dd>{cents(order.total_cents)}</dd>
            <dt>Charged at checkout</dt>
            <dd>{order.charged_cents > 0 ? cents(order.charged_cents) : "No checkout yet"}</dd>
            {order.promo_code && (
              <>
                <dt>Promo code</dt>
                <dd>
                  {order.promo_code}
                  {order.discount_pct > 0 ? ` (−${order.discount_pct}%)` : ""}
                </dd>
              </>
            )}
            <dt>Paid</dt>
            <dd>{order.paid_cents > 0 ? cents(order.paid_cents) : "Not paid"}</dd>
            <dt>Mouser order</dt>
            <dd className="ws-mono">{order.supplier_order_id || "Not ordered yet"}</dd>
            <dt>Ships to</dt>
            <dd>{order.destination ? countryName(order.destination) : "–"}</dd>
          </dl>
          {portal && (
            <div className="ws-actions ws-gap">
              <button className="btn-s" onClick={receipts} disabled={busy !== ""} aria-busy={busy.startsWith("portal")}>
                {busy === "portal" ? "Opening Creem…" : busy === "portal-redirect" ? "Redirecting to Creem…" : "Receipts and payment methods"}
              </button>
            </div>
          )}
        </Card>

        {open ? (
          <Card title="Pay this order" note="You pay on Creem's checkout page; parts are ordered once the payment is confirmed">
            <div className="ws-form">
              {address && !canShip(address) && (
                <p className="small">
                  Your delivery address is incomplete. <Link className="link" href="/dashboard/account">Add it</Link> so
                  the parts can ship to you.
                </p>
              )}
              <label className="ws-inline">
                <input disabled={busy !== ""} value={promo} onChange={(e) => setPromo(e.target.value)} placeholder="Promo code (optional)" maxLength={40} aria-label="Promo code" />
              </label>
              <div className="ws-actions">
                <button className="btn" onClick={pay} disabled={!ORDERING_ENABLED || busy !== ""} title={ORDERING_ENABLED ? undefined : ORDERING_PAUSED} aria-busy={busy.startsWith("pay")}>
                  {busy === "pay" ? "Opening the checkout…" : busy === "pay-redirect" ? "Redirecting to Creem…" : "Pay now"}
                </button>
                <button className="btn-s danger" onClick={cancel} disabled={busy !== ""} aria-busy={busy === "cancel"}>
                  {busy === "cancel" ? "Cancelling…" : "Cancel order"}
                </button>
              </div>
              {actionError && <p className="ws-error small">{actionError}</p>}
            </div>
          </Card>
        ) : (
          <Card title="Next steps">
            <p className="muted">
              {order.status === "cancelled"
                ? "This order is cancelled."
                : order.status === "failed"
                  ? "This order failed; the reason is shown under Status. The Sourcery team follows up on paid orders."
                  : order.status === "ordered"
                    ? "The parts are ordered from the suppliers. Expected arrival dates are listed per line."
                    : "Paid. The parts are being ordered from the suppliers."}
            </p>
            {actionError && <p className="ws-error small">{actionError}</p>}
          </Card>
        )}
      </div>

      <Card
        title="Lines"
        note={`${order.lines.length} lines from ${bySeller.size} ${bySeller.size === 1 ? "seller" : "sellers"} · ${eur(subtotal)} at the quoted unit prices`}
      >
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Part</th>
                <th>MPN</th>
                <th className="ws-num" title="Pieces bought; below, the pieces the boards need when the seller sells more at once">Qty</th>
                <th>Supplier</th>
                <th>Supplier part</th>
                <th className="ws-num">Unit</th>
                <th className="ws-num">Line total</th>
                <th>Expected</th>
                <th>Status</th>
                <th>Supplier order</th>
              </tr>
            </thead>
            <tbody>
              {[...bySeller].map(([seller, lines]) => (
                <Fragment key={seller}>
                  {bySeller.size > 1 && (
                    <tr className="group-row">
                      <td colSpan={10}>
                        <strong>{seller}</strong>{" "}
                        <span className="muted">
                          · {lines.length} {lines.length === 1 ? "line" : "lines"} ·{" "}
                          {eur(lines.reduce((sum, l) => sum + l.unit_price_eur * l.qty, 0))}
                        </span>
                      </td>
                    </tr>
                  )}
                  {lines.map((l) => (
                    <tr key={l.key}>
                      <td>
                        {l.part || "–"}
                        {l.detail && <span className="sub">{l.detail}</span>}
                      </td>
                      <td className="ws-mono">{l.mpn || "–"}</td>
                      <td className="ws-num">
                        {l.qty}
                        {l.need_qty != null && l.need_qty > 0 && l.need_qty < l.qty && <span className="sub">need {l.need_qty}</span>}
                      </td>
                      <td>{l.supplier || "–"}</td>
                      <td className="ws-mono">
                        {l.source_url && /^https?:\/\//.test(l.source_url) ? (
                          <a className="link" href={l.source_url} target="_blank" rel="noreferrer">
                            {l.supplier_pn || "Offer"}
                          </a>
                        ) : (
                          l.supplier_pn || "–"
                        )}
                      </td>
                      <td className="ws-num">{eur(l.unit_price_eur)}</td>
                      <td className="ws-num">{eur(l.unit_price_eur * l.qty)}</td>
                      <td>{placed && l.lead_days > 0 ? dateIn(placed, l.lead_days) : "–"}</td>
                      <td>
                        <LineTag status={l.status} />
                      </td>
                      <td className="ws-mono">{l.supplier_order_id || "–"}</td>
                    </tr>
                  ))}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </>
  );
}
