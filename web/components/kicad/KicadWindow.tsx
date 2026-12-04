"use client";

import { zipSync } from "fflate";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  boardOnlyOf,
  bomCsv,
  childInstance,
  isChosen,
  loadProject,
  mpnOf,
  partsOf,
  refOf,
  sheetInstances,
  type PlacedSymbol,
  type Project,
  type SheetBox,
  type SheetInstance,
} from "@/lib/kicad/schematic";
import { partContext } from "@/lib/kicad/nets";
import PartChat, { type ChatMessage } from "./PartChat";
import SchematicView from "./SchematicView";
import "./kicad.css";

// "Pick parts with our assistant" on /dashboard/order. The customer picks the KiCad project folder; the window draws
// its schematic and marks the parts that already have a concrete part chosen (footprint plus a part
// number) with a green check. KiCad itself cannot be reached from a browser, so this reads the
// saved files: in Chrome and Edge the folder stays connected and the drawing follows every save,
// from the schematic or the PCB editor. Other browsers read the folder once (a snapshot).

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
type Picker = (options?: { id?: string; mode?: "read" }) => Promise<DirHandle>;

const WANTED = /\.kicad_(sch|pro|pcb)$/i;
const SKIP_DIR = /(^\.|backups?$|-backups$|^node_modules$|^\.history$)/i;
const POLL_MS = 1500;

interface Loaded {
  name: string;
  text: string;
  modified: number;
}

async function listFolder(dir: DirHandle, prefix = "", depth = 0): Promise<{ path: string; handle: FileHandle }[]> {
  const out: { path: string; handle: FileHandle }[] = [];
  for await (const [name, h] of dir.entries()) {
    if (h.kind === "file") {
      if (WANTED.test(name) && !name.startsWith("~") && !name.startsWith("_autosave")) out.push({ path: prefix + name, handle: h });
    } else if (depth < 2 && !SKIP_DIR.test(name)) {
      out.push(...(await listFolder(h, `${prefix}${name}/`, depth + 1)));
    }
  }
  return out;
}

export default function KicadWindow({ onClose, onUse }: { onClose: () => void; onUse: (file: File) => void }) {
  const [files, setFiles] = useState<Map<string, Loaded>>(new Map());
  const [folder, setFolder] = useState("");
  const [live, setLive] = useState(false);
  const [error, setError] = useState("");
  const [savedAt, setSavedAt] = useState<number | null>(null);
  /** Instance path of the sheet on screen; "" is the root. */
  const [path, setPath] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [filter, setFilter] = useState<"all" | "open">("all");
  /** The part whose chat is open, and where the chat sits inside the drawing area. */
  const [chat, setChat] = useState<{ uuid: string; path: string; left: number; top: number } | null>(null);
  /** Conversations by sheet path + symbol uuid; they survive closing the chat. */
  const [chats, setChats] = useState<Record<string, ChatMessage[]>>({});
  const mainRef = useRef<HTMLDivElement>(null);
  /**
   * Parts chosen here, by "<sheet file>|<symbol uuid>": they count as chosen (their part number goes
   * into the BOM of "Use for this order") until the schematic itself names a part. Kept per project
   * in this browser.
   */
  const [picks, setPicks] = useState<Record<string, { mpn: string; seller: string; supplierPn: string | null }>>({});
  const dir = useRef<DirHandle | null>(null);
  const fallback = useRef<HTMLInputElement>(null);
  const canLive = typeof window !== "undefined" && "showDirectoryPicker" in window;

  const project: Project | null = useMemo(() => {
    const list = [...files.values()].filter((f) => !f.name.endsWith(".kicad_pcb"));
    if (!list.some((f) => f.name.endsWith(".kicad_sch"))) return null;
    const p = loadProject(list);
    for (const sheet of p.sheets.values()) {
      for (const s of sheet.symbols) {
        const pick = picks[`${sheet.file}|${s.uuid}`];
        if (pick && !isChosen(s)) s.props.mpn = pick.mpn;
      }
    }
    return p;
  }, [files, picks]);

  // Picks are stored per project name in this browser.
  const projectName = project?.name ?? "";
  useEffect(() => {
    if (!projectName) return;
    try {
      setPicks(JSON.parse(localStorage.getItem(`sourcery.kicad.picks.${projectName}`) ?? "{}"));
    } catch {
      setPicks({});
    }
  }, [projectName]);
  const savePicks = (next: typeof picks) => {
    setPicks(next);
    try {
      localStorage.setItem(`sourcery.kicad.picks.${projectName}`, JSON.stringify(next));
    } catch {}
  };
  const parts = useMemo(() => (project ? partsOf(project) : []), [project]);
  const boardOnly = useMemo(() => (project ? boardOnlyOf(project) : []), [project]);
  const instances: SheetInstance[] = useMemo(() => (project ? sheetInstances(project) : []), [project]);
  // A reload can drop the sheet on screen (renamed, removed): then the root is shown.
  const index = Math.max(0, instances.findIndex((i) => i.path === path));
  const current: SheetInstance | undefined = instances[index];
  const sheet = current && project?.sheets.get(current.file);
  const pcb = [...files.values()].find((f) => f.name.endsWith(".kicad_pcb"));
  const go = (to: string) => {
    setPath(to);
    setSelected(null);
    setChat(null);
  };

  /** Opens the chat beside the part (or at the right edge when no position is known). */
  function openChat(s: PlacedSymbol, rect?: DOMRect) {
    if (!current) return;
    const main = mainRef.current?.getBoundingClientRect();
    const W = 380;
    let left = main ? main.width - W - 12 : 12;
    let top = 60;
    if (main && rect) {
      left = rect.right - main.left + 14;
      if (left + W > main.width - 8) left = rect.left - main.left - W - 14;
      left = Math.max(8, Math.min(left, main.width - W - 8));
      top = Math.max(8, Math.min(rect.top - main.top - 20, main.height - 440));
    }
    setSelected(s.uuid);
    setChat({ uuid: s.uuid, path: current.path, left, top });
  }

  /** Reads the folder; only files whose modification time changed are read again. */
  const sync = useCallback(async (handle: DirHandle) => {
    const listed = await listFolder(handle);
    const next = new Map<string, Loaded>();
    let changed = false;
    for (const { path, handle: h } of listed) {
      const file = await h.getFile();
      const old = files.get(path);
      if (old && old.modified === file.lastModified) {
        next.set(path, old);
        continue;
      }
      changed = true;
      next.set(path, { name: path, text: await file.text(), modified: file.lastModified });
    }
    if (changed || next.size !== files.size) {
      setFiles(next);
      if (files.size > 0) setSavedAt(Date.now());
    }
  }, [files]);

  useEffect(() => {
    if (!live || !dir.current) return;
    const handle = dir.current;
    const id = window.setInterval(() => {
      sync(handle).catch(() => {
        setLive(false);
        setError("Lost access to the folder. Connect it again.");
      });
    }, POLL_MS);
    return () => window.clearInterval(id);
  }, [live, sync]);

  async function connect() {
    setError("");
    if (!canLive) {
      fallback.current?.click();
      return;
    }
    try {
      const handle = await (window as unknown as { showDirectoryPicker: Picker }).showDirectoryPicker({ id: "kicad", mode: "read" });
      const listed = await listFolder(handle);
      if (!listed.some((f) => f.path.endsWith(".kicad_sch"))) {
        setError(`No schematic (.kicad_sch) in “${handle.name}”. Pick the folder of the KiCad project.`);
        return;
      }
      const next = new Map<string, Loaded>();
      for (const { path, handle: h } of listed) {
        const file = await h.getFile();
        next.set(path, { name: path, text: await file.text(), modified: file.lastModified });
      }
      dir.current = handle;
      setFolder(handle.name);
      setFiles(next);
      setPath("");
      setSelected(null);
      setSavedAt(null);
      setLive(true);
    } catch (e) {
      if (!(e instanceof DOMException && e.name === "AbortError")) setError("Could not open that folder.");
    }
  }

  async function fromInput(list: FileList | null) {
    if (!list?.length) return;
    const next = new Map<string, Loaded>();
    for (const f of Array.from(list)) {
      const path = (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
      if (!WANTED.test(f.name) || /(^|\/)(~|_autosave)/.test(path)) continue;
      next.set(path, { name: path, text: await f.text(), modified: f.lastModified });
    }
    if (![...next.keys()].some((k) => k.endsWith(".kicad_sch"))) {
      setError("No schematic (.kicad_sch) in that folder. Pick the folder of the KiCad project.");
      return;
    }
    setFolder(Array.from(list)[0]?.webkitRelativePath?.split("/")[0] ?? "");
    setFiles(next);
    setPath("");
    setSelected(null);
    setLive(false);
  }

  function open(box: SheetBox) {
    if (!current) return;
    const child = childInstance(current, box);
    if (!project?.sheets.has(child.file)) {
      setError(`The sheet file ${box.file} is not in the folder.`);
      return;
    }
    go(child.path);
  }

  function use() {
    if (!pcb || !project) return;
    const base = pcb.name.split("/").pop()!;
    const zip = zipSync({
      [base]: new TextEncoder().encode(pcb.text),
      [`${project.name}-bom.csv`]: new TextEncoder().encode(bomCsv(parts)),
    });
    onUse(new File([zip], `${project.name}.zip`, { type: "application/zip" }));
    onClose();
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const chosen = parts.filter((p) => p.chosen).length;
  const here = current ? parts.filter((p) => p.sheet.path === current.path) : [];
  const shown = (filter === "open" ? here.filter((p) => !p.chosen) : here).sort((a, b) =>
    a.ref.localeCompare(b.ref, undefined, { numeric: true }),
  );
  const sel: PlacedSymbol | undefined = sheet?.symbols.find((s) => s.uuid === selected);
  const chatSymbol: PlacedSymbol | undefined = chat ? sheet?.symbols.find((s) => s.uuid === chat.uuid) : undefined;
  const count = (inst: SheetInstance) => {
    const own = parts.filter((p) => p.sheet.path === inst.path);
    return { done: own.filter((p) => p.chosen).length, total: own.length };
  };
  const skipHere = current ? boardOnly.filter((b) => b.sheet.path === current.path) : [];

  // Rendered into the dashboard root: an ancestor with a transform would trap a fixed overlay, and
  // the dashboard's button styles hang off .app.
  return createPortal(
    <div className="kc-backdrop" onClick={onClose}>
      <div className="kc-window" role="dialog" aria-modal="true" aria-label="KiCad schematic" onClick={(e) => e.stopPropagation()}>
        <header className="kc-head">
          <div className="kc-title">
            <strong>KiCad</strong>
            {project ? <span>{project.name}</span> : <span className="kc-dim">not connected</span>}
            {project && (
              <span className={`kc-live${live ? " on" : ""}`} title={live ? "Updates whenever KiCad saves" : "A snapshot; connect again to refresh"}>
                {live ? "Live" : "Snapshot"}
                {live && savedAt && ` · updated ${new Date(savedAt).toLocaleTimeString()}`}
              </span>
            )}
          </div>
          <div className="kc-actions">
            {project && (
              <button className="btn-s" onClick={connect}>
                {canLive ? "Other folder" : "Read again"}
              </button>
            )}
            {project && (
              <button className="btn" disabled={!pcb} title={pcb ? undefined : "Needs the .kicad_pcb in the folder"} onClick={use}>
                Use for this order
              </button>
            )}
            <button className="kc-close" onClick={onClose} aria-label="Close">
              ×
            </button>
          </div>
        </header>

        <input
          ref={fallback}
          type="file"
          hidden
          multiple
          {...({ webkitdirectory: "" } as Record<string, string>)}
          onChange={(e) => {
            fromInput(e.target.files);
            e.target.value = "";
          }}
        />

        {error && (
          <p className="kc-error" role="alert">
            {error}
          </p>
        )}

        {!project || !sheet || !current ? (
          <div className="kc-connect">
            <p className="kc-big">Connect your KiCad project</p>
            <p className="kc-dim">
              Pick the project folder (the one with the .kicad_pro). Sourcery draws the schematic and puts a green check next to
              every part that already has a concrete part with footprint and part number.
              {canLive
                ? " The folder stays connected: whenever you save in KiCad, in the schematic or the PCB editor, the drawing updates."
                : " This browser reads the folder once. Chrome or Edge keep it connected and follow every save."}
            </p>
            <button className="btn" onClick={connect}>
              Choose KiCad folder
            </button>
            <p className="kc-dim kc-small">Files stay in your browser. Nothing is uploaded until you use the board for an order.</p>
          </div>
        ) : (
          <div className="kc-body">
            <div className="kc-main" ref={mainRef}>
              {chosen < parts.length ? (
                <p className="kc-hint">
                  <span className="kc-open" aria-hidden>
                    ?
                  </span>
                  Click on element to select parts
                  <span className="kc-dim kc-small">· {parts.length - chosen} still open</span>
                </p>
              ) : (
                <p className="kc-hint done">
                  <span className="kc-check" aria-hidden>
                    ✓
                  </span>
                  Every part has a concrete part chosen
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
                        {"\u00a0\u00a0".repeat(inst.trail.length - 1)}
                        {inst.trail.length === 1 ? project.name : inst.name}
                        {c.total ? ` (${c.done}/${c.total})` : ""}
                      </option>
                    );
                  })}
                </select>
                <button
                  className="btn-s"
                  disabled={index >= instances.length - 1}
                  onClick={() => go(instances[index + 1].path)}
                  aria-label="Next sheet"
                >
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
              <SchematicView
                sheet={sheet}
                sheetPath={current.path}
                selected={selected}
                onSelect={(s, rect) => {
                  if (s && !isChosen(s)) openChat(s, rect);
                  else {
                    setSelected(s?.uuid ?? null);
                    setChat(null);
                  }
                }}
                onOpenSheet={open}
              />
              {chat && chatSymbol && chat.path === current.path && (
                <PartChat
                  key={`${chat.path}|${chat.uuid}`}
                  context={partContext(project, current, chatSymbol)}
                  messages={chats[`${chat.path}|${chat.uuid}`] ?? []}
                  onMessages={(m) => setChats((all) => ({ ...all, [`${chat.path}|${chat.uuid}`]: m }))}
                  onClose={() => setChat(null)}
                  onPick={(c) => {
                    // Every part with the same symbol, value and footprint gets the same part.
                    const next = { ...picks };
                    for (const sh of project.sheets.values()) {
                      for (const s of sh.symbols) {
                        if (s.libId === chatSymbol.libId && s.props.value === chatSymbol.props.value && s.props.footprint === chatSymbol.props.footprint) {
                          next[`${sh.file}|${s.uuid}`] = { mpn: c.mpn, seller: c.seller, supplierPn: c.supplierPn };
                        }
                      }
                    }
                    savePicks(next);
                    setChat(null);
                  }}
                  style={{ left: chat.left, top: chat.top }}
                />
              )}
            </div>

            <aside className="kc-side">
              <div className="kc-count">
                <span className="kc-check" aria-hidden>
                  ✓
                </span>
                <span>
                  <strong>
                    {chosen} of {parts.length}
                  </strong>{" "}
                  parts chosen
                </span>
              </div>
              <div className="kc-bar">
                <span style={{ width: `${parts.length ? (chosen / parts.length) * 100 : 0}%` }} />
              </div>

              {sel && (
                <div className="kc-detail">
                  <strong>{refOf(sel, current.path)}</strong> {sel.props.value}
                  <dl>
                    <dt>Part</dt>
                    <dd>{mpnOf(sel) || (isChosen(sel) ? "distributor number only" : "not chosen yet")}</dd>
                    <dt>Footprint</dt>
                    <dd>{sel.props.footprint || "none"}</dd>
                    {sel.props.manufacturer && (
                      <>
                        <dt>Maker</dt>
                        <dd>{sel.props.manufacturer}</dd>
                      </>
                    )}
                  </dl>
                  <button className="btn-s kc-ask" onClick={() => openChat(sel)}>
                    {isChosen(sel) ? "Choose a different part" : "Choose this part with the assistant"}
                  </button>
                </div>
              )}

              {boardOnly.length > 0 && (
                <p className="kc-note">
                  <span className="kc-skip" aria-hidden>
                    –
                  </span>
                  {boardOnly.length} board-only items ({[...new Set(boardOnly.map((b) => b.ref.replace(/\d+$/, "")))].join(", ")}): mounting
                  holes, solder jumpers, logos or DNP. Not ordered.
                </p>
              )}

              <div className="kc-sheets">
                <p className="kc-label">All sheets</p>
                {instances.map((inst) => {
                  const c = count(inst);
                  return (
                    <button
                      key={inst.path}
                      className={`kc-sheet${inst.path === current.path ? " on" : ""}`}
                      style={{ paddingLeft: 8 + (inst.trail.length - 1) * 12 }}
                      onClick={() => go(inst.path)}
                    >
                      <span>{inst.trail.length === 1 ? project.name : inst.name}</span>
                      <span className={c.total && c.done === c.total ? "kc-ok" : "kc-dim"}>{c.total ? `${c.done}/${c.total}` : "–"}</span>
                    </button>
                  );
                })}
              </div>

              <div className="kc-list-head">
                <p className="kc-label">On this sheet</p>
                <div className="seg">
                  <button aria-selected={filter === "all"} onClick={() => setFilter("all")}>
                    All
                  </button>
                  <button aria-selected={filter === "open"} onClick={() => setFilter("open")}>
                    Open
                  </button>
                </div>
              </div>
              <ul className="kc-list">
                {shown.map((p) => (
                  <li key={p.symbol.uuid}>
                    <button
                      className={selected === p.symbol.uuid ? "on" : ""}
                      onClick={() => (p.chosen ? (setSelected(p.symbol.uuid), setChat(null)) : openChat(p.symbol))}
                    >
                      <span className={p.chosen ? "kc-check" : "kc-open"} aria-label={p.chosen ? "chosen" : "open"}>
                        {p.chosen ? "✓" : "?"}
                      </span>
                      <span className="kc-ref">{p.ref}</span>
                      <span className="kc-val">{mpnOf(p.symbol) || p.symbol.props.value}</span>
                    </button>
                  </li>
                ))}
                {filter === "all" &&
                  skipHere.map((b) => (
                    <li key={b.symbol.uuid}>
                      <button className={selected === b.symbol.uuid ? "on" : ""} onClick={() => setSelected(b.symbol.uuid)}>
                        <span className="kc-skip" aria-label="not ordered">
                          –
                        </span>
                        <span className="kc-ref">{b.ref}</span>
                        <span className="kc-val">{b.symbol.dnp ? "DNP, not ordered" : "board only, not ordered"}</span>
                      </button>
                    </li>
                  ))}
                {shown.length === 0 && <li className="kc-dim kc-small">{filter === "open" ? "Every part here is chosen." : "No parts on this sheet."}</li>}
              </ul>
              {project.errors.length > 0 && <p className="kc-error kc-small">{project.errors.join(" ")}</p>}
            </aside>
          </div>
        )}
      </div>
    </div>,
    document.querySelector(".app") ?? document.body,
  );
}
