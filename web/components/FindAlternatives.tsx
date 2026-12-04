"use client";

import { useState } from "react";
import { altSearching } from "@/lib/sourcer/alternatives";
import type { LineProgress } from "@/lib/types";

/**
 * "Find alternatives for all parts": asks the backend to search alternatives for every line that
 * has none yet (not for generic passives). Disabled while a search runs and when every line has
 * alternatives or was searched. `onFind` sends the request and resolves to an error message or null.
 */
export default function FindAlternatives({
  lines,
  onFind,
  className = "btn ghost small",
}: {
  lines: (LineProgress | undefined)[];
  onFind: () => Promise<string | null>;
  className?: string;
}) {
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const searching = lines.filter(altSearching).length;
  const open = lines.filter((lp) => lp?.altEligible).length;
  const busy = sending || searching > 0;
  const title = searching
    ? `Searching alternatives for ${searching} ${searching === 1 ? "part" : "parts"}`
    : open
      ? `Searches alternative parts for the ${open} ${open === 1 ? "part" : "parts"} without any`
      : "Every part has alternatives or was searched already";
  return (
    <>
      <button
        type="button"
        className={className}
        disabled={busy || open === 0}
        aria-busy={busy}
        title={error ?? title}
        onClick={async () => {
          setSending(true);
          setError(null);
          setError(await onFind());
          setSending(false);
        }}
      >
        {searching ? `Finding alternatives · ${searching} left` : sending ? "Asking…" : "Find alternatives for all parts"}
      </button>
      {error && (
        <span className="label dim" role="alert">
          {error}
        </span>
      )}
    </>
  );
}
