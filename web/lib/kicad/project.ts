// A KiCad project as the schematic page (/dashboard/schematic) handles it: the files it keeps from
// a drop, a zip or a folder, the zip it stores, and the BOM lines it sources. No DOM, so a script
// can run it too.

import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { categoryOf } from "../board";
import type { BomLine } from "../types";
import {
  isChosen,
  loadProject,
  manufacturerOf,
  mpnOf,
  partsOf,
  supplierPnOf,
  type PartInstance,
  type Project,
} from "./schematic";
import { pickKey, type SchematicPick, type SchematicSummary } from "./uploadState";

export interface ProjectFile {
  /** Path inside the project folder, e.g. "sub/power.kicad_sch". */
  name: string;
  text: string;
}

export const WANTED = /\.kicad_(sch|pro|pcb)$/i;
/** Backup and history folders, hidden folders, node_modules. */
const SKIP_DIR = /^(\..*|.*backups?|.*-backups|node_modules|\.history|__MACOSX)$/i;

/** Whether a path inside the project is a file the page keeps (no backups, autosaves or lock files). */
export function wantedPath(path: string): boolean {
  const parts = path.split(/[\\/]/).filter(Boolean);
  const file = parts.pop() ?? "";
  if (!WANTED.test(file) || file.startsWith("~") || file.startsWith("_autosave") || file.startsWith("._")) return false;
  return !parts.some((dir) => SKIP_DIR.test(dir));
}

/** The kept files of an unpacked zip, with a folder every entry shares stripped. */
export function filesOfZip(data: Uint8Array): ProjectFile[] {
  const entries = unzipSync(data, { filter: (f) => !f.name.endsWith("/") && wantedPath(f.name) });
  return stripCommonDir(Object.entries(entries).map(([name, bytes]) => ({ name, text: strFromU8(bytes) })));
}

/** Drops a leading folder that all files share, so a zipped folder and its contents read the same. */
export function stripCommonDir(files: ProjectFile[]): ProjectFile[] {
  let out = files;
  for (;;) {
    const first = out[0]?.name.split("/")[0];
    if (!first || out.some((f) => !f.name.includes("/") || f.name.split("/")[0] !== first)) return out;
    out = out.map((f) => ({ ...f, name: f.name.slice(first.length + 1) }));
  }
}

export const hasSchematic = (files: ProjectFile[]) => files.some((f) => /\.kicad_sch$/i.test(f.name));

/** The files packed for storage; `withPcb: false` leaves the board out (it is often the largest). */
export function zipProject(files: ProjectFile[], withPcb = true): Uint8Array {
  const entries: Record<string, Uint8Array> = {};
  for (const f of files) if (withPcb || !/\.kicad_pcb$/i.test(f.name)) entries[f.name] = strToU8(f.text);
  return zipSync(entries, { level: 9 });
}

/**
 * The project of the files, with `picks` applied: a picked symbol that names no part itself gets
 * the picked MPN, so it counts as chosen and its part number goes into the BOM.
 */
export function projectOf(files: ProjectFile[], picks: Record<string, SchematicPick> = {}): Project {
  const project = loadProject(files.filter((f) => !/\.kicad_pcb$/i.test(f.name)));
  for (const sheet of project.sheets.values()) {
    for (const s of sheet.symbols) {
      const pick = picks[pickKey(sheet.file, s.uuid)];
      if (pick && !isChosen(s)) s.props.mpn = pick.mpn;
    }
  }
  return project;
}

/** One placed part of a BOM line: where to find it in the drawing. */
export interface LineMember {
  ref: string;
  /** Sheet instance path. */
  path: string;
  /** Sheet file, for pickKey. */
  file: string;
  uuid: string;
}

/** A BOM line of the schematic: open lines have no part number yet and are not sourced. */
export interface SchematicLine extends BomLine {
  open: boolean;
  members: LineMember[];
}

const footprintName = (fp: string) => fp.split(":").pop() ?? fp;

/**
 * One line per group of equal parts, grouped as `bomCsv` (./schematic.ts) groups them (value,
 * part number, manufacturer, footprint), most parts first, open lines last. A chosen line is
 * sourced by its manufacturer part number, else its distributor number.
 */
export function linesOf(parts: PartInstance[]): SchematicLine[] {
  const lines = new Map<string, SchematicLine>();
  for (const p of parts) {
    const props = p.symbol.props;
    const mpn = mpnOf(p.symbol);
    const supplierPn = supplierPnOf(p.symbol);
    const value = (props.value ?? "").trim();
    const footprint = (props.footprint ?? "").trim();
    const id = [value, mpn, manufacturerOf(p.symbol), footprint, mpn ? "" : supplierPn, p.chosen ? "" : "open"].join("|");
    let line = lines.get(id);
    if (!line) {
      line = {
        id,
        val: p.chosen ? mpn || supplierPn : value,
        pkg: footprintName(footprint),
        category: categoryOf(p.ref),
        refs: [],
        qty: 0,
        open: !p.chosen,
        members: [],
      };
      lines.set(id, line);
    }
    line.refs.push(p.ref);
    line.qty += 1;
    line.members.push({ ref: p.ref, path: p.sheet.path, file: p.sheet.file, uuid: p.symbol.uuid });
  }
  const byRef = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });
  for (const line of lines.values()) line.refs.sort(byRef);
  return [...lines.values()].sort((a, b) => Number(a.open) - Number(b.open) || b.qty - a.qty || byRef(a.refs[0], b.refs[0]));
}

/** Lines that go into a sourcing run: the chosen ones. */
export const runLines = (lines: SchematicLine[]) => lines.filter((l) => !l.open && l.val.trim());

export const summaryOf = (lines: SchematicLine[]): SchematicSummary => ({
  lines: lines.length,
  open: lines.filter((l) => l.open).length,
  parts: lines.reduce((n, l) => n + l.qty, 0),
});

export { partsOf };
