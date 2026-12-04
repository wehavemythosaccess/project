"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import PartDetail from "@/components/order/PartDetail";
import { Card, Empty, PageHead, Pending, Tag, ms, useApi } from "@/components/workspace/ui";
import type { ComponentRow } from "@/lib/components";
import { dateTime, eur } from "@/lib/format";
import "../../landing.css";
import "../order/order.css";
import "./components.css";

// Every component the customer has sourced, across their runs (GET /api/components). A row opens
// the part's detail panel (the one of /dashboard/order) and starts a fresh risk analysis there; the
// last stored analysis shows until the new one is in.

const ago = (iso?: string) => {
  const t = ms(iso);
  if (!t) return null;
  const h = (Date.now() - t) / 3_600_000;
  if (h < 1) return `${Math.max(1, Math.round(h * 60))} min ago`;
  if (h < 48) return `${Math.round(h)} h ago`;
  return `${Math.round(h / 24)} days ago`;
};

const RISK: Record<string, "fix" | "rescued" | "on"> = { high: "fix", medium: "rescued", low: "on" };

export default function Components() {
  const [loaded, reload] = useApi<{ components: ComponentRow[]; runs: number; skipped: number }>("/api/components");
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<ComponentRow | null>(null);

  const rows = useMemo(() => {
    if (loaded.state !== "ok") return [];
    const q = query.trim().toLowerCase();
    if (!q) return loaded.data.components;
    return loaded.data.components.filter((c) =>
      [c.mpn, c.part, c.progress.manufacturer, c.progress.function, c.description, ...c.uses.map((u) => u.bom)]
        .filter(Boolean)
        .some((s) => s!.toLowerCase().includes(q)),
    );
  }, [loaded, query]);

  return (
    <>
      <PageHead title="Components" note="Every part you have sourced, with its latest offers. Open one for its offers and a risk analysis.">
        {loaded.state === "ok" && loaded.data.components.length > 0 && (
          <input
            className="cmp-search"
            type="search"
            placeholder="Search part, maker or board"
            aria-label="Search components"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        )}
      </PageHead>
      <Card
        note={
          loaded.state === "ok"
            ? `${loaded.data.components.length} components from ${loaded.data.runs} runs${loaded.data.skipped ? ` (${loaded.data.skipped} older runs not shown)` : ""}`
            : undefined
        }
      >
        <Pending loaded={loaded} />
        {loaded.state === "ok" &&
          (loaded.data.components.length ? (
            <div className="table-scroll">
              <table className="cmp-table">
                <thead>
                  <tr>
                    <th>Part</th>
                    <th>Lifecycle</th>
                    <th className="ws-num">Best price</th>
                    <th className="ws-num">Stock</th>
                    <th>Boards</th>
                    <th>Data from</th>
                    <th>Risk</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((c) => (
                    <tr
                      key={c.key}
                      className="clickable"
                      tabIndex={0}
                      aria-label={`Open ${c.mpn}`}
                      onClick={() => setOpen(c)}
                      onKeyDown={(e) => {
                        if (e.target !== e.currentTarget) return;
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          setOpen(c);
                        }
                      }}
                    >
                      <td>
                        <strong className="ws-mono">{c.mpn}</strong>
                        <span className="sub">{[c.progress.manufacturer, c.progress.function ?? c.description].filter(Boolean).join(" · ") || c.part}</span>
                      </td>
                      <td>{c.progress.lifecycle ? <span className="cap">{c.progress.lifecycle.replace(/_/g, " ").toLowerCase()}</span> : "–"}</td>
                      <td className="ws-num">
                        {c.best ? eur(c.best.unitPrice) : "–"}
                        {c.best && <span className="sub">{c.best.supplier}</span>}
                      </td>
                      <td className="ws-num">
                        {c.stock.toLocaleString("en")}
                        <span className="sub">
                          {c.sellers} {c.sellers === 1 ? "seller" : "sellers"} · {c.needQty} needed
                        </span>
                      </td>
                      <td>
                        {c.uses.slice(0, 3).map((u) => (
                          <Link
                            key={u.runId}
                            className="cmp-run"
                            href={`/dashboard/order?run=${encodeURIComponent(u.runId)}`}
                            onClick={(e) => e.stopPropagation()}
                            title={`Open the run of ${dateTime(ms(u.at))}`}
                          >
                            {u.bom || u.runId}
                          </Link>
                        ))}
                        {c.uses.length > 3 && <span className="sub">+{c.uses.length - 3} more</span>}
                      </td>
                      <td>
                        {ago(c.sourcedAt) ?? (c.cache ? "within 24 h of the run" : "–")}
                        <span className="sub">{c.cache ? `Line cache, run ${ago(c.uses[0].at)}` : "Queried live"}</span>
                      </td>
                      <td>
                        {c.risk ? (
                          <>
                            <Tag kind={RISK[c.risk.verdict] ?? "off"}>
                              <span className="cap">{c.risk.verdict}</span> · {c.risk.score}
                            </Tag>
                            <span className="sub">{ago(c.risk.at)}</span>
                          </>
                        ) : (
                          <span className="muted">Not analyzed</span>
                        )}
                      </td>
                    </tr>
                  ))}
                  {!rows.length && (
                    <tr>
                      <td colSpan={7} className="muted">
                        No component matches “{query}”.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty text="No components yet. They show up here once a sourcing run has finished." />
          ))}
      </Card>
      {open && (
        // The panel's styles live in order.css under .pro .order-demo .demo; these hosts render no box.
        <div className="pro order-demo cmp-host">
          <div className="demo cmp-host">
            <PartDetail
              key={open.key}
              line={{ id: open.key, val: open.part, pkg: "", category: open.progress.function ?? (open.kind === "generic" ? "Passive" : "Part"), refs: [], qty: open.needQty }}
              progress={open.progress}
              runId={open.runId}
              autoRun
              onClose={() => {
                setOpen(null);
                reload();
              }}
            />
          </div>
        </div>
      )}
    </>
  );
}
