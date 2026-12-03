"use client";

import { useDashboard } from "@/components/dashboard/store";
import { BarList, Card, PageHead, eur, pct } from "@/components/dashboard/ui";

export default function Suppliers() {
  const { stats, settings } = useDashboard();
  return (
    <>
      <PageHead title="Suppliers" note={`On-time target: ${settings.onTimeTarget}% of lines`} />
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
      <Card title="Performance">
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
              </tr>
            </thead>
            <tbody>
              {stats.map((s) => (
                <tr key={s.supplier}>
                  <td>
                    <strong>{s.supplier}</strong>
                  </td>
                  <td>{s.origin}</td>
                  <td className="num">{s.lines}</td>
                  <td className="num">{pct(s.onTime)}</td>
                  <td className="num">{s.lateLines}</td>
                  <td className="num">{s.avgLeadDays.toFixed(1)} d</td>
                  <td className="num">{s.lateLines ? `${s.avgDelayDays.toFixed(1)} d` : "–"}</td>
                  <td className="num">{s.rescuedLines}</td>
                  <td className="num">{eur(s.rescueSpend)}</td>
                  <td className="num">{eur(s.spend)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </>
  );
}
