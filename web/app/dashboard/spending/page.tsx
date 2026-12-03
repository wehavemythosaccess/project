"use client";

import { useDashboard } from "@/components/dashboard/store";
import { BarList, Card, ColumnChart, PageHead, Stat, bucketRows, day, eur } from "@/components/dashboard/ui";
import { WEEKS, spendBy, weeklySpend } from "@/lib/orders";

export default function Spending() {
  const { now, orders, money, settings } = useDashboard();
  const weeks = weeklySpend(orders, now);

  return (
    <>
      <PageHead title="Spending" note={`Last ${WEEKS} weeks`} />
      <div className="stats">
        <Stat label="Order volume" value={eur(money.volume)} note="what customers ordered" />
        <Stat label="Sourcery margin" value={eur(money.margin)} note={`${settings.marginPct}% of volume`} />
        <Stat label="Rescue costs" value={eur(money.rescueCost)} tone={money.rescueCost ? "bad" : undefined} note="express reorders we pay for" />
        <Stat label="Net" value={eur(money.net)} tone={money.net < 0 ? "bad" : "good"} note="margin minus rescue costs" />
      </div>

      <Card title="Order volume per week" note="Week starting on the date shown">
        <ColumnChart
          columns={weeks.map((w) => ({ label: day(w.start), value: w.value, tip: `${eur(w.value)} in ${w.orders} orders` }))}
        />
      </Card>

      <div className="grid-2">
        <Card title="By supplier">
          <BarList rows={bucketRows(spendBy(orders, (_, l) => l.supplier))} format={eur} />
        </Card>
        <Card title="By customer">
          <BarList rows={bucketRows(spendBy(orders, (o) => o.customer))} format={eur} />
        </Card>
        <Card title="By part category">
          <BarList rows={bucketRows(spendBy(orders, (_, l) => l.category))} format={eur} />
        </Card>
        <Card title="By priority" note="What customers chose at checkout">
          <BarList rows={bucketRows(spendBy(orders, (o) => o.mode[0].toUpperCase() + o.mode.slice(1)))} format={eur} />
        </Card>
      </div>
      <p className="muted small">
        Margin uses the rate set under System. Rescue costs assume Sourcery pays for express reorders under the
        delivery guarantee: 38% over the line value plus €18 courier per line.
      </p>
    </>
  );
}
