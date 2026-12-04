"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import FindAlternatives from "@/components/FindAlternatives";
import PartDetail from "@/components/order/PartDetail";
import { Card, Empty, PageHead, Pending, Tag, ms, useApi } from "@/components/workspace/ui";
import type { ComponentRow, ComponentUse } from "@/lib/components";
import { altEligibleIds, altSearching, requestAlternatives } from "@/lib/sourcer/alternatives";
import { dateTime, eur } from "@/lib/format";
import "../../landing.css";
import "../order/order.css";
import "./components.css";

// Every component the customer has sourced, across their runs (GET /api/components). A row opens
// the part's detail panel (the one of /dashboard/order) and starts a fresh risk analysis there; the
// last stored analysis shows until the new one is in. The search box doubles as "Look up an MPN": a
// part that is in no listed run opens the same panel without a run (GET /api/part-risk?val=), also
// from the deep link /dashboard/components?mpn=<MPN>. Each row names the uploads it came from: a
// schematic (opened at /dashboard/schematic?upload=<id>) or a board run (/dashboard/order?run=<id>).

const ago = (iso?: string) => {
  const t = ms(iso);
  if (!t) return null;
  const h = (Date.now() - t) / 3_600_000;
  if (h < 1) return `${Math.max(1, Math.round(h * 60))} min ago`;
  if (h < 48) return `${Math.round(h)} h ago`;
  return `${Math.round(h / 24)} days ago`;
};

/** An MPN as typed: trimmed, single spaces, at most 120 characters (as the part-risk API takes it). */
const normMpn = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, 120);
/** As lib/riskStore.ts `componentKey`. */
const keyOf = (s: string) => normMpn(s).toLowerCase();
/** Worth an analysis: at least two characters, one of them a letter or digit. */
const validMpn = (s: string) => s.length >= 2 && /[a-z0-9]/i.test(s);

const RISK: Record<string, "fix" | "rescued" | "on"> = { high: "fix", medium: "rescued", low: "on" };

/** Where a use links to and what it is called: its upload when it has one, else its run. */
function useLink(u: ComponentUse): { href: string; label: string } {
  if (u.upload?.kind === "schematic") return { href: `/dashboard/schematic?upload=${encodeURIComponent(u.upload.id)}`, label: `Schematic · ${u.upload.name}` };
  const href = `/dashboard/order?run=${encodeURIComponent(u.runId)}`;
  if (u.upload) return { href, label: `Board · ${u.upload.name}` };
  return { href, label: u.bom || u.runId };
}

const SOURCES = ["All", "Board", "Schematic"] as const;
type Source = (typeof SOURCES)[number];
/** Schematic: some use is a schematic upload's. Board: some use is a board run (with or without an upload). */
const fromSource = (c: ComponentRow, source: Source) =>
  source === "All" || c.uses.some((u) => (u.upload?.kind === "schematic") === (source === "Schematic"));

export default function Components() {
  const [loaded, reload] = useApi<{ components: ComponentRow[]; runs: number; skipped: number }>("/api/components");
  const [query, setQuery] = useState("");
  const [source, setSource] = useState<Source>("All");
  const [open, setOpen] = useState<ComponentRow | null>(null);
  /** An MPN in no listed component, opened without a run. */
  const [lookup, setLookup] = useState<string | null>(null);
  const mpn = normMpn(query);
  const components = loaded.state === "ok" ? loaded.data.components : [];
  const listed = (term: string) => {
    const k = keyOf(term);
    return components.find((c) => c.key === k || keyOf(c.part) === k);
  };
  const exact = mpn ? listed(mpn) : undefined;
  const openMpn = (term: string) => {
    const n = normMpn(term);
    if (!validMpn(n)) return;
    const row = listed(n);
    if (row) setOpen(row);
    else setLookup(n);
  };

  // Deep link ?mpn=<MPN>: once, after the list has loaded (or failed to).
  const linked = useRef(false);
  useEffect(() => {
    if (linked.current || loaded.state === "loading") return;
    linked.current = true;
    const m = new URLSearchParams(window.location.search).get("mpn");
    if (m) {
      setQuery(normMpn(m));
      openMpn(m);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded.state]);

  // "Find alternatives for all parts": one request per run, for the run's lines shown here that have none.
  const findAll = async () => {
    const byRun = new Map<string, ComponentRow[]>();
    for (const c of components) if (c.progress.altEligible) byRun.set(c.runId, [...(byRun.get(c.runId) ?? []), c]);
    let error: string | null = null;
    for (const [runId, rs] of byRun) error = (await requestAlternatives(runId, altEligibleIds(rs.map((c) => c.progress)))) ?? error;
    reload();
    return error;
  };
  // While alternatives are searched, the list is read again every 15 s.
  const searching = components.some((c) => altSearching(c.progress));
  useEffect(() => {
    if (!searching) return;
    const timer = setInterval(reload, 15_000);
    return () => clearInterval(timer);
  }, [searching, reload]);

  // The Board / Schematic filter shows once some component came from a schematic.
  const schematics = components.some((c) => c.uses.some((u) => u.upload?.kind === "schematic"));
  const shown = schematics ? source : "All";

  const rows = useMemo(() => {
    if (loaded.state !== "ok") return [];
    const q = query.trim().toLowerCase();
    const listed = loaded.data.components.filter((c) => fromSource(c, shown));
    if (!q) return listed;
    return listed.filter((c) =>
      [c.mpn, c.part, c.progress.manufacturer, c.progress.function, c.description, ...c.uses.flatMap((u) => [u.bom, u.upload?.name])]
        .filter(Boolean)
        .some((s) => s!.toLowerCase().includes(q)),
    );
  }, [loaded, query, shown]);

  return (
    <>
      <PageHead title="Components" note="Every part you have sourced, with its latest offers. Open one for its offers and a risk analysis.">
        <form
          className="cmp-lookup"
          role="search"
          onSubmit={(e) => {
            e.preventDefault();
            openMpn(query);
          }}
        >
          <input
            className="cmp-search"
            type="search"
            placeholder="Search, or look up an MPN"
            aria-label="Search components or look up an MPN"
            maxLength={200}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {validMpn(mpn) && !exact && (
            <button className="btn-s" type="submit">
              Analyze {mpn}
            </button>
          )}
        </form>
        {schematics && (
          <div className="seg" role="tablist" aria-label="Filter components by upload">
            {SOURCES.map((s) => (
              <button key={s} type="button" role="tab" aria-selected={shown === s} onClick={() => setSource(s)}>
                {s}
              </button>
            ))}
          </div>
        )}
        {components.length > 0 && <FindAlternatives className="btn-s" lines={components.map((c) => c.progress)} onFind={findAll} />}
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
                    <th className="cmp-part">Part</th>
                    <th>Lifecycle</th>
                    <th className="ws-num">Best price</th>
                    <th className="ws-num">Stock</th>
                    <th>Used in</th>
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
                      <td className="cmp-part">
                        <strong className="ws-mono">{c.mpn}</strong>
                        <span className="sub">{[c.progress.manufacturer, c.progress.function ?? c.description].filter(Boolean).join(" · ") || c.part}</span>
                        {altSearching(c.progress) && <span className="sub">Searching alternatives…</span>}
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
                        {c.uses.slice(0, 3).map((u) => {
                          const { href, label } = useLink(u);
                          return (
                            <span key={u.runId} className="cmp-use">
                              <Link
                                className="cmp-run"
                                href={href}
                                onClick={(e) => e.stopPropagation()}
                                title={u.upload?.kind === "schematic" ? `Open the schematic ${u.upload.name}` : `Open the run of ${dateTime(ms(u.at))}`}
                              >
                                {label}
                              </Link>
                              {u.pick && (
                                <span className="cmp-pick" title="Chosen in the part chat">
                                  chat pick
                                </span>
                              )}
                            </span>
                          );
                        })}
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
                        {query ? <>No component matches “{query}”.</> : `No component from a ${shown.toLowerCase()} upload.`}{" "}
                        {validMpn(mpn) && (
                          <button className="btn-s" type="button" onClick={() => openMpn(mpn)}>
                            Analyze {mpn}
                          </button>
                        )}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty text="No components yet. They show up here once a sourcing run has finished; until then, look up any MPN above." />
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
              fit={open.fit}
              autoRun
              onClose={() => {
                setOpen(null);
                reload();
              }}
            />
          </div>
        </div>
      )}
      {lookup && (
        <div className="pro order-demo cmp-host">
          <div className="demo cmp-host">
            <PartDetail
              key={`mpn:${keyOf(lookup)}`}
              line={{ id: `mpn:${keyOf(lookup)}`, val: lookup, pkg: "", category: "Part", refs: [], qty: 1 }}
              lookup
              autoRun
              onClose={() => {
                setLookup(null);
                reload();
              }}
            />
          </div>
        </div>
      )}
    </>
  );
}
