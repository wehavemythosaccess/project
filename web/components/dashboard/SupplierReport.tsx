"use client";

import { useMemo, useState } from "react";
import { WEEKS } from "@/lib/orders";
import { reportText, supplierReport } from "@/lib/report";
import { useDashboard } from "./store";
import { BarList, Card, Stat, Tag, bucketRows, day, eur, pct } from "./ui";

/** The consulting report for one supplier: where they stand, what it costs them, what to change. */
export default function SupplierReport({ supplier, onClose }: { supplier: string; onClose: () => void }) {
  const { orders, stats, settings, now } = useDashboard();
  const report = useMemo(() => supplierReport(orders, stats, settings, supplier, now), [orders, stats, settings, supplier, now]);
  const [copied, setCopied] = useState(false);

  if (!report) {
    return (
      <>
        <button className="link" onClick={onClose}>
          ← All suppliers
        </button>
        <p className="muted">No order lines for “{supplier}” in this data.</p>
      </>
    );
  }

  const s = report.stats;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(reportText(report));
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div className="report">
      <button className="link report-back" onClick={onClose}>
        ← All suppliers
      </button>
      <header className="page-head">
        <div>
          <h1>{s.supplier} · consulting report</h1>
          <p className="muted">
            Ships from {s.origin} · {s.lines} order lines over the last {WEEKS} weeks · peers anonymous, customers by region
          </p>
        </div>
        <div className="report-actions">
          <button className="btn-s" onClick={copy}>
            {copied ? "Copied" : "Copy for supplier"}
          </button>
          <button className="btn-s" onClick={() => window.print()}>
            Print or save PDF
          </button>
        </div>
      </header>

      <div className="stats">
        <Stat
          label="On time"
          value={pct(s.onTime)}
          tone={s.onTime < settings.onTimeTarget / 100 ? "bad" : "good"}
          note={`Peer median ${pct(report.peerOnTime)} · rank ${report.rank} of ${report.of}`}
        />
        <Stat
          label="Average lead time"
          value={`${s.avgLeadDays.toFixed(1)} d`}
          note={`Peer median ${report.peerLeadDays.toFixed(1)} d · fastest ${report.fastestLeadDays.toFixed(1)} d`}
        />
        <Stat
          label="Late lines"
          value={String(s.lateLines)}
          tone={s.lateLines ? "bad" : "good"}
          note={s.lateLines ? `${s.rescuedLines} reordered elsewhere by express` : "Every date was kept"}
        />
        <Stat label="Order volume" value={eur(s.spend)} series={report.weekly} note={`Per week, last ${WEEKS} weeks`} />
        <Stat
          label="Value of our advice"
          value={eur(report.totalValue)}
          tone={report.totalValue ? "good" : undefined}
          note={`Estimate across ${report.recommendations.length} recommendation${report.recommendations.length === 1 ? "" : "s"}`}
        />
      </div>

      <Card title="What we recommend" note="Ordered by estimated value. Each estimate says how it was computed.">
        <ol className="recs">
          {report.recommendations.map((r, i) => (
            <li key={r.title} style={{ "--i": i } as React.CSSProperties}>
              <span className="rec-no">{i + 1}</span>
              <div>
                <p className="rec-title">
                  {r.title} <Tag kind={r.kind}>{r.kind === "fix" ? "Fix" : "Opportunity"}</Tag>
                </p>
                <p className="muted">{r.evidence}</p>
                <p>{r.action}</p>
              </div>
              <div className="rec-value">
                <strong>{eur(r.value)}</strong>
                <span className="muted small">{r.basis}</span>
              </div>
            </li>
          ))}
          {report.recommendations.length === 0 && (
            <li className="muted">Nothing to change: within target on every measure.</li>
          )}
        </ol>
      </Card>

      <div className="grid-2">
        <Card title="Against peers" note="Share of lines delivered on the promised date">
          <div className="barlist report-bench">
            {report.benchmark.map((b) => (
              <div key={b.name} className={`barlist-row${b.you ? " you" : ""}`} data-tip={`${b.lines} lines`}>
                <span className="barlist-name">{b.name}</span>
                <span className="barlist-track">
                  <span className="barlist-fill" style={{ width: `${b.onTime * 100}%` }} />
                </span>
                <span className="barlist-value">{pct(b.onTime)}</span>
              </div>
            ))}
          </div>
        </Card>
        <Card title="Where your orders go" note="Order volume by customer region">
          <BarList format={eur} rows={bucketRows(report.byRegion)} />
        </Card>
      </div>

      <Card title="What customers order from you" note="Order volume by part category">
        <BarList format={eur} rows={bucketRows(report.byCategory)} />
      </Card>

      <Card title="Slipped lines" note="Every line that missed its promised date, worst first">
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Order</th>
                <th>Placed</th>
                <th>Part</th>
                <th className="num">Qty</th>
                <th>Ship to</th>
                <th className="num">Late by</th>
                <th>Outcome</th>
                <th className="num">Line value</th>
                <th className="num">Rescue cost</th>
              </tr>
            </thead>
            <tbody>
              {report.slipped.map((l, i) => (
                <tr key={`${l.orderId}-${i}`}>
                  <td>
                    <strong>{l.orderId}</strong>
                  </td>
                  <td>{day(l.placedAt)}</td>
                  <td>{l.part}</td>
                  <td className="num">{l.qty}</td>
                  <td>{l.region}</td>
                  <td className="num">+{l.delayDays} d</td>
                  <td>{l.status === "delivered" ? <Tag kind="off">Arrived late</Tag> : <Tag kind={l.status} />}</td>
                  <td className="num">{eur(l.value)}</td>
                  <td className="num">{l.rescueCost ? eur(l.rescueCost) : "–"}</td>
                </tr>
              ))}
              {report.slipped.length === 0 && (
                <tr>
                  <td colSpan={9} className="muted">
                    No line missed its date.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </Card>

      <p className="muted small">
        Sample data. Estimates cover the period of the data and follow fixed rules: a late line counts as lost when the
        customer reordered it by express; a hub is suggested from a lead-time gap of five days; rescue orders are offered
        to suppliers at 95% on time or better.
      </p>
    </div>
  );
}
