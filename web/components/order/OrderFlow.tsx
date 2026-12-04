"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { readUpload, toBom } from "@/lib/board";
import { CREDITS_CHANGED } from "@/app/dashboard/credits/BuyCredits";
import { COUNTRY_OPTIONS, DEFAULT_COUNTRY, countryName, isCountry } from "@/lib/countries";
import { creditsText, LINE_COST, runCost } from "@/lib/credits";
import { dateTime, eur } from "@/lib/format";
import {
  deleteSession,
  getSessionFile,
  listSessions,
  pickSession,
  NEW_ORDER_EVENT,
  fetchRunBoard,
  storeRunBoard,
  saveSession,
  sessionStateLabel,
  setRunParam,
  updateSession,
  type OrderSession,
} from "@/lib/session";
import { altEligibleIds, altSearching, requestAlternatives } from "@/lib/sourcer/alternatives";
import { boardCount, MAX_BOARDS } from "@/lib/sourcer/client";
import { cancelRun } from "@/lib/sourcer/orders";
import { MODES } from "@/lib/sourcer/pricing";
import { sourceBom } from "@/lib/sourcing";
import { usePageRestore } from "@/lib/usePageRestore";
import type { BomLine, LineProgress, Mode, Offer, Placement, RunProgress } from "@/lib/types";
import AlternativesRow, { isObsolete } from "../Alternatives";
import FindAlternatives from "../FindAlternatives";
import type { PartState } from "../BoardView";
import { PromoField } from "../CreemPanel";
import { useAccountSync } from "../useAccountSync";
import { initialState, orderReducer, type Board, type FeedEvent } from "./orderReducer";
import PartDetail from "./PartDetail";
import UploadFormat from "./UploadFormat";
import RunStrip, { FINAL_PHASES, lineStatus, RUN_ACTIVE, RUN_RETRY, runLabel, useClock, type Timing } from "./RunStrip";
import { ModeTabs, outlineOf, PartsTable, summarize, Viewer, type RowDetail } from "./shared";
import { ORDERING_ENABLED, ORDERING_PAUSED } from "@/lib/ordering";

// The real order flow (/dashboard/order): upload a board, watch its sourcing run, order it.
// Prices come from the run only; a line without one is shown as needing a quote and stays off
// the order. The order is created and priced on the server (POST /api/orders), then paid through
// Creem (POST /api/checkout); the browser never marks anything paid.

const boardOf = (placements: Placement[], name: string, lines?: BomLine[], bomFile = ""): Board =>
  lines?.length ? { name, placements, lines, bomFile } : { name, placements, lines: toBom(placements), bomFile: "" };

const errorText = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);

type CheckoutStep = "stopping" | "placing" | "checkout" | "redirect" | "order";

/** What an order button says on its way from the click to Creem's checkout page. */
const CHECKOUT_LABEL: Record<CheckoutStep, string> = {
  stopping: "Stopping the run…",
  placing: "Placing the order…",
  checkout: "Opening Creem…",
  redirect: "Redirecting to Creem…",
  order: "Opening the order…",
};

/** The 3D export answered with a reason to show instead of the model. */
class ModelRefused extends Error {}

/**
 * `runId` shows that one run on its own page (/dashboard/runs/<id>): no drop zone, and the
 * address names the run in its path instead of `?run=`.
 */
export default function OrderFlow({ runId: runPage }: { runId?: string } = {}) {
  const router = useRouter();
  const [state, dispatch] = useReducer(orderReducer, initialState);
  const { phase, name, placements, lines, bomFile, sourced, chosen, mode, progress, sessionId, orderId } = state;
  const [hover, setHover] = useState<string | null>(null);
  // Lines whose replacement suggestions are all shown. Kept here because a row remounts on progress.
  const [altsOpen, setAltsOpen] = useState<Record<string, boolean>>({});
  const [detailOf, setDetailOf] = useState<string | null>(null);
  // The packed KiCad board of the upload, kept for the fit check of a replacement. Null without one.
  const [kicad, setKicad] = useState<Uint8Array | null>(null);
  const [promo, setPromo] = useState("");
  // Which order button is working, and how far it got on the way to the Creem checkout.
  const [checkout, setCheckout] = useState<{ from: "found" | "all" | "remote"; step: CheckoutStep } | null>(null);
  const [history, setHistory] = useState<OrderSession[]>([]);
  /** A run in ?run= whose board is not stored in this browser (another device, or an agent's run). */
  const [remoteRun, setRemoteRun] = useState<string | null>(null);
  const run = useRef<AbortController | null>(null);
  /** Follows a finished run while the alternatives asked for after it are searched. */
  const altWatch = useRef<AbortController | null>(null);
  /** The current session (run) id, for callbacks that outlive a render. */
  const sessionRef = useRef("");
  /** The uploaded file of the current board, kept for "Start again". */
  const blobRef = useRef<Blob | null>(null);
  /** Bumped on every board change; a late 3D model of an earlier board is dropped. */
  const boardToken = useRef(0);
  const seen = useRef<Record<string, LineProgress>>({});
  const feedId = useRef(0);
  const country = useRef<Promise<string> | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  /** The delivery country picked on this page for the next run ("" until the account's is known). */
  const [deliverTo, setDeliverTo] = useState("");
  const deliverRef = useRef("");
  deliverRef.current = deliverTo;
  /**
   * Boards to build in the next run, chosen before it starts (an upload starts it). Each part is
   * bought once for all boards, so MOQs, order multiples and price breaks apply to the whole need.
   */
  const [boards, setBoards] = useState(1);
  const boardsRef = useRef(1);
  boardsRef.current = boards;

  /** Names the shown run in the address: `?run=` here, the path on a run's page. */
  const showRun = useCallback(
    (id: string | null) => {
      if (!runPage) return setRunParam(id);
      if (id && id !== runPage) window.history.replaceState(window.history.state, "", `/dashboard/runs/${encodeURIComponent(id)}`);
    },
    [runPage],
  );

  /** The account's delivery country, else the default. Asked once. */
  const accountCountry = () =>
    (country.current ??= fetch("/api/account")
      .then((r) => (r.ok ? r.json() : null))
      .then((a) => (isCountry(a?.profile?.country) ? a.profile.country : DEFAULT_COUNTRY))
      .catch(() => DEFAULT_COUNTRY));

  /**
   * The delivery country of a new run: the one picked on the page, else the account's. Transit and
   * customs days, and so every delivery date of the run, are computed for it.
   */
  const destination = async () => deliverRef.current || (await accountCountry());

  /**
   * Stops watching the current run. With `cancel` the run itself is stopped in the backend too,
   * so it costs nothing further; resolves once the backend has answered.
   */
  const stop = useCallback(async (cancel: boolean) => {
    run.current?.abort();
    altWatch.current?.abort();
    run.current = null;
    const id = sessionRef.current;
    if (!cancel || !id) return;
    await Promise.all([cancelRun(id), updateSession(id, { status: "cancelled" })]);
  }, []);

  /** Feed events for the lines that moved on since the last report, newest last. */
  const eventsOf = useCallback((p: RunProgress, bom: BomLine[]) => {
    const events: FeedEvent[] = [];
    for (const line of bom) {
      const lp = p.lines[line.id];
      if (!lp) continue;
      const before = seen.current[line.id];
      const part = lp.orderableMpn ?? line.val;
      if (!before?.manufacturer && !before?.orderableMpn && (lp.manufacturer || lp.orderableMpn))
        events.push({ id: ++feedId.current, lead: "Identified", text: [part, lp.manufacturer, lp.lifecycle].filter(Boolean).join(" · ") });
      if (!before?.nOffers && lp.nOffers > 0) events.push({ id: ++feedId.current, lead: `${lp.nOffers} offers`, text: `for ${part}` });
      if (!before?.verdict && lp.verdict)
        events.push({ id: ++feedId.current, lead: "Final:", text: lp.best ? `${part} → ${lp.best}` : `${part} · ${lp.verdict}` });
      seen.current[line.id] = lp;
    }
    return events;
  }, []);

  /**
   * Sources a board: starts a new (paid) run, or with `resume` re-attaches to the stored one.
   * A new run gets a stored session with its file, so a reload finds it again.
   */
  const source = useCallback(
    async (
      board: Board,
      opts: { runId?: string; resume?: boolean; blob?: Blob | null; timing?: Timing; mode?: Mode; orderId?: string; unpriced?: string[] } = {},
    ) => {
      await stop(false);
      const controller = new AbortController();
      run.current = controller;
      const runId = opts.runId ?? crypto.randomUUID();
      sessionRef.current = runId;
      showRun(runId);
      seen.current = {};
      setAltsOpen({});
      if (!opts.resume) {
        const blob = opts.blob ?? null;
        blobRef.current = blob;
        const session: OrderSession = {
          id: runId,
          name: board.name,
          createdAt: Date.now(),
          bomFile: board.bomFile,
          lines: board.lines,
          mode: opts.mode ?? "best", // follows the page, see the effect below
          status: "connecting",
          placements: blob ? undefined : board.placements,
          fileName: blob instanceof File ? blob.name : undefined,
        };
        saveSession(session, blob ?? undefined);
        // The server keeps the placements too, for a file too large to store there.
        storeRunBoard({ ...session, placements: board.placements }, blob);
      }
      dispatch({ type: "board", board, phase: "sourcing", sessionId: runId, at: Date.now(), timing: opts.timing, mode: opts.mode, orderId: opts.orderId, unpriced: opts.unpriced });
      let charged = Boolean(opts.resume);
      const onProgress = (p: RunProgress) => {
        // The backend took the run and its credit: the side menu reads the balance again.
        if (!charged && p.status !== "connecting" && p.status !== "no_credits" && p.status !== "unreachable") {
          charged = true;
          window.dispatchEvent(new Event(CREDITS_CHANGED));
        }
        if (run.current === controller) dispatch({ type: "progress", progress: p, events: eventsOf(p, board.lines), at: Date.now(), resumed: Boolean(opts.resume) });
      };
      try {
        const to = opts.resume ? "" : await destination();
        const buildQty = opts.resume ? undefined : boardsRef.current;
        for await (const item of sourceBom(board.lines, controller.signal, { destination: to, buildQty, onProgress, runId, resume: opts.resume })) {
          if (controller.signal.aborted) return;
          dispatch({ type: "item", item });
        }
      } catch (e) {
        if (!controller.signal.aborted) dispatch({ type: "error", error: errorText(e, "The sourcing run failed.") });
      }
      if (!controller.signal.aborted) dispatch({ type: "ended" });
    },
    [stop, eventsOf, showRun],
  );

  /** A saved board is only shown: a sourcing run is paid, so it starts on a click. */
  const open = useCallback(
    (parts: Placement[], label: string) => {
      stop(false);
      ++boardToken.current;
      sessionRef.current = "";
      showRun(null);
      blobRef.current = null;
      setKicad(null);
      dispatch({ type: "art", model: "" });
      dispatch({ type: "board", board: boardOf(parts, label), phase: "loaded", sessionId: "", at: Date.now() });
    },
    [stop, showRun],
  );

  /** Reads an uploaded file and shows its board; the 3D model follows from /api/pcb-glb. */
  const showUpload = useCallback(async (file: File) => {
    const upload = await readUpload(file);
    const art = upload.art;
    const token = ++boardToken.current;
    setKicad(upload.board ?? null);
    dispatch({ type: "art", art, model: upload.board ? "exporting" : "" });
    if (upload.board) {
      // KiCad export on Verda, about 10-30 s. The parts start as boxes and switch to their models.
      fetch("/api/pcb-glb", { method: "POST", body: upload.board as BlobPart })
        .then(async (r) => {
          if (r.status === 401) throw new ModelRefused("sign in to see the 3D model, showing boxes");
          if (r.status === 429) throw new ModelRefused("too many 3D exports, try again later; showing boxes");
          if (!r.ok) throw new Error((await r.json().catch(() => null))?.error ?? r.statusText);
          return r.blob();
        })
        .then((glb) => {
          if (boardToken.current !== token) return;
          dispatch({ type: "art", art: { ...(art ?? outlineOf(upload.placements)), model: URL.createObjectURL(glb) }, model: "ready" });
        })
        .catch((e) => {
          if (boardToken.current !== token) return;
          if (!(e instanceof ModelRefused)) console.warn("3D export failed, showing boxes.", e);
          dispatch({ type: "art", art, model: "failed", modelNote: e instanceof ModelRefused ? e.message : "" });
        });
    }
    return upload;
  }, []);

  /** A stored session re-attaches to its run (never starts a new one); one that ordered keeps its order. */
  const restore = useCallback(
    async (s: OrderSession) => {
      await stop(false);
      let parts = s.placements;
      let blob: File | null = null;
      if (!parts) {
        const stored = await getSessionFile(s.id);
        if (!stored) {
          dispatch({ type: "error", error: "The file of this board is no longer stored in this browser." });
          return;
        }
        blob = stored instanceof File ? stored : new File([stored], s.fileName ?? "board.zip");
        parts = (await showUpload(blob)).placements;
      } else {
        ++boardToken.current;
        setKicad(null);
        dispatch({ type: "art", model: "" });
      }
      blobRef.current = blob;
      await source(
        { name: s.name, placements: parts, lines: s.lines, bomFile: s.bomFile },
        { runId: s.id, resume: true, timing: s.timing, mode: s.mode, orderId: s.orderId, unpriced: s.unpriced },
      );
    },
    [stop, showUpload, source],
  );

  // A reload restores the session in ?run=; without it the page starts empty. ?board= opens a saved board.
  // A run not stored in this browser comes from the server when it has its board.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (!runPage && params.has("board")) return;
    let stale = false;
    const runParam = runPage ?? params.get("run");
    listSessions()
      .then(async (all) => pickSession(all, runParam) ?? (runParam ? await fetchRunBoard(runParam) : undefined))
      .then((s) => {
        if (stale) return;
        if (s) restore(s).catch((e) => dispatch({ type: "error", error: errorText(e, "Could not restore that board.") }));
        else if (runParam) setRemoteRun(runParam);
      });
    return () => {
      stale = true;
    };
    // Once, on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The picker starts on the account's country.
  useEffect(() => {
    accountCountry().then((c) => setDeliverTo((picked) => picked || c));
    // Once, on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A reopened run brings its own board count; Start again uses it unless it is changed.
  const runBuildQty = state.progress?.buildQty;
  useEffect(() => {
    if (runBuildQty) setBoards(runBuildQty);
  }, [runBuildQty]);

  // Leaving the page only ends the stream: the run goes on and a reload re-attaches to it.
  useEffect(() => () => {
    run.current?.abort();
    altWatch.current?.abort();
  }, []);

  // The empty state lists the stored sessions.
  useEffect(() => {
    if (phase !== "idle") return;
    let stale = false;
    listSessions().then((all) => !stale && setHistory(all.slice(0, 5)));
    return () => {
      stale = true;
    };
  }, [phase]);

  useAccountSync({ name, placements, lines: lines.length, sourced: phase === "ready", open });

  // The stored session follows the run, so a reload and the orders page show its state.
  const priced = Object.keys(sourced).length;
  const runStatus = progress?.status;
  useEffect(() => {
    if (!sessionId || !runStatus || orderId) return;
    updateSession(sessionId, { status: runStatus, priced, timing: state.timing, mode });
  }, [sessionId, runStatus, priced, state.timing, mode, orderId]);

  const runActive = phase === "sourcing";
  const now = useClock(Boolean(progress && RUN_ACTIVE.has(progress.status)));

  /** Starting another board while a run is going stops that run, after asking. */
  const confirmSwitch = async () => {
    if (!runActive) return true;
    if (!window.confirm("This stops the running sourcing run.")) return false;
    await stop(true);
    return true;
  };

  const loadFile = async (file: File | undefined) => {
    if (!file || !(await confirmSwitch())) return;
    try {
      const upload = await showUpload(file);
      // A run costs credits per line, so the upload is only shown: with its price, and the run starts on a click.
      await stop(false);
      sessionRef.current = "";
      showRun(null);
      blobRef.current = file;
      dispatch({ type: "board", board: boardOf(upload.placements, file.name, upload.lines, upload.bomFile), phase: "loaded", sessionId: "", at: Date.now() });
    } catch (e) {
      dispatch({ type: "error", error: errorText(e, "Could not read that file.") });
    }
  };

  const reopen = async (s: OrderSession) => {
    if (!(await confirmSwitch())) return;
    restore(s).catch((e) => dispatch({ type: "error", error: errorText(e, "Could not restore that board.") }));
  };

  /** Stops the run for good; the board and what was found stay, and so does the session. */
  const stopRun = async () => {
    await stop(true);
    dispatch({ type: "stopped", at: Date.now() });
  };

  /** A new run for the same board, replacing the session of the old one. */
  const startAgain = () => {
    if (sessionRef.current) deleteSession(sessionRef.current);
    source({ name, placements, lines, bomFile }, { blob: blobRef.current });
  };

  // "New order" while this page is open: back to the drop zone. Only the stream ends; the run
  // goes on in the backend and stays on the orders page.
  useEffect(() => {
    if (runPage) return;
    const onNew = () => {
      stop(false);
      ++boardToken.current;
      sessionRef.current = "";
      setRunParam(null);
      blobRef.current = null;
      setRemoteRun(null);
      dispatch({ type: "art", model: "" });
      dispatch({ type: "reset" });
    };
    window.addEventListener(NEW_ORDER_EVENT, onNew);
    return () => window.removeEventListener(NEW_ORDER_EVENT, onNew);
  }, [runPage, stop]);

  /** Forgets the board: deletes its session and stored file, back to the drop zone. */
  const remove = async () => {
    if (!(await confirmSwitch())) return;
    await stop(false);
    if (sessionRef.current) deleteSession(sessionRef.current);
    ++boardToken.current;
    if (runPage) return router.push("/dashboard/order");
    sessionRef.current = "";
    setRunParam(null);
    blobRef.current = null;
    setKicad(null);
    dispatch({ type: "art", model: "" });
    dispatch({ type: "reset" });
  };

  /**
   * Asks for alternatives for every line of the finished run that has none, then follows the run
   * (without resetting the board or the chosen replacements) until they are searched.
   */
  const findAlternatives = async () => {
    const runId = sessionRef.current;
    if (!runId || !progress) return "No run to search alternatives for.";
    const error = await requestAlternatives(runId, altEligibleIds(Object.values(progress.lines)));
    if (error) return error;
    if (runActive) return null; // the run's own stream is still open and shows the search
    altWatch.current?.abort();
    const controller = new AbortController();
    altWatch.current = controller;
    const onProgress = (p: RunProgress) =>
      // Only the finished run's documents: while the stream connects or drops, the run stays as shown.
      altWatch.current === controller && (p.status === "complete" || p.status === "partial") &&
      dispatch({ type: "progress", progress: p, events: [], at: Date.now(), resumed: true });
    (async () => {
      try {
        for await (const item of sourceBom(lines, controller.signal, { destination: "", onProgress, runId, resume: true })) {
          if (controller.signal.aborted) return;
          dispatch({ type: "item", item });
        }
      } catch (e) {
        console.warn("Following the alternatives search failed:", e);
      }
    })();
    return null;
  };

  /**
   * Creates the order on the server from the run (it prices every final line itself and lists the
   * unpriced ones), then opens its Creem checkout. Without a checkout (503 or any failure) the
   * order's page shows it as unpaid. `stopFirst` ends the run first, so the lines found so far
   * count as final.
   */
  const placeOrder = async (stopFirst: boolean, runId = sessionRef.current) => {
    if (!runId) return;
    const local = runId === sessionRef.current;
    const from = stopFirst ? "found" : local ? "all" : "remote";
    dispatch({ type: "busy", busy: true });
    if (stopFirst) {
      setCheckout({ from, step: "stopping" });
      await stopRun();
    }
    setCheckout({ from, step: "placing" });
    const picks: Record<string, string> = {};
    for (const [lineId, alt] of Object.entries(chosen)) {
      const runLine = progress?.lines[lineId]?.runLineId;
      if (runLine != null) picks[String(runLine)] = alt.mpn;
    }
    let order: { id: string };
    let unpriced: string[];
    try {
      const res = await fetch("/api/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ runId, mode, picks, board: name }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || typeof data?.order?.id !== "string") throw new Error(data?.error ?? "The order could not be placed.");
      order = data.order;
      unpriced = Array.isArray(data.unpriced) ? data.unpriced : [];
    } catch (e) {
      setCheckout(null);
      dispatch({ type: "error", error: errorText(e, "The order could not be placed.") });
      return;
    }
    if (local) {
      dispatch({ type: "ordered", orderId: order.id, unpriced });
      await updateSession(runId, { status: "ordered", orderId: order.id, unpriced, mode });
    }
    setCheckout({ from, step: "checkout" });
    try {
      const res = await fetch("/api/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orderId: order.id, promoCode: promo || undefined }),
      });
      const url = res.ok ? (await res.json().catch(() => null))?.url : undefined;
      if (typeof url === "string" && url) {
        setCheckout({ from, step: "redirect" });
        window.location.assign(url);
        return;
      }
    } catch {
      // The order is stored; its page offers the payment again.
    }
    setCheckout({ from, step: "order" });
    router.push(`/dashboard/orders/${encodeURIComponent(order.id)}`);
  };

  // Back from Creem with the back button: the page returns as it was left, mid-redirect.
  usePageRestore(() => {
    setCheckout(null);
    dispatch({ type: "busy", busy: false });
  });
  const busyOn = (from: "found" | "all" | "remote") => checkout?.from === from;

  // A chosen alternative replaces its line's offer in all three plans.
  const offerFor = useCallback(
    (line: BomLine, m: Mode = mode): Offer | undefined => chosen[line.id]?.offer ?? sourced[line.id]?.offers[m],
    [chosen, sourced, mode],
  );
  /** Saves the parts list with the offer picked for each line (and all three plans' offers) as a JSON file. */
  const downloadParts = () => {
    const data = {
      board: name,
      mode,
      boards: runBoards,
      runId: sessionId || undefined,
      exportedAt: new Date().toISOString(),
      lines: lines.map((line) => {
        const offer = offerFor(line);
        const lp = progress?.lines[line.id];
        const mpn = offer?.mpn ?? chosen[line.id]?.mpn ?? lp?.orderableMpn;
        return {
          ...line,
          mpn: mpn ?? null,
          manufacturer: lp?.manufacturer ?? null,
          supplier: offer?.supplier ?? null,
          orderCode: offer?.orderCode ?? null,
          orderUrl: offer
            ? offer.buyUrl ?? offer.url ?? offer.searchUrl ?? sellerSearch(offer.supplier, offer.orderCode ?? mpn ?? line.val)
            : lp?.productUrl ?? (mpn ? sellerSearch("", mpn) : null),
          productUrl: lp?.productUrl ?? null,
          datasheetUrl: lp?.datasheetUrl ?? null,
          offer: offer ?? null,
          offers: sourced[line.id]?.offers ?? null,
        };
      }),
    };
    const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `${(name || "parts").replace(/[^\w.-]+/g, "_")}-parts.json`;
    a.click();
    URL.revokeObjectURL(url);
  };
  /** Lines with the same part go into one run line: bought (and paid) once, on the first of them. */
  const pooledInto = useCallback(
    (line: BomLine) => (chosen[line.id] ? undefined : sourced[line.id]?.runLineId),
    [chosen, sourced],
  );
  const summary = useCallback((m: Mode) => summarize(lines, offerFor, m, pooledInto), [lines, offerFor, pooledInto]);
  const current = useMemo(() => summary(mode), [summary, mode]);
  const ordered = Boolean(orderId);
  const unpricedCount = lines.length - current.priced;
  /** Boards the shown run buys for (the run's own count once it is read), else the next run's. */
  const runBoards = progress?.buildQty ?? boards;
  const firstOfRunLine = new Map<number, BomLine>();
  for (const line of lines) {
    const key = pooledInto(line);
    if (key !== undefined && !firstOfRunLine.has(key)) firstOfRunLine.set(key, line);
  }

  const states: Record<string, PartState> = {};
  for (const line of lines) if (offerFor(line)) states[line.id] = "sourced";

  const detail = (line: BomLine): RowDetail => {
    const item = sourced[line.id];
    const lp = progress?.lines[line.id];
    const waiting = runActive && !(lp && FINAL_PHASES.has(lp.phase));
    const identity = lp && (lp.manufacturer || lp.orderableMpn) ? lp : undefined;
    const obsolete = isObsolete(lp?.lifecycle);
    const prelim = Boolean(item?.provisional) && !chosen[line.id];
    return {
      key: `${line.id}:${lp?.phase}:${lp?.nOffers}:${prelim ? 1 : 0}:${identity ? 1 : 0}:${lp?.nAlternatives}:${item ? 1 : 0}`,
      className: [prelim && "prelim", obsolete && "obsolete"].filter(Boolean).join(" ") || undefined,
      pooledWith: (() => {
        const key = pooledInto(line);
        const first = key !== undefined ? firstOfRunLine.get(key) : undefined;
        return first && first.id !== line.id ? first.val : undefined;
      })(),
      waiting,
      empty: runActive ? lineStatus(lp, true) || "–" : "No price yet · needs a quote",
      tag: chosen[line.id] ? (
        <span className="live">Replacement</span>
      ) : prelim ? (
        <span className="live prelim-tag">prelim.</span>
      ) : (
        <span className="live">Live</span>
      ),
      part: (
        <>
          {identity && (
            <span className="sub ident">
              {[identity.manufacturer, identity.orderableMpn !== line.val && identity.orderableMpn].filter(Boolean).join(" · ")}
              {identity.lifecycle && (
                <span className={`lc lc-${identity.lifecycle.toLowerCase()}`}>{identity.lifecycle.replace(/_/g, " ")}</span>
              )}
              {identity.datasheetUrl && (
                <a href={identity.datasheetUrl} target="_blank" rel="noreferrer">
                  Datasheet ↗
                </a>
              )}
            </span>
          )}
          <span className="sub">{identity ? [identity.package, identity.function].filter(Boolean).join(" · ") || line.category : line.category}</span>
          {chosen[line.id] && <span className="sub swapped">Ordering {chosen[line.id].mpn} instead</span>}
          {waiting && !identity && <span className="skel" aria-hidden />}
          {lp && (prelim || !item || !FINAL_PHASES.has(lp.phase)) && !ordered && <span className="sub state">{lineStatus(lp, runActive)}</span>}
        </>
      ),
      onOpen: () => setDetailOf(line.id),
      openLabel: `${line.val}: details and risk analysis`,
      after: (obsolete || Boolean(lp?.nAlternatives) || Boolean(lp?.altSearch)) && (
        <AlternativesRow
          part={lp?.orderableMpn ?? line.val}
          alternatives={lp?.alternatives}
          searching={(runActive && lp?.phase !== "done") || altSearching(lp)}
          colSpan={8}
          all={Boolean(altsOpen[line.id])}
          chosen={chosen[line.id]?.mpn}
          canChoose={(phase === "sourcing" || phase === "ready") && !ordered}
          onChoose={(alt) => dispatch({ type: "choose", lineId: line.id, alt })}
          onToggle={() => setAltsOpen((prev) => ({ ...prev, [line.id]: !prev[line.id] }))}
          onEnter={() => setHover(line.id)}
          onLeave={() => setHover(null)}
          board={kicad}
          refs={line.refs}
          original={{
            mpn: lp?.orderableMpn ?? line.val,
            manufacturer: lp?.manufacturer,
            package: lp?.package,
            urls: [lp?.datasheetUrl, lp?.productUrl].filter((u): u is string => Boolean(u)),
          }}
        />
      ),
    };
  };

  const detailLine = detailOf ? lines.find((l) => l.id === detailOf) : undefined;

  // The footnote: what the table shows right now, and where it comes from.
  const note = (() => {
    if (phase === "loaded")
      return `Nothing is sourced yet. Start sourcing to search distributors for all ${lines.length} lines for ${boards} ${boards === 1 ? "board" : "boards"} through Keenable, for ${creditsText(runCost(lines.length))} (${LINE_COST} per line; a line sourced in the last 24 hours costs less), with delivery dates to ${countryName(deliverTo || DEFAULT_COUNTRY)}.`;
    if (!progress) return "";
    const fx = `for ${runBoards} ${runBoards === 1 ? "board" : "boards"}, each part bought once for all of them at the seller's minimum order, order multiple or a cheaper price break, converted to EUR at the day's ECB rate`;
    const gaps = unpricedCount
      ? ` ${unpricedCount} ${unpricedCount === 1 ? "line has" : "lines have"} no price yet: ${unpricedCount === 1 ? "it needs" : "they need"} a quote and ${unpricedCount === 1 ? "is" : "are"} left out of the totals and the order.`
      : "";
    switch (progress.status) {
      case "missing":
        return "The sourcing backend no longer has this run (unknown or expired). Start again to source this board in a new run; every search query is paid.";
      case "no_credits":
        return `A sourcing run costs ${LINE_COST} credits per line, ${creditsText(runCost(lines.length))} for this board, and this account has fewer, so the run did not start and nothing was charged. Buy credits, then start again.`;
      case "unreachable":
        return "The sourcing backend could not be reached, so there are no prices for this board yet. Nothing is estimated.";
      case "connecting":
      case "queued":
        return `The sourcing run is ${progress.status === "queued" ? "queued" : "starting"}; offers appear line by line once it runs.`;
      case "running":
        return `Sourcing run in progress: ${current.priced} of ${lines.length} lines have offers so far (${fx}); "prelim." marks offers read before the line's verdict.`;
      default:
        return `Sourcing run ${progress.status === "cancelled" ? "stopped" : progress.status === "failed" ? "failed" : "finished"}: ${current.priced} of ${lines.length} lines have offers (${fx}).${gaps}`;
    }
  })();

  if (remoteRun && phase === "idle") {
    return (
      <div className="demo remote-run">
        <section className="card">
          <div className="remote-run-head">
            <span className="label dim">Sourcing run</span>
            <code className="remote-run-id">{remoteRun}</code>
          </div>
          <div className="remote-run-body">
            <p className="dim">
              This run was started on another device or by an agent, so its board is not in this browser. You can
              still order what it priced: the server prices the order, and lines without a price are left out and
              listed on the order page.
            </p>
            <div className="remote-run-field">
              <span className="label dim">Price by</span>
              <div className="seg" role="radiogroup" aria-label="Price by">
                {MODES.map((m) => (
                  <button
                    key={m}
                    role="radio"
                    aria-checked={m === mode}
                    aria-selected={m === mode}
                    disabled={state.busy}
                    onClick={() => dispatch({ type: "mode", mode: m })}
                  >
                    {m[0].toUpperCase() + m.slice(1)}
                  </button>
                ))}
              </div>
            </div>
            {state.error && <p className="remote-run-error">{state.error}</p>}
          </div>
          <div className="remote-run-foot">
            {ORDERING_ENABLED && <PromoField value={promo} onChange={setPromo} disabled={state.busy} />}
            <div className="remote-run-actions">
              <button
                className="btn-s"
                disabled={state.busy}
                onClick={() => {
                  if (runPage) return router.push("/dashboard/order");
                  setRemoteRun(null);
                  setRunParam(null);
                }}
              >
                Upload a board instead
              </button>
              <button className="btn" disabled={!ORDERING_ENABLED || state.busy} title={ORDERING_ENABLED ? undefined : ORDERING_PAUSED} aria-busy={busyOn("remote")} onClick={() => placeOrder(false, remoteRun)}>
                {busyOn("remote") ? CHECKOUT_LABEL[checkout!.step] : "Order this run"}
              </button>
            </div>
          </div>
        </section>
      </div>
    );
  }

  return (
    <div className="demo">
      <div className="demo-main">
        <Viewer
          placements={placements}
          states={states}
          hover={hover}
          art={state.art}
          entrance="drop"
          building={state.model === "exporting"}
          title={
            <>
              {name || "No board loaded"}
              {state.model === "failed" && <span className="dim"> · {state.modelNote || "no 3D model, showing boxes"}</span>}
            </>
          }
          meta={
            lines.length > 0 &&
            `${bomFile ? `BOM: ${bomFile}` : "BOM from board footprints"} · ${lines.length} lines · ${current.priced} priced` +
              (phase !== "loaded" ? ` · ${runBoards} ${runBoards === 1 ? "board" : "boards"}` : "")
          }
          progress={lines.length > 0 ? current.priced / lines.length : undefined}
          hud={
            phase === "loaded" ? (
              <li>Ready to source {lines.length} lines</li>
            ) : state.feed.length > 0 ? (
              state.feed.map((event) => (
                <li key={event.id} className="feed-in">
                  <span className="dim">{event.lead}</span> {event.text}
                </li>
              ))
            ) : (
              progress && <li>{runLabel(progress, state.timing, now)}</li>
            )
          }
          actions={
            !runPage && (
            <>
              <BoardsField value={boards} onChange={setBoards} disabled={runActive} />
              <label className="deliver-to" title="Delivery dates (transit and customs) of the next sourcing run are computed for this country">
                <span className="label dim">Deliver to</span>
                <select
                  value={deliverTo}
                  disabled={runActive || !deliverTo}
                  onChange={(e) => setDeliverTo(e.target.value)}
                  autoComplete="country"
                >
                  {!deliverTo && <option value="">…</option>}
                  {COUNTRY_OPTIONS.map(([code, label]) => (
                    <option key={code} value={code}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <UploadFormat />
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
            </>
            )
          }
          empty={
            runPage ? (
              <div className="dropzone">
                <p className="label dim">
                  {phase === "idle"
                    ? "Loading the run…"
                    : "No board drawing for this run: it was started by an agent or before boards were stored. Its lines and offers are on the right."}
                </p>
              </div>
            ) : (
              <div className="dropzone">
                <p className="display-s">Drop a board</p>
                <p className="label dim">KiCad board (.kicad_pcb), placement file (*-pos.csv), or a zip of the project or the Gerbers</p>
              </div>
            )
          }
          onDrop={runPage ? undefined : loadFile}
        />

        <div className="powered">
          <a href="https://keenable.ai" target="_blank" rel="noreferrer">
            <span className="label dim">Sourcing</span>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img className="powered-logo" src="/partners/keenable.png" alt="Keenable" />
            <span className="label dim">Time Machine search over historical supplier data ↗</span>
          </a>
          <a href="https://www.creem.io" target="_blank" rel="noreferrer">
            <span className="label dim">Checkout and payments</span>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img className="powered-logo" src="/partners/creem.svg" alt="Creem" />
            <span className="label dim">One payment for the whole bill of materials ↗</span>
          </a>
        </div>
      </div>

      <div className="demo-side">
        {state.error && (
          <p className="notice error" role="alert">
            {state.error}
          </p>
        )}

        {lines.length > 0 ? (
          <>
            <ModeTabs mode={mode} onMode={(m) => dispatch({ type: "mode", mode: m })} summary={summary} today={state.today} disabled={ordered} />

            {progress && (
              <RunStrip
                progress={progress}
                timing={state.timing}
                now={now}
                priced={current.priced}
                actions={
                  <>
                    {runActive && RUN_ACTIVE.has(progress.status) && (
                      <button className="btn ghost small" onClick={stopRun}>
                        Cancel
                      </button>
                    )}
                    {progress.status === "no_credits" && (
                      <Link className="btn small" href="/dashboard/credits">
                        Buy credits
                      </Link>
                    )}
                    {!runActive && !ordered && RUN_RETRY.has(progress.status) && (
                      <button className="btn ghost small" onClick={startAgain} title={`Starts a new sourcing run for this board for ${creditsText(runCost(lines.length))}`}>
                        Start again
                      </button>
                    )}
                    {!ordered && (progress.status === "complete" || progress.status === "partial") && (
                      <FindAlternatives lines={Object.values(progress.lines)} onFind={findAlternatives} />
                    )}
                    <button className="btn ghost small" onClick={remove} title="Removes this board and its stored file from this browser">
                      New board
                    </button>
                  </>
                }
              />
            )}

            <PartsTable lines={lines} offerFor={offerFor} today={state.today} onHover={setHover} detail={detail} boards={runBoards} />
            {detailLine && (
              <PartDetail
                key={detailLine.id}
                line={detailLine}
                progress={progress?.lines[detailLine.id]}
                runId={sessionId || undefined}
                plans={sourced[detailLine.id]?.offers}
                autoRun
                onClose={() => setDetailOf(null)}
              />
            )}

            <div className="orderbar">
              <div>
                <p className="label dim">
                  {ordered ? "Order total" : `${current.priced} of ${lines.length} lines priced`}
                </p>
                <p className="display-s">{current.priced ? eur(current.total) : "–"}</p>
                {current.priced > 0 && (
                  <p className="label dim order-per-board">
                    {runBoards > 1 && `${eur(current.total / runBoards)} per board · `}
                    {current.sellers} {current.sellers === 1 ? "seller" : "sellers"}
                  </p>
                )}
              </div>
              {ordered ? (
                <p className="status">
                  Order {orderId} placed.{" "}
                  <Link href={`/dashboard/orders/${encodeURIComponent(orderId)}`}>View the order and its payment →</Link>
                  {state.unpriced.length > 0 && (
                    <span className="label dim">Left off for a quote: {state.unpriced.join(", ")}</span>
                  )}
                </p>
              ) : phase === "loaded" ? (
                <button className="btn big" onClick={() => source({ name, placements, lines, bomFile }, { blob: blobRef.current })}>
                  Start sourcing · {lines.length} lines · {boards} {boards === 1 ? "board" : "boards"} · {creditsText(runCost(lines.length))}
                </button>
              ) : (
                <div className="order-actions">
                  <button className="btn ghost" onClick={downloadParts}>
                    Download parts as JSON
                  </button>
                  {ORDERING_ENABLED && !runActive && (
                    <button
                      className="btn big"
                      disabled={phase !== "ready" || state.busy || current.priced === 0}
                      aria-busy={busyOn("all")}
                      onClick={() => placeOrder(false)}
                    >
                      {busyOn("all")
                        ? CHECKOUT_LABEL[checkout!.step]
                        : `Order ${current.priced} priced ${current.priced === 1 ? "line" : "lines"} · Creem`}
                    </button>
                  )}
                </div>
              )}
            </div>
            {ORDERING_ENABLED && phase === "ready" && !ordered && current.priced > 0 && <PromoField value={promo} onChange={setPromo} disabled={state.busy} />}
            <p className="notice label dim">{note}</p>
          </>
        ) : (
          <div className="demo-empty">
            <div>
              <p>{runPage ? "Loading the run…" : "Load a board to see its parts, three ways to buy them and the total."}</p>
              {!runPage && history.length > 0 && (
                <div className="recent-boards">
                  <p className="label dim">Recent boards</p>
                  <ul>
                    {history.map((s) => (
                      <li key={s.id}>
                        <button onClick={() => reopen(s)}>
                          <strong>{s.name}</strong>
                          <span className="label dim">
                            {dateTime(s.createdAt)} · {sessionStateLabel(s)} · {s.lines.length} lines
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

/** A search for `term` on the seller's site when it is a distributor we know, else on Octopart. */
function sellerSearch(seller: string, term: string): string {
  const q = encodeURIComponent(term);
  const s = seller.toLowerCase();
  if (s.includes("mouser")) return `https://www.mouser.com/c/?q=${q}`;
  if (s.includes("digi")) return `https://www.digikey.com/en/products/result?keywords=${q}`;
  if (s.includes("lcsc")) return `https://www.lcsc.com/search?q=${q}`;
  if (s.includes("farnell") || s.includes("newark") || s.includes("element14")) return `https://www.farnell.com/search?st=${q}`;
  if (s.includes("tme")) return `https://www.tme.eu/en/katalog/?search=${q}`;
  if (s.includes("rs ") || s.startsWith("rs") || s.includes("rs-online") || s.includes("rs components")) return `https://www.rs-online.com/web/c/?searchTerm=${q}`;
  if (s.includes("arrow")) return `https://www.arrow.com/en/products/search?q=${q}`;
  return `https://octopart.com/search?q=${q}`;
}

/** Boards to build in the next run: typed, or one of the quick picks of the list. */
function BoardsField({ value, onChange, disabled }: { value: number; onChange: (n: number) => void; disabled?: boolean }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  return (
    <label className="build-qty" title="How many boards to build: each part is bought once for all of them, before the run starts">
      <span className="label dim">Boards</span>
      <input
        type="number"
        inputMode="numeric"
        min={1}
        max={MAX_BOARDS}
        step={1}
        list="build-qty-picks"
        value={text}
        disabled={disabled}
        onChange={(e) => {
          setText(e.target.value);
          const n = Number(e.target.value);
          if (e.target.value !== "" && boardCount(n) === n) onChange(n);
        }}
        onBlur={() => setText(String(value))}
        aria-label="Boards to build"
      />
      <datalist id="build-qty-picks">
        {[1, 5, 10, 100].map((n) => (
          <option key={n} value={n} />
        ))}
      </datalist>
    </label>
  );
}
