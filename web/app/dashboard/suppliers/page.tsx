"use client";

import { useEffect, useState } from "react";
import SupplierReport from "@/components/dashboard/SupplierReport";
import { useDashboard } from "@/components/dashboard/store";
import { BarList, Card, PageHead, eur, pct } from "@/components/dashboard/ui";
import "./report.css";

export default function Suppliers() {
  const { stats, settings } = useDashboard();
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
                  <td>{s.origin}</td>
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
  );
}
