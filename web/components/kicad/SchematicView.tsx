"use client";

import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  isBoardOnly,
  isChosen,
  isPart,
  mpnOf,
  refOf,
  type Field,
  type Label,
  type LibSymbol,
  type PlacedSymbol,
  type Pt,
  type Shape,
  type Sheet,
  type SheetBox,
  place,
} from "@/lib/kicad/schematic";

// Draws one KiCad schematic sheet as SVG in millimetres, close to KiCad's default colours.
// Parts with a concrete part chosen get a green check at their top right corner, open parts an
// orange question mark. `highlight` outlines symbols (by uuid), e.g. those of a hovered BOM line.

interface Xf {
  at: Pt;
  angle: number;
  mirror: "" | "x" | "y";
}

const apply = (xf: Xf, p: Pt): Pt => place(xf, p);

const r3 = (v: number) => Math.round(v * 1000) / 1000;
const path = (ps: Pt[]) => ps.map((p, i) => `${i ? "L" : "M"}${r3(p.x)} ${r3(p.y)}`).join("");

function arcPath(a: Pt, m: Pt, b: Pt): string {
  const d = 2 * (a.x * (m.y - b.y) + m.x * (b.y - a.y) + b.x * (a.y - m.y));
  if (Math.abs(d) < 1e-9) return path([a, b]);
  const ux = ((a.x ** 2 + a.y ** 2) * (m.y - b.y) + (m.x ** 2 + m.y ** 2) * (b.y - a.y) + (b.x ** 2 + b.y ** 2) * (a.y - m.y)) / d;
  const uy = ((a.x ** 2 + a.y ** 2) * (b.x - m.x) + (m.x ** 2 + m.y ** 2) * (a.x - b.x) + (b.x ** 2 + b.y ** 2) * (m.x - a.x)) / d;
  const r = Math.hypot(a.x - ux, a.y - uy);
  const cross = (m.x - a.x) * (b.y - a.y) - (m.y - a.y) * (b.x - a.x);
  const sweep = cross < 0 ? 1 : 0;
  const ang = (p: Pt) => Math.atan2(p.y - uy, p.x - ux);
  let span = ang(b) - ang(a);
  if (sweep) span = span < 0 ? span + 2 * Math.PI : span;
  else span = span > 0 ? span - 2 * Math.PI : span;
  const large = Math.abs(span) > Math.PI ? 1 : 0;
  return `M${r3(a.x)} ${r3(a.y)}A${r3(r)} ${r3(r)} 0 ${large} ${sweep} ${r3(b.x)} ${r3(b.y)}`;
}

function Text({
  at,
  angle,
  size,
  justify = [],
  className,
  children,
}: {
  at: Pt;
  angle: number;
  size: number;
  justify?: string[];
  className?: string;
  children: string;
}) {
  const vertical = Math.round(angle) % 180 === 90;
  const anchor = justify.includes("left") ? "start" : justify.includes("right") ? "end" : "middle";
  const baseline = justify.includes("top") ? "hanging" : justify.includes("bottom") ? "alphabetic" : "central";
  const lines = children.split("\n");
  return (
    <text
      x={r3(at.x)}
      y={r3(at.y)}
      fontSize={size}
      textAnchor={anchor}
      dominantBaseline={baseline}
      transform={vertical ? `rotate(-90 ${r3(at.x)} ${r3(at.y)})` : undefined}
      className={className}
    >
      {lines.length === 1
        ? children
        : lines.map((l, i) => (
            <tspan key={i} x={r3(at.x)} dy={i ? size * 1.3 : 0}>
              {l}
            </tspan>
          ))}
    </text>
  );
}

/** KiCad overbar syntax "~{RESET}" becomes plain text. */
const plain = (s: string) => s.replace(/~\{([^}]*)\}/g, "$1").replace(/^~$/, "");

function ShapeEl({ shape, xf }: { shape: Shape; xf: Xf }) {
  const cls = shape.kind !== "text" ? `sv-body fill-${shape.fill}` : "";
  switch (shape.kind) {
    case "poly":
      return <path d={path(shape.pts.map((p) => apply(xf, p)))} className={cls} />;
    case "rect": {
      const a = apply(xf, shape.a);
      const b = apply(xf, shape.b);
      return (
        <rect x={r3(Math.min(a.x, b.x))} y={r3(Math.min(a.y, b.y))} width={r3(Math.abs(a.x - b.x))} height={r3(Math.abs(a.y - b.y))} className={cls} />
      );
    }
    case "circle": {
      const c = apply(xf, shape.c);
      return <circle cx={r3(c.x)} cy={r3(c.y)} r={r3(shape.r)} className={cls} />;
    }
    case "arc":
      return <path d={arcPath(apply(xf, shape.a), apply(xf, shape.m), apply(xf, shape.b))} className={cls} />;
    case "text": {
      const vertical = (Math.round(shape.angle) % 180 === 90) !== (Math.round(xf.angle) % 180 === 90);
      return (
        <Text at={apply(xf, shape.at)} angle={vertical ? 90 : 0} size={shape.size} className="sv-symtext">
          {plain(shape.text)}
        </Text>
      );
    }
  }
}

function bounds(lib: LibSymbol | undefined, s: PlacedSymbol, xf: Xf): { min: Pt; max: Pt } {
  const ps: Pt[] = [];
  for (const u of lib?.units ?? []) {
    if (u.unit !== 0 && u.unit !== s.unit) continue;
    for (const sh of u.shapes) {
      if (sh.kind === "poly") ps.push(...sh.pts);
      else if (sh.kind === "rect") ps.push(sh.a, sh.b);
      else if (sh.kind === "circle") ps.push({ x: sh.c.x - sh.r, y: sh.c.y - sh.r }, { x: sh.c.x + sh.r, y: sh.c.y + sh.r });
      else if (sh.kind === "arc") ps.push(sh.a, sh.m, sh.b);
    }
    if (ps.length === 0) for (const p of u.pins) ps.push(p.at);
  }
  const t = (ps.length ? ps : [{ x: 0, y: 0 }]).map((p) => apply(xf, p));
  return {
    min: { x: Math.min(...t.map((p) => p.x)), y: Math.min(...t.map((p) => p.y)) },
    max: { x: Math.max(...t.map((p) => p.x)), y: Math.max(...t.map((p) => p.y)) },
  };
}

function fieldJustify(f: Field, xf: Xf): string[] {
  let j = f.justify;
  const flipX = xf.mirror === "y" || Math.round(xf.angle) % 360 === 180;
  const flipY = xf.mirror === "x" || Math.round(xf.angle) % 360 === 180;
  if (flipX) j = j.map((v) => (v === "left" ? "right" : v === "right" ? "left" : v));
  if (flipY) j = j.map((v) => (v === "top" ? "bottom" : v === "bottom" ? "top" : v));
  return j;
}

const SymbolEl = memo(function SymbolEl({
  s,
  lib,
  sheetPath,
  selected,
  highlighted,
  onSelect,
}: {
  s: PlacedSymbol;
  lib: LibSymbol | undefined;
  sheetPath: string;
  selected: boolean;
  highlighted: boolean;
  onSelect: (s: PlacedSymbol, rect: DOMRect) => void;
}) {
  const xf: Xf = { at: s.at, angle: s.angle, mirror: s.mirror };
  const units = (lib?.units ?? []).filter((u) => (u.unit === 0 || u.unit === s.unit) && u.style <= 1);
  const part = isPart(s, lib);
  const chosen = part && isChosen(s);
  const boardOnly = isBoardOnly(s, lib);
  const box = bounds(lib, s, xf);
  const ref = refOf(s, sheetPath);
  const rotated = Math.round(s.angle) % 180 === 90;
  return (
    <g
      className={`sv-symbol${part ? " part" : ""}${selected ? " selected" : ""}${highlighted ? " highlighted" : ""}`}
      onClick={part ? (e) => (e.stopPropagation(), onSelect(s, e.currentTarget.getBoundingClientRect())) : undefined}
    >
      {boardOnly && <title>{`${refOf(s, sheetPath)} · on the board only, not ordered${s.dnp ? " (DNP)" : ""}`}</title>}
      {part && (
        <title>
          {[ref, s.props.value, mpnOf(s) || (chosen ? "" : "no part chosen yet"), s.props.footprint].filter(Boolean).join(" · ")}
        </title>
      )}
      {(selected || highlighted) && (
        <rect
          className={selected ? "sv-select" : "sv-highlight"}
          x={box.min.x - 1}
          y={box.min.y - 1}
          width={box.max.x - box.min.x + 2}
          height={box.max.y - box.min.y + 2}
        />
      )}
      {units.map((u, i) => (
        <g key={i}>
          {u.shapes.map((sh, j) => (
            <ShapeEl key={j} shape={sh} xf={xf} />
          ))}
          {u.pins.map((p, j) => {
            if (p.hidden) return null;
            const a = (p.angle * Math.PI) / 180;
            const end = { x: p.at.x + Math.cos(a) * p.length, y: p.at.y + Math.sin(a) * p.length };
            const from = apply(xf, p.at);
            const to = apply(xf, end);
            const horizontal = Math.abs(to.y - from.y) < 1e-6;
            const dir = { x: Math.sign(to.x - from.x), y: Math.sign(to.y - from.y) };
            const name = plain(p.name);
            const off = lib?.pinNameOffset ?? 0.508;
            return (
              <g key={`p${j}`}>
                <path d={path([from, to])} className="sv-pin" />
                {lib?.pinNames && name && off > 0 && (
                  <Text
                    at={{ x: to.x + dir.x * (off + 0.2), y: to.y + dir.y * (off + 0.2) }}
                    angle={horizontal ? 0 : 90}
                    size={1.0}
                    justify={horizontal ? [dir.x > 0 ? "left" : "right"] : [dir.y > 0 ? "right" : "left"]}
                    className="sv-pinname"
                  >
                    {name}
                  </Text>
                )}
                {lib?.pinNumbers && p.number && (
                  <Text
                    at={horizontal ? { x: (from.x + to.x) / 2, y: from.y - 0.3 } : { x: from.x - 0.3, y: (from.y + to.y) / 2 }}
                    angle={horizontal ? 0 : 90}
                    size={0.9}
                    justify={["bottom"]}
                    className="sv-pinnum"
                  >
                    {p.number}
                  </Text>
                )}
              </g>
            );
          })}
        </g>
      ))}
      {s.fields.map((f, i) => {
        if (f.hidden || !f.value || !["reference", "value"].includes(f.name.toLowerCase())) return null;
        const vertical = (Math.round(f.angle) % 180 === 90) !== rotated;
        return (
          <Text key={i} at={f.at} angle={vertical ? 90 : 0} size={f.size} justify={fieldJustify(f, xf)} className="sv-field">
            {f.name.toLowerCase() === "reference" ? ref : f.value}
          </Text>
        );
      })}
      {boardOnly && (
        <g className="sv-skip" transform={`translate(${r3(box.max.x + 0.4)} ${r3(box.min.y - 0.4)})`}>
          <circle r={1.15} />
          <path d="M-0.5 0H0.5" />
        </g>
      )}
      {part && !chosen && (
        <g className="sv-open" transform={`translate(${r3(box.max.x + 0.4)} ${r3(box.min.y - 0.4)})`}>
          <circle r={1.15} />
          <text y={0.05} fontSize={1.5} textAnchor="middle" dominantBaseline="central">
            ?
          </text>
        </g>
      )}
      {chosen && (
        <g className="sv-check" transform={`translate(${r3(box.max.x + 0.4)} ${r3(box.min.y - 0.4)})`}>
          <circle r={1.15} />
          <path d="M-0.55 0.02L-0.15 0.45L0.6 -0.4" />
        </g>
      )}
    </g>
  );
});

function LabelEl({ l }: { l: Label }) {
  const a = Math.round(l.angle) % 360;
  const vertical = a === 90 || a === 270;
  // KiCad: 0 = text to the right, 180 = to the left, 90 = up, 270 = down.
  const towards = a === 180 || a === 270 ? -1 : 1;
  const pad = l.kind === "label" || l.kind === "text" ? 0 : l.size * 0.9;
  const at = vertical ? { x: l.at.x, y: l.at.y - towards * pad } : { x: l.at.x + towards * pad, y: l.at.y };
  const justify =
    l.kind === "text"
      ? l.justify
      : [towards > 0 ? "left" : "right", ...(l.kind === "label" ? ["bottom"] : [])];
  return (
    <g className={`sv-label ${l.kind}`}>
      <Text at={at} angle={vertical ? 90 : 0} size={l.size} justify={justify}>
        {plain(l.text)}
      </Text>
      {l.kind !== "label" && l.kind !== "text" && <circle cx={l.at.x} cy={l.at.y} r={0.35} />}
    </g>
  );
}

function SheetEl({ box, onOpen }: { box: SheetBox; onOpen: (b: SheetBox) => void }) {
  return (
    <g className="sv-sheet" onClick={(e) => (e.stopPropagation(), onOpen(box))}>
      <title>{`Open sheet ${box.name}`}</title>
      <rect x={box.at.x} y={box.at.y} width={box.size.x} height={box.size.y} />
      <Text at={{ x: box.at.x, y: box.at.y - 0.6 }} angle={0} size={1.27} justify={["left", "bottom"]} className="sv-sheetname">
        {box.name}
      </Text>
      <Text at={{ x: box.at.x, y: box.at.y + box.size.y + 0.6 }} angle={0} size={1.0} justify={["left", "top"]} className="sv-sheetfile">
        {box.file}
      </Text>
      {box.pins.map((p, i) => {
        const right = Math.round(p.angle) % 360 === 0;
        return (
          <Text key={i} at={{ x: p.at.x + (right ? -0.8 : 0.8), y: p.at.y }} angle={0} size={p.size} justify={[right ? "right" : "left"]} className="sv-sheetpin">
            {plain(p.text)}
          </Text>
        );
      })}
    </g>
  );
}

export default function SchematicView({
  sheet,
  sheetPath,
  selected,
  highlight,
  onSelect,
  onOpenSheet,
}: {
  sheet: Sheet;
  sheetPath: string;
  selected: string | null;
  /** Uuids of symbols to outline on this sheet. */
  highlight?: ReadonlySet<string>;
  onSelect: (s: PlacedSymbol | null, rect?: DOMRect) => void;
  onOpenSheet: (box: SheetBox) => void;
}) {
  const page = useMemo(() => ({ x: 0, y: 0, w: sheet.paper.x, h: sheet.paper.y }), [sheet.paper]);
  const [view, setView] = useState(page);
  const svg = useRef<SVGSVGElement>(null);
  const drag = useRef<{ x: number; y: number; moved: boolean } | null>(null);

  // A new sheet starts fitted; a reload of the same sheet keeps the zoom.
  useEffect(() => setView(page), [sheet.file, sheetPath, page]);

  const toSvg = useCallback(
    (clientX: number, clientY: number) => {
      const r = svg.current!.getBoundingClientRect();
      const scale = Math.max(view.w / r.width, view.h / r.height);
      const ox = view.x - (r.width * scale - view.w) / 2;
      const oy = view.y - (r.height * scale - view.h) / 2;
      return { x: ox + (clientX - r.left) * scale, y: oy + (clientY - r.top) * scale, scale };
    },
    [view],
  );

  useEffect(() => {
    const el = svg.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const p = toSvg(e.clientX, e.clientY);
      const k = Math.exp(e.deltaY * 0.0015);
      setView((v) => {
        const w = Math.min(Math.max(v.w * k, 10), page.w * 3);
        const f = w / v.w;
        return { x: p.x - (p.x - v.x) * f, y: p.y - (p.y - v.y) * f, w, h: v.h * f };
      });
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [toSvg, page.w]);

  const select = useCallback((s: PlacedSymbol | null, rect?: DOMRect) => onSelect(s, rect), [onSelect]);

  return (
    <div className="sv-wrap">
      <svg
        ref={svg}
        className="sv"
        viewBox={`${view.x} ${view.y} ${view.w} ${view.h}`}
        onPointerDown={(e) => {
          drag.current = { x: e.clientX, y: e.clientY, moved: false };
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d || e.buttons !== 1) return;
          const scale = toSvg(0, 0).scale;
          const dx = e.clientX - d.x;
          const dy = e.clientY - d.y;
          if (!d.moved && Math.hypot(dx, dy) < 4) return;
          if (!d.moved) svg.current?.setPointerCapture(e.pointerId);
          d.moved = true;
          d.x = e.clientX;
          d.y = e.clientY;
          setView((v) => ({ ...v, x: v.x - dx * scale, y: v.y - dy * scale }));
        }}
        onPointerUp={(e) => {
          if (svg.current?.hasPointerCapture(e.pointerId)) svg.current.releasePointerCapture(e.pointerId);
        }}
        onClickCapture={(e) => {
          if (drag.current?.moved) e.stopPropagation();
          drag.current = null;
        }}
        onClick={() => select(null)}
      >
        <rect className="sv-page" x={0} y={0} width={page.w} height={page.h} />
        <rect className="sv-frame" x={10} y={10} width={page.w - 20} height={page.h - 20} />
        {sheet.lines.map((ps, i) => (
          <path key={`l${i}`} d={path(ps)} className="sv-line" />
        ))}
        {sheet.wires.map((ps, i) => (
          <path key={`w${i}`} d={path(ps)} className="sv-wire" />
        ))}
        {sheet.buses.map((ps, i) => (
          <path key={`b${i}`} d={path(ps)} className="sv-bus" />
        ))}
        {sheet.junctions.map((p, i) => (
          <circle key={`j${i}`} cx={p.x} cy={p.y} r={0.45} className="sv-junction" />
        ))}
        {sheet.noConnects.map((p, i) => (
          <path key={`n${i}`} d={`M${p.x - 0.6} ${p.y - 0.6}L${p.x + 0.6} ${p.y + 0.6}M${p.x - 0.6} ${p.y + 0.6}L${p.x + 0.6} ${p.y - 0.6}`} className="sv-nc" />
        ))}
        {sheet.labels.map((l, i) => (
          <LabelEl key={`t${i}`} l={l} />
        ))}
        {sheet.sheets.map((b) => (
          <SheetEl key={b.uuid} box={b} onOpen={onOpenSheet} />
        ))}
        {sheet.symbols.map((s) => (
          <SymbolEl key={s.uuid} s={s} lib={sheet.lib.get(s.libId)} sheetPath={sheetPath} selected={selected === s.uuid} highlighted={Boolean(highlight?.has(s.uuid))} onSelect={select} />
        ))}
      </svg>
      <div className="sv-zoom">
        <button className="btn-s" onClick={() => setView((v) => ({ x: v.x + v.w * 0.15, y: v.y + v.h * 0.15, w: v.w * 0.7, h: v.h * 0.7 }))} aria-label="Zoom in">
          +
        </button>
        <button className="btn-s" onClick={() => setView((v) => ({ x: v.x - v.w * 0.2, y: v.y - v.h * 0.2, w: v.w * 1.4, h: v.h * 1.4 }))} aria-label="Zoom out">
          −
        </button>
        <button className="btn-s" onClick={() => setView(page)}>
          Fit
        </button>
      </div>
    </div>
  );
}
