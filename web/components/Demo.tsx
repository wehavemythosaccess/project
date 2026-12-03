"use client";

import dynamic from "next/dynamic";
import { PHASES, phaseOf } from "@/lib/sourcer/doc";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { readUpload, parsePlacements, toBom } from "@/lib/board";
import { saveOrder } from "@/lib/orders";
import { cancelRun, placeOrder, setOrderStatus } from "@/lib/sourcer/orders";
import {
  deleteSession,
  getSessionFile,
  listSessions,
  pickSession,
  saveSession,
  sessionStateLabel,
  setRunParam,
  updateSession,
  type OrderSession,
} from "@/lib/session";
import { useAccountSync } from "./useAccountSync";
import { LATE_BELOW, sourceBom } from "@/lib/sourcing";
import type {
  Alternative,
  BomLine,
  ChosenAlternatives,
  LineProgress,
  Mode,
  Offer,
  Placement,
  RunProgress,
  SourcedItem,
} from "@/lib/types";
import AlternativesRow, { isObsolete } from "./Alternatives";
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

/** "loaded": a board shown in the real flow whose (paid) sourcing run has not been started. */
type Phase = "idle" | "loaded" | "sourcing" | "ready" | "ordered";
/** One real event of a live run, for the feed over the board. */
interface FeedEvent {
  id: number;
  lead: string;
  text: string;
}
const FINAL_PHASES = new Set<LineProgress["phase"]>(["verdict", "alternatives", "done", "no_data", "failed"]);
const RUN_ACTIVE = new Set<RunProgress["status"]>(["connecting", "queued", "running"]);
/** Run states after which the same board can be sourced again. */
const RUN_RETRY = new Set<RunProgress["status"]>(["cancelled", "failed", "unreachable", "missing"]);
type Timing = { running?: number; ended?: number };

const clock = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
};
const shardTone = (status: string) =>
  /done|complete|finished/.test(status) ? "done" : /fail|error|cancel/.test(status) ? "failed" : /run|claim|active|paging/.test(status) ? "running" : "idle";

/** What a live row says about its line while it has no final offer. */
function lineStatus(lp: LineProgress | undefined, active: boolean): string {
  if (!lp) return active ? "Waiting for the run" : "";
  switch (lp.phase) {
    case "queued":
      return "Queued";
    case "identifying":
      return "Identifying…";
    case "identified":
    case "searching":
      return "Searching distributors…";
    case "offers":
      return `${lp.nOffers} offers · ${lp.nSellers} sellers`;
    case "verdict":
      return `${lp.verdict ?? "Verdict"} · ${lp.nOffers} offers · ${lp.nSellers} sellers`;
    case "alternatives":
      return `Checking alternatives · ${lp.nOffers} offers`;
    case "done":
      return `Final · ${lp.nOffers} offers · ${lp.nSellers} sellers`;
    case "no_data":
      return "No offers found";
    case "failed":
      return "Not sourced";
  }
}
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
  // What the sourcing run delivered, and the alternatives the customer chose over a part. A chosen
  // alternative replaces its line's offer in all three plans, so `sourced` (what the table, the
  // totals, the checkout and the saved order read) is the run's items with the choices applied.
  const [rawSourced, setSourced] = useState<Record<string, SourcedItem>>({});
  const [chosen, setChosen] = useState<ChosenAlternatives>({});
  const sourced = useMemo(() => {
    const out = { ...rawSourced };
    for (const [id, { offer }] of Object.entries(chosen)) {
      out[id] = { lineId: id, source: "live", runId: rawSourced[id]?.runId, offers: { cheapest: offer, best: offer, fastest: offer } };
    }
    return out;
  }, [rawSourced, chosen]);
  const [phase, setPhase] = useState<Phase>("idle");
  const [mode, setMode] = useState<Mode>("best");
  const [rescued, setRescued] = useState<string[]>([]);
  const [payment, setPayment] = useState<Payment>("none");
  const [hover, setHover] = useState<string | null>(null);
  // Lines whose replacement suggestions are all shown, not only the first few. Kept here because
  // a row remounts whenever its line makes progress.
  const [altsOpen, setAltsOpen] = useState<Record<string, boolean>>({});
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [today, setToday] = useState(0);
  // Outline, Gerber renders and KiCad 3D model of an uploaded board.
  const [uploadArt, setUploadArt] = useState<BoardArt>();
  const [model, setModel] = useState<"" | "exporting" | "ready" | "failed">("");
  const [promo, setPromo] = useState("");
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [subscribed, setSubscribed] = useState(false);
  // The lines being sourced: from the zip's BOM file, else from the board's footprints.
  const [lines, setLines] = useState<BomLine[]>([]);
  const [bomFile, setBomFile] = useState("");
  // Live runs only: the run's state, its event feed and its clock.
  const [progress, setProgress] = useState<RunProgress | null>(null);
  const [feed, setFeed] = useState<FeedEvent[]>([]);
  const [timing, setTiming] = useState<Timing>({});
  // Live runs only: the stored order session (id = run id), see lib/session.ts.
  const [sessionId, setSessionId] = useState("");
  const [history, setHistory] = useState<OrderSession[]>([]);
  const sessionRef = useRef("");
  /** The uploaded file of the current board, kept for "Start again". */
  const blobRef = useRef<Blob | null>(null);
  /** Bumped on every board change; a late 3D model of an earlier board is dropped. */
  const boardToken = useRef(0);
  /** True while the stream re-attached to an existing run. */
  const resumed = useRef(false);
  const [now, setNow] = useState(0);
  const seen = useRef<Record<string, LineProgress>>({});
  const feedId = useRef(0);
  const run = useRef<AbortController | null>(null);
  const tableRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const viewerRef = useRef<HTMLDivElement>(null);
  const [inView, setInView] = useState(true);

  // Turns each progress report of a live run into feed events, newest last.
  const track = useCallback((p: RunProgress, bom: BomLine[]) => {
    setProgress(p);
    if (p.status === "running") setTiming((t) => (t.running ? t : { running: resumed.current ? p.startedAt : Date.now() }));
    if (!RUN_ACTIVE.has(p.status)) setTiming((t) => (t.ended ? t : { running: t.running ?? Date.now(), ended: Date.now() }));
    const events: FeedEvent[] = [];
    for (const line of bom) {
      const lp = p.lines[line.id];
      if (!lp) continue;
      const before = seen.current[line.id];
      const part = lp.orderableMpn ?? line.val;
      if (!before?.manufacturer && !before?.orderableMpn && (lp.manufacturer || lp.orderableMpn))
        events.push({ id: ++feedId.current, lead: "Identified", text: [part, lp.manufacturer, lp.lifecycle].filter(Boolean).join(" · ") });
      if (!before?.nOffers && lp.nOffers > 0)
        events.push({ id: ++feedId.current, lead: `${lp.nOffers} offers`, text: `for ${part}` });
      if (!before?.verdict && lp.verdict)
        events.push({ id: ++feedId.current, lead: "Final:", text: lp.best ? `${part} → ${lp.best}` : `${part} · ${lp.verdict}` });
      seen.current[line.id] = lp;
    }
    if (events.length) setFeed((prev) => [...prev, ...events].slice(-4));
  }, []);

  const start = useCallback(async (
    parts: Placement[],
    label: string,
    controller = new AbortController(),
    bomLines?: BomLine[],
    file = "",
    opts: { runId?: string; resume?: boolean; blob?: Blob | null; timing?: Timing } = {},
  ) => {
    // Only disconnects: the run itself goes on unless it is cancelled explicitly.
    run.current?.abort();
    run.current = controller;
    const bom = bomLines?.length ? bomLines : toBom(parts);
    let runId: string | undefined;
    if (live) {
      runId = opts.runId ?? crypto.randomUUID();
      sessionRef.current = runId;
      setSessionId(runId);
      setRunParam(runId);
      resumed.current = Boolean(opts.resume);
      if (!opts.resume) {
        const blob = opts.blob ?? null;
        blobRef.current = blob;
        saveSession(
          {
            id: runId,
            name: label,
            createdAt: Date.now(),
            bomFile: bomLines?.length ? file : "",
            lines: bom,
            mode: "best",
            status: "connecting",
            placements: blob ? undefined : parts,
            fileName: blob instanceof File ? blob.name : undefined,
          },
          blob ?? undefined,
        );
      }
    }
    setError("");
    setName(label);
    setPlacements(parts);
    setLines(bom);
    setBomFile(bomLines?.length ? file : "");
    setSourced({});
    setChosen({});
    setRescued([]);
    setPayment("none");
    setToday(Date.now());
    setProgress(null);
    setFeed([]);
    setTiming(opts.timing ?? {});
    seen.current = {};
    setPhase("sourcing");
    const onProgress = live ? (p: RunProgress) => run.current === controller && track(p, bom) : undefined;
    for await (const item of sourceBom(bom, controller.signal, { live, onProgress, runId, resume: opts.resume })) {
      if (controller.signal.aborted) return;
      setSourced((prev) => ({ ...prev, [item.lineId]: item }));
    }
    if (!controller.signal.aborted) setPhase("ready");
  }, [live, track]);

  // A saved board. In the real flow it is only shown: a sourcing run is paid, so it starts on a click.
  const open = useCallback((parts: Placement[], label: string) => {
    if (!live) {
      start(parts, label);
      return;
    }
    run.current?.abort();
    run.current = null;
    ++boardToken.current;
    sessionRef.current = "";
    setSessionId("");
    setRunParam(null);
    blobRef.current = null;
    setUploadArt(undefined);
    setModel("");
    setError("");
    setName(label);
    setPlacements(parts);
    setLines(toBom(parts));
    setBomFile("");
    setSourced({});
    setChosen({});
    setProgress(null);
    setFeed([]);
    setPhase("loaded");
  }, [live, start]);

  // Leaving the page only ends the stream: the run goes on and a reload re-attaches to it.
  useEffect(() => () => run.current?.abort(), []);

  // Reads an uploaded file and shows its board; the 3D model follows from /api/pcb-glb.
  const showUpload = useCallback(async (file: File) => {
    const upload = await readUpload(file);
    const art = upload.art;
    const token = ++boardToken.current;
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
          if (boardToken.current !== token) return;
          const model = URL.createObjectURL(glb);
          setUploadArt((prev) => ({ ...(prev ?? art ?? outlineOf(upload.placements)), model }));
          setModel("ready");
        })
        .catch((e) => {
          if (boardToken.current !== token) return;
          console.warn("3D export failed, showing boxes.", e);
          setModel("failed");
        });
    }
    return upload;
  }, []);

  // A stored session: an ordered one is shown as ordered, any other re-attaches to its run
  // (resume: never starts a new run).
  const restoreSession = useCallback(async (s: OrderSession) => {
    setError("");
    run.current?.abort();
    run.current = null;
    let parts = s.placements;
    let blob: File | null = null;
    if (!parts) {
      const stored = await getSessionFile(s.id);
      if (!stored) {
        setError("The file of this board is no longer stored in this browser.");
        return;
      }
      blob = stored instanceof File ? stored : new File([stored], s.fileName ?? "board.zip");
      parts = (await showUpload(blob)).placements;
    } else {
      ++boardToken.current;
      setUploadArt(undefined);
      setModel("");
    }
    blobRef.current = blob;
    setMode(s.ordered?.mode ?? s.mode);
    if (s.status === "ordered" && s.ordered) {
      sessionRef.current = s.id;
      setSessionId(s.id);
      setRunParam(s.id);
      setName(s.name);
      setPlacements(parts);
      setLines(s.lines);
      setBomFile(s.bomFile);
      setSourced(s.ordered.sourced);
      setChosen(s.ordered.chosen ?? {});
      setToday(s.ordered.today);
      setRescued(s.ordered.rescued);
      setPayment(s.ordered.paid ? "paid" : "demo");
      setProgress(null);
      setFeed([]);
      setTiming(s.timing ?? {});
      setPhase("ordered");
      return;
    }
    await start(parts, s.name, undefined, s.lines, s.bomFile, { runId: s.id, resume: true, timing: s.timing });
  }, [showUpload, start]);

  // Real flow: a reload restores the session in ?run=, else the latest unfinished one.
  // Declared before the Creem return below, which rewrites the address.
  useEffect(() => {
    if (!live) return;
    const params = new URLSearchParams(window.location.search);
    if (params.has("checkout_id") || params.has("board")) return;
    let stale = false;
    listSessions().then((all) => {
      if (stale) return;
      const s = pickSession(all, params.get("run"));
      if (s) restoreSession(s).catch((e) => setError(e instanceof Error ? e.message : "Could not restore that board."));
      else if (params.has("run")) setRunParam(null);
    });
    return () => {
      stale = true;
    };
    // Once, on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The run's clock.
  useEffect(() => {
    if (!progress || !RUN_ACTIVE.has(progress.status)) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [progress]);

  // The empty state lists the stored sessions.
  useEffect(() => {
    if (!live || phase !== "idle") return;
    let stale = false;
    listSessions().then((all) => !stale && setHistory(all.slice(0, 5)));
    return () => {
      stale = true;
    };
  }, [live, phase]);

  // Signed-in customers get their boards and orders saved to their account.
  useAccountSync({ name, placements, lines, sourced, phase, mode, today, paid: payment === "paid", open });

  // Starting another board while a run is going cancels that run, after asking.
  const confirmSwitch = () => {
    if (!(live && phase === "sourcing")) return true;
    if (!window.confirm("This cancels the running sourcing run.")) return false;
    const id = sessionRef.current;
    if (id) {
      cancelRun(id);
      updateSession(id, { status: "cancelled" });
    }
    run.current?.abort();
    run.current = null;
    return true;
  };

  const loadSample = async () => {
    if (!confirmSwitch()) return;
    try {
      ++boardToken.current;
      setUploadArt(undefined);
      setModel("");
      const csv = await fetch(SAMPLE_URL).then((r) => r.text());
      await start(parsePlacements(csv), SAMPLE_NAME);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load the sample board.");
    }
  };

  const loadFile = async (file: File | undefined) => {
    if (!file || !confirmSwitch()) return;
    try {
      const upload = await showUpload(file);
      await start(upload.placements, file.name, undefined, upload.lines, upload.bomFile, { blob: file });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not read that file.");
    }
  };

  const reopen = (s: OrderSession) => {
    if (!confirmSwitch()) return;
    restoreSession(s).catch((e) => setError(e instanceof Error ? e.message : "Could not restore that board."));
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
      setLines(order.lines ?? toBom(order.placements));
      setBomFile(order.bomFile ?? "");
      setSourced(order.sourced);
      setChosen(order.chosen ?? {});
      setMode(order.mode);
      setToday(order.today);
      setRescued(order.rescued ?? []);
      setPayment("paid");
      setPhase("ordered");
      if (live && order.sessionId) {
        sessionRef.current = order.sessionId;
        setSessionId(order.sessionId);
        setRunParam(order.sessionId);
      }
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

  // Real flow: the stored session follows the run, so a reload and the orders page show its state.
  const priced = Object.values(sourced).filter((item) => item.source === "live").length;
  const runStatus = progress?.status;
  useEffect(() => {
    if (!live || !sessionId || !runStatus || phase === "ordered") return;
    updateSession(sessionId, { status: runStatus, priced, timing });
  }, [live, sessionId, runStatus, priced, timing, phase]);
  useEffect(() => {
    if (!live || !sessionId || phase !== "ordered") return;
    updateSession(sessionId, { status: "ordered", ordered: { sourced, mode, today, rescued, chosen, paid: payment === "paid" } });
  }, [live, sessionId, phase, sourced, mode, today, rescued, chosen, payment]);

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
    if (!live && phase === "sourcing" && tableRef.current) {
      tableRef.current.scrollTop = tableRef.current.scrollHeight;
    }
  }, [sourced, phase, live]);

  const offerFor = (line: BomLine, m: Mode = mode): Offer | undefined => {
    const item = sourced[line.id];
    if (!item) return undefined;
    return rescued.includes(line.id) ? item.offers.fastest : item.offers[m];
  };
  const choose = (lineId: string, alt: Alternative | undefined) =>
    setChosen((prev) => {
      const next = { ...prev };
      if (alt?.offer) next[lineId] = { mpn: alt.mpn, offer: alt.offer };
      else delete next[lineId];
      return next;
    });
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
  const estimateCount = sourcedLines.filter((line) => sourced[line.id].source === "simulated").length;
  // Live runs: phase counters over the lines in the run.
  const runLines = progress ? Object.values(progress.lines) : [];
  const nRun = runLines.length;
  const identifiedCount = runLines.filter(
    (lp) => lp.manufacturer || lp.orderableMpn || !(lp.phase === "queued" || lp.phase === "identifying"),
  ).length;
  const finalCount = runLines.filter((lp) => FINAL_PHASES.has(lp.phase)).length;
  const runActive = live && phase === "sourcing";
  const pending = live && !!progress && (progress.status === "connecting" || progress.status === "queued" || progress.status === "running");
  const waiting = !progress || progress.status !== "running" || identifiedCount === 0;
  const pct = nRun
    ? Math.round(((0.3 * identifiedCount + 0.5 * liveCount + 0.2 * finalCount) / nRun) * 100)
    : 0;
  const stepPhase = progress ? phaseOf(progress.activity) : -1;
  const elapsed = timing.running ? clock((timing.ended ?? Math.max(now, timing.running)) - timing.running) : "00:00";
  const runLabel = (() => {
    if (!progress) return "";
    const q = `${progress.queriesOk} ${progress.queriesOk === 1 ? "query" : "queries"}`;
    switch (progress.status) {
      case "connecting":
        return "Connecting to the sourcing backend…";
      case "queued":
        return progress.queueAhead == null
          ? "Queued"
          : `Queued · ${progress.queueAhead} ${progress.queueAhead === 1 ? "run" : "runs"} ahead`;
      case "running":
        return `Running · ${elapsed} · ${q}`;
      case "complete":
        return `Complete · ${elapsed} · ${q}`;
      case "partial":
        return `Finished with gaps · ${elapsed} · ${q}`;
      case "failed":
        return `Run failed · ${q}`;
      case "cancelled":
        return `Stopped · ${elapsed} · ${q}`;
      case "unreachable":
        return "Sourcing backend unreachable · showing estimates";
      case "missing":
        return "Run not found on the sourcing backend";
    }
  })();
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
      JSON.stringify({ name, placements, lines, bomFile, sourced, chosen, mode, today, rescued, sessionId: sessionRef.current }),
    );

  // The footnote of the real flow: what the table shows right now, and where it comes from.
  const liveNote = () => {
    if (!progress) return "";
    const fx = "converted to EUR at the day's ECB rate";
    if (progress.status === "missing")
      return "The sourcing backend no longer has this run (unknown or expired). Start again to source this board in a new run; every search query is paid.";
    if (progress.status === "unreachable")
      return `The sourcing backend could not be reached: ${estimateCount} of ${lines.length} lines show estimates (marked Estimate), not live offers. The board and BOM are real.`;
    if (progress.status === "connecting" || progress.status === "queued")
      return `The board and BOM are real. The sourcing run is ${progress.status === "queued" ? "queued" : "starting"}; live offers appear line by line once it runs.`;
    if (RUN_ACTIVE.has(progress.status))
      return `Sourcing run in progress: ${liveCount} of ${lines.length} lines carry live offers so far (${fx}); "prelim." marks offers read before the line's verdict. The reliability index is simulated.`;
    return `Sourcing run ${progress.status === "cancelled" ? "stopped" : progress.status === "failed" ? "failed" : "finished"}: ${liveCount} of ${lines.length} lines carry live offers (marked Live, ${fx})${estimateCount ? `; ${estimateCount} ${estimateCount === 1 ? "line is an estimate" : "lines are estimates"} (marked Estimate), not offers` : ""}. The reliability index is simulated.`;
  };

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

  // Ends the run where it is and orders the lines priced so far.
  const orderSoFar = () => {
    if (sessionRef.current) cancelRun(sessionRef.current);
    run.current?.abort();
    run.current = null;
    setProgress((p) => p && { ...p, status: "cancelled" });
    setTiming((t) => ({ running: t.running, ended: t.ended ?? Date.now() }));
    setPhase("ready");
    order();
  };

  // Stops the run for good; the board and what was found stay, and so does the session.
  const cancel = () => {
    if (sessionRef.current) cancelRun(sessionRef.current);
    run.current?.abort();
    run.current = null;
    setProgress((p) => p && { ...p, status: "cancelled" });
    setTiming((t) => ({ running: t.running, ended: t.ended ?? Date.now() }));
    setPhase("ready");
  };

  // A new run for the same board, replacing the session of the old one.
  const startAgain = () => {
    const old = sessionRef.current;
    if (old) deleteSession(old);
    start(placements, name, undefined, lines, bomFile, { blob: blobRef.current });
  };

  // Forgets the board: deletes its session and stored file, back to the drop zone.
  const remove = () => {
    if (!confirmSwitch()) return;
    const id = sessionRef.current;
    if (id) deleteSession(id);
    run.current?.abort();
    run.current = null;
    ++boardToken.current;
    sessionRef.current = "";
    setSessionId("");
    setRunParam(null);
    blobRef.current = null;
    setName("");
    setPlacements([]);
    setLines([]);
    setBomFile("");
    setSourced({});
    setChosen({});
    setRescued([]);
    setPayment("none");
    setReceipt(null);
    setProgress(null);
    setFeed([]);
    setTiming({});
    setUploadArt(undefined);
    setModel("");
    setError("");
    setPhase("idle");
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
            entrance={live ? "drop" : "calm"}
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
            {live
              ? lines.length > 0 &&
                `${bomFile ? `BOM: ${bomFile}` : "BOM from board footprints"} · ${lines.length} lines · ${sourcedLines.length} priced`
              : placements.length > 0 &&
                `${sourcedLines.length} / ${lines.length} lines sourced · ${placements.length} parts`}
          </span>
        </div>
        {lines.length > 0 && (
          <>
            <div className="progress" aria-hidden>
              <span style={{ width: `${(sourcedLines.length / lines.length) * 100}%` }} />
            </div>
            <ul className="hud label" aria-live="off">
              {live ? (
                phase === "loaded" ? (
                  <li>Ready to source {lines.length} lines</li>
                ) : feed.length > 0 ? (
                  feed.map((event) => (
                    <li key={event.id} className="feed-in">
                      <span className="dim">{event.lead}</span> {event.text}
                    </li>
                  ))
                ) : (
                  progress && <li>{runLabel}</li>
                )
              ) : phase === "sourcing" ? (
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
        {/* The landing demo plays the sample board on its own: no loading or ordering there. */}
        {live && (
        <div className="viewer-actions">
          <button className="btn" onClick={() => fileRef.current?.click()}>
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
        )}
      </div>

      {live && (
      <div className="powered">
        <a href="https://keenable.ai" target="_blank" rel="noreferrer">
          <span className="label dim">Sourcing and risk index</span>
          <img className="powered-logo" src="/partners/keenable.png" alt="Keenable" />
          <span className="label dim">Time Machine search over historical supplier data ↗</span>
        </a>
        <a href="https://www.creem.io" target="_blank" rel="noreferrer">
          <span className="label dim">Checkout and payments</span>
          <img className="powered-logo" src="/partners/creem.svg" alt="Creem" />
          <span className="label dim">One payment for the whole bill of materials ↗</span>
        </a>
      </div>
      )}
      </div>

      <div className="demo-side">
      {error && (
        <p className="notice error" role="alert">
          {error}
        </p>
      )}

      {lines.length > 0 ? (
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

          {live && progress && (
            <div className={`runstrip ${progress.status}`} role="status">
              <span className="runstrip-state">
                <i className="runstrip-dot" aria-hidden />
                {runLabel}
              </span>
              {progress.shards.length > 0 && (
                <span className="runstrip-shards" aria-label="Search shards">
                  {progress.shards.map((shard) => (
                    <i key={shard.label} className={shardTone(shard.status)} title={`${shard.label}: ${shard.status}`} />
                  ))}
                </span>
              )}
              {nRun > 0 && (
                <span className="runstrip-count">
                  {identifiedCount}/{nRun} identified · {liveCount}/{nRun} priced · {finalCount}/{nRun} final
                </span>
              )}
              {pending && (
                <div className="runstrip-activity">
                  <div
                    className={`runbar${waiting ? " indeterminate" : ""}`}
                    role="progressbar"
                    aria-label="Sourcing progress"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={waiting ? undefined : pct}
                  >
                    <i style={waiting ? undefined : { width: `${pct}%` }} />
                  </div>
                  <div className="runstrip-current">
                    {progress.status === "queued"
                      ? progress.queueAhead == null
                        ? "Queued · starts automatically"
                        : `Queued · ${progress.queueAhead} ${progress.queueAhead === 1 ? "run" : "runs"} ahead · starts automatically`
                      : progress.status === "connecting"
                        ? "Connecting to the sourcing backend…"
                        : (progress.current ?? "Working…")}
                  </div>
                  {waiting && (
                    <div className="runstrip-hint">
                      First part data usually arrives within a minute, first offers after about 4–5 minutes.
                    </div>
                  )}
                  {progress.status === "running" && (
                    <ol className="runsteps" aria-label="Pipeline phases">
                      {PHASES.map((name, i) => (
                        <li key={name} className={i === stepPhase ? "on" : i < stepPhase ? "past" : ""}>
                          {name}
                        </li>
                      ))}
                    </ol>
                  )}
                </div>
              )}
              <span className="runstrip-actions">
                {runActive && RUN_ACTIVE.has(progress.status) && (
                  <button className="btn ghost small" onClick={cancel}>
                    Cancel
                  </button>
                )}
                {!runActive && phase !== "ordered" && RUN_RETRY.has(progress.status) && (
                  <button className="btn ghost small" onClick={startAgain} title="Starts a new, paid sourcing run for this board">
                    Start again
                  </button>
                )}
                <button className="btn ghost small" onClick={remove} title="Removes this board and its stored file from this browser">
                  New board
                </button>
              </span>
            </div>
          )}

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
                {(live ? lines : sourcedLines).map((line) => {
                  const offer = offerFor(line);
                  const item = sourced[line.id];
                  const lp = progress?.lines[line.id];
                  const late = isLate(line);
                  const wasRescued = rescued.includes(line.id);
                  const waiting = runActive && !(lp && FINAL_PHASES.has(lp.phase));
                  const identity = live && lp && (lp.manufacturer || lp.orderableMpn) ? lp : undefined;
                  // An obsolete part is marked, and a row of replacement suggestions follows it.
                  const obsolete = live && isObsolete(lp?.lifecycle);
                  const altRow = obsolete && (
                    <AlternativesRow
                      part={lp?.orderableMpn ?? line.val}
                      alternatives={lp?.alternatives}
                      searching={runActive && lp?.phase !== "done"}
                      colSpan={phase === "ordered" ? 10 : 9}
                      all={Boolean(altsOpen[line.id])}
                      chosen={chosen[line.id]?.mpn}
                      canChoose={phase === "sourcing" || phase === "ready"}
                      onChoose={(alt) => choose(line.id, alt)}
                      onToggle={() => setAltsOpen((prev) => ({ ...prev, [line.id]: !prev[line.id] }))}
                      onEnter={() => setHover(line.id)}
                      onLeave={() => setHover(null)}
                    />
                  );
                  const part = (
                    <td>
                      {line.val}
                      {identity ? (
                        <span className="sub ident">
                          {[identity.manufacturer, identity.orderableMpn !== line.val && identity.orderableMpn]
                            .filter(Boolean)
                            .join(" · ")}
                          {identity.lifecycle && (
                            <span className={`lc lc-${identity.lifecycle.toLowerCase()}`}>{identity.lifecycle.replace(/_/g, " ")}</span>
                          )}
                          {identity.datasheetUrl && (
                            <a href={identity.datasheetUrl} target="_blank" rel="noreferrer">
                              Datasheet ↗
                            </a>
                          )}
                        </span>
                      ) : null}
                      <span className="sub">
                        {identity ? [identity.package, identity.function].filter(Boolean).join(" · ") || line.category : line.category}
                      </span>
                      {chosen[line.id] && <span className="sub swapped">Ordering {chosen[line.id].mpn} instead</span>}
                      {live && waiting && !identity && <span className="skel" aria-hidden />}
                      {live && lp && (item?.provisional || !item || !FINAL_PHASES.has(lp.phase)) && phase !== "ordered" && (
                        <span className="sub state">{lineStatus(lp, runActive)}</span>
                      )}
                    </td>
                  );
                  if (!offer) {
                    return (
                      <Fragment key={`${line.id}:${lp?.phase}:${identity ? 1 : 0}:${lp?.nAlternatives}`}>
                      <tr
                        className={["pending", obsolete && "obsolete"].filter(Boolean).join(" ")}
                        onMouseEnter={() => setHover(line.id)}
                        onMouseLeave={() => setHover(null)}
                      >
                        <td>{line.qty}</td>
                        {part}
                        <td className="dim">
                          {line.refs.slice(0, 3).join(" ")}
                          {line.refs.length > 3 && ` +${line.refs.length - 3}`}
                        </td>
                        <td className="dim">{waiting ? <span className="skel" aria-hidden /> : lineStatus(lp, runActive) || "–"}</td>
                        {[0, 1, 2, 3, 4].map((i) => (
                          <td key={i} className={i === 1 || i === 2 || i === 4 ? "num dim" : "dim"}>
                            {waiting ? <span className="skel short" aria-hidden /> : "–"}
                          </td>
                        ))}
                        {phase === "ordered" && <td className="dim">Not ordered</td>}
                      </tr>
                      {altRow}
                      </Fragment>
                    );
                  }
                  const prelim = live && item?.provisional && phase !== "ordered";
                  return (
                    <Fragment key={live ? `${line.id}:${lp?.phase}:${lp?.nOffers}:${item?.provisional ? 1 : 0}:${identity ? 1 : 0}:${lp?.nAlternatives}` : line.id}>
                    <tr
                      className={[late && "late", prelim && "prelim", obsolete && "obsolete"].filter(Boolean).join(" ") || undefined}
                      onMouseEnter={() => setHover(line.id)}
                      onMouseLeave={() => setHover(null)}
                    >
                      <td>{line.qty}</td>
                      {live ? (
                        part
                      ) : (
                        <td>
                          {line.val}
                          <span className="sub">{line.category}</span>
                        </td>
                      )}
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
                        {item?.source === "live" && (prelim ? <span className="live prelim-tag">prelim.</span> : <span className="live">Live</span>)}
                        {live && item?.source === "simulated" && <span className="live est">Estimate</span>}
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
                    {altRow}
                    </Fragment>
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
            ) : phase === "loaded" ? (
              <button className="btn big" onClick={() => start(placements, name, undefined, lines, bomFile)}>
                Start sourcing · {lines.length} lines
              </button>
            ) : live ? (
              <div className="order-actions">
                {runActive && liveCount > 0 && (
                  <button className="btn ghost" disabled={busy} onClick={orderSoFar}>
                    Order what is found so far
                  </button>
                )}
                <button className="btn big" disabled={phase !== "ready" || busy || sourcedLines.length === 0} onClick={order}>
                  {phase === "sourcing"
                    ? "Sourcing via Keenable…"
                    : busy
                      ? "Opening Creem checkout…"
                      : "Order everything · Creem"}
                </button>
              </div>
            ) : null}
          </div>
          {live && phase === "ready" ? (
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
            {live && phase === "loaded"
              ? `Nothing is sourced yet. Start sourcing to search distributors for all ${lines.length} lines through Keenable; every search query is paid.`
              : live && progress
                ? liveNote()
                : liveCount > 0
              ? `The board and part positions are real. ${liveCount} of ${sourcedLines.length} lines carry live offers from the sourcing run (marked Live), converted to EUR at the day's ECB rate; the other lines and the reliability index are simulated.`
              : "Demo data: the board and part positions are real. Prices, suppliers, dates and the reliability index are simulated until the sourcing run is connected."}
          </p>
        </>
      ) : (
        <div className="demo-empty">
          <div>
            <p>Load a board to see its parts, three ways to buy them and the total.</p>
            {live && history.length > 0 && (
              <div className="recent-boards">
                <p className="label dim">Recent boards</p>
                <ul>
                  {history.map((s) => (
                    <li key={s.id}>
                      <button onClick={() => reopen(s)}>
                        <strong>{s.name}</strong>
                        <span className="label dim">
                          {new Date(s.createdAt).toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })}
                          {" · "}
                          {sessionStateLabel(s)} · {s.lines.length} lines
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </div>
      )}
      </div>
    </div>
  );
}
