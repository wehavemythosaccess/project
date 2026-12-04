// The fit check of a replacement part: contract between the order page and POST /api/fit-check.
// The check runs in a Boat sandbox (boat.dev): KiCad reads the board, a model on Verda compares
// the two datasheets against it.

/** What the browser sends, as the `job` field of the form (the `board` field is the board file). */
export interface FitJob {
  /** Designators of the part on the board, e.g. ["U3", "U7"]. The first one found is checked. */
  refs: string[];
  original: FitPart;
  replacement: FitPart;
}

export interface FitPart {
  mpn: string;
  manufacturer?: string;
  package?: string;
  /** Pages about the part, the datasheet first when it is known. */
  urls?: string[];
}

/** One pad of the part on the board and what each datasheet says about that pin. */
export interface FitPin {
  pad: string;
  /** Net the board connects the pad to; "" when it is left open. */
  net: string;
  original: string;
  replacement: string;
  ok: boolean;
}

export interface FitResult {
  /** "fits": same package and every connected pin has the same job. "differs": it does not.
   *  "unknown": the check could not decide (no datasheet, part not on the board, ...). */
  verdict: "fits" | "differs" | "unknown";
  /** One sentence for the card. */
  summary: string;
  /** Whether the replacement's package fits the footprint on the board; null when unknown. */
  packageMatch: boolean | null;
  /** Designator and KiCad footprint that were checked. */
  ref?: string;
  footprint?: string;
  pins: FitPin[];
  /** What differs or needs a look, most important first. */
  issues: string[];
  /** The datasheets that were read. */
  sources: { original?: string; replacement?: string };
  /** KiCad's design rule check of the board as uploaded; null when it did not run. */
  drc: { violations: number; unconnected: number } | null;
  /** How long the sandbox worked, in seconds. */
  seconds: number;
}

export const FIT_VERDICTS = ["fits", "differs", "unknown"] as const;
