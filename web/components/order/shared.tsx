"use client";

import dynamic from "next/dynamic";
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { dateIn, eur } from "@/lib/format";
import { MODES } from "@/lib/sourcer/pricing";
import type { BomLine, Mode, Offer, Placement } from "@/lib/types";
import BoardLoader from "../BoardLoader";
import type { BoardArt, Entrance, PartState } from "../BoardView";

// Pieces shared by the order page (./OrderFlow.tsx) and the landing page's example (../LandingDemo.tsx).

const BoardView = dynamic(() => import("../BoardView"), {
  ssr: false,
  loading: () => (
    <div className="dropzone">
      <BoardLoader label="Loading 3D view" />
    </div>
  ),
});

export const SAMPLE_URL = "/sample/omodri_laas-all-pos.csv";
export const SAMPLE_NAME = "ODRI uDriver v3";
export const SAMPLE_ART = {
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

/** Without Gerbers or an Edge.Cuts outline, frame the parts. */
export const outlineOf = (parts: Placement[]): BoardArt => {
  const xs = parts.map((p) => p.x);
  const ys = parts.map((p) => p.y);
  const x = Math.min(...xs) - 3;
  const y = Math.min(...ys) - 3;
  return { x, y, width: Math.max(...xs) + 3 - x, height: Math.max(...ys) + 3 - y };
};

/**
 * Total, latest arrival and sellers of one plan, over the lines that have an offer. Unpriced lines
 * count for nothing. A line costs what is bought (offer.total: MOQ, order multiple, price break),
 * not unit price x need. Lines that the run pooled into one (`pooledInto` gives the same key) are
 * bought once, so they are paid once.
 */
export function summarize(
  lines: BomLine[],
  offerFor: (line: BomLine, mode: Mode) => Offer | undefined,
  mode: Mode,
  pooledInto?: (line: BomLine) => string | number | undefined,
) {
  let total = 0;
  let days = 0;
  let priced = 0;
  const bought = new Set<string | number>();
  const sellers = new Set<string>();
  for (const line of lines) {
    const offer = offerFor(line, mode);
    if (!offer) continue;
    priced++;
    days = Math.max(days, offer.leadDays);
    const key = pooledInto?.(line);
    if (key !== undefined && bought.has(key)) continue;
    if (key !== undefined) bought.add(key);
    total += offer.total;
    sellers.add(offer.supplier);
  }
  return { total, days, priced, sellers: sellers.size };
}

/** The board in 3D, with its labels, the progress bar, a feed and buttons over it. */
export function Viewer({
  placements,
  states,
  hover,
  art,
  entrance,
  building,
  title,
  meta,
  progress,
  hud,
  actions,
  empty,
  onDrop,
  onFirstView,
}: {
  placements: Placement[];
  states: Record<string, PartState>;
  hover: string | null;
  art?: BoardArt;
  entrance: Entrance;
  /** The 3D model of an upload is being built. */
  building?: boolean;
  title: ReactNode;
  meta: ReactNode;
  /** Share of lines with an offer, 0 to 1; absent hides the bar. */
  progress?: number;
  hud?: ReactNode;
  actions?: ReactNode;
  /** Shown without a board. */
  empty?: ReactNode;
  onDrop?: (file: File | undefined) => void;
  /** Called once, the first time the view scrolls into sight. */
  onFirstView?: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [inView, setInView] = useState(true);
  const firstView = useRef(onFirstView);
  firstView.current = onFirstView;

  // While the pointer is over the 3D view, the wheel zooms the board and the page stays put.
  useEffect(() => {
    const viewer = ref.current;
    if (!viewer) return;
    const hold = (e: WheelEvent) => e.preventDefault();
    viewer.addEventListener("wheel", hold, { passive: false });
    return () => viewer.removeEventListener("wheel", hold);
  }, []);

  // The 3D view only renders while it is on screen.
  useEffect(() => {
    if (!ref.current) return;
    let seen = false;
    const observer = new IntersectionObserver(([entry]) => {
      setInView(entry.isIntersecting);
      if (entry.isIntersecting && !seen) {
        seen = true;
        firstView.current?.();
      }
    });
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);

  return (
    <div
      ref={ref}
      className="viewer"
      data-lenis-prevent
      onDragOver={onDrop ? (e) => e.preventDefault() : undefined}
      onDrop={
        onDrop
          ? (e) => {
              e.preventDefault();
              onDrop(e.dataTransfer.files[0]);
            }
          : undefined
      }
    >
      {building ? (
        <div className="dropzone">
          <BoardLoader label="Building 3D model" expect={20} aspect={art ? art.width / art.height : 1} />
        </div>
      ) : placements.length > 0 ? (
        <BoardView placements={placements} states={states} hover={hover} art={art} paused={!inView} entrance={entrance} />
      ) : (
        empty
      )}
      <div className="viewer-top label">
        <span>{title}</span>
        <span>{meta}</span>
      </div>
      {progress !== undefined && (
        <>
          <div className="progress" aria-hidden>
            <span style={{ width: `${progress * 100}%` }} />
          </div>
          <ul className="hud label" aria-live="off">
            {hud}
          </ul>
        </>
      )}
      {actions && <div className="viewer-actions">{actions}</div>}
    </div>
  );
}

/** The three plans with their totals; the selected one prices the table and the order. */
export function ModeTabs({
  mode,
  onMode,
  summary,
  today,
  disabled,
}: {
  mode: Mode;
  onMode: (mode: Mode) => void;
  summary: (mode: Mode) => { total: number; days: number; priced: number; sellers?: number };
  today: number;
  disabled?: boolean;
}) {
  return (
    <div className="modes" role="tablist" aria-label="Sourcing priority">
      {MODES.map((m) => {
        const s = summary(m);
        return (
          <button
            key={m}
            role="tab"
            aria-selected={mode === m}
            className={`mode${mode === m ? " on" : ""}`}
            disabled={disabled}
            onClick={() => onMode(m)}
          >
            <span className="label">{m}</span>
            <span className="mode-total">{s.priced ? eur(s.total) : "–"}</span>
            <span className="label dim">
              {s.days > 0 ? `complete by ${dateIn(today, s.days)}` : "…"}
              {s.sellers ? ` · ${s.sellers} ${s.sellers === 1 ? "seller" : "sellers"}` : ""}
            </span>
          </button>
        );
      })}
    </div>
  );
}

/** What a row shows beyond the line and its offer. */
export interface RowDetail {
  /** Replaces the part cell's sub line (category). */
  part?: ReactNode;
  /** After the supplier's name, e.g. "Live" or "prelim.". */
  tag?: ReactNode;
  /** Supplier cell of a line without an offer. */
  empty?: ReactNode;
  /** Skeletons instead of dashes in a line without an offer. */
  waiting?: boolean;
  className?: string;
  /** React key; a row remounts (and plays its entrance) when it changes. */
  key?: string;
  /** A row after this one, e.g. the replacement suggestions. */
  after?: ReactNode;
  /** Makes the row clickable and focusable (Enter/Space); links and buttons in it keep their own action. */
  onOpen?: () => void;
  /** Accessible name of the row's open action, e.g. "LM358: details". */
  openLabel?: string;
  /** The part of an earlier row this line was pooled with: bought and paid there. */
  pooledWith?: string;
}

/** Clicks on these, inside a clickable row, do their own thing and do not open the row. */
const OWN_ACTION = "a, button, input, select, textarea, label, summary, [role='button'], [data-no-row-open]";

/** Props that make a table row open something, or none when the row has no `onOpen`. */
function openProps(d: RowDetail): React.HTMLAttributes<HTMLTableRowElement> {
  const open = d.onOpen;
  if (!open) return {};
  return {
    tabIndex: 0,
    "aria-haspopup": "dialog",
    "aria-label": d.openLabel,
    onClick: (e) => {
      if ((e.target as HTMLElement).closest(OWN_ACTION)) return;
      if (window.getSelection()?.toString()) return; // selecting text is not a click
      open();
    },
    onKeyDown: (e) => {
      if (e.target !== e.currentTarget || (e.key !== "Enter" && e.key !== " ")) return;
      e.preventDefault();
      open();
    },
  };
}

export function PartsTable({
  lines,
  offerFor,
  today,
  onHover,
  detail,
  tableRef,
  boards = 1,
}: {
  lines: BomLine[];
  offerFor: (line: BomLine) => Offer | undefined;
  today: number;
  onHover: (lineId: string | null) => void;
  detail?: (line: BomLine) => RowDetail;
  tableRef?: React.Ref<HTMLDivElement>;
  /** Boards built: a line needs qty per board x boards. */
  boards?: number;
}) {
  return (
    <div className="table-wrap" ref={tableRef} data-lenis-prevent>
      <table>
        <thead>
          <tr>
            <th title="Pieces needed for all boards; below, what is bought when the seller sells more at once">Qty</th>
            <th>Part</th>
            <th>Refs</th>
            <th>Supplier</th>
            <th>Ships from</th>
            <th className="num">Unit</th>
            <th className="num">Total</th>
            <th>Delivery</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((line) => {
            const offer = offerFor(line);
            const d = detail?.(line) ?? {};
            const refs = (
              <td className="dim">
                {line.refs.slice(0, 3).join(" ")}
                {line.refs.length > 3 && ` +${line.refs.length - 3}`}
              </td>
            );
            const part = (
              <td>
                {line.val}
                {d.part ?? <span className="sub">{line.category}</span>}
              </td>
            );
            const hover = { onMouseEnter: () => onHover(line.id), onMouseLeave: () => onHover(null), ...openProps(d) };
            const openable = d.onOpen ? "openable" : "";
            return (
              <Fragment key={d.key ?? line.id}>
                {offer ? (
                  <tr className={[d.className, openable].filter(Boolean).join(" ") || undefined} {...hover}>
                    <td>
                      {offer.needQty}
                      {offer.buyQty > offer.needQty && !d.pooledWith && (
                        <span className="sub surplus" title={`The seller sells at least ${offer.buyQty} (MOQ, order multiple or a cheaper price break)`}>
                          buy {offer.buyQty}
                        </span>
                      )}
                      {boards > 1 && <span className="sub">{line.qty}/board</span>}
                    </td>
                    {part}
                    {refs}
                    <td>
                      {offer.url ? (
                        <a href={offer.url} target="_blank" rel="noreferrer">
                          {offer.supplier} ↗
                        </a>
                      ) : (
                        offer.supplier
                      )}
                      {d.tag}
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
                    <td className="num">
                      {d.pooledWith ? <span className="sub">with {d.pooledWith}</span> : eur(offer.total)}
                    </td>
                    <td>{dateIn(today, offer.leadDays)}</td>
                  </tr>
                ) : (
                  <tr className={["pending", d.className, openable].filter(Boolean).join(" ")} {...hover}>
                    <td>
                      {line.qty * boards}
                      {boards > 1 && <span className="sub">{line.qty}/board</span>}
                    </td>
                    {part}
                    {refs}
                    <td className="dim">{d.waiting ? <span className="skel" aria-hidden /> : (d.empty ?? "–")}</td>
                    {[0, 1, 2, 3].map((i) => (
                      <td key={i} className={i === 1 || i === 2 ? "num dim" : "dim"}>
                        {d.waiting ? <span className="skel short" aria-hidden /> : "–"}
                      </td>
                    ))}
                  </tr>
                )}
                {d.after}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
