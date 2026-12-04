// KiCad schematic model (.kicad_sch, KiCad 6 and newer): what the schematic window draws and which
// parts already have a concrete part chosen. Coordinates are millimetres, y grows downwards.

import { all, atom, hidden, num, one, parseSexpr, type Sx } from "./sexpr";

export interface Pt {
  x: number;
  y: number;
}

export type Fill = "none" | "outline" | "background";

export type Shape =
  | { kind: "poly"; pts: Pt[]; fill: Fill }
  | { kind: "rect"; a: Pt; b: Pt; fill: Fill }
  | { kind: "circle"; c: Pt; r: number; fill: Fill }
  | { kind: "arc"; a: Pt; m: Pt; b: Pt; fill: Fill }
  | { kind: "text"; at: Pt; angle: number; text: string; size: number };

export interface Pin {
  at: Pt;
  angle: number;
  length: number;
  name: string;
  number: string;
  hidden: boolean;
}

/** Drawing of one unit/body style of a library symbol, in library coordinates (y up). */
export interface LibUnit {
  unit: number;
  style: number;
  shapes: Shape[];
  pins: Pin[];
}

export interface LibSymbol {
  id: string;
  power: boolean;
  pinNames: boolean;
  pinNumbers: boolean;
  pinNameOffset: number;
  units: LibUnit[];
}

export interface Field {
  name: string;
  value: string;
  at: Pt;
  angle: number;
  hidden: boolean;
  justify: string[];
  size: number;
}

export interface PlacedSymbol {
  uuid: string;
  libId: string;
  at: Pt;
  angle: number;
  mirror: "" | "x" | "y";
  unit: number;
  inBom: boolean;
  dnp: boolean;
  fields: Field[];
  /** Field values by lower-case name. */
  props: Record<string, string>;
  /** Reference per hierarchy path (KiCad 7+ keeps one per sheet instance). */
  refs: Record<string, string>;
}

export interface Label {
  kind: "label" | "global_label" | "hierarchical_label" | "text";
  text: string;
  at: Pt;
  angle: number;
  justify: string[];
  size: number;
}

export interface SheetBox {
  uuid: string;
  at: Pt;
  size: Pt;
  name: string;
  file: string;
  pins: Label[];
}

export interface Sheet {
  file: string;
  uuid: string;
  paper: Pt;
  title: string;
  lib: Map<string, LibSymbol>;
  symbols: PlacedSymbol[];
  wires: Pt[][];
  buses: Pt[][];
  lines: Pt[][];
  junctions: Pt[];
  noConnects: Pt[];
  labels: Label[];
  sheets: SheetBox[];
}

const PAPER: Record<string, Pt> = {
  A5: { x: 210, y: 148 },
  A4: { x: 297, y: 210 },
  A3: { x: 420, y: 297 },
  A2: { x: 594, y: 420 },
  A1: { x: 841, y: 594 },
  A0: { x: 1189, y: 841 },
  A: { x: 279.4, y: 215.9 },
  B: { x: 431.8, y: 279.4 },
  C: { x: 558.8, y: 431.8 },
  D: { x: 863.6, y: 558.8 },
  E: { x: 1117.6, y: 863.6 },
  USLetter: { x: 279.4, y: 215.9 },
  USLegal: { x: 355.6, y: 215.9 },
  USLedger: { x: 431.8, y: 279.4 },
};

/** A point of a library symbol (y up) placed on the sheet (y down), rotated and mirrored like the symbol. */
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

const pt = (node: Sx[] | undefined): Pt => ({ x: num(node, 1), y: num(node, 2) });
const pts = (node: Sx[] | undefined): Pt[] => (node ? all(one(node, "pts") ?? [], "xy").map(pt) : []);
const fillOf = (node: Sx[]): Fill => {
  const t = atom(one(one(node, "fill"), "type"));
  return t === "outline" || t === "background" ? t : "none";
};
const fontSize = (node: Sx[]): number => num(one(one(one(node, "effects"), "font"), "size"), 1, 1.27);
const justifyOf = (node: Sx[]): string[] =>
  (one(one(node, "effects"), "justify") ?? []).slice(1).filter((s): s is string => typeof s === "string");

function shapesOf(node: Sx[]): Shape[] {
  const out: Shape[] = [];
  for (const c of node) {
    if (!Array.isArray(c)) continue;
    switch (c[0]) {
      case "polyline":
        out.push({ kind: "poly", pts: pts(c), fill: fillOf(c) });
        break;
      case "rectangle":
        out.push({ kind: "rect", a: pt(one(c, "start")), b: pt(one(c, "end")), fill: fillOf(c) });
        break;
      case "circle":
        out.push({ kind: "circle", c: pt(one(c, "center")), r: num(one(c, "radius")), fill: fillOf(c) });
        break;
      case "arc":
        out.push({ kind: "arc", a: pt(one(c, "start")), m: pt(one(c, "mid")), b: pt(one(c, "end")), fill: fillOf(c) });
        break;
      case "bezier":
        out.push({ kind: "poly", pts: pts(c), fill: fillOf(c) });
        break;
      case "text":
        if (!hidden(c)) {
          const at = one(c, "at");
          // Library text angles are sometimes written in tenths of a degree (900 = 90°).
          const a = num(at, 3);
          out.push({ kind: "text", at: pt(at), angle: (a > 360 ? a / 10 : a) % 360, text: atom(c), size: fontSize(c) });
        }
        break;
    }
  }
  return out;
}

function libSymbolOf(node: Sx[]): LibSymbol {
  const id = atom(node);
  const pinNamesNode = one(node, "pin_names");
  const units: LibUnit[] = [];
  for (const sub of all(node, "symbol")) {
    const m = /_(\d+)_(\d+)$/.exec(atom(sub));
    const pins: Pin[] = all(sub, "pin").map((p) => {
      const at = one(p, "at");
      return {
        at: pt(at),
        angle: num(at, 3),
        length: num(one(p, "length"), 1, 2.54),
        name: atom(one(p, "name")),
        number: atom(one(p, "number")),
        hidden: hidden(p),
      };
    });
    units.push({ unit: m ? Number(m[1]) : 0, style: m ? Number(m[2]) : 0, shapes: shapesOf(sub), pins });
  }
  return {
    id,
    power: !!one(node, "power"),
    pinNames: !hidden(pinNamesNode),
    pinNumbers: !hidden(one(node, "pin_numbers")),
    pinNameOffset: num(one(pinNamesNode, "offset"), 1, 0.508),
    units,
  };
}

function fieldOf(p: Sx[]): Field {
  const at = one(p, "at");
  return {
    name: atom(p, 1),
    value: atom(p, 2),
    at: pt(at),
    angle: num(at, 3),
    hidden: hidden(p),
    justify: justifyOf(p),
    size: fontSize(p),
  };
}

function symbolOf(node: Sx[]): PlacedSymbol {
  const at = one(node, "at");
  const fields = all(node, "property").map(fieldOf);
  const props: Record<string, string> = {};
  for (const f of fields) props[f.name.toLowerCase()] = f.value;
  const refs: Record<string, string> = {};
  for (const project of all(one(node, "instances") ?? [], "project")) {
    for (const path of all(project, "path")) refs[atom(path)] = atom(one(path, "reference"));
  }
  const mirror = atom(one(node, "mirror"));
  return {
    uuid: atom(one(node, "uuid")),
    libId: atom(one(node, "lib_id")),
    at: pt(at),
    angle: num(at, 3),
    mirror: mirror === "x" || mirror === "y" ? mirror : "",
    unit: num(one(node, "unit"), 1, 1),
    inBom: atom(one(node, "in_bom")) !== "no",
    dnp: atom(one(node, "dnp")) === "yes",
    fields,
    props,
    refs,
  };
}

function labelOf(node: Sx[]): Label {
  const at = one(node, "at");
  return {
    kind: node[0] as Label["kind"],
    text: atom(node),
    at: pt(at),
    angle: num(at, 3),
    justify: justifyOf(node),
    size: fontSize(node),
  };
}

export function parseSheet(file: string, text: string): Sheet {
  const root = parseSexpr(text).find((n): n is Sx[] => Array.isArray(n) && n[0] === "kicad_sch");
  if (!root) throw new Error(`${file} is not a KiCad schematic.`);
  const paperNode = one(root, "paper");
  const paperName = atom(paperNode);
  let paper = PAPER[paperName] ?? (paperName === "User" ? { x: num(paperNode, 2, 297), y: num(paperNode, 3, 210) } : PAPER.A4);
  if (paperNode?.includes("portrait")) paper = { x: paper.y, y: paper.x };
  const lib = new Map<string, LibSymbol>();
  for (const s of all(one(root, "lib_symbols") ?? [], "symbol")) lib.set(atom(s), libSymbolOf(s));
  const segs = (key: string) => all(root, key).map(pts);
  return {
    file,
    uuid: atom(one(root, "uuid")),
    paper,
    title: atom(one(one(root, "title_block"), "title")),
    lib,
    symbols: all(root, "symbol").map(symbolOf),
    wires: segs("wire"),
    buses: segs("bus"),
    lines: segs("polyline"),
    junctions: all(root, "junction").map((j) => pt(one(j, "at"))),
    noConnects: all(root, "no_connect").map((j) => pt(one(j, "at"))),
    labels: [...all(root, "label"), ...all(root, "global_label"), ...all(root, "hierarchical_label"), ...all(root, "text")].map(labelOf),
    sheets: all(root, "sheet").map((s) => {
      const props = all(s, "property");
      const prop = (names: string[]) => atom(props.find((p) => names.includes(atom(p))), 2);
      return {
        uuid: atom(one(s, "uuid")),
        at: pt(one(s, "at")),
        size: pt(one(s, "size")),
        name: prop(["Sheetname", "Sheet name"]),
        file: prop(["Sheetfile", "Sheet file"]),
        pins: all(s, "pin").map((p) => ({ ...labelOf(p), kind: "hierarchical_label" as const })),
      };
    }),
  };
}

// ---------------------------------------------------------------- parts

const NO_VALUE = new Set(["", "~", "-", "--", "n/a", "na", "none", "tbd", "?", "dnp"]);
/** Fields that name a concrete, orderable part (manufacturer or distributor part number). */
const MPN_FIELDS = [
  "mpn", "manufacturer part number", "manufacturer_part_number", "mfr part number", "mfr. part number", "mfr part",
  "mfr part no", "mfr. part no.", "mfg part number", "part no", "part number", "partnumber", "pn",
];
const SUPPLIER_FIELDS = [
  "lcsc", "lcsc part", "lcsc part #", "lcsc#", "jlcpcb part", "digikey", "digi-key", "digi-key_pn", "digikey part number",
  "mouser", "mouser part number", "farnell", "newark", "rs", "arrow", "tme",
];

const firstValue = (props: Record<string, string>, names: string[]) => {
  for (const n of names) {
    const v = props[n]?.trim() ?? "";
    if (!NO_VALUE.has(v.toLowerCase())) return v;
  }
  return "";
};

/** A real component, not a power flag or power port. */
const isComponent = (s: PlacedSymbol, lib?: LibSymbol) =>
  !lib?.power && !s.libId.startsWith("power:") && !(s.props.reference ?? "").startsWith("#");

/** A part that ends up on the board and in the BOM (no power flags, no DNP, no in_bom no). */
export const isPart = (s: PlacedSymbol, lib?: LibSymbol) => s.inBom && !s.dnp && isComponent(s, lib);

/** On the board but never bought: mounting holes, solder jumpers, logos (in_bom no) and DNP parts. */
export const isBoardOnly = (s: PlacedSymbol, lib?: LibSymbol) => isComponent(s, lib) && (!s.inBom || s.dnp);

export const mpnOf = (s: PlacedSymbol) => firstValue(s.props, MPN_FIELDS);

/** A distributor part number (LCSC, DigiKey, Mouser, ...), "" without one. */
export const supplierPnOf = (s: PlacedSymbol) => firstValue(s.props, SUPPLIER_FIELDS);

/** The manufacturer field, "" without one. */
export const manufacturerOf = (s: PlacedSymbol) => firstValue(s.props, ["manufacturer", "mfr", "mfr.", "mfg", "manufacturer name"]);

/** A concrete part is chosen: a footprint and a manufacturer or distributor part number. */
export const isChosen = (s: PlacedSymbol) =>
  !NO_VALUE.has((s.props.footprint ?? "").trim().toLowerCase()) &&
  (mpnOf(s) !== "" || firstValue(s.props, SUPPLIER_FIELDS) !== "");

// ---------------------------------------------------------------- project

export interface Project {
  name: string;
  root: string;
  sheets: Map<string, Sheet>;
  errors: string[];
}

/** One sheet as placed in the hierarchy (a sheet file can be used more than once). */
export interface SheetInstance {
  file: string;
  /** KiCad instance path: "/<root uuid>/<sheet uuid>/…". */
  path: string;
  name: string;
  trail: { name: string; path: string; file: string }[];
}

export interface PartInstance {
  ref: string;
  symbol: PlacedSymbol;
  sheet: SheetInstance;
  chosen: boolean;
}

const baseName = (path: string) => path.split(/[\\/]/).pop() ?? path;

/** Builds the project from the .kicad_sch files (and the .kicad_pro, to find the root sheet). */
export function loadProject(files: { name: string; text: string }[]): Project {
  const sheets = new Map<string, Sheet>();
  const errors: string[] = [];
  for (const f of files) {
    if (!f.name.endsWith(".kicad_sch")) continue;
    try {
      sheets.set(baseName(f.name), parseSheet(baseName(f.name), f.text));
    } catch (e) {
      errors.push(e instanceof Error ? e.message : `${f.name} could not be read.`);
    }
  }
  const pro = files.find((f) => f.name.endsWith(".kicad_pro"));
  const used = new Set([...sheets.values()].flatMap((s) => s.sheets.map((b) => baseName(b.file))));
  const fromPro = pro ? baseName(pro.name).replace(/\.kicad_pro$/, ".kicad_sch") : "";
  const root = sheets.has(fromPro) ? fromPro : [...sheets.keys()].find((k) => !used.has(k)) ?? [...sheets.keys()][0] ?? "";
  return { name: root.replace(/\.kicad_sch$/, ""), root, sheets, errors };
}

export function rootInstance(project: Project): SheetInstance | undefined {
  const sheet = project.sheets.get(project.root);
  if (!sheet) return undefined;
  const path = `/${sheet.uuid}`;
  return { file: project.root, path, name: sheet.title || project.name, trail: [{ name: project.name, path, file: project.root }] };
}

export function childInstance(parent: SheetInstance, box: SheetBox): SheetInstance {
  const path = `${parent.path}/${box.uuid}`;
  const name = box.name || baseName(box.file);
  return { file: baseName(box.file), path, name, trail: [...parent.trail, { name, path, file: baseName(box.file) }] };
}

export const refOf = (s: PlacedSymbol, path: string) => s.refs[path] || s.props.reference || "?";

/** Every sheet of the hierarchy in drawing order, the root first. */
export function sheetInstances(project: Project): SheetInstance[] {
  const out: SheetInstance[] = [];
  const visit = (inst: SheetInstance) => {
    const sheet = project.sheets.get(inst.file);
    if (!sheet || out.length > 500 || inst.trail.length > 20) return;
    out.push(inst);
    for (const box of sheet.sheets) visit(childInstance(inst, box));
  };
  const root = rootInstance(project);
  if (root) visit(root);
  return out;
}

/** Board-only items (see isBoardOnly) per sheet path. */
export function boardOnlyOf(project: Project): { ref: string; symbol: PlacedSymbol; sheet: SheetInstance }[] {
  return sheetInstances(project).flatMap((inst) => {
    const sheet = project.sheets.get(inst.file)!;
    return sheet.symbols
      .filter((s) => isBoardOnly(s, sheet.lib.get(s.libId)))
      .map((s) => ({ ref: refOf(s, inst.path), symbol: s, sheet: inst }));
  });
}

/** Every part on the board, sheet by sheet through the hierarchy. */
export function partsOf(project: Project): PartInstance[] {
  const out: PartInstance[] = [];
  const visit = (inst: SheetInstance, depth: number) => {
    const sheet = project.sheets.get(inst.file);
    if (!sheet || depth > 20) return;
    for (const s of sheet.symbols) {
      if (!isPart(s, sheet.lib.get(s.libId))) continue;
      // Multi-unit parts (e.g. a quad op-amp) appear once per unit: count the reference once.
      const ref = refOf(s, inst.path);
      if (out.some((p) => p.ref === ref && p.sheet.path === inst.path)) continue;
      out.push({ ref, symbol: s, sheet: inst, chosen: isChosen(s) });
    }
    for (const box of sheet.sheets) visit(childInstance(inst, box), depth + 1);
  };
  const root = rootInstance(project);
  if (root) visit(root, 0);
  return out;
}

const csvCell = (v: string | number) => {
  const s = String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** BOM as CSV with the columns lib/board.ts parseBom reads; equal parts share one line. */
export function bomCsv(parts: PartInstance[]): string {
  const lines = new Map<string, { refs: string[]; cells: string[] }>();
  for (const p of parts) {
    const s = p.symbol.props;
    const mpn = mpnOf(p.symbol);
    const cells = [s.value ?? "", mpn, manufacturerOf(p.symbol), s.footprint ?? "", s.description ?? ""];
    const key = cells.slice(0, 4).join("|");
    const line = lines.get(key) ?? { refs: [], cells };
    line.refs.push(p.ref);
    lines.set(key, line);
  }
  const rows = [...lines.values()].map(({ refs, cells }) =>
    [refs.sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).join(" "), ...cells, refs.length].map(csvCell).join(","),
  );
  return ["Reference,Value,MPN,Manufacturer,Footprint,Description,Qty", ...rows].join("\n") + "\n";
}
