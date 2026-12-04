"use client";

import { useCallback, useEffect, useState } from "react";
import { Card, PageHead, Pending, send, useApi } from "@/components/workspace/ui";
import { RUN_COST } from "@/lib/credits";
import type { Credits } from "@/lib/sourcer/server";
import BuyCredits, { CREDITS_CHANGED } from "./BuyCredits";

// Run credits: the balance, what was bought and used, and buying more (Creem). Every sourcing run,
// from this workspace or from an agent over MCP, costs one credit.

export default function CreditsPage() {
  const [credits, reload] = useApi<Credits>("/api/account/credits");
  const [bought, setBought] = useState(0);
  const [checkoutId, setCheckoutId] = useState("");
  const [result, setResult] = useState<{ done: boolean; text: string } | null>(null);

  // Back from the checkout (?bought=n&checkout_id=…): ask the server to read the payment from Creem
  // and book it. The webhook books the same checkout too; whichever comes first adds the credits.
  // true once there is nothing more to wait for; `final` shows the reason when the retries run out.
  const confirm = useCallback(
    async (id: string, final = true): Promise<boolean> => {
      if (!id) {
        setResult({ done: true, text: "Creem sent no checkout id back, so the payment cannot be checked here. Credits arrive once Creem's webhook reaches us; otherwise write to us." });
        return true;
      }
      const r = await send<{ balance?: number; reason?: string }>("/api/account/credits/confirm", "POST", { checkoutId: id });
      reload();
      window.dispatchEvent(new Event(CREDITS_CHANGED));
      if (r.ok && typeof r.body?.balance === "number") {
        setResult({ done: true, text: `Payment confirmed. Your balance is ${r.body.balance} ${r.body.balance === 1 ? "credit" : "credits"}.` });
        return true;
      }
      const why = r.ok ? (r.body?.reason ?? "no answer") : (r.body?.error ?? `error ${r.status}`);
      const fatal = (!r.ok && r.status !== 502) || (r.ok && !why.startsWith("payment"));
      if (fatal || final) setResult({ done: fatal, text: `The credits could not be added yet: ${why} (checkout ${id}).` });
      return fatal;
    },
    [reload],
  );

  useEffect(() => {
    const query = new URLSearchParams(window.location.search);
    const n = Number(query.get("bought"));
    if (!(n > 0)) return;
    const id = query.get("checkout_id") ?? "";
    setBought(n);
    setCheckoutId(id);
    window.history.replaceState(null, "", window.location.pathname);
    let tries = 0;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const attempt = async () => {
      if (stopped) return;
      const last = ++tries >= 8;
      if ((await confirm(id, last)) || last) return;
      timer = setTimeout(attempt, 2500);
    };
    attempt();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [confirm]);

  const balance = credits.state === "ok" ? credits.data.balance : null;

  return (
    <>
      <PageHead title="Credits" note={`Every sourcing run costs ${RUN_COST} credit, from the workspace or from an agent.`} />
      {bought > 0 && (
        <div className="ws-notice">
          {result?.text ?? `Thanks. Your ${bought} ${bought === 1 ? "credit is" : "credits are"} added as soon as Creem confirms the payment.`}
          {!result?.done && (
            <button className="btn-s ws-notice-action" onClick={() => confirm(checkoutId)}>
              Check again
            </button>
          )}
        </div>
      )}
      <Card title="Balance">
        <Pending loaded={credits} />
        {credits.state === "ok" && (
          <dl className="ws-facts">
            <dt>Available</dt>
            <dd>
              <span className="ws-price">{credits.data.balance}</span>{" "}
              {credits.data.balance === 1 ? "credit" : "credits"}
              {credits.data.balance > 0 && (
                <span className="muted">
                  {" "}
                  · {Math.floor(credits.data.balance / RUN_COST)} {Math.floor(credits.data.balance / RUN_COST) === 1 ? "run" : "runs"}
                </span>
              )}
            </dd>
            <dt>Bought</dt>
            <dd>{credits.data.purchased}</dd>
            <dt>Used</dt>
            <dd>{credits.data.spent}</dd>
          </dl>
        )}
      </Card>
      <BuyCredits title={balance === 0 ? "Buy credits to start sourcing" : "Buy more credits"} />
    </>
  );
}
