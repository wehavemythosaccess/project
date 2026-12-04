"use client";

import { useEffect, useState } from "react";
import { Card, PageHead, Pending, useApi } from "@/components/workspace/ui";
import { RUN_COST } from "@/lib/credits";
import type { Credits } from "@/lib/sourcer/server";
import BuyCredits, { CREDITS_CHANGED } from "./BuyCredits";

// Run credits: the balance, what was bought and used, and buying more (Creem). Every sourcing run,
// from this workspace or from an agent over MCP, costs one credit.

export default function CreditsPage() {
  const [credits, reload] = useApi<Credits>("/api/account/credits");
  const [bought, setBought] = useState(0);

  // Back from the checkout (?bought=n): Creem confirms the payment by webhook, usually within seconds.
  useEffect(() => {
    const n = Number(new URLSearchParams(window.location.search).get("bought"));
    if (!(n > 0)) return;
    setBought(n);
    window.history.replaceState(null, "", window.location.pathname);
    let tries = 0;
    const timer = setInterval(() => {
      reload();
      window.dispatchEvent(new Event(CREDITS_CHANGED));
      if (++tries >= 6) clearInterval(timer);
    }, 2500);
    return () => clearInterval(timer);
  }, [reload]);

  const balance = credits.state === "ok" ? credits.data.balance : null;

  return (
    <>
      <PageHead title="Credits" note={`Every sourcing run costs ${RUN_COST} credit, from the workspace or from an agent.`} />
      {bought > 0 && (
        <div className="ws-notice">
          Thanks. Your {bought} {bought === 1 ? "credit is" : "credits are"} added as soon as Creem confirms the payment.
          <button
            className="btn-s ws-notice-action"
            onClick={() => {
              reload();
              window.dispatchEvent(new Event(CREDITS_CHANGED));
            }}
          >
            Check again
          </button>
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
