import { deflateSync, strFromU8, unzipSync, zipSync } from "fflate";
import type { BomLine, Placement } from "./types";

const CATEGORY: Record<string, string> = {
  C: "Capacitor",
  R: "Resistor",
  L: "Inductor",
  D: "Diode",
  U: "IC",
  J: "Connector",
  P: "Connector",
  Q: "Transistor",
  Y: "Crystal",
  X: "Crystal",
};

export function categoryOf(ref: string): string {
  const prefix = ref.match(/^[A-Za-z]+/)?.[0].toUpperCase() ?? "";
  return CATEGORY[prefix] ?? CATEGORY[prefix[0]] ?? "Other";
}

function splitCsvLine(line: string): string[] {
  return (line.match(/"[^"]*"|[^,]+/g) ?? []).map((cell) =>
    cell.replace(/^"|"$/g, "").trim(),
  );
}

// Header names seen in placement files: KiCad, JLCPCB/EasyEDA CPL and Altium pick-and-place.
const COLUMNS = {
  ref: ["ref", "designator", "refdes", "reference"],
  val: ["val", "value", "comment"],
  pkg: ["package", "footprint"],
  x: ["posx", "mid x", "midx", "center-x(mm)", "x"],
  y: ["posy", "mid y", "midy", "center-y(mm)", "y"],
  rot: ["rot", "rotation"],
  side: ["side", "layer", "tb"],
} as const;

/** Parses a placement file: KiCad (Ref,Val,Package,PosX,PosY,Rot,Side) or a JLC-style CPL. */
export function parsePlacements(csv: string): Placement[] {
  const rows = csv.split(/\r?\n/).filter((row) => row.trim() !== "");
  const headerAt = rows.findIndex((row) => /(^|,)\s*"?(ref|designator)"?\s*(,|$)/i.test(row));
  const header = splitCsvLine(rows[headerAt] ?? "").map((h) => h.toLowerCase());
  const col = (names: readonly string[]) => {
    for (const name of names) {
      const i = header.indexOf(name);
      if (i >= 0) return i;
    }
    return -1;
  };
  const idx = {
    ref: col(COLUMNS.ref),
    val: col(COLUMNS.val),
    pkg: col(COLUMNS.pkg),
    x: col(COLUMNS.x),
    y: col(COLUMNS.y),
    rot: col(COLUMNS.rot),
    side: col(COLUMNS.side),
  };
  if (idx.ref < 0 || idx.x < 0 || idx.y < 0) {
    throw new Error(
      "Not a placement file: expected the columns Ref, Val, Package, PosX, PosY, Rot, Side.",
    );
  }
  const placements: Placement[] = [];
  for (const row of rows.slice(headerAt + 1)) {
    const cells = splitCsvLine(row);
    // parseFloat, because CPL files write "12.5mm".
    const x = parseFloat(cells[idx.x]);
    const y = parseFloat(cells[idx.y]);
    if (!cells[idx.ref] || Number.isNaN(x) || Number.isNaN(y)) continue;
    placements.push({
      ref: cells[idx.ref],
      val: cells[idx.val] ?? "",
      pkg: cells[idx.pkg] ?? "",
      x,
      y,
      rot: parseFloat(cells[idx.rot]) || 0,
      side: /^(bottom|b|bot)$/i.test(cells[idx.side] ?? "") ? "bottom" : "top",
    });
  }
  if (placements.length === 0) throw new Error("The placement file contains no parts.");
  return placements;
}

/** Board outline in placement-file coordinates (mm, y up), with artwork when the upload had Gerbers. */
export interface UploadArt {
  /** Object URLs of the top and bottom renders. */
  top?: string;
  bottom?: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Upload {
  placements: Placement[];
  art?: UploadArt;
  /** A KiCad board, zipped with whatever of its 3D models fit, ready for POST /api/pcb-glb. */
  board?: Uint8Array;
  /** BOM lines to source, when the upload carried a BOM file. Absent: use toBom(placements). */
  lines?: BomLine[];
  /** Name of the BOM file the lines came from. */
  bomFile?: string;
}

const PLACEMENT_FILE = /\.csv$/i;
const GERBER_FILE = /\.(g[a-z0-9]{1,3}|gbr|ger|gm\d*|drl|xln|exc|art|cmp|sol|stc|sts|plc|pls|gko)$/i;

/** Reads an uploaded file: a placement CSV, a .kicad_pcb, or a zip with either (and optionally Gerbers). */
export async function readUpload(file: File): Promise<Upload> {
  if (/\.csv$/i.test(file.name)) return { placements: parsePlacements(await file.text()) };
  if (/\.kicad_pcb$/i.test(file.name)) {
    const data = new Uint8Array(await file.arrayBuffer());
    return fromKicad(strFromU8(data), packBoard(file.name, data, []));
  }
  if (!/\.zip$/i.test(file.name)) {
    throw new Error("Upload a KiCad board (.kicad_pcb), a placement file (*-pos.csv) or a zip with either.");
  }
  const all = unzipSync(new Uint8Array(await file.arrayBuffer()));
  // Skip folders and the resource-fork copies that macOS Finder adds (__MACOSX/._name).
  const entries = Object.entries(all).filter(
    ([name]) => !name.endsWith("/") && !/(^|\/)(__MACOSX\/|\._)/.test(name),
  );

  let upload: Upload;
  const pcb = entries
    .filter(([name]) => /\.kicad_pcb$/i.test(name))
    .sort(([a], [b]) => a.length - b.length)[0];
  if (pcb) {
    const models = entries.filter(([name]) => /\.(step|stp|wrl|wrz)$/i.test(name));
    upload = fromKicad(strFromU8(pcb[1]), packBoard(pcb[0], pcb[1], models));
  } else {
    // KiCad can write one file for both sides or one per side: merge them all.
    const byRef = new Map<string, Placement>();
    const csvs = entries
      .filter(([name]) => PLACEMENT_FILE.test(name))
      .sort(([a], [b]) => Number(/pos/i.test(b)) - Number(/pos/i.test(a)));
    for (const [, data] of csvs) {
      try {
        for (const p of parsePlacements(strFromU8(data))) if (!byRef.has(p.ref)) byRef.set(p.ref, p);
      } catch {
        // Not a placement file (a BOM, say): ignore it.
      }
    }
    if (byRef.size === 0) {
      throw new Error(
        "No board in this zip. Add the .kicad_pcb, or the placement file (KiCad: File → Fabrication Outputs → Component Placement): Gerbers alone carry no part list.",
      );
    }
    upload = { placements: [...byRef.values()] };
  }

  const bom = findBom(entries);
  if (bom) {
    const applied = applyBom(upload.placements, bom.rows);
    if (applied.lines.length > 0) {
      upload.placements = applied.placements;
      upload.lines = applied.lines;
      upload.bomFile = bom.name.split("/").pop();
    }
  }

  const gerbers = entries.filter(([name]) => GERBER_FILE.test(name) && !/\.gbrjob$/i.test(name));
  if (gerbers.length > 0) {
    try {
      upload.art = await renderGerbers(gerbers, upload.placements);
    } catch (e) {
      console.warn("Could not render the Gerbers, showing the parts only.", e);
    }
  }
  return upload;
}

export interface BomRow {
  mpn: string;
  value: string;
  manufacturer: string;
  description: string;
  footprint: string;
  designators: string[];
  qty?: number;
  dnp: boolean;
}

/** Splits delimited text into rows of cells: quoted cells, doubled quotes, any line ending. */
function parseDelimited(text: string, delim: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === delim) {
      row.push(cell.trim());
      cell = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell.trim());
      cell = "";
      if (row.some((x) => x !== "")) rows.push(row);
      row = [];
    } else cell += c;
  }
  row.push(cell.trim());
  if (row.some((x) => x !== "")) rows.push(row);
  return rows;
}

const BOM_PART = [
  "mpn", "mpn1", "mpn 1", "manufacturer part number", "manufacturer part", "manufacturer part no",
  "manufacturer part no.", "mfr part", "mfr. part", "mfr part number", "mfr part no", "mfr. part no",
  "mfr. part no.", "mfr.part no", "mfr part #", "mfg part number", "mfg part", "part number",
  "partnumber", "part no", "part no.", "part #", "pn",
];
const BOM_VALUE = ["value", "comment"];
const BOM_QTY = ["qty", "quantity", "qty per board", "qty/board", "qnty"];
const BOM_REF = ["reference", "references", "designator", "designators", "ref", "refs", "refdes", "ref des"];
const BOM_MANUF = ["manufacturer", "mfr", "mfr.", "manufacturer name", "mfg"];
const BOM_DESC = ["description", "desc"];
const BOM_PKG = ["footprint", "package"];
const BOM_DNP = ["dnp", "do not populate", "do not place", "dnf", "do not fit"];
const BOM_POPULATE = ["populate", "populated", "fitted"];
const NO_PART = new Set(["", "-", "--", "n/a", "na", "dnp", "none", "?", "~", "tbd"]);

/** Parses a BOM file, or returns undefined when the text is not one (or is a placement file). */
export function parseBom(text: string): BomRow[] | undefined {
  text = text.replace(/^\uFEFF/, "");
  let best: { delim: string; rows: string[][]; at: number; header: string[] } | undefined;
  for (const delim of [",", ";", "\t"]) {
    const rows = parseDelimited(text, delim);
    for (let at = 0; at < Math.min(rows.length, 40); at++) {
      const header = rows[at].map((h) => h.toLowerCase().replace(/\s+/g, " ").trim());
      const has = (names: string[]) => header.some((h) => names.includes(h));
      const isPlacement = has(COLUMNS.x as unknown as string[]) || has(COLUMNS.y as unknown as string[]);
      if (isPlacement) continue;
      if ((has(BOM_PART) || has(BOM_VALUE)) && (has(BOM_QTY) || has(BOM_REF))) {
        if (!best || header.length > best.header.length) best = { delim, rows, at, header };
        break;
      }
    }
  }
  if (!best) return undefined;
  const { header } = best;
  const col = (names: string[]) => header.findIndex((h) => names.includes(h));
  const idx = {
    mpn: col(BOM_PART),
    value: col(BOM_VALUE),
    manuf: col(BOM_MANUF),
    desc: col(BOM_DESC),
    pkg: col(BOM_PKG),
    qty: col(BOM_QTY),
    ref: col(BOM_REF),
    dnp: col(BOM_DNP),
    pop: col(BOM_POPULATE),
  };
  const out: BomRow[] = [];
  for (const cells of best.rows.slice(best.at + 1)) {
    const get = (i: number) => (i >= 0 ? (cells[i] ?? "").trim() : "");
    const mpnRaw = get(idx.mpn);
    const value = get(idx.value);
    const mpn = NO_PART.has(mpnRaw.toLowerCase()) ? "" : mpnRaw;
    if (!mpn && NO_PART.has(value.toLowerCase())) continue;
    const designators = get(idx.ref).split(/[,;\s]+/).filter(Boolean);
    const qtyText = get(idx.qty);
    const qty = qtyText === "" ? undefined : parseInt(qtyText, 10);
    if (qty !== undefined && !(qty > 0)) continue;
    const dnpText = get(idx.dnp).toLowerCase();
    const popText = get(idx.pop).toLowerCase();
    const dnp =
      mpnRaw.toLowerCase() === "dnp" ||
      (dnpText !== "" && !/^(0|no|n|false|f|-)$/.test(dnpText)) || /^(0|no|n|false|f|dnp)$/.test(popText);
    out.push({ mpn, value, manufacturer: get(idx.manuf), description: get(idx.desc), footprint: get(idx.pkg), designators, qty, dnp });
  }
  return out.length > 0 ? out : undefined;
}

/** Picks the BOM among the zip's text entries, preferring file names with "bom". */
function findBom(entries: [string, Uint8Array][]): { name: string; rows: BomRow[] } | undefined {
  const files = entries
    .filter(([name]) => /\.(csv|tsv|txt)$/i.test(name))
    .sort(([a], [b]) => Number(/bom/i.test(b)) - Number(/bom/i.test(a)));
  for (const [name, data] of files) {
    try {
      const rows = parseBom(strFromU8(data));
      if (rows) return { name, rows };
    } catch {
      // Not text we can read: ignore it.
    }
  }
  return undefined;
}

const DESC_CATEGORY: [RegExp, string][] = [
  [/capacitor|\bcap\b/i, "Capacitor"],
  [/resistor|\bres\b/i, "Resistor"],
  [/inductor|ferrite|choke/i, "Inductor"],
  [/diode|\bled\b/i, "Diode"],
  [/connector|header|socket|receptacle/i, "Connector"],
  [/transistor|mosfet/i, "Transistor"],
  [/crystal|oscillator/i, "Crystal"],
  [/\bic\b|regulator|controller|amplifier|mcu|driver/i, "IC"],
];

/** Rewrites placement values to the BOM's part numbers and builds the lines to source. */
export function applyBom(
  placements: Placement[],
  rows: BomRow[],
): { placements: Placement[]; lines: BomLine[] } {
  const byRef = new Map(placements.map((p) => [p.ref.toLowerCase(), p]));
  const rewritten = new Map<string, Placement>();
  const covered = new Set<string>();
  const hasDesig = rows.some((r) => r.designators.length > 0);
  for (const row of rows) {
    if (row.designators.length === 0) continue;
    for (const d of row.designators) {
      const p = byRef.get(d.toLowerCase());
      if (!p) continue;
      rewritten.set(p.ref, { ...p, val: row.mpn || row.value || p.val });
      if (!row.dnp) covered.add(p.ref);
    }
  }
  const out = placements.map((p) => rewritten.get(p.ref) ?? p);
  const lines = toBom(out.filter((p) => covered.has(p.ref)));

  // Rows without designators: match the placement groups the BOM did not cover by value.
  const rest = out.filter((p) => !covered.has(p.ref) && !rewritten.has(p.ref));
  const groups = new Map<string, Placement[]>();
  for (const p of rest) groups.set(p.val.toLowerCase(), [...(groups.get(p.val.toLowerCase()) ?? []), p]);
  const matched = new Set<string>();
  const extra: BomLine[] = [];
  for (const row of rows) {
    if (row.designators.length > 0 || row.dnp) continue;
    const key = [row.mpn, row.value].map((t) => t.toLowerCase()).find((t) => t && groups.has(t));
    if (key) {
      matched.add(key);
      continue;
    }
    const val = row.mpn || row.value;
    extra.push({
      id: `${val}__bom`,
      val,
      pkg: row.footprint,
      category: DESC_CATEGORY.find(([re]) => re.test(row.description))?.[1] ?? "Other",
      refs: [],
      qty: row.qty ?? 1,
    });
  }
  // With designators, uncovered parts are left out; without, groups no row named stay (fallback).
  const fallback = hasDesig ? rest.filter((p) => matched.has(p.val.toLowerCase())) : rest;
  const all = [...lines, ...toBom(fallback), ...extra];
  const seen = new Map<string, BomLine>();
  for (const l of all) {
    const prev = seen.get(l.id);
    if (prev) {
      prev.refs.push(...l.refs);
      prev.qty += l.qty;
    } else seen.set(l.id, { ...l, refs: [...l.refs] });
  }
  return { placements: out, lines: [...seen.values()].sort((a, b) => b.qty - a.qty) };
}

/** Splits a KiCad s-expression file into the top-level blocks that start with `(head`. */
function blocks(text: string, head: string): string[] {
  const out: string[] = [];
  const re = new RegExp(`\\(${head}[\\s"]`, "g");
  for (let m = re.exec(text); m; m = re.exec(text)) {
    let depth = 0;
    let quoted = false;
    let i = m.index;
    for (; i < text.length; i++) {
      const c = text[i];
      if (c === "\\" && quoted) i++;
      else if (c === '"') quoted = !quoted;
      else if (!quoted && c === "(") depth++;
      else if (!quoted && c === ")" && --depth === 0) break;
    }
    out.push(text.slice(m.index, i + 1));
    re.lastIndex = i + 1;
  }
  return out;
}

/**
 * Reads the footprints and the outline of a .kicad_pcb. Coordinates stay in KiCad's page
 * coordinates with y flipped up, the frame the KiCad GLB export uses too.
 */
function fromKicad(text: string, board: Uint8Array): Upload {
  if (!text.includes("(kicad_pcb")) throw new Error("This .kicad_pcb file is not a KiCad board.");
  const placements: Placement[] = [];
  for (const fp of blocks(text, "footprint")) {
    if (/\(attr[^)]*\b(exclude_from_pos_files|board_only)\b/.test(fp)) continue;
    const ref =
      fp.match(/\(property\s+"Reference"\s+"([^"]*)"/)?.[1] ?? fp.match(/\(fp_text\s+reference\s+"?([^"\s)]*)/)?.[1];
    if (!ref || ref.startsWith("#") || ref.includes("*")) continue;
    const at = fp.match(/\(at\s+(-?[\d.]+)\s+(-?[\d.]+)(?:\s+(-?[\d.]+))?/);
    if (!at) continue;
    placements.push({
      ref,
      val: fp.match(/\(property\s+"Value"\s+"([^"]*)"/)?.[1] ?? fp.match(/\(fp_text\s+value\s+"?([^"\s)]*)/)?.[1] ?? "",
      pkg: (fp.match(/^\(footprint\s+"([^"]*)"/)?.[1] ?? "").split(":").pop() ?? "",
      x: Number(at[1]),
      y: -Number(at[2]),
      rot: Number(at[3] ?? 0),
      side: /^\(footprint\s+"[^"]*"\s*(?:\([^()]*\)\s*)*\(layer\s+"B\.Cu"/.test(fp) ? "bottom" : "top",
    });
  }
  if (placements.length === 0) throw new Error("This board has no footprints.");

  // Outline: every point of the drawings on Edge.Cuts.
  const xs: number[] = [];
  const ys: number[] = [];
  for (const kind of ["gr_line", "gr_rect", "gr_arc", "gr_poly", "gr_curve"]) {
    for (const g of blocks(text, kind)) {
      if (!/\(layer\s+"Edge\.Cuts"\)/.test(g)) continue;
      for (const m of g.matchAll(/\((?:start|end|mid|xy)\s+(-?[\d.]+)\s+(-?[\d.]+)/g)) {
        xs.push(Number(m[1]));
        ys.push(-Number(m[2]));
      }
    }
  }
  const art =
    xs.length > 1
      ? {
          x: Math.min(...xs),
          y: Math.min(...ys),
          width: Math.max(...xs) - Math.min(...xs),
          height: Math.max(...ys) - Math.min(...ys),
        }
      : undefined;
  return { placements, art, board };
}

// Vercel functions take request bodies up to 4.5 MB.
const UPLOAD_BUDGET = 4_300_000;

/** Zips the board, then adds 3D models (smallest first) while the zip stays under the budget. */
function packBoard(name: string, pcb: Uint8Array, models: [string, Uint8Array][]): Uint8Array {
  const files: Record<string, Uint8Array> = { [name.split("/").pop() ?? "board.kicad_pcb"]: pcb };
  const dir = name.includes("/") ? name.slice(0, name.lastIndexOf("/") + 1) : "";
  let size = deflateSync(pcb, { level: 6 }).length;
  if (size > UPLOAD_BUDGET) throw new Error("This board is too large to export, even zipped.");
  const sized = models
    .filter(([path]) => path.startsWith(dir))
    .map(([path, data]) => ({ path: path.slice(dir.length), data, size: deflateSync(data, { level: 6 }).length }))
    .sort((a, b) => a.size - b.size);
  for (const model of sized) {
    if (size + model.size + 200 > UPLOAD_BUDGET) break;
    files[model.path] = model.data;
    size += model.size + 200;
  }
  return zipSync(files, { level: 6 });
}

const ART_COLORS = {
  fr4: "#071416",
  cu: "#8fb4ae",
  cf: "#e8efed",
  sm: "rgba(3, 38, 42, 0.86)",
  ss: "#ffffff",
  sp: "#9aa5a3",
  out: "#3fb8ad",
};
const ART_PX_WIDTH = 2400;

/** Renders top and bottom of the board, the same way scripts/render-board.mjs does for the sample. */
async function renderGerbers(
  gerbers: [string, Uint8Array][],
  placements: Placement[],
): Promise<UploadArt> {
  const pcbStackup = (await import("pcb-stackup")).default;
  const layers = gerbers.map(([name, data]) => ({
    filename: name.split("/").pop(),
    gerber: strFromU8(data),
  }));
  const stackup = await pcbStackup(layers, { useOutline: true, color: ART_COLORS });
  const top = stackup.top;
  const scale = top.units === "in" ? 25.4 : 1;
  // viewBox is in 1/1000 of the Gerber unit, in Gerber coordinates (y up).
  const [bx, by, bw, bh] = top.viewBox.map((v: number) => (v / 1000) * scale);

  // The placement file is either in the same coordinates as the Gerbers, or relative to
  // the drill/place origin, usually a board corner. Take the guess that puts most parts
  // on the board.
  const origins: [number, number][] = [
    [0, 0],
    [bx, by + bh],
    [bx, by],
  ];
  const inside = ([ox, oy]: [number, number]) =>
    placements.filter(
      (p) => p.x + ox >= bx - 1 && p.x + ox <= bx + bw + 1 && p.y + oy >= by - 1 && p.y + oy <= by + bh + 1,
    ).length;
  const [ox, oy] = origins.reduce((best, o) => (inside(o) > inside(best) ? o : best));

  const svgUrl = (svg: string, w: number, h: number) => {
    const px = `width="${ART_PX_WIDTH}" height="${Math.round((ART_PX_WIDTH * h) / w)}"`;
    const sized = svg.replace(/width="[^"]*" height="[^"]*"/, px);
    return URL.createObjectURL(new Blob([sized], { type: "image/svg+xml" }));
  };
  return {
    top: svgUrl(top.svg, bw, bh),
    bottom: svgUrl(stackup.bottom.svg, bw, bh),
    x: bx - ox,
    y: by - oy,
    width: bw,
    height: bh,
  };
}

export const lineIdOf = (p: Pick<Placement, "val" | "pkg">) => `${p.val}__${p.pkg}`;

/** Groups placements into BOM lines, largest quantity first. */
export function toBom(placements: Placement[]): BomLine[] {
  const lines = new Map<string, BomLine>();
  for (const p of placements) {
    const id = lineIdOf(p);
    const line = lines.get(id);
    if (line) {
      line.refs.push(p.ref);
      line.qty += 1;
    } else {
      lines.set(id, {
        id,
        val: p.val,
        pkg: p.pkg,
        category: categoryOf(p.ref),
        refs: [p.ref],
        qty: 1,
      });
    }
  }
  return [...lines.values()].sort((a, b) => b.qty - a.qty);
}

/** Approximate body size in mm (length, width, height) guessed from the package name. */
export function sizeOf(p: Placement): [number, number, number] {
  const category = categoryOf(p.ref);
  const height = category === "Connector" ? 2.4 : category === "IC" ? 0.9 : 0.5;
  const metric = p.pkg.match(/_(\d{2})(\d{2})Metric/);
  if (metric) {
    const l = Number(metric[1]) / 10;
    const w = Number(metric[2]) / 10;
    return [l, w, Math.min(w, 1.6)];
  }
  const explicit = p.pkg.match(/(\d+(?:\.\d+)?)x(\d+(?:\.\d+)?)mm/);
  if (explicit) return [Number(explicit[1]), Number(explicit[2]), height];
  const pins = p.pkg.match(/_1x(\d{2})_/);
  if (pins) return [Number(pins[1]) * 1.25 + 3, 4.5, height];
  if (category === "Connector") return [7, 5, height];
  if (category === "IC") return [5, 5, height];
  return [3, 3, height];
}
