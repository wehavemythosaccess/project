"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useReducer, useRef, useState, type ReactNode } from "react";
import { CREDITS_CHANGED } from "@/app/dashboard/credits/BuyCredits";
import { COUNTRY_OPTIONS, DEFAULT_COUNTRY, countryName, isCountry } from "@/lib/countries";
import { creditsText, LINE_COST, runCost } from "@/lib/credits";
import { dateTime } from "@/lib/format";
import {
  filesOfZip,
  hasSchematic,
  linesOf,
  partsOf,
  projectOf,
  runLines,
  stripCommonDir,
  summaryOf,
  wantedPath,
  zipProject,
  type ProjectFile,
  type SchematicLine,
} from "@/lib/kicad/project";
import { childInstance, sheetInstances, type PlacedSymbol, type Project, type SheetBox, type SheetInstance } from "@/lib/kicad/schematic";
import { pickKey, type PartChatMessage, type PartSearch, type SchematicPick, type SchematicState } from "@/lib/kicad/uploadState";
import { boardCount, MAX_BOARDS } from "@/lib/sourcer/client";
import { cancelRun } from "@/lib/sourcer/orders";
import { sourceBom } from "@/lib/sourcing";
import type { BomLine, Offer, RunProgress } from "@/lib/types";
import {
  createUpload,
  debouncedStatePatch,
  deleteUpload,
  getUpload,
  getUploadFile,
  listUploads,
  MAX_UPLOAD_FILE,
  patchUpload,
  type DebouncedStatePatch,
  type UploadMeta,
} from "@/lib/uploads";
import SchematicView from "../kicad/SchematicView";
import { initialState, orderReducer } from "../order/orderReducer";
import PartDetail from "../order/PartDetail";
import { withoutPick, withPick } from "./picks";
import RunStrip, { FINAL_PHASES, lineStatus, RUN_ACTIVE, RUN_RETRY, useClock } from "../order/RunStrip";
import { PartsTable, type RowDetail } from "../order/shared";
import "../kicad/kicad.css";
import { demoFixtures, demoUploadState } from "../demo/DemoMode";
import { DEMO, DEMO_UPLOAD, STEPS, demoStep, onDemoStep, samePage } from "@/lib/demo";

// The schematic tool (/dashboard/schematic): upload a KiCad project, see its schematic and its
// BOM lines, and source the lines that name a part. Lines without a part number ("open") stay out
// of the run and cost nothing. Everything lives on the server as an upload of kind "schematic"
// (lib/uploads.ts): the zipped project files, the run id and the state (lib/kicad/uploadState.ts).
// `?upload=<id>` names the upload, so a reload or another device shows it again and re-attaches
// to its run without starting a new one. The run's state reuses the order page's reducer.

/** What the part chat (or any other picker) gets for the selected open part. */
export interface OpenPartContext {
  project: Project;
  sheet: SheetInstance;
  symbol: PlacedSymbol;
  ref: string;
  /** The stored conversation about this symbol (state.chats[pickKey]). */
  messages: PartChatMessage[];
  /** Stores the conversation (debounced) under the symbol's key. */
  onMessages: (messages: PartChatMessage[]) => void;
  /** The latest search run of this symbol's chat (state.searches[pickKey]), if any. */
  search: PartSearch | null;
  /**
   * Stores (or with null removes) the chat's search run at once. Resolves false when it could not be
   * stored; a new run must not start then, so a reload never loses a paid run.
   */
  onSearch: (search: PartSearch | null) => Promise<boolean>;
  /** Applies a chosen part: see `applyPick`. */
  onPick: (pick: SchematicPick) => void;
  onClose: () => void;
}

const errorText = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);

/** Names the shown upload in the address, as setRunParam (lib/session.ts) does for runs. */
function setUploadParam(id: string | null) {
  const url = new URL(window.location.href);
  if (id) url.searchParams.set("upload", id);
  else url.searchParams.delete("upload");
  window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
}

interface Picked {
  path: string;
  file: File;
}

interface FileHandle {
  kind: "file";
  name: string;
  getFile(): Promise<File>;
}
interface DirHandle {
  kind: "directory";
  name: string;
  entries(): AsyncIterable<[string, FileHandle | DirHandle]>;
}

/** The files of a folder picked with showDirectoryPicker, read once (no live link). */
async function readDirHandle(dir: DirHandle, prefix = "", depth = 0): Promise<Picked[]> {
  const out: Picked[] = [];
  for await (const [name, h] of dir.entries()) {
    const path = `${prefix}${name}`;
    if (h.kind === "file") {
      if (wantedPath(path)) out.push({ path, file: await h.getFile() });
    } else if (depth < 3 && wantedPath(`${path}/x.kicad_sch`)) {
      out.push(...(await readDirHandle(h, `${path}/`, depth + 1)));
    }
  }
  return out;
}

/** Files and folders dropped on the page; folders are read through the entries API. */
async function readDrop(data: DataTransfer): Promise<Picked[]> {
  const entries = [...data.items].map((i) => i.webkitGetAsEntry?.()).filter((e): e is FileSystemEntry => Boolean(e));
  if (!entries.some((e) => e.isDirectory)) return [...data.files].map((file) => ({ path: file.name, file }));
  const out: Picked[] = [];
  const visit = async (entry: FileSystemEntry, depth: number): Promise<void> => {
    if (entry.isFile) {
      const path = entry.fullPath.replace(/^\//, "");
      if (/\.zip$/i.test(path) || wantedPath(path)) {
        out.push({ path, file: await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject)) });
      }
      return;
    }
    if (depth > 3) return;
    const reader = (entry as FileSystemDirectoryEntry).createReader();
    for (;;) {
      const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
      if (!batch.length) break;
      for (const child of batch) if (child.isFile || wantedPath(`${child.fullPath}/x.kicad_sch`)) await visit(child, depth + 1);
    }
  };
  for (const entry of entries) await visit(entry, 0);
  return out;
}

/** The project files of a selection: one zip, or loose files (from a folder or a multi-select). */
async function filesOf(picked: Picked[]): Promise<ProjectFile[]> {
  const zips = picked.filter((p) => /\.zip$/i.test(p.path));
  if (zips.length === 1 && !picked.some((p) => wantedPath(p.path))) return filesOfZip(new Uint8Array(await zips[0].file.arrayBuffer()));
  const kept = picked.filter((p) => wantedPath(p.path));
  return stripCommonDir(await Promise.all(kept.map(async (p) => ({ name: p.path.replace(/\\/g, "/"), text: await p.file.text() }))));
}

interface Recent {
  meta: UploadMeta;
  summary?: SchematicState["summary"];
}

const RECENT = 6;

export default function SchematicFlow({
  openPartPanel,
}: {
  /**
   * THE CHAT SLOT. Rendered over the drawing for the selected open part (no part number yet).
   * The part chat mounts here and calls `ctx.onPick` with the part it settles on; without it a
   * short note says how to give the part a number.
   */
  openPartPanel?: (ctx: OpenPartContext) => ReactNode;
} = {}) {
  const [state, dispatch] = useReducer(orderReducer, initialState);
  const { phase, sourced, progress } = state;
  const [upload, setUpload] = useState<UploadMeta | null>(null);
  const [files, setFiles] = useState<ProjectFile[] | null>(null);
  const [picks, setPicks] = useState<Record<string, SchematicPick>>({});
  const [chats, setChats] = useState<Record<string, PartChatMessage[]>>({});
  const [searches, setSearches] = useState<Record<string, PartSearch>>({});
  /** `searches` for async writers, which must build on the latest copy. */
  const searchesRef = useRef(searches);
  const [boards, setBoards] = useState(1);
  const [deliverTo, setDeliverTo] = useState("");
  /** Sheet instance path on screen; "" is the root. */
  const [path, setPath] = useState("");
  const [selected, setSelected] = useState<{ path: string; uuid: string } | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const [detailOf, setDetailOf] = useState<string | null>(null);
  const [filter, setFilter] = useState<"all" | "open">("all");
  const [busy, setBusy] = useState<"" | "reading" | "uploading" | "opening">("");
  const [notice, setNotice] = useState("");
  const [recent, setRecent] = useState<Recent[] | null>(null);
  const [dragging, setDragging] = useState(false);
  const run = useRef<AbortController | null>(null);
  const patcher = useRef<DebouncedStatePatch | null>(null);
  const country = useRef<Promise<string> | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const folderRef = useRef<HTMLInputElement>(null);
  const settingsRef = useRef({ boards, deliverTo });
  settingsRef.current = { boards, deliverTo };

  /** The account's delivery country, else the default. Asked once. */
  const accountCountry = () =>
    (country.current ??= fetch("/api/account")
      .then((r) => (r.ok ? r.json() : null))
      .then((a) => (isCountry(a?.profile?.country) ? a.profile.country : DEFAULT_COUNTRY))
      .catch(() => DEFAULT_COUNTRY));

  const project = useMemo(() => (files ? projectOf(files, picks) : null), [files, picks]);
  const parts = useMemo(() => (project ? partsOf(project) : []), [project]);
  const lines = useMemo(() => linesOf(parts), [parts]);
  const chosenLines = useMemo(() => runLines(lines), [lines]);
  const instances = useMemo(() => (project ? sheetInstances(project) : []), [project]);
  const index = Math.max(0, instances.findIndex((i) => i.path === path));
  const current: SheetInstance | undefined = instances[index];
  const sheet = current && project?.sheets.get(current.file);
  const openCount = lines.filter((l) => l.open).length;
  const openParts = lines.reduce((n, l) => n + (l.open ? l.qty : 0), 0);

  /** Stops following the run; with `cancel` the run is stopped in the backend too. */
  const stop = useCallback(async (cancel: boolean) => {
    run.current?.abort();
    run.current = null;
    const id = state.sessionId;
    if (cancel && id) await cancelRun(id);
  }, [state.sessionId]);

  /**
   * Follows a run of `lines`: a new (paid) one, or with `resume` the stored one. A new run's id is
   * stored on the upload before the run starts, so a reload finds it even mid-start.
   */
  const source = useCallback(async (uploadId: string, name: string, bom: BomLine[], runId: string, resume: boolean) => {
    run.current?.abort();
    const controller = new AbortController();
    run.current = controller;
    dispatch({ type: "board", board: { name, placements: [], lines: bom, bomFile: "" }, phase: "sourcing", sessionId: runId, at: Date.now() });
    let charged = resume;
    const onProgress = (p: RunProgress) => {
      if (!charged && p.status !== "connecting" && p.status !== "no_credits" && p.status !== "unreachable") {
        charged = true;
        window.dispatchEvent(new Event(CREDITS_CHANGED));
      }
      // Refused for want of credits: nothing ran, so the upload has no run.
      if (!resume && p.status === "no_credits") {
        patchUpload(uploadId, { runId: null });
        setUpload((u) => (u && u.id === uploadId ? { ...u, runId: null } : u));
      }
      if (run.current === controller) dispatch({ type: "progress", progress: p, events: [], at: Date.now(), resumed: resume });
    };
    try {
      const { boards: buildQty, deliverTo: to } = settingsRef.current;
      const destination = resume ? "" : to || (await accountCountry());
      for await (const item of sourceBom(bom, controller.signal, { destination, buildQty: resume ? undefined : buildQty, onProgress, runId, resume })) {
        if (controller.signal.aborted) return;
        dispatch({ type: "item", item });
      }
    } catch (e) {
      if (!controller.signal.aborted) dispatch({ type: "error", error: errorText(e, "The sourcing run failed.") });
    }
    if (!controller.signal.aborted) dispatch({ type: "ended" });
    // Only the ref of this run: a later one keeps its own.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Shows a stored or just created upload; re-attaches to its run when it has one. */
  const show = useCallback(
    (meta: UploadMeta, projectFiles: ProjectFile[], stored: SchematicState) => {
      run.current?.abort();
      patcher.current?.flush();
      patcher.current = debouncedStatePatch(meta.id);
      const storedPicks = stored.picks ?? {};
      setUpload(meta);
      setFiles(projectFiles);
      setPicks(storedPicks);
      setChats(stored.chats ?? {});
      searchesRef.current = stored.searches ?? {};
      setSearches(searchesRef.current);
      setPath("");
      setSelected(null);
      setDetailOf(null);
      setFilter("all");
      setNotice("");
      const s = stored.settings;
      if (s) {
        setBoards(boardCount(s.boards));
        if (isCountry(s.deliverTo)) setDeliverTo(s.deliverTo);
      }
      setUploadParam(meta.id);
      const bom = runLines(linesOf(partsOf(projectOf(projectFiles, storedPicks))));
      if (meta.runId) source(meta.id, meta.name, bom, meta.runId, true);
      else dispatch({ type: "board", board: { name: meta.name, placements: [], lines: bom, bomFile: "" }, phase: "loaded", sessionId: "", at: Date.now() });
    },
    [source],
  );

  /** Opens a stored upload: its state, its file, and its run. */
  const openUpload = useCallback(
    async (id: string) => {
      setBusy("opening");
      dispatch({ type: "error", error: "" });
      try {
        const [stored, file] = await Promise.all([getUpload<SchematicState>(id), getUploadFile(id)]);
        if (!stored || stored.kind !== "schematic") throw new Error("This schematic upload is not stored for this account (deleted, or from another account).");
        if (!file) throw new Error("The files of this upload could not be read from the server.");
        const projectFiles = filesOfZip(new Uint8Array(await file.arrayBuffer()));
        if (!hasSchematic(projectFiles)) throw new Error("This upload holds no schematic.");
        const { state: s, ...meta } = stored;
        show(meta, projectFiles, s ?? {});
      } catch (e) {
        setUploadParam(null);
        dispatch({ type: "error", error: errorText(e, "Could not open that upload.") });
      } finally {
        setBusy("");
      }
    },
    [show],
  );

  /** Reads a selection, stores it as a new upload and shows it. */
  const take = async (picked: Picked[]) => {
    if (!picked.length) return;
    dispatch({ type: "error", error: "" });
    setBusy("reading");
    try {
      const projectFiles = await filesOf(picked);
      if (!hasSchematic(projectFiles)) {
        throw new Error("No schematic (.kicad_sch) in that selection. Choose the project's .kicad_sch files, its folder or a zip of it.");
      }
      const loaded = projectOf(projectFiles);
      const name = loaded.name || "KiCad project";
      let kept = projectFiles;
      let zip = zipProject(kept);
      let note = "";
      if (zip.length > MAX_UPLOAD_FILE && kept.some((f) => /\.kicad_pcb$/i.test(f.name))) {
        kept = kept.filter((f) => !/\.kicad_pcb$/i.test(f.name));
        zip = zipProject(kept);
        note = "The board file (.kicad_pcb) was left out: with it the project is larger than the 4 MB an upload can hold. The schematic has everything this page needs.";
      }
      setBusy("uploading");
      const state: SchematicState = {
        settings: { ...settingsRef.current },
        summary: summaryOf(linesOf(partsOf(loaded))),
        picks: {},
        chats: {},
        searches: {},
      };
      const created = await createUpload("schematic", name, state, new File([zip as BlobPart], `${name}.zip`, { type: "application/zip" }));
      const { state: s, ...meta } = created;
      show(meta, kept, s ?? state);
      setNotice(note);
    } catch (e) {
      dispatch({ type: "error", error: errorText(e, "Could not read that selection.") });
    } finally {
      setBusy("");
    }
  };

  /** Back to the drop card. The run (if any) goes on and stays on the upload. */
  const reset = useCallback(() => {
    run.current?.abort();
    run.current = null;
    patcher.current?.flush();
    patcher.current = null;
    setUpload(null);
    setFiles(null);
    setPicks({});
    setChats({});
    searchesRef.current = {};
    setSearches({});
    setSelected(null);
    setDetailOf(null);
    setNotice("");
    setUploadParam(null);
    dispatch({ type: "reset" });
  }, []);

  // ?upload= opens that upload; without it the page starts at the drop card.
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get("upload");
    if (id && !DEMO) openUpload(id);
    accountCountry().then((c) => setDeliverTo((picked) => picked || c));
    // Once, on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The demo deployment (lib/demo.ts): each step of the script shows the upload in that step's state.
  useEffect(() => {
    if (!DEMO) return;
    let demoFiles: ProjectFile[] | null = null;
    const apply = async () => {
      const at = STEPS[demoStep()];
      if (!at || !samePage(at.href)) return;
      const step = at.schematic;
      // No state: the drop card, with the uDriver among the recent uploads.
      if (!step) return reset();
      const f = await demoFixtures();
      demoFiles ??= filesOfZip(new Uint8Array(await (await fetch(`/api/uploads/${DEMO_UPLOAD}/file`)).arrayBuffer()));
      const { state: s, runId } = demoUploadState(f, step);
      show({ ...f.upload, runId }, demoFiles, s);
      const part = step.select ? partsOf(projectOf(demoFiles, s.picks)).find((p) => p.ref === f.r4.ref) : undefined;
      if (part) {
        setPath(part.sheet.path);
        setSelected({ path: part.sheet.path, uuid: part.symbol.uuid });
      }
      if (step.run) setTimeout(() => document.querySelector(".sch-list-head")?.scrollIntoView({ behavior: "smooth", block: "start" }), 800);
    };
    apply();
    return onDemoStep(apply);
  }, [show, reset]);

  // Leaving the page only ends the stream and sends what is queued.
  useEffect(
    () => () => {
      run.current?.abort();
      patcher.current?.flush();
    },
    [],
  );

  // The drop card lists the recent schematic uploads, with their summaries.
  useEffect(() => {
    if (upload) return;
    let stale = false;
    listUploads("schematic").then(async (all) => {
      const metas = all.slice(0, RECENT);
      if (stale) return;
      setRecent(metas.map((meta) => ({ meta })));
      const full = await Promise.all(metas.map((m) => getUpload<SchematicState>(m.id)));
      if (!stale) setRecent(metas.map((meta, i) => ({ meta, summary: full[i]?.state?.summary })));
    });
    return () => {
      stale = true;
    };
  }, [upload]);

  const saveSettings = (next: { boards?: number; deliverTo?: string }) => {
    const settings = { ...settingsRef.current, ...next };
    if (next.boards !== undefined) setBoards(next.boards);
    if (next.deliverTo !== undefined) setDeliverTo(next.deliverTo);
    patcher.current?.patch({ settings });
  };

  /**
   * THE PICK HOOK. Gives `symbol` (on sheet file `file`) the part `pick`, and with it every open
   * symbol of the project with the same library symbol, value and footprint. Picks are stored in
   * state.picks; `projectOf` applies them, so the symbols count as chosen and join the next run.
   */
  const applyPick = useCallback(
    (file: string, symbol: PlacedSymbol, pick: SchematicPick) => {
      if (!project) return;
      const next = withPick(project, picks, file, symbol, pick);
      setPicks(next);
      patcher.current?.patch({ picks: next, summary: summaryOf(linesOf(partsOf(projectOf(files ?? [], next)))) });
    },
    [project, picks, files],
  );

  /**
   * Undoes the pick of `symbol` (on sheet file `file`) and of every symbol `applyPick` gave the same
   * part with it. The merge of PATCH /api/uploads/:id replaces top-level keys, so the whole `picks`
   * without those keys is sent.
   */
  const undoPick = useCallback(
    (file: string, symbol: PlacedSymbol) => {
      if (!project || !picks[pickKey(file, symbol.uuid)]) return;
      const next = withoutPick(project, picks, file, symbol);
      setPicks(next);
      patcher.current?.patch({ picks: next, summary: summaryOf(linesOf(partsOf(projectOf(files ?? [], next)))) });
    },
    [project, picks, files],
  );

  /** Stores a chat's search run right away (not debounced): see OpenPartContext.onSearch. */
  const storeSearch = useCallback(
    async (key: string, search: PartSearch | null) => {
      if (!upload) return false;
      const next = { ...searchesRef.current };
      if (search) next[key] = search;
      else delete next[key];
      // Only this function writes `searches`, so the debounced patcher cannot send an older copy.
      const saved = await patchUpload(upload.id, { state: { searches: next } });
      if (!saved && search) return false;
      searchesRef.current = next;
      setSearches(next);
      return true;
    },
    [upload],
  );

  const storeChat = useCallback((key: string, messages: PartChatMessage[]) => {
    setChats((all) => {
      const next = { ...all, [key]: messages };
      patcher.current?.patch({ chats: next });
      return next;
    });
  }, []);

  const go = (to: string) => {
    setPath(to);
    setSelected(null);
  };
  const openSheet = (box: SheetBox) => {
    if (!current) return;
    const child = childInstance(current, box);
    if (!project?.sheets.has(child.file)) return dispatch({ type: "error", error: `The sheet file ${box.file} is not in the upload.` });
    go(child.path);
  };
  /** Shows a line's first part in the drawing. */
  const reveal = (line: SchematicLine) => {
    const m = line.members[0];
    if (!m) return;
    setPath(m.path);
    setSelected({ path: m.path, uuid: m.uuid });
  };

  const startRun = async () => {
    if (!upload || chosenLines.length === 0) return;
    const runId = crypto.randomUUID();
    patcher.current?.flush();
    const saved = await patchUpload(upload.id, { runId });
    if (!saved) {
      dispatch({ type: "error", error: "The run could not be saved on this upload, so it was not started and nothing was charged. Try again." });
      return;
    }
    setUpload({ ...upload, runId });
    setDetailOf(null);
    source(upload.id, upload.name, chosenLines, runId, false);
  };

  const stopRun = async () => {
    await stop(true);
    dispatch({ type: "stopped", at: Date.now() });
  };

  const removeRecent = async (meta: UploadMeta) => {
    if (!window.confirm(`Delete “${meta.name}” and its stored files? Its sourcing run is not affected.`)) return;
    if (await deleteUpload(meta.id)) setRecent((all) => all?.filter((r) => r.meta.id !== meta.id) ?? null);
  };

  const runActive = phase === "sourcing";
  const now = useClock(Boolean(progress && RUN_ACTIVE.has(progress.status)));
  const runBoards = progress?.buildQty ?? boards;
  const offerFor = (line: BomLine): Offer | undefined => sourced[line.id]?.offers.best;
  const priced = chosenLines.filter((l) => offerFor(l)).length;
  const ended = Boolean(progress && !RUN_ACTIVE.has(progress.status));
  /** The run ran (fully or in part): its parts are in Components. */
  const ran = Boolean(progress && ["complete", "partial", "cancelled", "failed"].includes(progress.status));
  const shownLines = filter === "open" ? lines.filter((l) => l.open) : lines;
  /** The run ended and lines have a part number now (picks) that it did not source. */
  const unsourced = ended && !runActive ? chosenLines.filter((l) => !state.lines.some((b) => b.id === l.id)).length : 0;

  const selectedLine = selected ? lines.find((l) => l.members.some((m) => m.path === selected.path && m.uuid === selected.uuid)) : undefined;
  const hoverLine = hover ? lines.find((l) => l.id === hover) : undefined;
  const highlight = useMemo(
    () => new Set((hoverLine?.members ?? []).filter((m) => m.path === current?.path).map((m) => m.uuid)),
    [hoverLine, current?.path],
  );

  const detail = (line: BomLine): RowDetail => {
    const l = line as SchematicLine;
    const on = selectedLine?.id === l.id ? "on" : "";
    if (l.open) {
      return {
        key: `${l.id}:open`,
        className: ["sch-open", on].filter(Boolean).join(" "),
        part: (
          <span className="sub sch-mark">
            <span className="kc-open" aria-hidden>
              ?
            </span>
            No part number yet{l.pkg ? ` · ${l.pkg}` : ""}
          </span>
        ),
        empty: "Not in the run",
        onOpen: () => reveal(l),
        openLabel: `${l.val}: show in the schematic`,
      };
    }
    const lp = progress?.lines[l.id];
    const item = sourced[l.id];
    const waiting = runActive && !(lp && FINAL_PHASES.has(lp.phase));
    const identity = lp && (lp.manufacturer || lp.orderableMpn) ? lp : undefined;
    const prelim = Boolean(item?.provisional);
    return {
      key: `${l.id}:${lp?.phase}:${lp?.nOffers}:${prelim ? 1 : 0}:${identity ? 1 : 0}:${item ? 1 : 0}`,
      className: [prelim && "prelim", on].filter(Boolean).join(" ") || undefined,
      waiting,
      empty: runActive ? lineStatus(lp, true) || "–" : progress ? "No price yet · needs a quote" : "Not sourced yet",
      tag: prelim ? <span className="live prelim-tag">prelim.</span> : <span className="live">Live</span>,
      part: (
        <>
          <span className="sub sch-mark">
            <span className="kc-check" aria-hidden>
              ✓
            </span>
            {identity
              ? [identity.manufacturer, identity.orderableMpn !== l.val && identity.orderableMpn].filter(Boolean).join(" · ") || l.pkg
              : l.pkg || l.category}
            {identity?.datasheetUrl && (
              <>
                {" "}
                <a href={identity.datasheetUrl} target="_blank" rel="noreferrer">
                  Datasheet ↗
                </a>
              </>
            )}
          </span>
          {waiting && !identity && <span className="skel" aria-hidden />}
          {lp && (prelim || !item || !FINAL_PHASES.has(lp.phase)) && <span className="sub state">{lineStatus(lp, runActive)}</span>}
        </>
      ),
      onOpen: () => (progress && state.sessionId ? setDetailOf(l.id) : reveal(l)),
      openLabel: progress ? `${l.val}: details and risk analysis` : `${l.val}: show in the schematic`,
    };
  };
  const detailLine = detailOf ? chosenLines.find((l) => l.id === detailOf) : undefined;

  // The selected open symbol, for the chat slot.
  const openSymbol = selected && current && selected.path === current.path ? sheet?.symbols.find((s) => s.uuid === selected.uuid) : undefined;
  const openRef = openSymbol && selectedLine?.open ? selectedLine.members.find((m) => m.uuid === openSymbol.uuid && m.path === current?.path)?.ref : undefined;
  const openCtx: OpenPartContext | null =
    project && current && openSymbol && openRef
      ? {
          project,
          sheet: current,
          symbol: openSymbol,
          ref: openRef,
          messages: chats[pickKey(current.file, openSymbol.uuid)] ?? [],
          onMessages: (m) => storeChat(pickKey(current.file, openSymbol.uuid), m),
          search: searches[pickKey(current.file, openSymbol.uuid)] ?? null,
          onSearch: (search) => storeSearch(pickKey(current.file, openSymbol.uuid), search),
          onPick: (pick) => {
            applyPick(current.file, openSymbol, pick);
            setSelected(null);
          },
          onClose: () => setSelected(null),
        }
      : null;
  // The selected symbol that has a part from a pick: it can be undone.
  const pickedSymbol = selected && current && selected.path === current.path && !openCtx ? sheet?.symbols.find((s) => s.uuid === selected.uuid) : undefined;
  const picked = pickedSymbol && current ? picks[pickKey(current.file, pickedSymbol.uuid)] : undefined;
  const pickedRef = picked && selectedLine ? selectedLine.members.find((m) => m.uuid === pickedSymbol?.uuid && m.path === current?.path)?.ref : undefined;

  const count = (inst: SheetInstance) => {
    const own = parts.filter((p) => p.sheet.path === inst.path);
    return { done: own.filter((p) => p.chosen).length, total: own.length };
  };

  const footnote = (() => {
    if (!upload) return "";
    if (phase === "loaded")
      return `Start sourcing to search distributors for the ${chosenLines.length} lines with a part number for ${boards} ${boards === 1 ? "board" : "boards"}, for ${creditsText(runCost(chosenLines.length))} (${LINE_COST} per line; a line sourced in the last 24 hours costs less), with delivery dates to ${countryName(deliverTo || DEFAULT_COUNTRY)}.`;
    if (!progress) return "";
    switch (progress.status) {
      case "missing":
        return "The sourcing backend no longer has this run (unknown or expired). Start again to source these lines in a new run.";
      case "no_credits":
        return `A sourcing run costs ${LINE_COST} credits per line, ${creditsText(runCost(chosenLines.length))} for this schematic, and this account has fewer, so the run did not start and nothing was charged. Buy credits, then start again.`;
      case "unreachable":
        return "The sourcing backend could not be reached, so there are no prices yet. Nothing is estimated.";
      case "connecting":
      case "queued":
        return `The sourcing run is ${progress.status === "queued" ? "queued" : "starting"}; offers appear line by line once it runs.`;
      case "running":
        return `Sourcing run in progress: ${priced} of ${chosenLines.length} lines have offers so far, for ${runBoards} ${runBoards === 1 ? "board" : "boards"}; "prelim." marks offers read before the line's verdict. Prices shown are the best-balanced offer.`;
      default:
        return `Sourcing run ${progress.status === "cancelled" ? "stopped" : progress.status === "failed" ? "failed" : "finished"}: ${priced} of ${chosenLines.length} lines have offers, for ${runBoards} ${runBoards === 1 ? "board" : "boards"}. Prices shown are the best-balanced offer.`;
    }
  })();

  const inputs = (
    <>
      <input
        ref={fileRef}
        type="file"
        accept=".zip,.kicad_sch,.kicad_pro,.kicad_pcb"
        multiple
        hidden
        onChange={(e) => {
          take([...(e.target.files ?? [])].map((file) => ({ path: file.name, file })));
          e.target.value = "";
        }}
      />
      <input
        ref={folderRef}
        type="file"
        hidden
        multiple
        {...({ webkitdirectory: "" } as Record<string, string>)}
        onChange={(e) => {
          take([...(e.target.files ?? [])].map((file) => ({ path: file.webkitRelativePath || file.name, file })));
          e.target.value = "";
        }}
      />
    </>
  );

  const chooseFolder = async () => {
    const picker = (window as unknown as { showDirectoryPicker?: (o?: { id?: string; mode?: "read" }) => Promise<DirHandle> }).showDirectoryPicker;
    if (!picker) return folderRef.current?.click();
    try {
      const dir = await picker({ id: "kicad", mode: "read" });
      setBusy("reading");
      const picked = await readDirHandle(dir);
      setBusy("");
      await take(picked.map((p) => ({ ...p, path: `${dir.name}/${p.path}` })));
    } catch (e) {
      setBusy("");
      if (!(e instanceof DOMException && e.name === "AbortError")) dispatch({ type: "error", error: "Could not read that folder." });
    }
  };

  const busyText = busy === "reading" ? "Reading the project…" : busy === "uploading" ? "Storing the project…" : busy === "opening" ? "Opening the schematic…" : "";

  return (
    <div className="demo sch">
      {inputs}
      <div className="demo-main">
        {!project || !sheet || !current ? (
          <div
            className="viewer"
            onDragOver={(e) => e.preventDefault()}
            onDrop={async (e) => {
              e.preventDefault();
              setDragging(false);
              if (busy) return;
              take(await readDrop(e.dataTransfer));
            }}
          >
            <div
              className={`dropzone sch-drop${dragging ? " dragging" : ""}`}
              onDragEnter={() => setDragging(true)}
              onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
              }}
            >
              <div className="sch-card">
                <svg className="sch-icon" viewBox="0 0 24 24" aria-hidden>
                  <path d="M12 15V4m0 0L7.5 8.5M12 4l4.5 4.5M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3" />
                </svg>
                <p className="display-s">{busyText || (dragging ? "Release to load the schematic" : "Drop your schematic here")}</p>
                <p className="sch-types">
                  <code>.kicad_sch</code>
                  <code>.kicad_pro</code>
                  <code>.zip</code>
                  <span>or the project folder</span>
                </p>
                <div className="sch-cta">
                  <button className="btn" disabled={Boolean(busy)} onClick={() => fileRef.current?.click()}>
                    Choose files
                  </button>
                  <button className="btn ghost" disabled={Boolean(busy)} onClick={chooseFolder}>
                    Choose project folder
                  </button>
                </div>
                <p className="sch-fine">
                  Every sheet of the project is read; backups and autosaves are skipped. The files are stored with your account, so the
                  schematic opens again on any device.
                </p>
              </div>
            </div>
          </div>
        ) : (
          <div className="sch-drawing">
            <div className="sch-drawing-top">
              <span className="sch-name">
                <strong>{upload?.name ?? project.name}</strong>
                <span className="dim">
                  {" "}
                  · {instances.length} {instances.length === 1 ? "sheet" : "sheets"} · {parts.length} parts · {lines.length} lines
                </span>
              </span>
              <button className="btn-s" onClick={reset}>
                Upload another schematic
              </button>
            </div>
            {openCount > 0 ? (
              <p className="kc-hint">
                <span className="kc-open" aria-hidden>
                  ?
                </span>
                Click a part to select it
                <span className="kc-dim kc-small">
                  · {openParts} {openParts === 1 ? "part has" : "parts have"} no part number yet
                </span>
              </p>
            ) : (
              <p className="kc-hint done">
                <span className="kc-check" aria-hidden>
                  ✓
                </span>
                Every part has a part number
              </p>
            )}
            <nav className="kc-trail" aria-label="Sheets">
              <button className="btn-s" disabled={index === 0} onClick={() => go(instances[index - 1].path)} aria-label="Previous sheet">
                ‹
              </button>
              <select className="kc-pick" value={current.path} onChange={(e) => go(e.target.value)} aria-label="Sheet">
                {instances.map((inst) => {
                  const c = count(inst);
                  return (
                    <option key={inst.path} value={inst.path}>
                      {"  ".repeat(inst.trail.length - 1)}
                      {inst.trail.length === 1 ? project.name : inst.name}
                      {c.total ? ` (${c.done}/${c.total})` : ""}
                    </option>
                  );
                })}
              </select>
              <button className="btn-s" disabled={index >= instances.length - 1} onClick={() => go(instances[index + 1].path)} aria-label="Next sheet">
                ›
              </button>
              <span className="kc-dim kc-small">
                Sheet {index + 1} of {instances.length}
              </span>
              <span className="kc-crumbs">
                {current.trail.map((t, i, arr) => (
                  <span key={t.path}>
                    {i > 0 && <span className="kc-dim"> / </span>}
                    {i < arr.length - 1 ? (
                      <button className="kc-crumb" onClick={() => go(t.path)}>
                        {i === 0 ? project.name : t.name}
                      </button>
                    ) : (
                      <strong>{i === 0 ? project.name : t.name}</strong>
                    )}
                  </span>
                ))}
              </span>
            </nav>
            <div className="sch-canvas">
              <SchematicView
                sheet={sheet}
                sheetPath={current.path}
                selected={selected?.path === current.path ? selected.uuid : null}
                highlight={highlight}
                onSelect={(s) => setSelected(s ? { path: current.path, uuid: s.uuid } : null)}
                onOpenSheet={openSheet}
              />
              {openCtx && (
                <div className="sch-slot">
                  {openPartPanel ? (
                    openPartPanel(openCtx)
                  ) : (
                    <div className="sch-openpart" role="dialog" aria-label={`${openCtx.ref}: no part number yet`}>
                      <div className="sch-openpart-head">
                        <span className="kc-open" aria-hidden>
                          ?
                        </span>
                        <strong>{openCtx.ref}</strong> {openCtx.symbol.props.value}
                        <button className="sch-close" onClick={openCtx.onClose} aria-label="Close">
                          ×
                        </button>
                      </div>
                      <p className="kc-dim kc-small">
                        {openCtx.symbol.props.footprint || "No footprint"}. This part has no part number, so it is not in the sourcing run.
                        Give it an MPN field in KiCad and upload the schematic again.
                      </p>
                    </div>
                  )}
                </div>
              )}
              {picked && pickedSymbol && current && (
                <div className="sch-slot">
                  <div className="sch-openpart sch-picked" role="dialog" aria-label={`${pickedRef ?? pickedSymbol.props.reference}: picked part`}>
                    <div className="sch-openpart-head">
                      <span className="kc-check" aria-hidden>
                        ✓
                      </span>
                      <strong>{pickedRef ?? pickedSymbol.props.reference}</strong> {pickedSymbol.props.value}
                      <button className="sch-close" onClick={() => setSelected(null)} aria-label="Close">
                        ×
                      </button>
                    </div>
                    <p>
                      <strong>{picked.mpn}</strong>
                      <span className="kc-dim kc-small">
                        {" "}
                        · {picked.seller}
                        {picked.supplierPn ? ` ${picked.supplierPn}` : ""}
                      </span>
                    </p>
                    <p className="kc-dim kc-small">Picked in the part chat. It goes into the next sourcing run with the other parts that have a part number.</p>
                    <button
                      className="btn-s"
                      onClick={() => {
                        undoPick(current.file, pickedSymbol);
                        setSelected(null);
                      }}
                    >
                      Undo pick
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      <div className="demo-side">
        {state.error && (
          <p className="notice error" role="alert">
            {state.error}
          </p>
        )}
        {notice && <p className="notice label dim sch-info">{notice}</p>}

        {upload && project ? (
          <>
            <div className="sch-settings">
              <BoardsField value={runActive ? runBoards : boards} onChange={(n) => saveSettings({ boards: n })} disabled={phase !== "loaded" && !ended} />
              <label className="sch-field" title="Delivery dates (transit and customs) of the next sourcing run are computed for this country">
                <span className="label dim">Deliver to</span>
                <select
                  value={deliverTo}
                  disabled={(phase !== "loaded" && !ended) || !deliverTo}
                  onChange={(e) => saveSettings({ deliverTo: e.target.value })}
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
              {phase === "loaded" && (
                <button className="btn big" disabled={chosenLines.length === 0} onClick={startRun}>
                  Start sourcing · {chosenLines.length} {chosenLines.length === 1 ? "line" : "lines"} · {creditsText(runCost(chosenLines.length))}
                </button>
              )}
              {ran && (
                <Link className="btn ghost sch-components" href="/dashboard/components">
                  See these parts in Components →
                </Link>
              )}
            </div>
            {openCount > 0 && (
              <p className="label dim sch-openline">
                <span className="kc-open" aria-hidden>
                  ?
                </span>
                {openParts} {openParts === 1 ? "part has" : "parts have"} no part number yet ({openCount} {openCount === 1 ? "line" : "lines"}): not in the run and not charged.
              </p>
            )}

            {progress && (
              <RunStrip
                progress={progress}
                timing={state.timing}
                now={now}
                priced={priced}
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
                    {!runActive && (RUN_RETRY.has(progress.status) || unsourced > 0) && chosenLines.length > 0 && (
                      <button className="btn ghost small" onClick={startRun} title={`Starts a new sourcing run for ${creditsText(runCost(chosenLines.length))}`}>
                        Start again
                      </button>
                    )}
                  </>
                }
              />
            )}

            <div className="sch-list-head">
              <p className="label dim">
                {lines.length} BOM {lines.length === 1 ? "line" : "lines"} · {chosenLines.length} with a part number
                {progress ? ` · ${priced} priced` : ""}
              </p>
              {openCount > 0 && (
                <div className="seg" role="tablist" aria-label="Lines">
                  <button role="tab" aria-selected={filter === "all"} onClick={() => setFilter("all")}>
                    All
                  </button>
                  <button role="tab" aria-selected={filter === "open"} onClick={() => setFilter("open")}>
                    Open ({openCount})
                  </button>
                </div>
              )}
            </div>
            <PartsTable lines={shownLines} offerFor={offerFor} today={state.today} onHover={setHover} detail={detail} boards={runBoards} />
            {detailLine && (
              <PartDetail
                key={detailLine.id}
                line={detailLine}
                progress={progress?.lines[detailLine.id]}
                runId={state.sessionId || undefined}
                plans={sourced[detailLine.id]?.offers}
                onClose={() => setDetailOf(null)}
              />
            )}
            {footnote && <p className="notice label dim">{footnote}</p>}
            {unsourced > 0 && (
              <p className="notice label dim">
                {unsourced} {unsourced === 1 ? "line has" : "lines have"} a part number now that this run did not source. Start again to source all{" "}
                {chosenLines.length} lines in a new run.
              </p>
            )}
          </>
        ) : (
          <div className="demo-empty">
            <div>
              <p>{busyText || "Upload a KiCad schematic to see its parts, which of them have a part number, and source those."}</p>
              {recent && recent.length > 0 && (
                <div className="recent-boards">
                  <p className="label dim">Recent schematics</p>
                  <ul>
                    {recent.map(({ meta, summary }) => (
                      <li key={meta.id} className="sch-recent">
                        <button
                          disabled={Boolean(busy)}
                          onClick={() => {
                            setUploadParam(meta.id);
                            openUpload(meta.id);
                          }}
                        >
                          <strong>{meta.name}</strong>
                          <span className="label dim">
                            {dateTime(new Date(meta.updatedAt).getTime())}
                            {summary && ` · ${summary.parts} parts · ${summary.lines} lines${summary.open ? ` · ${summary.open} open` : ""}`}
                            {meta.runId ? " · sourced" : ""}
                          </span>
                        </button>
                        <button className="sch-delete" onClick={() => removeRecent(meta)} aria-label={`Delete ${meta.name}`} title="Delete this upload">
                          ×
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

/** Boards to build in the next run. A copy of the order page's field (OrderFlow.tsx), which is not exported. */
function BoardsField({ value, onChange, disabled }: { value: number; onChange: (n: number) => void; disabled?: boolean }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  return (
    <label className="sch-field" title="How many boards to build: each part is bought once for all of them, before the run starts">
      <span className="label dim">Boards</span>
      <input
        type="number"
        inputMode="numeric"
        min={1}
        max={MAX_BOARDS}
        step={1}
        list="sch-build-qty-picks"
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
      <datalist id="sch-build-qty-picks">
        {[1, 5, 10, 100].map((n) => (
          <option key={n} value={n} />
        ))}
      </datalist>
    </label>
  );
}
