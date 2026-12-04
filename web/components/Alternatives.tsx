"use client";

import { useState, useSyncExternalStore } from "react";
import type { FitJob, FitPart, FitResult } from "@/lib/fit";
import { eur } from "@/lib/format";
import type { Alternative } from "@/lib/types";

/** Lifecycle states after which a part is gone for good: the row asks for a replacement. */
const GONE = new Set(["OBSOLETE", "EOL"]);
export const isObsolete = (lifecycle?: string) => GONE.has((lifecycle ?? "").toUpperCase());

const FIT: Record<string, { label: string; hint: string }> = {
  drop_in: { label: "Drop-in", hint: "Same part in another packing or suffix" },
  drop_in_check: { label: "Check fit", hint: "Same footprint; check the differences before you use it" },
  unverified: { label: "Unverified", hint: "Found as a replacement, fit not checked" },
  not_drop_in: { label: "Redesign", hint: "Differs in package or function" },
};
const SHOWN = 3;

export type Check = { state: "checking" } | { state: "result"; result: FitResult } | { state: "error"; error: string };

export const VERDICT: Record<FitResult["verdict"], string> = {
  fits: "Verified fit",
  differs: "Does not fit",
  unknown: "Could not verify",
};
export const ISSUES = 4;

/** Where the board of a fit check comes from: the packed upload in this browser, or the id of a
 *  run whose upload the server keeps (the components tab). */
export type FitBoard = Uint8Array | string;

// The fit checks, per board. They live outside the row because a row remounts on progress and a
// check takes a minute or two: its result must still land. Forgetting the board forgets them.
const checks = new WeakMap<Uint8Array, Map<string, Check>>();
const runChecks = new Map<string, Map<string, Check>>();
const watchers = new Set<() => void>();
export const watchChecks = (fn: () => void) => {
  watchers.add(fn);
  return () => void watchers.delete(fn);
};
export const checksOf = (board: FitBoard | null | undefined) =>
  board == null ? undefined : typeof board === "string" ? runChecks.get(board) : checks.get(board);
function setCheck(board: FitBoard, key: string, check: Check) {
  // A new map each time, so the rows see that something changed.
  if (typeof board === "string") runChecks.set(board, new Map(runChecks.get(board)).set(key, check));
  else checks.set(board, new Map(checks.get(board)).set(key, check));
  watchers.forEach((fn) => fn());
}

/** Asks /api/fit-check whether the replacement fits the part's place on the board. */
export async function runCheck(board: FitBoard, key: string, job: FitJob) {
  setCheck(board, key, { state: "checking" });
  try {
    const form = new FormData();
    if (typeof board === "string") form.append("runId", board);
    else form.append("board", new Blob([board as BlobPart], { type: "application/zip" }), "board.zip");
    form.append("job", JSON.stringify(job));
    const res = await fetch("/api/fit-check", { method: "POST", body: form });
    const body = await res.json().catch(() => null);
    if (!res.ok || !body) throw new Error(body?.error ?? "The fit check failed. Try again.");
    setCheck(board, key, { state: "result", result: body as FitResult });
  } catch (e) {
    const error = e instanceof Error && !(e instanceof TypeError) ? e.message : "Could not reach the fit check. Try again.";
    setCheck(board, key, { state: "error", error });
  }
}

/** What a finished check found, in full: the pins, what was read, and where it ran. */
export function FitDetails({ id, mpn, result }: { id: string; mpn: string; result: FitResult }) {
  const { pins, sources, drc } = result;
  return (
    <li id={id} className="alt-verify-details">
      <p className="alt-verify-head">
        <strong>Fit check of {mpn}</strong>
        {(result.ref || result.footprint) && (
          <span>{[result.ref && `Checked at ${result.ref}`, result.footprint].filter(Boolean).join(" · ")}</span>
        )}
      </p>
      {pins.length > 0 && (
        // Not a <table>: the order table's cell rules would reach into it.
        <div className="alt-verify-pins" role="table" aria-label={`Pins of ${mpn} on your board`}>
          <div role="row" className="alt-verify-pin head">
            <span role="columnheader">Pad</span>
            <span role="columnheader">Net on your board</span>
            <span role="columnheader">Original</span>
            <span role="columnheader">Replacement</span>
          </div>
          {pins.map((pin, i) => (
            <div role="row" key={`${pin.pad}-${i}`} className={`alt-verify-pin${pin.ok ? "" : " bad"}`}>
              <span role="cell">{pin.pad}</span>
              <span role="cell">{pin.net || "–"}</span>
              <span role="cell">{pin.original || "–"}</span>
              <span role="cell">
                {pin.replacement || "–"}
                {!pin.ok && <span className="alt-verify-flag"> differs</span>}
              </span>
            </div>
          ))}
        </div>
      )}
      <p className="alt-verify-foot">
        {(sources.original || sources.replacement) && (
          <span>
            Datasheets read:{" "}
            {sources.original && (
              <a href={sources.original} target="_blank" rel="noreferrer">
                original ↗
              </a>
            )}
            {sources.original && sources.replacement && " "}
            {sources.replacement && (
              <a href={sources.replacement} target="_blank" rel="noreferrer">
                replacement ↗
              </a>
            )}
          </span>
        )}
        {drc && (
          <span>
            {drc.violations === 0
              ? "Board passes KiCad design rules"
              : `${drc.violations} rule ${drc.violations === 1 ? "violation" : "violations"} on the board as uploaded`}
          </span>
        )}
        <span>Checked in a Boat sandbox in {Math.round(result.seconds)} s</span>
      </p>
    </li>
  );
}

/**
 * The row under an obsolete part: what the run suggests instead, best fit first.
 * `searching` while the run still looks for alternatives. A suggestion with an offer can be chosen:
 * it then replaces the part on the order, at its price.
 */
export default function AlternativesRow({
  part,
  alternatives = [],
  searching,
  colSpan,
  all,
  chosen,
  canChoose,
  onChoose,
  onToggle,
  onEnter,
  onLeave,
  board,
  refs = [],
  original,
}: {
  part: string;
  alternatives?: Alternative[];
  searching: boolean;
  colSpan: number;
  /** Show every suggestion, not only the first few. */
  all: boolean;
  /** Part number of the suggestion that replaces the part on the order. */
  chosen?: string;
  /** False once the order is placed. */
  canChoose: boolean;
  /** Choose a suggestion, or `undefined` to go back to the original part. */
  onChoose: (alt: Alternative | undefined) => void;
  onToggle: () => void;
  onEnter: () => void;
  onLeave: () => void;
  /** The packed KiCad board of the upload. Without it (or without `refs`) no fit check is offered. */
  board?: Uint8Array | null;
  /** Designators of the original part on the board. */
  refs?: string[];
  /** The part being replaced, for the fit check. */
  original?: FitPart;
}) {
  const done = useSyncExternalStore(
    watchChecks,
    () => checksOf(board),
    () => undefined,
  );
  // The replacement whose check details are open, below the cards.
  const [details, setDetails] = useState<string | null>(null);
  const canVerify = Boolean(board && original && refs.length > 0);
  const keyOf = (mpn: string) => [original?.mpn, mpn, refs.join(" ")].join("\n");
  const verify = (alt: Alternative) => {
    if (!board || !original) return;
    runCheck(board, keyOf(alt.mpn), {
      refs,
      original,
      replacement: { mpn: alt.mpn, manufacturer: alt.manufacturer, package: alt.package, urls: alt.urls },
    });
  };
  // A chosen suggestion stays in view, also when it ranks below the first few.
  const shown = all ? alternatives : alternatives.filter((alt, i) => i < SHOWN || alt.mpn === chosen);
  return (
    <tr className="alts" onMouseEnter={onEnter} onMouseLeave={onLeave} aria-label={`Replacements for ${part}`}>
      {/* The first cell is the Qty column, so the cards start where the Part column does. */}
      <td aria-hidden />
      <td colSpan={colSpan - 1}>
        {alternatives.length > 0 ? (
          <ul className="alts-list">
            {shown.map((alt) => {
              const picked = alt.mpn === chosen;
              const fit = FIT[alt.dropIn] ?? { label: alt.dropIn.replace(/_/g, " "), hint: "" };
              const check = canVerify ? done?.get(keyOf(alt.mpn)) : undefined;
              const result = check?.state === "result" ? check.result : undefined;
              const checking = check?.state === "checking";
              // A verified fit says more than the run's own note, so it takes its place.
              const note = result?.verdict === "fits" ? undefined : (alt.differences ?? alt.compatibility);
              const detailsId = `fit-${part}-${alt.mpn}`.replace(/[^\w-]/g, "_");
              return (
                <li key={alt.mpn} className={`alt alt-${alt.dropIn}${picked ? " picked" : ""}`}>
                  <div className="alt-top">
                    <strong>{alt.mpn}</strong>
                    {result ? (
                      <span className={`alt-fit alt-verify-${result.verdict}`}>{VERDICT[result.verdict]}</span>
                    ) : (
                      <span className={`alt-fit alt-fit-${alt.dropIn}`} title={fit.hint}>
                        {fit.label}
                      </span>
                    )}
                  </div>
                  <span className="alt-meta">{[alt.manufacturer, alt.package].filter(Boolean).join(" · ") || "Maker unknown"}</span>
                  {note && <span className={`alt-note${result ? " full" : ""}`}>{note}</span>}
                  {canVerify && (
                    <div className="alt-verify" aria-live="polite">
                      {checking && <span>KiCad reads the board, then both datasheets are compared. About a minute.</span>}
                      {check?.state === "error" && <span className="alt-verify-error">{check.error}</span>}
                      {result && (
                        <>
                          <span>{result.summary}</span>
                          {result.verdict === "differs" && result.issues.length > 0 && (
                            <ul className="alt-verify-issues">
                              {result.issues.slice(0, ISSUES).map((issue, i) => (
                                <li key={i}>{issue}</li>
                              ))}
                              {result.issues.length > ISSUES && <li>+{result.issues.length - ISSUES} more</li>}
                            </ul>
                          )}
                          <button
                            type="button"
                            className="alt-verify-toggle"
                            aria-expanded={details === alt.mpn}
                            aria-controls={detailsId}
                            onClick={() => setDetails(details === alt.mpn ? null : alt.mpn)}
                          >
                            {details === alt.mpn ? "Hide details" : "Details"}
                          </button>
                        </>
                      )}
                    </div>
                  )}
                  <span className="alt-price">
                    {alt.offer ? (
                      <>
                        <b>{eur(alt.offer.total)}</b>
                        <span>
                          for {alt.offer.buyQty} ({eur(alt.offer.unitPrice)} each) at{" "}
                          {alt.offer.url ? (
                            <a href={alt.offer.url} target="_blank" rel="noreferrer">
                              {alt.offer.supplier} ↗
                            </a>
                          ) : (
                            alt.offer.supplier
                          )}
                        </span>
                      </>
                    ) : (
                      <span className="alt-none">No price for this quantity yet</span>
                    )}
                  </span>
                  <button
                    type="button"
                    className="alt-choose"
                    aria-pressed={picked}
                    disabled={!alt.offer || !canChoose}
                    title={
                      !alt.offer
                        ? "It needs a price before it can go on the order"
                        : picked
                          ? "Go back to the original part"
                          : "Order this part instead of the original"
                    }
                    onClick={() => onChoose(picked ? undefined : alt)}
                  >
                    {picked ? "Selected · use the original" : "Use this part"}
                  </button>
                  {/* A clear verdict stands; an unclear one or a failure can be tried again. */}
                  {canVerify && (!result || result.verdict === "unknown") && (
                    <button type="button" className="alt-verify-run" disabled={checking} onClick={() => verify(alt)}>
                      {checking ? "Checking on your board…" : check ? "Check again" : "Verify fit"}
                    </button>
                  )}
                </li>
              );
            })}
            {alternatives.length > SHOWN && (
              <li className="alts-more">
                <button onClick={onToggle}>{all ? "Show fewer" : `+${alternatives.length - SHOWN} more`}</button>
              </li>
            )}
            {/* The details span the row below the cards: the pin table needs more room than a card has. */}
            {shown.map((alt) => {
              const check = alt.mpn === details && canVerify ? done?.get(keyOf(alt.mpn)) : undefined;
              if (check?.state !== "result") return null;
              return (
                <FitDetails
                  key={`fit-${alt.mpn}`}
                  id={`fit-${part}-${alt.mpn}`.replace(/[^\w-]/g, "_")}
                  mpn={alt.mpn}
                  result={check.result}
                />
              );
            })}
          </ul>
        ) : searching ? (
          <span className="skel" aria-hidden />
        ) : (
          <p className="alts-state">No replacement found.</p>
        )}
      </td>
    </tr>
  );
}
