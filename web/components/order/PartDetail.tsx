"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { LineFacts, PartRiskEvent, PartRiskRequest, PartRiskResult } from "@/lib/partRisk/types";
import type { BomLine, LineProgress, Mode, Offer } from "@/lib/types";
import type { FitPart } from "@/lib/fit";
import { FitDetails, ISSUES, VERDICT, checksOf, runCheck, watchChecks } from "../Alternatives";

// The detail view of one part on /dashboard/order: everything the run knows about it (identity,
// datasheet, every offer across sellers, replacements) and a risk analysis by an agent on Verda
// that searches the web and reads datasheets (POST /api/part-risk). Analyses live in a module
// store, so closing the dialog does not lose one that is still running. The server keeps the last
// result per customer and part, which GET /api/part-risk answers as `stored`: shown with its date.

interface Analysis {
  status: "running" | "done" | "error";
  step: number;
  of: number;
  label: string;
  /** When the current step started, for the eased fill between step events. */
  stepAt: number;
  startedAt: number;
  result?: PartRiskResult;
  error?: string;
  /** When the shown result was made. */
  doneAt?: number;
}

const analyses = new Map<string, Analysis>();
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
const set = (key: string, patch: Partial<Analysis>) => {
  const prev = analyses.get(key);
  analyses.set(key, { ...(prev as Analysis), ...patch });
  emit();
};

async function startAnalysis(key: string, body: PartRiskRequest) {
  const now = Date.now();
  const prev = analyses.get(key);
  if (prev?.status === "running") return; // one run per part at a time
  // The last result stays on screen until the new one replaces it.
  analyses.set(key, { status: "running", step: 0, of: 10, label: "Starting the analysis", stepAt: now, startedAt: now, result: prev?.result, doneAt: prev?.doneAt });
  emit();
  try {
    const res = await fetch("/api/part-risk", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok || !res.body) {
      const error = (await res.json().catch(() => null))?.error;
      throw new Error(typeof error === "string" ? error : `The analysis could not start (${res.status}).`);
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let nl: number;
      while ((nl = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line) continue;
        const event = JSON.parse(line) as PartRiskEvent;
        if (event.type === "step") set(key, { step: event.step, of: event.of, label: event.label, stepAt: Date.now() });
        else if (event.type === "result") set(key, { status: "done", result: event.result, step: analyses.get(key)!.of, doneAt: Date.now() });
        else if (event.type === "error") throw new Error(event.error);
      }
    }
    if (analyses.get(key)?.status === "running") throw new Error("The analysis stopped before it finished.");
  } catch (e) {
    set(key, { status: "error", error: e instanceof Error ? e.message : "The analysis failed." });
  }
}

/** 0..1: the steps done, plus an eased fill toward the next step so the bar never stalls. */
function fraction(a: Analysis, now: number): number {
  if (a.status === "done") return 1;
  const base = Math.max(0, a.step - 1) / a.of;
  const next = Math.max(1, a.step) / a.of;
  const ease = 1 - Math.exp(-(now - a.stepAt) / 12_000);
  return Math.min(0.98, base + (next - base) * 0.92 * ease);
}

const SEV_LABEL = { high: "High risk", medium: "Medium risk", low: "Low risk" } as const;
const fmt = (n: number | null | undefined, digits = 0) =>
  n == null ? "–" : n.toLocaleString("en", { maximumFractionDigits: digits, minimumFractionDigits: digits });
const price = (n: number | null, currency: string) => (n == null ? "–" : `${currency} ${n < 1 ? n.toFixed(4) : n.toFixed(2)}`);
const lifecycleClass = (lc?: string) => `lc lc-${(lc ?? "").toLowerCase()}`;

export default function PartDetail({
  line,
  progress,
  runId,
  plans,
  autoRun,
  lookup,
  fit,
  onClose,
}: {
  line: BomLine;
  progress?: LineProgress;
  runId?: string;
  /** The offer each pricing mode picked, shown when the run's full offer list cannot be read. */
  plans?: Partial<Record<Mode, Offer>>;
  /** Start a fresh analysis when the panel opens (unless one for this part is already running). */
  autoRun?: boolean;
  /** No run: read the facts and the stored analysis by the part term (an MPN looked up by hand). */
  lookup?: boolean;
  /** A run whose KiCad board the server keeps, and the part's designators on it: each replacement
   *  then gets a "Verify fit" (POST /api/fit-check with that runId). */
  fit?: { runId: string; refs: string[] };
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const key = `${runId ?? "local"}:${line.id}`;
  const analysis = useSyncExternalStore(
    subscribe,
    () => analyses.get(key),
    () => undefined,
  );
  const [facts, setFacts] = useState<LineFacts | null>(null);
  const [factsState, setFactsState] = useState<"loading" | "ok" | "none">(runId || lookup ? "loading" : "none");
  const [now, setNow] = useState(() => Date.now());
  const fitChecks = useSyncExternalStore(
    watchChecks,
    () => checksOf(fit?.runId),
    () => undefined,
  );
  // The replacement whose fit check details are open.
  const [fitOpen, setFitOpen] = useState<string | null>(null);

  useEffect(() => {
    const d = dialog.current;
    if (d && !d.open) d.showModal();
  }, []);

  useEffect(() => {
    if (!runId && !lookup) return;
    const q = new URLSearchParams({ val: line.val, pkg: line.pkg, category: line.category });
    if (runId) q.set("runId", runId);
    if (progress?.runLineId != null) q.set("runLineId", String(progress.runLineId));
    let live = true;
    fetch(`/api/part-risk?${q}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!live) return;
        setFacts(data?.facts ?? null);
        setFactsState(data?.facts ? "ok" : "none");
        const stored = data?.stored as { result: PartRiskResult; at: string } | null | undefined;
        const at = stored ? Date.parse(stored.at) : NaN;
        const cur = analyses.get(key);
        if (stored?.result && Number.isFinite(at)) {
          if (!cur) {
            analyses.set(key, { status: "done", step: 1, of: 1, label: "", stepAt: at, startedAt: at, result: stored.result, doneAt: at });
            emit();
          } else if (!cur.result) set(key, { result: stored.result, doneAt: at }); // shown while a new run streams
        }
      })
      .catch(() => live && setFactsState("none"));
    return () => {
      live = false;
    };
    // A newer runLineId or offers count reloads the facts while the run is still going.
  }, [key, runId, lookup, line.val, line.pkg, line.category, progress?.runLineId, progress?.nOffers]);

  const running = analysis?.status === "running";
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => setNow(Date.now()), 200);
    return () => clearInterval(t);
  }, [running]);

  const analyze = () =>
    void startAnalysis(key, {
      runId: runId || undefined,
      runLineId: progress?.runLineId,
      line: { val: line.val, pkg: line.pkg, category: line.category, qty: line.qty, refs: line.refs },
      progress,
    });

  // Once per opening; the module store ignores a second start for a part still running.
  const autoStarted = useRef(false);
  useEffect(() => {
    if (!autoRun || autoStarted.current) return;
    autoStarted.current = true;
    analyze();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoRun]);

  const ident = {
    manufacturer: facts?.manufacturer ?? progress?.manufacturer,
    orderableMpn: facts?.orderableMpn ?? progress?.orderableMpn,
    package: facts?.package ?? progress?.package,
    function: facts?.function ?? progress?.function,
    lifecycle: facts?.lifecycle ?? progress?.lifecycle,
    datasheetUrl: facts?.datasheetUrl ?? progress?.datasheetUrl,
    productUrl: facts?.productUrl ?? progress?.productUrl,
  };
  const offers = [...(facts?.offers ?? [])].sort((a, b) => (b.stock ?? -1) - (a.stock ?? -1));
  const totalStock = offers.reduce((s, o) => s + (o.stock ?? 0), 0);
  const sellers = new Set(offers.map((o) => o.seller)).size;
  const planOffers = Object.entries(plans ?? {}).filter(([, o]) => o) as [Mode, Offer][];
  const alternatives = facts?.alternatives ?? progress?.alternatives?.map((a) => ({ ...a, sellers: a.offer ? 1 : 0, stock: 0 })) ?? [];
  const original: FitPart = {
    mpn: ident.orderableMpn ?? line.val,
    manufacturer: ident.manufacturer,
    package: ident.package,
    urls: [ident.datasheetUrl, ident.productUrl].filter((u): u is string => Boolean(u)),
  };
  const fitKey = (mpn: string) => [original.mpn, mpn, fit?.refs.join(" ")].join("\n");
  const verifyFit = (a: (typeof alternatives)[number]) => {
    if (!fit) return;
    // The run's facts carry no links; the line's progress has them.
    const urls = progress?.alternatives?.find((p) => p.mpn === a.mpn)?.urls;
    void runCheck(fit.runId, fitKey(a.mpn), {
      refs: fit.refs,
      original,
      replacement: { mpn: a.mpn, manufacturer: a.manufacturer, package: a.package, urls },
    });
  };
  const pct = analysis ? Math.round(fraction(analysis, now) * 100) : 0;
  const elapsed = analysis ? Math.round(((analysis.status === "running" ? now : analysis.stepAt) - analysis.startedAt) / 1000) : 0;

  return (
    <dialog
      ref={dialog}
      className="pd"
      aria-labelledby="pd-title"
      onClose={onClose}
      onClick={(e) => {
        if (e.target === dialog.current) dialog.current?.close(); // click on the backdrop
      }}
    >
      <div className="pd-inner">
        <header className="pd-head">
          <div>
            <span className="pd-kicker">{line.category}</span>
            <h2 id="pd-title">{ident.orderableMpn ?? line.val}</h2>
            <p className="pd-ident">
              {[ident.manufacturer, ident.orderableMpn && ident.orderableMpn !== line.val && `BOM: ${line.val}`].filter(Boolean).join(" · ")}
              {ident.lifecycle && <span className={lifecycleClass(ident.lifecycle)}>{ident.lifecycle.replace(/_/g, " ")}</span>}
            </p>
          </div>
          <button className="pd-close" aria-label="Close" onClick={() => dialog.current?.close()}>
            ×
          </button>
        </header>

        <section className="pd-sec">
          <dl className="pd-facts">
            <div>
              <dt>Quantity</dt>
              <dd>{facts?.needQty ?? line.qty}</dd>
            </div>
            <div>
              <dt>Refs</dt>
              <dd>{line.refs.join(" ") || "–"}</dd>
            </div>
            <div>
              <dt>Package</dt>
              <dd>{ident.package ?? (line.pkg || "–")}</dd>
            </div>
            <div>
              <dt>Function</dt>
              <dd>{ident.function ?? "–"}</dd>
            </div>
            <div>
              <dt>Verdict</dt>
              <dd>
                {progress?.verdict ?? facts?.verdict ?? "–"}
                {(facts?.best ?? progress?.best) && ` · best at ${facts?.best ?? progress?.best}`}
              </dd>
            </div>
            <div>
              <dt>Links</dt>
              <dd className="pd-links">
                {ident.datasheetUrl ? (
                  <a href={ident.datasheetUrl} target="_blank" rel="noreferrer">
                    Datasheet ↗
                  </a>
                ) : (
                  <span className="dim">No datasheet yet</span>
                )}
                {ident.productUrl && (
                  <a href={ident.productUrl} target="_blank" rel="noreferrer">
                    Product page ↗
                  </a>
                )}
              </dd>
            </div>
          </dl>
        </section>

        <section className="pd-sec pd-risk">
          <div className="pd-sec-head">
            <h3>Risk analysis</h3>
            {analysis?.result && analysis.doneAt && (
              <span className="dim">
                {analysis.status === "done" ? "Analyzed" : "Showing the result of"}{" "}
                {new Date(analysis.doneAt).toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })}
              </span>
            )}
            {analysis?.status !== "running" && (
              <button className="btn-s" onClick={analyze}>
                {analysis ? "Run again" : "Analyze risk"}
              </button>
            )}
          </div>
          {(!analysis || analysis.status === "running") && (
            <p className="pd-note">
              An agent checks availability across suppliers, the chance of a stock-out and the maker&apos;s track record. It
              searches the web and reads the datasheet; this takes about a minute.
            </p>
          )}
          {analysis && analysis.status !== "done" && (
            <div className={`pd-progress ${analysis.status}`}>
              <div
                className="pd-bar"
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={pct}
                aria-label="Risk analysis progress"
              >
                <span style={{ width: `${analysis.status === "error" ? 100 : pct}%` }} />
              </div>
              <div className="pd-progress-text">
                <span>{analysis.status === "error" ? analysis.error : analysis.label}</span>
                {analysis.status === "running" && (
                  <span className="dim">
                    {pct}% · {elapsed}s
                  </span>
                )}
              </div>
            </div>
          )}
          {analysis?.result && <RiskResult result={analysis.result} />}
        </section>

        <section className="pd-sec">
          <div className="pd-sec-head">
            <h3>Offers across suppliers</h3>
            {factsState === "ok" && facts?.fromRun !== false && (
              <span className="dim">
                {offers.length} offers · {sellers} sellers · {fmt(totalStock)} in stock
              </span>
            )}
          </div>
          {factsState === "loading" && <span className="skel" aria-hidden />}
          {factsState === "ok" && !offers.length && (
            <p className="pd-note">
              {facts?.fromRun === false ? "Not in any of your runs, so no offers yet. The analysis checks availability on the web." : "The run found no offers for this part."}
            </p>
          )}
          {offers.length > 0 && (
            <div className="pd-table">
              <table>
                <thead>
                  <tr>
                    <th>Seller</th>
                    <th className="num">Stock</th>
                    <th className="num">Unit</th>
                    <th className="num">MOQ</th>
                    <th className="num" title="Pieces bought for the whole need: raised to the MOQ, the order multiple or a cheaper price break">Buy</th>
                    <th className="num">Total</th>
                    <th>Ships from</th>
                    <th>Earliest</th>
                  </tr>
                </thead>
                <tbody>
                  {offers.map((o, i) => (
                    <tr key={`${o.seller}-${i}`}>
                      <td>
                        {o.url ? (
                          <a href={o.url} target="_blank" rel="noreferrer">
                            {o.seller} ↗
                          </a>
                        ) : (
                          o.seller
                        )}
                        <span className={`pd-class ${/broker/i.test(o.sellerClass) ? "broker" : ""}`}>{o.sellerClass}</span>
                        {o.offeredMpn && o.offeredMpn !== (ident.orderableMpn ?? line.val) && <span className="pd-sub">{o.offeredMpn}</span>}
                      </td>
                      <td className={`num ${o.stock != null && o.stock < (o.buyQty ?? facts?.needQty ?? line.qty) ? "pd-thin" : ""}`}>{fmt(o.stock)}</td>
                      <td className="num">{price(o.unitPrice, o.currency)}</td>
                      <td className="num">
                        {fmt(o.moq)}
                        {o.orderMultiple && o.orderMultiple > 1 && <span className="pd-sub">× {fmt(o.orderMultiple)}</span>}
                      </td>
                      <td className="num">{fmt(o.buyQty)}</td>
                      <td className="num">{o.total != null ? price(o.total, o.currency) : "–"}</td>
                      <td>{o.shipsFrom ?? "–"}</td>
                      <td>
                        {o.eta ?? "–"}
                        {o.basis && <span className="pd-sub">{o.basis.replace(/_/g, " ")}</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {factsState === "none" && (
            <>
              {planOffers.length ? (
                <ul className="pd-plans">
                  {planOffers.map(([m, o]) => (
                    <li key={m}>
                      <span className="pd-kicker">{m}</span>
                      <strong>{o.supplier}</strong>
                      <span className="dim">
                        {o.buyQty} pcs · € {o.total.toFixed(2)} (€ {o.unitPrice.toFixed(o.unitPrice < 1 ? 4 : 2)}/pc) · {o.origin} · {o.carrier}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="pd-note">{runId ? "The run's offers could not be read." : "Start sourcing to see offers for this part."}</p>
              )}
            </>
          )}
        </section>

        {alternatives.length > 0 && (
          <section className="pd-sec">
            <div className="pd-sec-head">
              <h3>Replacements</h3>
              {fit && <span className="dim">Fit checked on {fit.refs.slice(0, 3).join(", ")}{fit.refs.length > 3 ? " …" : ""} of your board</span>}
            </div>
            <ul className="pd-alts">
              {alternatives.map((a) => {
                const check = fit ? fitChecks?.get(fitKey(a.mpn)) : undefined;
                const result = check?.state === "result" ? check.result : undefined;
                const checking = check?.state === "checking";
                const detailsId = `pd-fit-${a.mpn}`.replace(/[^\w-]/g, "_");
                return (
                  <li key={a.mpn}>
                    <strong>{a.mpn}</strong>
                    <span className="dim">{[a.manufacturer, a.package, a.dropIn.replace(/_/g, " ")].filter(Boolean).join(" · ")}</span>
                    {"sellers" in a && a.sellers > 0 && (
                      <span className="dim">
                        {a.sellers} sellers{a.stock ? ` · ${fmt(a.stock)} in stock` : ""}
                      </span>
                    )}
                    {result && <span className={`alt-fit alt-verify-${result.verdict}`}>{VERDICT[result.verdict]}</span>}
                    {a.differences && result?.verdict !== "fits" && <p>{a.differences}</p>}
                    {fit && (
                      <div className="pd-fit" aria-live="polite">
                        {checking && <p>KiCad reads your board, then both datasheets are compared. About a minute.</p>}
                        {check?.state === "error" && <p className="pd-fit-error">{check.error}</p>}
                        {result && (
                          <>
                            <p>{result.summary}</p>
                            {result.verdict === "differs" && result.issues.length > 0 && (
                              <ul className="alt-verify-issues">
                                {result.issues.slice(0, ISSUES).map((issue, i) => (
                                  <li key={i}>{issue}</li>
                                ))}
                                {result.issues.length > ISSUES && <li>+{result.issues.length - ISSUES} more</li>}
                              </ul>
                            )}
                          </>
                        )}
                        <div className="pd-fit-actions">
                          {/* A clear verdict stands; an unclear one or a failure can be tried again. */}
                          {(!result || result.verdict === "unknown") && (
                            <button type="button" className="alt-verify-run" disabled={checking} onClick={() => verifyFit(a)}>
                              {checking ? "Checking on your board…" : check ? "Check again" : "Verify fit"}
                            </button>
                          )}
                          {result && (
                            <button
                              type="button"
                              className="alt-verify-toggle"
                              aria-expanded={fitOpen === a.mpn}
                              aria-controls={detailsId}
                              onClick={() => setFitOpen(fitOpen === a.mpn ? null : a.mpn)}
                            >
                              {fitOpen === a.mpn ? "Hide details" : "Details"}
                            </button>
                          )}
                        </div>
                        {result && fitOpen === a.mpn && (
                          <ul className="pd-fit-details">
                            <FitDetails id={detailsId} mpn={a.mpn} result={result} />
                          </ul>
                        )}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        )}
      </div>
    </dialog>
  );
}

function RiskResult({ result }: { result: PartRiskResult }) {
  return (
    <div className="pd-result">
      <div className={`pd-verdict ${result.verdict}`}>
        <span className="pd-score">{result.score}</span>
        <div>
          <strong>{SEV_LABEL[result.verdict]}</strong>
          <p>{result.summary}</p>
        </div>
      </div>
      <dl className="pd-aspects">
        <div>
          <dt>Availability</dt>
          <dd>{result.availability}</dd>
        </div>
        <div>
          <dt>Stock-out risk</dt>
          <dd>{result.stockOutRisk}</dd>
        </div>
        <div>
          <dt>Maker&apos;s track record</dt>
          <dd>{result.makerTrackRecord}</dd>
        </div>
      </dl>
      {result.findings.length > 0 && (
        <ul className="pd-findings">
          {result.findings.map((f, i) => (
            <li key={i} className={f.severity}>
              <div className="pd-finding-top">
                <span className={`pd-sev ${f.severity}`}>{f.severity}</span>
                <strong>{f.headline}</strong>
                <span className="pd-cat">{f.category.replace(/_/g, " ")}</span>
              </div>
              <p>{f.detail}</p>
              {f.action && <p className="pd-action">→ {f.action}</p>}
            </li>
          ))}
        </ul>
      )}
      {result.sources.length > 0 && (
        <div className="pd-sources">
          <span className="pd-kicker">Sources</span>
          <ol>
            {result.sources.map((s) => (
              <li key={s.url}>
                <a href={s.url} target="_blank" rel="noreferrer">
                  {s.title}
                </a>
              </li>
            ))}
          </ol>
        </div>
      )}
      {result.model && <p className="pd-model dim">Model: {result.model} on Verda</p>}
    </div>
  );
}
