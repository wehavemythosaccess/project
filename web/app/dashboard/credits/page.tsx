"use client";

import { useCallback, useEffect, useState } from "react";
import ArcticPromo from "@/components/ArcticPromo";
import { Card, PageHead, Pending, send, useApi } from "@/components/workspace/ui";
import { creditsText, LINE_COST } from "@/lib/credits";
import type { Credits } from "@/lib/sourcer/server";
import BuyCredits, { CREDITS_CHANGED } from "./BuyCredits";

// Credits: the balance, what was bought and used, and buying more (Creem). One credit is one cent;
// every component a sourcing run searches, from this workspace or from an agent over MCP, costs LINE_COST.

export default function CreditsPage() {
  const [credits, reload] = useApi<Credits>("/api/account/credits");
  const [bought, setBought] = useState(0);
  const [checkoutId, setCheckoutId] = useState("");
  const [result, setResult] = useState<{ done: boolean; text: string } | null>(null);

  // Back from the checkout (?bought=n&checkout_id=…): ask the server to read the payment from Creem
  // and book it. The webhook books the same checkout too; whichever comes first adds the credits.
  const confirm = useCallback(
    async (id: string): Promise<boolean> => {
      const r = id ? await send<{ balance?: number; reason?: string }>("/api/account/credits/confirm", "POST", { checkoutId: id }) : null;
      reload();
      window.dispatchEvent(new Event(CREDITS_CHANGED));
      if (r?.ok && typeof r.body?.balance === "number") {
        setResult({ done: true, text: `Payment confirmed. Your balance is ${creditsText(r.body.balance)}.` });
        return true;
      }
      if (r && !r.ok && r.status !== 502) {
        setResult({ done: true, text: r.body?.error ?? "The payment could not be checked." });
        return true;
      }
      if (r?.body?.reason && !r.body.reason.startsWith("payment")) {
        setResult({ done: true, text: `The payment could not be booked (${r.body.reason}). Write to us and we add the credits by hand.` });
        return true;
      }
      return false;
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
      if ((await confirm(id)) || ++tries >= 8) return;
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
      <PageHead title="Credits" note={`A sourcing run costs ${LINE_COST} credits per component, from the workspace or from an agent.`} />
      <ArcticPromo />
      {bought > 0 && (
        <div className="ws-notice">
          {result?.text ?? `Thanks. Your ${creditsText(bought)} are added as soon as Creem confirms the payment.`}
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
              <span className="ws-price">{credits.data.balance.toLocaleString("en-US")}</span>{" "}
              {credits.data.balance === 1 ? "credit" : "credits"}
              {credits.data.balance >= LINE_COST && (
                <span className="muted">
                  {" "}
                  · enough for {Math.floor(credits.data.balance / LINE_COST)}{" "}
                  {Math.floor(credits.data.balance / LINE_COST) === 1 ? "component" : "components"}
                </span>
              )}
            </dd>
            <dt>Bought</dt>
            <dd>{credits.data.purchased.toLocaleString("en-US")}</dd>
            <dt>Used</dt>
            <dd>{credits.data.spent.toLocaleString("en-US")}</dd>
          </dl>
        )}
      </Card>
      <BuyCredits title={balance === 0 ? "Buy credits to start sourcing" : "Buy more credits"} />
    </>
  );
}
