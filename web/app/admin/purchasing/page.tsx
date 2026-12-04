"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import type { PurchaseList, PurchaseOrder } from "@/app/api/admin/purchase-list/route";
import { Card, PageHead, Stat, Tag, orderStatusKind } from "@/components/dashboard/ui";
import { countryName } from "@/lib/countries";
import { cents, dateTime, day, eur } from "@/lib/format";

// Admin: what we still have to buy from suppliers by hand. Parts summed per supplier part number,
// then every paid order with its delivery address and open lines. "Mark ordered" records the
// supplier's order number on the order and its open lines.

const date = (iso: string) => (Number.isFinite(Date.parse(iso)) ? day(Date.parse(iso)) : "–");

function address(o: PurchaseOrder): string[] {
  const p = o.ship_to;
  if (!p || !p.address1) return [];
  return [p.company, p.contact, p.address1, p.address2, `${p.postalCode} ${p.city}`.trim(), countryName(p.country), p.phone, p.vatId && `VAT ${p.vatId}`].filter(
    (s): s is string => Boolean(s),
  );
}

export default function Purchasing() {
  const [list, setList] = useState<PurchaseList | null>(null);
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(() => {
    fetch("/api/admin/purchase-list", { cache: "no-store" })
      .then(async (r) => {
        const data = await r.json().catch(() => null);
        if (!r.ok) throw new Error(data?.error ?? `The server answered ${r.status}.`);
        setList(data);
        setProblem("");
      })
      .catch((e) => setProblem(e instanceof Error ? e.message : String(e)));
  }, []);
  useEffect(load, [load]);

  async function markOrdered(o: PurchaseOrder) {
    const ref = window.prompt(`Supplier order number for ${o.id} (all ${o.lines.length} open lines are marked ordered):`);
    if (ref === null) return;
    setBusy(o.id);
    try {
      const r = await fetch(`/api/admin/orders/${encodeURIComponent(o.id)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          status: "ordered",
          detail: "Ordered by hand from the purchase list",
          supplierOrderId: ref.trim() || undefined,
          lines: o.lines.map((l) => ({ key: l.key, status: "ordered", supplierOrderId: ref.trim() || undefined })),
        }),
      });
      if (!r.ok) throw new Error((await r.json().catch(() => null))?.error ?? `The server answered ${r.status}.`);
      load();
    } catch (e) {
      window.alert(`Could not mark ${o.id} ordered: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(null);
    }
  }

  const head = (
    <PageHead title="To order" note="Paid orders whose parts we still have to buy from the suppliers">
      <div className="row-actions">
        <a className="btn-s" href="/api/admin/purchase-list?format=csv" download>
          Parts CSV
        </a>{" "}
        <a className="btn-s" href="/api/admin/purchase-list?format=csv&view=lines" download>
          Lines CSV
        </a>{" "}
        <button className="btn-s" onClick={load}>
          Refresh
        </button>
      </div>
    </PageHead>
  );
  if (!list) return <>{head}<p className="muted">{problem ? `Could not load the purchase list: ${problem}` : "Loading…"}</p></>;

  const suppliers = [...new Set(list.parts.map((p) => p.supplier))];
  const units = list.parts.reduce((n, p) => n + p.qty, 0);
  const cost = list.parts.reduce((s, p) => s + p.total_eur, 0);

  return (
    <>
      {head}
      {problem && <p className="muted">Refresh failed: {problem}</p>}
      <div className="stats">
        <Stat label="Orders to place" value={String(list.orders.length)} note="paid or ordering, with open lines" />
        <Stat label="Parts" value={String(list.parts.length)} note={`${suppliers.length} supplier${suppliers.length === 1 ? "" : "s"}`} />
        <Stat label="Units" value={String(units)} />
        <Stat label="Est. parts cost" value={eur(cost)} note="at the quoted unit prices" />
      </div>

      {suppliers.map((s) => {
        const parts = list.parts.filter((p) => p.supplier === s);
        return (
          <Card key={s} title={`Buy from ${s || "unknown supplier"}`} note={`${parts.length} parts · ${eur(parts.reduce((t, p) => t + p.total_eur, 0))}`}>
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Supplier part</th>
                    <th>MPN</th>
                    <th className="num">Qty</th>
                    <th className="num">Unit</th>
                    <th className="num">Total</th>
                    <th>For orders</th>
                  </tr>
                </thead>
                <tbody>
                  {parts.map((p) => (
                    <tr key={`${p.supplier_pn}|${p.mpn}`}>
                      <td>
                        {p.source_url ? (
                          <a className="link" href={p.source_url} target="_blank" rel="noreferrer">
                            {p.supplier_pn || p.mpn}
                          </a>
                        ) : (
                          <strong>{p.supplier_pn || p.mpn}</strong>
                        )}
                        {p.part && <span className="sub">{p.part}</span>}
                      </td>
                      <td>{p.mpn}</td>
                      <td className="num">
                        <strong>{p.qty}</strong>
                      </td>
                      <td className="num">{eur(p.unit_price_eur)}</td>
                      <td className="num">{eur(p.total_eur)}</td>
                      <td>
                        {p.orders.map((x, i) => (
                          <span key={x.line_key}>
                            {i > 0 && ", "}
                            <Link className="link" href={`/admin/orders/${encodeURIComponent(x.order_id)}`}>
                              {x.order_id}
                            </Link>{" "}
                            ×{x.qty}
                          </span>
                        ))}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        );
      })}

      <Card title="Orders" note={list.orders.length ? "Oldest first. Ship each order to the address shown." : undefined}>
        {list.orders.length === 0 && <p className="muted">Nothing to order right now.</p>}
        {list.orders.map((o) => {
          const to = address(o);
          return (
            <div key={o.id} className="table-scroll" style={{ marginBottom: 24 }}>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 16, justifyContent: "space-between", alignItems: "flex-start", marginBottom: 8 }}>
                <div>
                  <Link className="link" href={`/admin/orders/${encodeURIComponent(o.id)}`}>
                    <strong>{o.id}</strong>
                  </Link>{" "}
                  <Tag kind={orderStatusKind(o.status)}>{o.status}</Tag>
                  <p className="muted small">
                    {o.board || "No board name"} · placed {date(o.placed_at)} · paid {cents(o.paid_cents)} · {o.customer.name || o.customer.id}
                    {o.customer.email && ` (${o.customer.email})`}
                  </p>
                </div>
                <div className="small">
                  {to.length ? to.map((l, i) => <div key={i}>{l}</div>) : <span className="muted">No delivery address on file{o.destination ? ` · ships to ${countryName(o.destination)}` : ""}</span>}
                </div>
                <button className="btn-s" aria-busy={busy === o.id} disabled={busy !== null} onClick={() => markOrdered(o)}>
                  {busy === o.id ? "Saving…" : "Mark ordered"}
                </button>
              </div>
              <table>
                <thead>
                  <tr>
                    <th>Supplier</th>
                    <th>Supplier part</th>
                    <th>MPN</th>
                    <th className="num">Qty</th>
                    <th className="num">Unit</th>
                    <th>Line</th>
                  </tr>
                </thead>
                <tbody>
                  {o.lines.map((l) => (
                    <tr key={l.key}>
                      <td>{l.supplier}</td>
                      <td>
                        {l.source_url ? (
                          <a className="link" href={l.source_url} target="_blank" rel="noreferrer">
                            {l.supplier_pn || l.mpn}
                          </a>
                        ) : (
                          l.supplier_pn || l.mpn
                        )}
                        {l.part && <span className="sub">{l.part}</span>}
                      </td>
                      <td>{l.mpn}</td>
                      <td className="num">{l.qty}</td>
                      <td className="num">{eur(l.unit_price_eur)}</td>
                      <td>
                        {l.status}
                        {l.detail && <span className="sub">{l.detail}</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        })}
      </Card>
      <p className="muted small">As of {dateTime(Date.parse(list.generatedAt))}</p>
    </>
  );
}
