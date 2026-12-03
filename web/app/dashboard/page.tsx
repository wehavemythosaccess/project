"use client";

import Link from "next/link";
import { useDashboard } from "@/components/dashboard/store";
import { Card, ColumnChart, OrdersTable, PageHead, Stat, Tag, day, eur, pct } from "@/components/dashboard/ui";
import { WEEKS, byWeek, economics, lineStatus, lineTotal, rescueCost, weeklySpend } from "@/lib/orders";

export default function Overview() {
  const { now, orders, late, money, rescue, advice, settings } = useDashboard();
  const lines = orders.flatMap((o) => o.lines);
  const open = orders.filter((o) => o.lines.some((l) => lineStatus(l, o, now) !== "delivered")).length;
  const onTime = lines.filter((l) => l.delayDays === 0).length / (lines.length || 1);
  const weeks = weeklySpend(orders, now);
  const grouped = byWeek(orders, now);
  const onTimeByWeek = grouped.map((week) => {
    const all = week.flatMap((o) => o.lines);
    return all.filter((l) => l.delayDays === 0).length / (all.length || 1);
  });
  const netByWeek = grouped.map((week) => economics(week, settings).net);

  return (
    <>
      <PageHead title="Overview" note={`Last ${WEEKS} weeks · ${orders.length} orders · ${lines.length} lines`} />
      <div className="stats">
        <Stat label="Open orders" value={String(open)} note={`of ${orders.length}`} />
        <Stat label="Lines tracked late" value={String(late.length)} tone={late.length ? "bad" : undefined} note="not yet rescued" />
        <Stat label="On-time lines" value={pct(onTime)} note="kept the promised date" series={onTimeByWeek} />
        <Stat label="Order volume" value={eur(money.volume)} note={`${WEEKS} weeks`} series={weeks.map((w) => w.value)} />
        <Stat label="Net margin" value={eur(money.net)} tone={money.net < 0 ? "bad" : "good"} note="margin minus rescue costs" series={netByWeek} />
      </div>

      <div className="grid-2">
        <Card title="Order volume per week" note="Week starting on the date shown">
          <ColumnChart
            columns={weeks.map((w) => ({
              label: day(w.start),
              value: w.value,
              tip: `${eur(w.value)} in ${w.orders} orders`,
            }))}
          />
        </Card>
        <Card
          title="Needs attention"
          note={late.length ? `${late.length} lines are tracked late` : "Nothing is late"}
          action={<Link className="link" href="/dashboard/tracking">Open tracking</Link>}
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

      <Card
        title="Latest orders"
        action={<Link className="link" href="/dashboard/orders">All orders</Link>}
      >
        <OrdersTable orders={orders.slice(0, 6)} now={now} />
      </Card>

      {advice.length > 0 && (
        <p className="muted">
          {advice.length} pieces of supplier advice are ready in{" "}
          <Link className="link" href="/dashboard/insights">Insights</Link>.
        </p>
      )}
    </>
  );
}
