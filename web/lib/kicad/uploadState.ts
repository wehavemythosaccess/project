// The stored state of a schematic upload (lib/uploads.ts, kind "schematic"). The API merges the
// top-level keys independently, so each writer patches only its own key.

/** A part chosen for an open symbol, e.g. in the per-part chat. */
export interface SchematicPick {
  mpn: string;
  seller: string;
  supplierPn: string | null;
}

export interface SchematicSettings {
  /** Boards to build in the next run. */
  boards: number;
  /** ISO country the next run's delivery dates are computed for; "" for the account's. */
  deliverTo: string;
}

export interface SchematicSummary {
  /** BOM lines in all. */
  lines: number;
  /** BOM lines without a part number yet. */
  open: number;
  /** Parts (references) on the board. */
  parts: number;
}

// A type, not an interface: createUpload wants a Record<string, unknown>.
export type SchematicState = {
  settings?: SchematicSettings;
  summary?: SchematicSummary;
  /** Parts chosen for open symbols, by pickKey. A pick makes its symbol count as chosen. */
  picks?: Record<string, SchematicPick>;
  /** Per-part chat messages, by the same key as picks. Written by the part chat. */
  chats?: Record<string, unknown[]>;
};

/** "<sheet file>|<symbol uuid>": a symbol of a sheet file, in every instance of the sheet. */
export const pickKey = (sheetFile: string, symbolUuid: string) => `${sheetFile}|${symbolUuid}`;
