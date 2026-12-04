"use client";

import { useState } from "react";
import { Card, send } from "@/components/workspace/ui";
import { CREDIT, CREDIT_PACKS, MAX_CREDITS, RUN_COST } from "@/lib/credits";
import { cents } from "@/lib/format";
import { usePageRestore } from "@/lib/usePageRestore";

/** Tells the workspace frame to read the balance again (the side menu and the gate). */
export const CREDITS_CHANGED = "sourcery:credits";

/** Packs of run credits and a free amount, each opening a Creem checkout. */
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
    if (!Number.isInteger(credits) || credits < 1 || credits > MAX_CREDITS) {
      setError(`Buy between 1 and ${MAX_CREDITS} credits at once.`);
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
    busy === n ? (redirecting ? "Redirecting to Creem…" : "Opening Creem…") : `${n} ${n === 1 ? "credit" : "credits"} · ${cents(n * CREDIT.priceCents)}`;

  return (
    <Card title={title} note={note ?? `${cents(CREDIT.priceCents)} per credit · ${RUN_COST} credit per sourcing run · VAT included`}>
      <div className="ws-form">
        <p>{CREDIT.description} Credits do not expire.</p>
        <div className="ws-actions">
          {CREDIT_PACKS.map((n) => (
            <button key={n} className={n === 5 ? "btn" : "btn-s"} onClick={() => buy(n)} disabled={busy !== 0} aria-busy={busy === n}>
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
            min={1}
            max={MAX_CREDITS}
            step={1}
            inputMode="numeric"
            placeholder="Other amount"
            aria-label="Number of credits"
            value={custom}
            onChange={(e) => setCustom(e.target.value)}
          />
          <button className="btn-s" type="submit" disabled={busy !== 0 || !custom} aria-busy={busy !== 0 && busy === Number(custom)}>
            {Number(custom) >= 1 ? `Buy for ${cents(Math.floor(Number(custom)) * CREDIT.priceCents)}` : "Buy"}
          </button>
        </form>
        {error && <p className="ws-error small">{error}</p>}
      </div>
    </Card>
  );
}
