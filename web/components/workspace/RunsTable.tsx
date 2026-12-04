"use client";

import Link from "next/link";
import { dateTime } from "@/lib/format";
import type { RunSummary } from "@/lib/sourcer/server";
import { RunTag, ms } from "./ui";

// The customer's sourcing runs as a table, one row per run with a link that opens it.

const at = (iso: string | null) => (ms(iso) ? dateTime(ms(iso)) : "–");

export const runHref = (r: RunSummary) => `/dashboard/order?run=${encodeURIComponent(r.run_id)}`;

export default function RunsTable({ runs }: { runs: RunSummary[] }) {
  return (
    <div className="table-scroll">
      <table>
        <thead>
          <tr>
            <th>Board</th>
            <th>Status</th>
            <th className="ws-num">Lines</th>
            <th className="ws-num">Boards</th>
            <th>Ships to</th>
            <th>Started</th>
            <th>Finished</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {runs.map((r) => (
            <tr key={r.run_id}>
              <td>
                {r.bom_name || "Untitled board"}
                <span className="sub ws-mono">{r.run_id}</span>
              </td>
              <td>
                <RunTag run={r} />
              </td>
              <td className="ws-num">{r.n_lines}</td>
              <td className="ws-num">{r.build_qty}</td>
              <td>{r.destination || "–"}</td>
              <td>{at(r.created_at)}</td>
              <td>{at(r.finished_at)}</td>
              <td>
                <Link className="btn-s" href={runHref(r)}>
                  Open
                </Link>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
