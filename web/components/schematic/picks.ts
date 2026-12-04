// Picks of the schematic page (state.picks, lib/kicad/uploadState.ts) as pure functions of the
// project, so SchematicFlow and a script share them. `projectOf` (lib/kicad/project.ts) applies them.

import { isChosen, type PlacedSymbol, type Project } from "@/lib/kicad/schematic";
import { pickKey, type SchematicPick } from "@/lib/kicad/uploadState";

/** Symbols that get the same part as `symbol`: same library symbol, value and footprint. */
export const sameAs = (a: PlacedSymbol, b: PlacedSymbol) => a.libId === b.libId && a.props.value === b.props.value && a.props.footprint === b.props.footprint;

/**
 * `picks` with `pick` for `symbol` (on sheet file `file`) and for every open (or picked) symbol of
 * the project with the same library symbol, value and footprint. `project` has `picks` applied.
 */
export function withPick(project: Project, picks: Record<string, SchematicPick>, file: string, symbol: PlacedSymbol, pick: SchematicPick) {
  const next = { ...picks, [pickKey(file, symbol.uuid)]: pick };
  for (const sh of project.sheets.values()) {
    for (const s of sh.symbols) {
      if (isChosen(s) && !picks[pickKey(sh.file, s.uuid)]) continue;
      if (sameAs(s, symbol)) next[pickKey(sh.file, s.uuid)] = pick;
    }
  }
  return next;
}

/** `picks` without the pick of `symbol` and of every symbol `withPick` gave the same part with it. */
export function withoutPick(project: Project, picks: Record<string, SchematicPick>, file: string, symbol: PlacedSymbol) {
  const own = picks[pickKey(file, symbol.uuid)];
  if (!own) return picks;
  const next = { ...picks };
  delete next[pickKey(file, symbol.uuid)];
  for (const sh of project.sheets.values()) {
    for (const s of sh.symbols) {
      const key = pickKey(sh.file, s.uuid);
      const p = picks[key];
      if (p && p.mpn === own.mpn && p.seller === own.seller && sameAs(s, symbol)) delete next[key];
    }
  }
  return next;
}
