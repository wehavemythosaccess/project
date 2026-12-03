"use client";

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

const eur = (value: number) =>
  new Intl.NumberFormat("en-IE", {
    style: "currency",
    currency: "EUR",
    minimumFractionDigits: value < 1 ? 3 : 2,
    maximumFractionDigits: value < 1 ? 3 : 2,
  }).format(value);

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
}) {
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
              const note = alt.differences ?? alt.compatibility;
              return (
                <li key={alt.mpn} className={`alt alt-${alt.dropIn}${picked ? " picked" : ""}`}>
                  <div className="alt-top">
                    <strong>{alt.mpn}</strong>
                    <span className={`alt-fit alt-fit-${alt.dropIn}`} title={fit.hint}>
                      {fit.label}
                    </span>
                  </div>
                  <span className="alt-meta">{[alt.manufacturer, alt.package].filter(Boolean).join(" · ") || "Maker unknown"}</span>
                  {note && <span className="alt-note">{note}</span>}
                  <span className="alt-price">
                    {alt.offer ? (
                      <>
                        <b>{eur(alt.offer.unitPrice)}</b>
                        <span>
                          each at{" "}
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
                </li>
              );
            })}
            {alternatives.length > SHOWN && (
              <li className="alts-more">
                <button onClick={onToggle}>{all ? "Show fewer" : `+${alternatives.length - SHOWN} more`}</button>
              </li>
            )}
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
