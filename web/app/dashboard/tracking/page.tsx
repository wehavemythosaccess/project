"use client";

import { useDashboard } from "@/components/dashboard/store";
import { Card, PageHead, Stat, Tag, day, eur } from "@/components/dashboard/ui";
import { DAY, lineTotal, rescueCost } from "@/lib/orders";

export default function Tracking() {
  const { orders, late, settings, rescue } = useDashboard();
  const rescued = orders.flatMap((o) => o.lines).filter((l) => l.rescued);
  const byRule = late.filter(({ line }) => line.delayDays >= settings.autoRescueDays);
  const ruleCost = byRule.reduce((sum, { line }) => sum + rescueCost(line), 0);

  return (
    <>
      <PageHead title="Tracking" note="Lines that tracking shows will miss their promised date" />
      <div className="stats">
        <Stat label="Tracked late" value={String(late.length)} tone={late.length ? "bad" : undefined} note="open, not rescued" />
        <Stat label="Value at risk" value={eur(late.reduce((s, { line }) => s + lineTotal(line), 0))} note="of the late lines" />
        <Stat label="Rescued so far" value={String(rescued.length)} note={`${eur(rescued.reduce((s, l) => s + rescueCost(l), 0))} in express reorders`} />
      </div>

      <Card
        title="Rescue rule"
        note={`Reorder by express every line tracked ${settings.autoRescueDays} or more days late. Change the threshold under System.`}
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
                <th>Tracked delay</th>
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
                    {order.id}
                    <span className="sub">{order.customer}</span>
                  </td>
                  <td>
                    {line.supplier}
                    <span className="sub">
                      {line.origin} · {line.carrier}
                    </span>
                  </td>
                  <td>{day(order.placedAt + line.leadDays * DAY)}</td>
                  <td>
                    <Tag kind="late">+{line.delayDays} d</Tag>
                  </td>
                  <td className="num">{eur(lineTotal(line))}</td>
                  <td className="num">{eur(rescueCost(line))}</td>
                  <td className="num">
                    <button className="btn-s" onClick={() => rescue([key])}>
                      Rescue via Mouser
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
        A rescue here is recorded in this browser only. It does not place a real order with Mouser yet.
      </p>
    </>
  );
}
