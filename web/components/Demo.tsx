"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { readUpload, parsePlacements, toBom } from "@/lib/board";
import { saveOrder } from "@/lib/orders";
import { placeOrder, setOrderStatus } from "@/lib/sourcer/orders";
import { useAccountSync } from "./useAccountSync";
import { LATE_BELOW, sourceBom } from "@/lib/sourcing";
import type { BomLine, Mode, Offer, Placement, SourcedItem } from "@/lib/types";
import BoardLoader from "./BoardLoader";
import type { BoardArt, PartState } from "./BoardView";
import CreemPanel, { PromoField, type Receipt } from "./CreemPanel";

const BoardView = dynamic(() => import("./BoardView"), {
  ssr: false,
  loading: () => (
    <div className="dropzone">
      <BoardLoader label="Loading 3D view" />
    </div>
  ),
});

const SAMPLE_URL = "/sample/omodri_laas-all-pos.csv";
const SAMPLE_NAME = "ODRI uDriver v3";
const SAMPLE_ART = {
  top: "/sample/board-top.svg",
  bottom: "/sample/board-bottom.svg",
  // From public/sample/board.json, written by scripts/render-board.mjs.
  x: 0,
  y: -50,
  width: 50,
  height: 50,
  // Real part models, from scripts/export-board-glb.sh.
  model: "/sample/board.glb",
} satisfies BoardArt;
const STORE_KEY = "mnemos-order";
/** Mouser order numbers, e.g. "595-DRV8353SRTAT". Same rule as POST /api/checkout. */
const MOUSER_PN = /^\d{2,4}-\S{1,56}$/;

/** Without Gerbers or an Edge.Cuts outline, frame the parts. */
const outlineOf = (parts: Placement[]): BoardArt => {
  const xs = parts.map((p) => p.x);
  const ys = parts.map((p) => p.y);
  const x = Math.min(...xs) - 3;
  const y = Math.min(...ys) - 3;
  return { x, y, width: Math.max(...xs) + 3 - x, height: Math.max(...ys) + 3 - y };
};
const RECEIPT_KEY = "sourcery-receipt";
/** One id per order for the dashboard (saveOrder), Creem and the sourcing database. */
const orderIdFor = (today: number) => `SO-D${String(today).slice(-6)}`;
const MODES: Mode[] = ["cheapest", "best", "fastest"];

type Phase = "idle" | "sourcing" | "ready" | "ordered";
type Payment = "none" | "paid" | "demo";

const eur = (value: number) =>
  new Intl.NumberFormat("en-IE", {
    style: "currency",
    currency: "EUR",
    minimumFractionDigits: value < 1 ? 3 : 2,
    maximumFractionDigits: value < 1 ? 3 : 2,
  }).format(value);

const dateIn = (today: number, days: number) =>
  new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "short" }).format(
    new Date(today + days * 86_400_000),
  );

export default function Demo({ live = false }: { live?: boolean }) {
  const [name, setName] = useState("");
  const [placements, setPlacements] = useState<Placement[]>([]);
  const [sourced, setSourced] = useState<Record<string, SourcedItem>>({});
  const [phase, setPhase] = useState<Phase>("idle");
  const [mode, setMode] = useState<Mode>("best");
  const [rescued, setRescued] = useState<string[]>([]);
  const [payment, setPayment] = useState<Payment>("none");
  const [hover, setHover] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [today, setToday] = useState(0);
  // Outline, Gerber renders and KiCad 3D model of an uploaded board.
  const [uploadArt, setUploadArt] = useState<BoardArt>();
  const [model, setModel] = useState<"" | "exporting" | "ready" | "failed">("");
  const [promo, setPromo] = useState("");
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [subscribed, setSubscribed] = useState(false);
  const run = useRef<AbortController | null>(null);
  const tableRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const viewerRef = useRef<HTMLDivElement>(null);
  const [inView, setInView] = useState(true);

  const lines = useMemo(() => toBom(placements), [placements]);

  const start = useCallback(async (parts: Placement[], label: string, controller = new AbortController()) => {
    run.current?.abort();
    run.current = controller;
    setError("");
    setName(label);
    setPlacements(parts);
    setSourced({});
    setRescued([]);
    setPayment("none");
    setToday(Date.now());
    setPhase("sourcing");
    for await (const item of sourceBom(toBom(parts), controller.signal, { live })) {
      if (controller.signal.aborted) return;
      setSourced((prev) => ({ ...prev, [item.lineId]: item }));
    }
    if (!controller.signal.aborted) setPhase("ready");
  }, [live]);

  // Signed-in customers get their boards and orders saved to their account.
  useAccountSync({ name, placements, lines, sourced, phase, mode, today, paid: payment === "paid", open: start });

  const loadSample = async () => {
    try {
      setUploadArt(undefined);
      setModel("");
      const csv = await fetch(SAMPLE_URL).then((r) => r.text());
      await start(parsePlacements(csv), SAMPLE_NAME);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load the sample board.");
    }
  };

  const loadFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      const upload = await readUpload(file);
      const art = upload.art;
      const controller = new AbortController();
      setUploadArt(art);
      setModel(upload.board ? "exporting" : "");
      if (upload.board) {
        // KiCad export on Verda through /api/pcb-glb, about 10-30 s. The parts start as
        // boxes and switch to their 3D models once the GLB is here.
        fetch("/api/pcb-glb", { method: "POST", body: upload.board as BlobPart })
          .then(async (r) => {
            if (!r.ok) throw new Error((await r.json().catch(() => null))?.error ?? r.statusText);
            return r.blob();
          })
          .then((glb) => {
            if (run.current !== controller) return;
            const model = URL.createObjectURL(glb);
            setUploadArt((prev) => ({ ...(prev ?? art ?? outlineOf(upload.placements)), model }));
            setModel("ready");
          })
          .catch((e) => {
            if (run.current !== controller) return;
            console.warn("3D export failed, showing boxes.", e);
            setModel("failed");
          });
      }
      await start(upload.placements, file.name, controller);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not read that file.");
    }
  };

  // Coming back from Creem: restore the order saved before the redirect.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (!params.has("checkout_id")) return;
    const saved = sessionStorage.getItem(STORE_KEY);
    window.history.replaceState(null, "", window.location.pathname + (live ? "" : "#demo"));
    if (!saved) return;
    // Two checkouts lead back here: the order itself and the monitoring plan.
    const fromPlan = params.get("request_id")?.startsWith("plan-") ?? false;
    const query = fromPlan ? sessionStorage.getItem(RECEIPT_KEY) : params.toString();
    const restore = () => {
      const order = JSON.parse(saved);
      setName(order.name);
      setPlacements(order.placements);
      setSourced(order.sourced);
      setMode(order.mode);
      setToday(order.today);
      setRescued(order.rescued ?? []);
      setPayment("paid");
      setPhase("ordered");
      document.getElementById("demo")?.scrollIntoView();
    };
    Promise.all([
      fetch(`/api/creem/order?${params}`).then((r) => r.json()),
      fromPlan && query ? fetch(`/api/creem/order?${query}`).then((r) => r.json()) : null,
    ])
      .then(([returned, earlier]) => {
        if (!returned.paid) {
          setError("Creem returned, but the payment could not be verified.");
          if (fromPlan) restore();
          return;
        }
        const paidOrder = fromPlan ? earlier : returned;
        // The webhook reports this too; a repeated "paid" is a no-op in the sourcing database.
        if (live && !fromPlan) setOrderStatus(orderIdFor(JSON.parse(saved).today), "paid", params.get("checkout_id") ?? "", "");
        if (query && paidOrder?.paid) {
          if (!fromPlan) sessionStorage.setItem(RECEIPT_KEY, query);
          setReceipt({
            query,
            orderId: paidOrder.orderId,
            portalUrl: returned.portalUrl ?? paidOrder.portalUrl,
            testMode: paidOrder.testMode,
          });
        }
        setSubscribed(fromPlan);
        restore();
      })
      .catch(() => setError("Could not verify the payment."));
  }, []);

  // A placed order (and later rescues) is kept for the team dashboard.
  useEffect(() => {
    if (phase !== "ordered" || !today) return;
    saveOrder({
      id: `SO-D${String(today).slice(-6)}`,
      customer: "Demo visitor",
      board: name,
      destination: "This browser",
      placedAt: today,
      mode,
      source: "demo",
      lines: lines.flatMap((line) => {
        const offer = sourced[line.id]?.offers[mode];
        if (!offer) return [];
        return {
          part: line.val,
          category: line.category,
          qty: line.qty,
          supplier: offer.supplier,
          origin: offer.origin,
          carrier: offer.carrier,
          unitPrice: offer.unitPrice,
          leadDays: offer.leadDays,
          // Mock rule, same as the tracking view: unreliable offers slip by a few days.
          delayDays: (offer.reliability ?? 100) < LATE_BELOW ? 3 : 0,
          rescued: rescued.includes(line.id),
        };
      }),
    });
  }, [phase, today, name, mode, lines, sourced, rescued]);

  // The first time the demo scrolls into view, it starts on the sample board by itself.
  // Not in the real flow: loading a board there starts a paid sourcing run.
  const autoload = useRef<(() => void) | null>(null);
  autoload.current = () => {
    if (live || placements.length > 0 || phase !== "idle") return;
    const query = new URLSearchParams(window.location.search);
    if (query.has("checkout_id") || query.has("board")) return;
    loadSample();
  };
  const autoloaded = useRef(false);

  // While the pointer is over the 3D view, the wheel zooms the board and the page stays put.
  // The canvas zooms on its own; this stops the page scrolling over the labels and buttons too.
  useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer) return;
    const hold = (e: WheelEvent) => e.preventDefault();
    viewer.addEventListener("wheel", hold, { passive: false });
    return () => viewer.removeEventListener("wheel", hold);
  }, []);

  // The 3D view only renders while it is on screen.
  useEffect(() => {
    if (!viewerRef.current) return;
    const observer = new IntersectionObserver(([entry]) => {
      setInView(entry.isIntersecting);
      if (entry.isIntersecting && !autoloaded.current) {
        autoloaded.current = true;
        autoload.current?.();
      }
    });
    observer.observe(viewerRef.current);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (phase === "sourcing" && tableRef.current) {
      tableRef.current.scrollTop = tableRef.current.scrollHeight;
    }
  }, [sourced, phase]);

  const offerFor = (line: BomLine, m: Mode = mode): Offer | undefined => {
    const item = sourced[line.id];
    if (!item) return undefined;
    return rescued.includes(line.id) ? item.offers.fastest : item.offers[m];
  };
  const isLate = (line: BomLine) =>
    phase === "ordered" &&
    !rescued.includes(line.id) &&
    (offerFor(line)?.reliability ?? 100) < LATE_BELOW;

  const summary = (m: Mode) => {
    let total = 0;
    let days = 0;
    for (const line of lines) {
      const offer = offerFor(line, m);
      if (!offer) continue;
      total += offer.unitPrice * line.qty;
      days = Math.max(days, offer.leadDays);
    }
    return { total, days };
  };
  const current = summary(mode);
  const sourcedLines = lines.filter((line) => sourced[line.id]);
  const liveCount = sourcedLines.filter((line) => sourced[line.id].source === "live").length;
  const lateCount = lines.filter(isLate).length;
  // Latest arrivals, newest last. Object keys keep insertion order, i.e. arrival order.
  const recent = Object.keys(sourced)
    .slice(-4)
    .map((id) => lines.find((line) => line.id === id))
    .filter((line): line is BomLine => Boolean(line));

  const states: Record<string, PartState> = {};
  for (const line of sourcedLines) states[line.id] = isLate(line) ? "late" : "sourced";

  const keepOrder = () =>
    sessionStorage.setItem(
      STORE_KEY,
      JSON.stringify({ name, placements, sourced, mode, today, rescued }),
    );

  const order = async () => {
    setBusy(true);
    setError("");
    // Lines with a live Mouser offer and its order number are ordered at Mouser after
    // payment (priced by Mouser on the server); every other line stays demo-priced.
    // Other live lines with a manufacturer part number go as `mpn`: the server looks them up
    // at Mouser and charges `unitPrice` for those it cannot find. On Mouser items, `unitPrice`
    // only prices the server's mock cart (no Mouser key).
    const items: ({ mouserPartNumber: string } | { mpn: string })[] = [];
    let extra = 0;
    for (const line of lines) {
      const offer = offerFor(line);
      if (!offer) continue;
      const base = { quantity: line.qty, unitPrice: offer.unitPrice };
      if (offer.supplier === "Mouser" && offer.orderCode && MOUSER_PN.test(offer.orderCode)) {
        items.push({ mouserPartNumber: offer.orderCode, ...base });
      } else if (offer.mpn) {
        items.push({ mpn: offer.mpn, ...base });
      } else {
        extra += offer.unitPrice * line.qty;
      }
    }
    const priced =
      live && items.length
        ? { items, extraCents: Math.round(extra * 100) }
        : { amountCents: Math.round(current.total * 100) };
    const orderId = orderIdFor(today);
    try {
      // Recorded in the sourcing database first (best-effort, never blocks the checkout).
      if (live) await placeOrder({
        id: orderId,
        runId: Object.values(sourced).find((item) => item.source === "live" && item.runId)?.runId ?? "",
        board: name,
        mode,
        totalCents: Math.round(current.total * 100),
        lines: lines.flatMap((line) => {
          const offer = offerFor(line);
          if (!offer) return [];
          return {
            part: line.val,
            mpn: offer.mpn,
            qty: line.qty,
            supplier: offer.supplier,
            supplier_pn: offer.orderCode,
            unit_price_eur: offer.unitPrice,
            lead_days: offer.leadDays,
            source_url: offer.url,
          };
        }),
      });
      const response = await fetch("/api/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...priced,
          board: name,
          lines: lines.length,
          mode,
          promoCode: promo,
          ...(live ? { orderId, returnPath: "/dashboard/order" } : {}),
        }),
      });
      if (response.ok) {
        const { url } = await response.json();
        keepOrder();
        window.location.assign(url);
        return;
      }
      if (response.status !== 503) {
        setError((await response.json()).error ?? "Checkout failed.");
        return;
      }
      // Creem is not configured on this deployment: continue without payment.
      if (live) setOrderStatus(orderId, "paid", "", "demo order");
      setPayment("demo");
      setPhase("ordered");
    } catch {
      setError("Checkout failed.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="demo">
      {/* Left: the board. Right: plans, parts and the order, all on one screen. */}
      <div className="demo-main">
      <div
        ref={viewerRef}
        className="viewer"
        data-lenis-prevent
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          loadFile(e.dataTransfer.files[0]);
        }}
      >
        {model === "exporting" ? (
          <div className="dropzone">
            <BoardLoader
              label="Building 3D model"
              expect={20}
              aspect={uploadArt ? uploadArt.width / uploadArt.height : 1}
            />
          </div>
        ) : placements.length > 0 ? (
          <BoardView
            placements={placements}
            states={states}
            hover={hover}
            art={name === SAMPLE_NAME ? SAMPLE_ART : uploadArt}
            paused={!inView}
          />
        ) : (
          <div className="dropzone">
            <p className="display-s">Drop a board</p>
            <p className="label dim">
              KiCad board (.kicad_pcb), placement file (*-pos.csv), or a zip of the project or the Gerbers
            </p>
          </div>
        )}
        <div className="viewer-top label">
          <span>
            {name || "No board loaded"}
            {model === "failed" && <span className="dim"> · no 3D model, showing boxes</span>}
          </span>
          <span>
            {placements.length > 0 &&
              `${sourcedLines.length} / ${lines.length} lines sourced · ${placements.length} parts`}
          </span>
        </div>
        {placements.length > 0 && (
          <>
            <div className="progress" aria-hidden>
              <span style={{ width: `${(sourcedLines.length / lines.length) * 100}%` }} />
            </div>
            <ul className="hud label" aria-live="off">
              {phase === "sourcing" ? (
                recent.map((line) => (
                  <li key={line.id}>
                    <span className="dim">Found</span> {line.val} <span className="dim">×</span>
                    {line.qty} <span className="dim">→</span> {sourced[line.id].offers[mode].supplier}
                  </li>
                ))
              ) : (
                <li>All {lines.length} lines found</li>
              )}
            </ul>
          </>
        )}
        <div className="viewer-actions">
          <button className="btn" onClick={loadSample}>
            Use sample board
          </button>
          <button className="btn ghost" onClick={() => fileRef.current?.click()}>
            Upload file
          </button>
          <input
            ref={fileRef}
            type="file"
            accept=".csv,.zip,.kicad_pcb"
            hidden
            onChange={(e) => {
              loadFile(e.target.files?.[0]);
              e.target.value = "";
            }}
          />
        </div>
      </div>

      <div className="powered">
        <a href="https://keenable.ai" target="_blank" rel="noreferrer">
          <span className="label dim">Sourcing and risk index</span>
          <strong>Keenable</strong>
          <span className="label dim">Time Machine search over historical supplier data ↗</span>
        </a>
        <a href="https://www.creem.io" target="_blank" rel="noreferrer">
          <span className="label dim">Checkout and payments</span>
          <strong>Creem</strong>
          <span className="label dim">One payment for the whole bill of materials ↗</span>
        </a>
      </div>
      </div>

      <div className="demo-side">
      {error && (
        <p className="notice error" role="alert">
          {error}
        </p>
      )}

      {placements.length > 0 ? (
        <>
          <div className="modes" role="tablist" aria-label="Sourcing priority">
            {MODES.map((m) => {
              const s = summary(m);
              return (
                <button
                  key={m}
                  role="tab"
                  aria-selected={mode === m}
                  className={`mode${mode === m ? " on" : ""}`}
                  disabled={phase === "ordered"}
                  onClick={() => setMode(m)}
                >
                  <span className="label">{m}</span>
                  <span className="mode-total">{eur(s.total)}</span>
                  <span className="label dim">
                    {s.days > 0 ? `complete by ${dateIn(today, s.days)}` : "…"}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="table-wrap" ref={tableRef} data-lenis-prevent>
            <table>
              <thead>
                <tr>
                  <th>Qty</th>
                  <th>Part</th>
                  <th>Refs</th>
                  <th>Supplier</th>
                  <th>Ships from</th>
                  <th className="num">Unit</th>
                  <th className="num">Total</th>
                  <th>Delivery</th>
                  <th className="num">Index</th>
                  {phase === "ordered" && <th>Status</th>}
                </tr>
              </thead>
              <tbody>
                {sourcedLines.map((line) => {
                  const offer = offerFor(line)!;
                  const late = isLate(line);
                  const wasRescued = rescued.includes(line.id);
                  return (
                    <tr
                      key={line.id}
                      className={late ? "late" : undefined}
                      onMouseEnter={() => setHover(line.id)}
                      onMouseLeave={() => setHover(null)}
                    >
                      <td>{line.qty}</td>
                      <td>
                        {line.val}
                        <span className="sub">{line.category}</span>
                      </td>
                      <td className="dim">
                        {line.refs.slice(0, 3).join(" ")}
                        {line.refs.length > 3 && ` +${line.refs.length - 3}`}
                      </td>
                      <td>
                        {offer.url ? (
                          <a href={offer.url} target="_blank" rel="noreferrer">
                            {offer.supplier} ↗
                          </a>
                        ) : (
                          offer.supplier
                        )}
                        {sourced[line.id]?.source === "live" && <span className="live">Live</span>}
                        <span className="sub">{offer.carrier}</span>
                      </td>
                      <td>{offer.origin}</td>
                      <td className="num">
                        {eur(offer.unitPrice)}
                        {offer.quoted && (
                          <span className="sub">
                            {offer.quoted.currency} {offer.quoted.price.toFixed(3)}
                          </span>
                        )}
                      </td>
                      <td className="num">{eur(offer.unitPrice * line.qty)}</td>
                      <td>{dateIn(today, offer.leadDays)}</td>
                      <td className="num">{offer.reliability ?? "–"}</td>
                      {phase === "ordered" && (
                        <td>
                          {late ? (
                            <button
                              className="btn small"
                              onClick={() => setRescued((prev) => [...prev, line.id])}
                            >
                              Late · rescue via Mouser
                            </button>
                          ) : wasRescued ? (
                            "Rescued · DHL Express"
                          ) : (
                            "On track"
                          )}
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="orderbar">
            <div>
              <p className="label dim">
                {phase === "ordered" ? "Order total" : `${sourcedLines.length} lines`}
              </p>
              <p className="display-s">{eur(current.total)}</p>
            </div>
            {phase === "ordered" ? (
              <p className="status">
                {lateCount === 0
                  ? "All lines on track."
                  : `${lateCount} of ${lines.length} lines running late.`}
                <span className="label dim">
                  {payment === "paid"
                    ? "Paid via Creem"
                    : "Demo order · no payment taken"}
                </span>
              </p>
            ) : (
              <button className="btn big" disabled={phase !== "ready" || busy} onClick={order}>
                {phase === "sourcing"
                  ? "Sourcing via Keenable…"
                  : busy
                    ? "Opening Creem checkout…"
                    : "Order everything · Creem"}
              </button>
            )}
          </div>
          {phase === "ready" ? (
            <PromoField value={promo} onChange={setPromo} disabled={busy} />
          ) : null}
          {phase === "ordered" && receipt ? (
            <CreemPanel
              receipt={receipt}
              lateCount={lateCount}
              subscribed={subscribed}
              beforeLeave={keepOrder}
            />
          ) : null}
          <p className="notice label dim">
            {liveCount > 0
              ? `The board and part positions are real. ${liveCount} of ${sourcedLines.length} lines carry live offers from the sourcing run (marked Live), converted to EUR at the day's ECB rate; the other lines and the reliability index are simulated.`
              : "Demo data: the board and part positions are real. Prices, suppliers, dates and the reliability index are simulated until the sourcing run is connected."}
          </p>
        </>
      ) : (
        <div className="demo-empty">
          <p>Load a board to see its parts, three ways to buy them and the total.</p>
        </div>
      )}
      </div>
    </div>
  );
}
