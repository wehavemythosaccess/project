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
 * `searching` while the run still looks for alternatives.
 */
export default function AlternativesRow({
  part,
  alternatives = [],
  searching,
  colSpan,
  all,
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
  onToggle: () => void;
  onEnter: () => void;
  onLeave: () => void;
}) {
  const shown = all ? alternatives : alternatives.slice(0, SHOWN);
  return (
    <tr className="alts" onMouseEnter={onEnter} onMouseLeave={onLeave}>
      <td colSpan={colSpan}>
        <div className="alts-head">
          <strong>{part} is obsolete</strong>
          <span>
            {alternatives.length > 0
              ? `${alternatives.length} ${alternatives.length === 1 ? "replacement" : "replacements"} suggested, best fit first`
              : searching
                ? "Looking for replacements…"
                : "No replacement found. Check the maker's page or redesign around it."}
          </span>
          {alternatives.length > SHOWN && (
            <button className="alts-more" onClick={onToggle}>
              {all ? "Show fewer" : `Show all ${alternatives.length}`}
            </button>
          )}
        </div>
        {alternatives.length > 0 ? (
          <ul className="alts-list">
            {shown.map((alt) => {
              const fit = FIT[alt.dropIn] ?? { label: alt.dropIn.replace(/_/g, " "), hint: "" };
              const note = alt.differences ?? alt.compatibility;
              return (
                <li key={alt.mpn} className={`alt alt-${alt.dropIn}`}>
                  <div className="alt-top">
                    <strong>{alt.mpn}</strong>
                    <span className={`alt-fit alt-fit-${alt.dropIn}`} title={fit.hint}>
                      {fit.label}
                    </span>
                  </div>
                  <span className="alt-meta">{[alt.manufacturer, alt.package].filter(Boolean).join(" · ") || "Maker unknown"}</span>
                  {note && <span className="alt-note">{note}</span>}
                  <span className="alt-price">
                    {alt.price ? (
                      <>
                        <b>{eur(alt.price.unitPrice)}</b> each at{" "}
                        {alt.price.url ? (
                          <a href={alt.price.url} target="_blank" rel="noreferrer">
                            {alt.price.supplier} ↗
                          </a>
                        ) : (
                          alt.price.supplier
                        )}
                      </>
                    ) : (
                      <span className="alt-none">No price for this quantity yet</span>
                    )}
                  </span>
                </li>
              );
            })}
          </ul>
        ) : (
          searching && <span className="skel" aria-hidden />
        )}
      </td>
    </tr>
  );
}
