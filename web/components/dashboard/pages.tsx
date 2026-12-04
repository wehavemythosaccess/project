"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import {
  DAY,
  RESCUE_FEE,
  RESCUE_PREMIUM,
  WEEKS,
  byWeek,
  economics,
  isOpen,
  lineStatus,
  lineTotal,
  rescueCost,
  spendBy,
  weeklySpend,
} from "@/lib/orders";
import SupplierReport from "./SupplierReport";
import { useDashboard } from "./store";
import { BarList, Card, ColumnChart, OrdersTable, PageHead, Stat, Tag, bucketRows, day, eur, pct } from "./ui";

// The control center pages shared by /admin (real orders) and /example (fictional ones).
// Each reads the provider in store.tsx; links stay under the provider's base path.

const share = (part: number, whole: number) => (whole ? part / whole : 1);

export function OverviewPage() {
  const { source, base, now, counted, orders, late, money, rescue, advice, settings, basis } = useDashboard();
  const lines = counted.flatMap((o) => o.lines);
  const open = counted.filter((o) => o.lines.some((l) => isOpen(lineStatus(l, o, now)))).length;
  const onTime = share(lines.filter((l) => l.delayDays === 0).length, lines.length);
  const weeks = weeklySpend(counted, now);
  const grouped = byWeek(counted, now);
  const onTimeByWeek = grouped.map((week) => {
    const all = week.flatMap((o) => o.lines);
    return share(all.filter((l) => l.delayDays === 0).length, all.length);
  });
  const netByWeek = grouped.map((week) => economics(week, settings).net);
  const unpaid = orders.length - counted.length;
  const detail = source === "admin" ? (o: { id: string }) => `/admin/orders/${encodeURIComponent(o.id)}` : undefined;

  return (
    <>
      <PageHead title="Overview" note={`${counted.length} orders · ${lines.length} lines. ${basis}`} />
      <div className="stats">
        <Stat label="Open orders" value={String(open)} note={`of ${counted.length}${source === "admin" && unpaid ? ` · ${unpaid} not paid` : ""}`} />
        <Stat label="Lines tracked late" value={String(late.length)} tone={late.length ? "bad" : undefined} note="not yet rescued" />
        <Stat label="On-time lines" value={lines.length ? pct(onTime) : "–"} note="kept the promised date" series={onTimeByWeek} />
        <Stat label="Order volume" value={eur(money.volume)} note={`per week, last ${WEEKS} weeks`} series={weeks.map((w) => w.value)} />
        <Stat label="Net margin" value={eur(money.net)} tone={money.net < 0 ? "bad" : money.net > 0 ? "good" : undefined} note="margin minus rescue costs" series={netByWeek} />
      </div>

      <div className="grid-2">
        <Card title="Order volume per week" note="Week starting on the date shown">
          <ColumnChart columns={weeks.map((w) => ({ label: day(w.start), value: w.value, tip: `${eur(w.value)} in ${w.orders} orders` }))} />
        </Card>
        <Card
          title="Needs attention"
          note={late.length ? `${late.length} lines are tracked late` : "Nothing is late"}
          action={<Link className="link" href={`${base}/tracking`}>Open tracking</Link>}
        >
          <ul className="queue">
            {late.slice(0, 5).map(({ key, order, line }) => (
              <li key={key}>
                <div>
                  <strong>{line.part}</strong> <Tag kind="late">+{line.delayDays} d</Tag>
                  <p className="muted small">
                    {order.id} · {order.customer} · {line.supplier}
                  </p>
                </div>
                <button className="btn-s" onClick={() => rescue([key])} title={`Line value ${eur(lineTotal(line))}`}>
                  Rescue · {eur(rescueCost(line))}
                </button>
              </li>
            ))}
            {late.length === 0 && <li className="muted">Every open line is on track.</li>}
          </ul>
        </Card>
      </div>

      <Card title="Latest orders" action={<Link className="link" href={`${base}/orders`}>All orders</Link>}>
        <OrdersTable orders={orders.slice(0, 6)} now={now} detail={detail} />
      </Card>

      {advice.length > 0 && (
        <p className="muted">
          {advice.length} pieces of supplier advice are ready under{" "}
          <Link className="link" href={`${base}/insights`}>
            Advice
          </Link>
          .
        </p>
      )}
    </>
  );
}

const FILTERS = ["All", "Late", "In transit", "Delivered", "Not paid"] as const;
type Filter = (typeof FILTERS)[number];

export function OrdersPage() {
  const { source, now, orders, query, setQuery } = useDashboard();
  const [filter, setFilter] = useState<Filter>("All");
  const filters = FILTERS.filter((f) => source === "admin" || f !== "Not paid");

  const visible = orders.filter((order) => {
    const statuses = order.lines.map((l) => lineStatus(l, order, now));
    const transit = statuses.some(isOpen);
    const matchesFilter =
      filter === "Late"
        ? statuses.includes("late")
        : filter === "In transit"
          ? transit
          : filter === "Delivered"
            ? statuses.length > 0 && statuses.every((s) => s === "delivered" || s === "rescued")
            : filter === "Not paid"
              ? !["paid", "ordering", "ordered"].includes(order.status ?? "")
              : true;
    const text = `${order.id} ${order.customer} ${order.board} ${order.status ?? ""} ${order.lines.map((l) => `${l.part} ${l.supplier}`).join(" ")}`;
    return matchesFilter && text.toLowerCase().includes(query.trim().toLowerCase());
  });

  return (
    <>
      <PageHead
        title="Orders"
        note={`${visible.length} of ${orders.length} orders · ${source === "admin" ? "open an order for its lines, events and payment" : "click a row for its lines"}`}
      />
      <div className="toolbar">
        <div className="seg" role="tablist" aria-label="Filter orders">
          {filters.map((f) => (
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
        {orders.length === 0 ? (
          <p className="muted">No orders yet.</p>
        ) : (
          <OrdersTable orders={visible} now={now} detail={source === "admin" ? (o) => `/admin/orders/${encodeURIComponent(o.id)}` : undefined} />
        )}
      </Card>
    </>
  );
}

export function TrackingPage() {
  const { source, base, counted, late, settings, rescue } = useDashboard();
  const rescued = counted.flatMap((o) => o.lines).filter((l) => l.rescued);
  const byRule = late.filter(({ line }) => line.delayDays >= settings.autoRescueDays);
  const ruleCost = byRule.reduce((sum, { line }) => sum + rescueCost(line), 0);

  return (
    <>
      <PageHead
        title="Tracking"
        note={
          source === "admin"
            ? "Lines of paid orders past their promised date (order date plus quoted lead time) that have not arrived"
            : "Lines that tracking shows will miss their promised date"
        }
      />
      <div className="stats">
        <Stat label="Tracked late" value={String(late.length)} tone={late.length ? "bad" : undefined} note="open, not rescued" />
        <Stat label="Value at risk" value={eur(late.reduce((s, { line }) => s + lineTotal(line), 0))} note="of the late lines" />
        <Stat label="Rescued so far" value={String(rescued.length)} note={`${eur(rescued.reduce((s, l) => s + rescueCost(l), 0))} in express reorders`} />
      </div>

      <Card
        title="Rescue rule"
        note={`Reorder by express every line tracked ${settings.autoRescueDays} or more days late.${source === "admin" ? " Change the threshold under System." : ""}`}
        action={
          <button className="btn" disabled={byRule.length === 0} onClick={() => rescue(byRule.map((l) => l.key))}>
            {byRule.length ? `Rescue ${byRule.length} lines · ${eur(ruleCost)}` : "Nothing matches the rule"}
          </button>
        }
      >
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Part</th>
                <th>Order</th>
                <th>Supplier</th>
                <th>Promised</th>
                <th>Delay</th>
                <th className="num">Line value</th>
                <th className="num">Rescue cost</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {late.map(({ key, order, line }) => (
                <tr key={key}>
                  <td>
                    <strong>{line.part}</strong>
                    <span className="sub">× {line.qty}</span>
                  </td>
                  <td>
                    {source === "admin" ? (
                      <Link className="link" href={`${base}/orders/${encodeURIComponent(order.id)}`}>
                        {order.id}
                      </Link>
                    ) : (
                      order.id
                    )}
                    <span className="sub">{order.customer}</span>
                  </td>
                  <td>
                    {line.supplier}
                    {(line.origin || line.carrier) && <span className="sub">{[line.origin, line.carrier].filter(Boolean).join(" · ")}</span>}
                  </td>
                  <td>{day(order.placedAt + line.leadDays * DAY)}</td>
                  <td>
                    <Tag kind="late">+{line.delayDays} d</Tag>
                  </td>
                  <td className="num">{eur(lineTotal(line))}</td>
                  <td className="num">{eur(rescueCost(line))}</td>
                  <td className="num">
                    <button className="btn-s" onClick={() => rescue([key])}>
                      Rescue
                    </button>
                  </td>
                </tr>
              ))}
              {late.length === 0 && (
                <tr>
                  <td colSpan={8} className="muted">
                    Every open line is on track.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </Card>
      <p className="muted small">
        {source === "admin"
          ? "A rescue is recorded with the order in the backend. The express reorder itself is placed by the team."
          : "Example data: a rescue here changes nothing real and is gone when the page reloads."}
      </p>
    </>
  );
}

export function SpendingPage() {
  const { now, counted, money, settings, basis } = useDashboard();
  const weeks = weeklySpend(counted, now);

  return (
    <>
      <PageHead title="Spending" note={basis} />
      <div className="stats">
        <Stat label="Order volume" value={eur(money.volume)} note="what customers ordered" />
        <Stat label="Sourcery margin" value={eur(money.margin)} note={`${settings.marginPct}% of volume`} />
        <Stat label="Rescue costs" value={eur(money.rescueCost)} tone={money.rescueCost ? "bad" : undefined} note="express reorders we pay for" />
        <Stat label="Net" value={eur(money.net)} tone={money.net < 0 ? "bad" : money.net > 0 ? "good" : undefined} note="margin minus rescue costs" />
      </div>

      <Card title="Order volume per week" note={`Last ${WEEKS} weeks, week starting on the date shown`}>
        <ColumnChart columns={weeks.map((w) => ({ label: day(w.start), value: w.value, tip: `${eur(w.value)} in ${w.orders} orders` }))} />
      </Card>

      {counted.length === 0 ? (
        <Card>
          <p className="muted">No paid orders yet, so there is nothing to break down.</p>
        </Card>
      ) : (
        <div className="grid-2">
          <Card title="By supplier">
            <BarList rows={bucketRows(spendBy(counted, (_, l) => l.supplier))} format={eur} />
          </Card>
          <Card title="By customer">
            <BarList rows={bucketRows(spendBy(counted, (o) => o.customer))} format={eur} />
          </Card>
          <Card title="By part category">
            <BarList rows={bucketRows(spendBy(counted, (_, l) => l.category))} format={eur} />
          </Card>
          <Card title="By priority" note="What customers chose at checkout">
            <BarList rows={bucketRows(spendBy(counted, (o) => (o.mode ? o.mode[0].toUpperCase() + o.mode.slice(1) : "")))} format={eur} />
          </Card>
        </div>
      )}
      <p className="muted small">
        Margin uses the rate set under System. Rescue costs assume Sourcery pays for express reorders under the delivery
        guarantee: {Math.round(RESCUE_PREMIUM * 100)}% over the line value plus {eur(RESCUE_FEE)} courier per line.
      </p>
    </>
  );
}

export function SuppliersPage() {
  const { stats, settings, basis } = useDashboard();
  // The open report lives in the URL hash (#LCSC), so a report can be linked and Back closes it.
  const [open, setOpen] = useState("");
  useEffect(() => {
    const read = () => setOpen(decodeURIComponent(window.location.hash.slice(1)));
    read();
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, []);
  const show = (supplier: string) => {
    window.location.hash = encodeURIComponent(supplier);
    window.scrollTo({ top: 0 });
  };

  if (open) {
    return (
      <SupplierReport
        supplier={open}
        onClose={() => {
          history.pushState(null, "", window.location.pathname);
          setOpen("");
        }}
      />
    );
  }

  return (
    <>
      <PageHead title="Suppliers" note={`On-time target: ${settings.onTimeTarget}% of lines. ${basis}`} />
      {stats.length === 0 ? (
        <Card>
          <p className="muted">No paid order lines yet, so no supplier can be rated.</p>
        </Card>
      ) : (
        <>
          <Card title="On-time share" note="Share of lines delivered on the promised date">
            <BarList
              max={1}
              format={pct}
              rows={stats.map((s) => ({
                name: s.supplier,
                sub: s.origin,
                value: s.onTime,
                tip: `${s.lines - s.lateLines} of ${s.lines} lines on time · ${s.lateLines} late`,
              }))}
            />
          </Card>
          <Card title="Performance" note="Open a supplier for the consulting report">
            <div className="table-scroll">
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
                    <th className="num">Rescue cost</th>
                    <th className="num">Spend</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {stats.map((s) => (
                    <tr key={s.supplier} className="clickable" onClick={() => show(s.supplier)}>
                      <td>
                        <strong>{s.supplier}</strong>
                      </td>
                      <td>{s.origin || "–"}</td>
                      <td className="num">{s.lines}</td>
                      <td className="num">{pct(s.onTime)}</td>
                      <td className="num">{s.lateLines}</td>
                      <td className="num">{s.avgLeadDays.toFixed(1)} d</td>
                      <td className="num">{s.lateLines ? `${s.avgDelayDays.toFixed(1)} d` : "–"}</td>
                      <td className="num">{s.rescuedLines}</td>
                      <td className="num">{eur(s.rescueSpend)}</td>
                      <td className="num">{eur(s.spend)}</td>
                      <td>
                        <button className="link" onClick={() => show(s.supplier)}>
                          Open report
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        </>
      )}
    </>
  );
}

export function AdvicePage() {
  const { source, advice, settings, basis } = useDashboard();
  return (
    <>
      <PageHead title="Advice" note={`Advice to pass on to suppliers, derived by fixed rules from the order data. ${basis}`} />
      <ul className="advice">
        {advice.map((a) => (
          <li key={a.supplier + a.title} className="card">
            <p>
              <strong>{a.supplier}</strong> <Tag kind={a.kind}>{a.kind === "fix" ? "Fix" : "Opportunity"}</Tag>
            </p>
            <h2>{a.title}</h2>
            <p className="muted">{a.evidence}</p>
            <p>{a.action}</p>
            <p className="muted small">
              Estimated {eur(a.value)}: {a.basis}
            </p>
          </li>
        ))}
        {advice.length === 0 && <li className="card muted">No advice: no supplier with enough lines is off target.</li>}
      </ul>
      <p className="muted small">
        Rules: a supplier under {settings.onTimeTarget}% on time, or whose late lines were reordered by express, is told to
        quote longer dates; one that is five or more days slower than the fastest gets a hub suggestion; one at 95% on time
        and within two days of the fastest is offered the rescue orders. Suppliers with fewer than {settings.minLines} lines
        are skipped.
        {source === "admin" && (
          <>
            {" "}
            Thresholds are set under{" "}
            <Link className="link" href="/admin/system">
              System
            </Link>
            .
          </>
        )}
      </p>
    </>
  );
}
