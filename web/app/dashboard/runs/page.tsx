"use client";

import Link from "next/link";
import RunsTable from "@/components/workspace/RunsTable";
import { Card, Empty, PageHead, Pending, useApi } from "@/components/workspace/ui";
import type { RunSummary } from "@/lib/sourcer/server";

// Every sourcing run of the signed-in customer, newest first. Each row opens the run.

export default function Runs() {
  const [runs] = useApi<{ runs: RunSummary[] }>("/api/runs");

  return (
    <>
      <PageHead title="Sourcing runs" note="Every board you sent to Sourcery, newest first">
        <Link className="btn" href="/dashboard/order">
          New order
        </Link>
      </PageHead>
      <Card>
        <Pending loaded={runs} />
        {runs.state === "ok" &&
          (runs.data.runs.length ? (
            <RunsTable runs={runs.data.runs} />
          ) : (
            <Empty text="No sourcing runs yet. Upload a bill of materials and Sourcery finds offers for every line." />
          ))}
      </Card>
    </>
  );
}
