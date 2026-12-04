"use client";

import { useState } from "react";
import { Card, send } from "@/components/workspace/ui";
import { ANALYSIS_COST, buyable, CACHED_LINE_COST, CREDIT, CREDIT_PACKS, CREDIT_UNIT, creditsText, LINE_COST, MAX_CREDITS } from "@/lib/credits";
import { cents } from "@/lib/format";
import { usePageRestore } from "@/lib/usePageRestore";

/** Tells the workspace frame to read the balance again (the side menu and the gate). */
export const CREDITS_CHANGED = "sourcery:credits";

/** Packs of credits and a free amount, each opening a Creem checkout. */
export default function BuyCredits({ title = "Buy credits", note }: { title?: string; note?: string }) {
  const [busy, setBusy] = useState(0);
  const [redirecting, setRedirecting] = useState(false);
  const [custom, setCustom] = useState("");
  const [error, setError] = useState("");
  usePageRestore(() => {
    setBusy(0);
    setRedirecting(false);
  });

  const buy = async (credits: number) => {
    if (!buyable(credits)) {
      setError(`Buy between ${creditsText(CREDIT_UNIT)} and ${creditsText(MAX_CREDITS)} at once, in steps of ${CREDIT_UNIT}.`);
      return;
    }
    setBusy(credits);
    setError("");
    const r = await send<{ url?: string }>("/api/account/credits", "POST", { credits });
    if (r.ok && r.body?.url) {
      setRedirecting(true);
      window.location.assign(r.body.url);
      return;
    }
    setError(r.status === 503 ? "Payments are not configured on this deployment." : (r.body?.error ?? "Creem could not be reached."));
    setBusy(0);
  };

  const label = (n: number) =>
    busy === n ? (redirecting ? "Redirecting to Creem…" : "Opening Creem…") : `${creditsText(n)} · ${cents(n * CREDIT.priceCents)}`;

  return (
    <Card title={title} note={note ?? `${cents(CREDIT_UNIT * CREDIT.priceCents)} per ${creditsText(CREDIT_UNIT)} · ${LINE_COST} credits per component searched · VAT included`}>
      <div className="ws-form">
        <p>{CREDIT.description} Credits do not expire.</p>
        <dl className="ws-facts">
          <dt>Component searched in a sourcing run</dt>
          <dd>{creditsText(LINE_COST)}</dd>
          <dt>Component already sourced in the last 24 hours</dt>
          <dd>{creditsText(CACHED_LINE_COST)}</dd>
          <dt>Risk analysis of a part</dt>
          <dd>{creditsText(ANALYSIS_COST)}</dd>
        </dl>
        <div className="ws-actions">
          {CREDIT_PACKS.map((n) => (
            <button key={n} className={n === CREDIT_PACKS[0] ? "btn" : "btn-s"} onClick={() => buy(n)} disabled={busy !== 0} aria-busy={busy === n}>
              {label(n)}
            </button>
          ))}
        </div>
        <form
          className="ws-inline"
          onSubmit={(e) => {
            e.preventDefault();
            buy(Number(custom));
          }}
        >
          <input
            type="number"
            min={CREDIT_UNIT}
            max={MAX_CREDITS}
            step={CREDIT_UNIT}
            inputMode="numeric"
            placeholder="Other amount"
            aria-label="Number of credits"
            value={custom}
            onChange={(e) => setCustom(e.target.value)}
          />
          <button className="btn-s" type="submit" disabled={busy !== 0 || !custom} aria-busy={busy !== 0 && busy === Number(custom)}>
            {buyable(Number(custom)) ? `Buy for ${cents(Number(custom) * CREDIT.priceCents)}` : "Buy"}
          </button>
        </form>
        {error && <p className="ws-error small">{error}</p>}
      </div>
    </Card>
  );
}
