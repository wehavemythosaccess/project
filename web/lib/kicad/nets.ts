// Connectivity of one schematic sheet and the context of one part for the part chat: which net each pin
// is on (net names from labels and power symbols) and what else sits on that net.

import { isChosen, mpnOf, partsOf, refOf, type PlacedSymbol, type Project, type Pt, type Sheet, type SheetInstance } from "./schematic";

/** Library coordinates (y up) to sheet coordinates: flip y, rotate counter-clockwise, then mirror. */
export function place(s: Pick<PlacedSymbol, "at" | "angle" | "mirror">, p: Pt): Pt {
  const a = (s.angle * Math.PI) / 180;
  const c = Math.round(Math.cos(a) * 1e6) / 1e6;
  const sn = Math.round(Math.sin(a) * 1e6) / 1e6;
  let x = p.x * c - p.y * sn;
  let y = -p.x * sn - p.y * c;
  if (s.mirror === "x") y = -y;
  if (s.mirror === "y") x = -x;
  return { x: s.at.x + x, y: s.at.y + y };
}

const key = (p: Pt) => `${Math.round(p.x * 100)}:${Math.round(p.y * 100)}`;

function onSegment(p: Pt, a: Pt, b: Pt): boolean {
  const eps = 0.01;
  if (Math.abs((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)) > eps * Math.hypot(b.x - a.x, b.y - a.y)) return false;
  return p.x >= Math.min(a.x, b.x) - eps && p.x <= Math.max(a.x, b.x) + eps && p.y >= Math.min(a.y, b.y) - eps && p.y <= Math.max(a.y, b.y) + eps;
}

export interface PinNet {
  number: string;
  name: string;
  net: string;
  /** Other pins on the same net, "R5.2" style, at most 6. */
  others: string[];
}

/** Pin to net mapping for every symbol of a sheet, by symbol uuid. */
export function sheetNets(sheet: Sheet, path: string): Map<string, PinNet[]> {
  const parent = new Map<string, string>();
  const find = (k: string): string => {
    let r = k;
    while (parent.has(r) && parent.get(r) !== r) r = parent.get(r)!;
    parent.set(k, r);
    return r;
  };
  const union = (a: string, b: string) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
  };

  const segments: [Pt, Pt][] = [];
  for (const w of sheet.wires) for (let i = 1; i < w.length; i++) segments.push([w[i - 1], w[i]]);
  for (const [a, b] of segments) union(key(a), key(b));

  // Pins of every symbol, in sheet coordinates.
  const pins: { s: PlacedSymbol; number: string; name: string; at: Pt }[] = [];
  for (const s of sheet.symbols) {
    const lib = sheet.lib.get(s.libId);
    for (const u of lib?.units ?? []) {
      if ((u.unit !== 0 && u.unit !== s.unit) || u.style > 1) continue;
      for (const p of u.pins) pins.push({ s, number: p.number, name: p.name.replace(/~\{([^}]*)\}/g, "$1"), at: place(s, p.at) });
    }
  }

  // Anything that lands on the middle of a wire joins it (KiCad connects such T-junctions too).
  const anchors: Pt[] = [...pins.map((p) => p.at), ...sheet.labels.map((l) => l.at), ...sheet.junctions];
  for (const w of sheet.wires) anchors.push(w[0], w[w.length - 1]);
  for (const p of anchors) {
    for (const [a, b] of segments) if (onSegment(p, a, b)) union(key(p), key(a));
  }

  // Net names: labels, and power symbols (their value is the net). Equal names are one net.
  const names = new Map<string, string>();
  const byName = new Map<string, string>();
  const name = (k: string, n: string) => {
    if (!n) return;
    const seen = byName.get(n);
    if (seen) union(k, seen);
    else byName.set(n, k);
  };
  for (const l of sheet.labels) if (l.kind !== "text") name(key(l.at), l.text);
  for (const p of pins) {
    if (p.s.libId.startsWith("power:") || sheet.lib.get(p.s.libId)?.power) name(key(p.at), p.s.props.value ?? "");
  }
  for (const [n, k] of byName) {
    const r = find(k);
    if (!names.has(r)) names.set(r, n);
  }

  const members = new Map<string, string[]>();
  for (const p of pins) {
    if ((p.s.props.reference ?? "").startsWith("#")) continue;
    const r = find(key(p.at));
    const list = members.get(r) ?? [];
    list.push(`${refOf(p.s, path)}.${p.name && p.name !== "~" ? p.name : p.number}`);
    members.set(r, list);
  }

  const out = new Map<string, PinNet[]>();
  for (const p of pins) {
    const r = find(key(p.at));
    const me = `${refOf(p.s, path)}.${p.name && p.name !== "~" ? p.name : p.number}`;
    const list = out.get(p.s.uuid) ?? [];
    list.push({
      number: p.number,
      name: p.name === "~" ? "" : p.name,
      net: names.get(r) ?? "",
      others: (members.get(r) ?? []).filter((m) => m !== me).slice(0, 6),
    });
    out.set(p.s.uuid, list);
  }
  return out;
}

/** What the part chat is told about one part: its fields, its connections and similar parts already chosen. */
export interface PartContext {
  ref: string;
  value: string;
  footprint: string;
  symbol: string;
  description: string;
  datasheet: string;
  fields: Record<string, string>;
  sheet: string;
  pins: PinNet[];
  /** How many parts on the board share value and footprint (they get the same part). */
  sameParts: string[];
  chosenSimilar: { ref: string; value: string; mpn: string; manufacturer: string; footprint: string }[];
}

const SKIP_FIELDS = new Set(["reference", "value", "footprint", "datasheet", "description", "ki_keywords", "ki_fp_filters", "ki_description"]);

export function partContext(project: Project, inst: SheetInstance, s: PlacedSymbol): PartContext {
  const sheet = project.sheets.get(inst.file)!;
  const pins = sheetNets(sheet, inst.path).get(s.uuid) ?? [];
  const fields: Record<string, string> = {};
  for (const f of s.fields) {
    const v = f.value.trim();
    if (v && v !== "~" && !SKIP_FIELDS.has(f.name.toLowerCase())) fields[f.name] = v.slice(0, 120);
  }
  const all = partsOf(project);
  const lib = s.libId.split(":").pop() ?? s.libId;
  const sameParts = all
    .filter((p) => p.symbol.props.value === s.props.value && p.symbol.props.footprint === s.props.footprint && p.symbol.libId === s.libId)
    .map((p) => p.ref);
  // Same symbol, or the same kind of passive (R, C, L, FB, D): the house style the board already uses.
  const prefix = refOf(s, inst.path).replace(/\d+$/, "");
  const passive = ["R", "C", "L", "FB", "D", "LED"].includes(prefix);
  const chosenSimilar = all
    .filter((p) => isChosen(p.symbol) && (p.symbol.libId.split(":").pop() === lib || (passive && p.ref.replace(/\d+$/, "") === prefix)))
    .slice(0, 8)
    .map((p) => ({
      ref: p.ref,
      value: p.symbol.props.value ?? "",
      mpn: mpnOf(p.symbol),
      manufacturer: p.symbol.props.manufacturer ?? "",
      footprint: p.symbol.props.footprint ?? "",
    }));
  return {
    ref: refOf(s, inst.path),
    value: s.props.value ?? "",
    footprint: s.props.footprint ?? "",
    symbol: s.libId,
    description: (s.props.description ?? "").slice(0, 200),
    datasheet: (s.props.datasheet ?? "").slice(0, 200),
    fields,
    sheet: inst.name,
    pins: pins.slice(0, 60),
    sameParts: sameParts.slice(0, 40),
    chosenSimilar,
  };
}
