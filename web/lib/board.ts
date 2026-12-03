import { strFromU8, unzipSync } from "fflate";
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

/** Parses a KiCad placement file (Ref,Val,Package,PosX,PosY,Rot,Side). */
export function parsePlacements(csv: string): Placement[] {
  const rows = csv.split(/\r?\n/).filter((row) => row.trim() !== "");
  const header = splitCsvLine(rows[0] ?? "").map((h) => h.toLowerCase());
  const col = (name: string) => header.indexOf(name);
  const idx = {
    ref: col("ref"),
    val: col("val"),
    pkg: col("package"),
    x: col("posx"),
    y: col("posy"),
    rot: col("rot"),
    side: col("side"),
  };
  if (Object.values(idx).some((i) => i < 0)) {
    throw new Error(
      "Not a KiCad placement file: expected the columns Ref, Val, Package, PosX, PosY, Rot, Side.",
    );
  }
  const placements: Placement[] = [];
  for (const row of rows.slice(1)) {
    const cells = splitCsvLine(row);
    const x = Number(cells[idx.x]);
    const y = Number(cells[idx.y]);
    if (!cells[idx.ref] || Number.isNaN(x) || Number.isNaN(y)) continue;
    placements.push({
      ref: cells[idx.ref],
      val: cells[idx.val],
      pkg: cells[idx.pkg],
      x,
      y,
      rot: Number(cells[idx.rot]) || 0,
      side: cells[idx.side]?.toLowerCase() === "bottom" ? "bottom" : "top",
    });
  }
  if (placements.length === 0) throw new Error("The placement file contains no parts.");
  return placements;
}

/** Reads an uploaded file: a placement CSV, or a zip that contains one. */
export async function readUpload(file: File): Promise<Placement[]> {
  if (/\.zip$/i.test(file.name)) {
    const entries = unzipSync(new Uint8Array(await file.arrayBuffer()));
    const name = Object.keys(entries).find((n) => /pos\.csv$/i.test(n));
    if (!name) {
      throw new Error(
        "No placement file (*-pos.csv) in this zip. Gerber layers alone carry no part list, so they are not supported yet.",
      );
    }
    return parsePlacements(strFromU8(entries[name]));
  }
  if (/\.csv$/i.test(file.name)) return parsePlacements(await file.text());
  throw new Error("Upload a KiCad placement file (*-pos.csv) or a zip that contains one.");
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
