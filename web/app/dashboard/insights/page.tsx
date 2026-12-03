"use client";

import Link from "next/link";
import { useDashboard } from "@/components/dashboard/store";
import { PageHead, Tag } from "@/components/dashboard/ui";

export default function Insights() {
  const { advice, settings } = useDashboard();
  return (
    <>
      <PageHead title="Insights" note="Advice to pass on to suppliers, derived by fixed rules from the order data" />
      <ul className="advice">
        {advice.map((a) => (
          <li key={a.supplier + a.headline} className="card">
            <p>
              <strong>{a.supplier}</strong> <Tag kind={a.kind}>{a.kind === "fix" ? "Fix" : "Opportunity"}</Tag>
            </p>
            <h2>{a.headline}</h2>
            <p className="muted">{a.detail}</p>
          </li>
        ))}
        {advice.length === 0 && <li className="card muted">No advice: every supplier is within target.</li>}
      </ul>
      <p className="muted small">
        Rules: a supplier under {settings.onTimeTarget}% on time gets a fix; one that is five or more days slower
        than the fastest gets a hub suggestion; suppliers with fewer than {settings.minLines} lines are skipped.
        Thresholds are set under <Link className="link" href="/dashboard/system">System</Link>.
      </p>
    </>
  );
}
