"use client";

import { useEffect, useState } from "react";
import { PHASES, phaseOf } from "@/lib/sourcer/doc";
import type { LineProgress, RunProgress } from "@/lib/types";

// The state of a live sourcing run: its strip over the parts table, and the words for it.

export type Timing = { running?: number; ended?: number };

export const FINAL_PHASES = new Set<LineProgress["phase"]>(["verdict", "alternatives", "done", "no_data", "failed"]);
export const RUN_ACTIVE = new Set<RunProgress["status"]>(["connecting", "queued", "running"]);
/** Run states after which the same board can be sourced again. */
export const RUN_RETRY = new Set<RunProgress["status"]>(["cancelled", "failed", "unreachable", "missing", "no_credits"]);

/** The current time, ticking every second while `active`. */
export function useClock(active: boolean) {
  const [now, setNow] = useState(0);
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

const clock = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
};
const shardTone = (status: string) =>
  /done|complete|finished/.test(status) ? "done" : /fail|error|cancel/.test(status) ? "failed" : /run|claim|active|paging/.test(status) ? "running" : "idle";

const queued = (p: RunProgress) =>
  p.queueAhead == null ? "Queued" : `Queued · ${p.queueAhead} ${p.queueAhead === 1 ? "run" : "runs"} ahead`;

/** The run's state in one line, e.g. "Running · 03:12 · 41 queries". */
export function runLabel(p: RunProgress, timing: Timing, now: number): string {
  const elapsed = timing.running ? clock((timing.ended ?? Math.max(now, timing.running)) - timing.running) : "00:00";
  const q = `${p.queriesOk} ${p.queriesOk === 1 ? "query" : "queries"}`;
  switch (p.status) {
    case "connecting":
      return "Connecting to the sourcing backend…";
    case "queued":
      return queued(p);
    case "running":
      return `Running · ${elapsed} · ${q}`;
    case "complete":
      return `Complete · ${elapsed} · ${q}`;
    case "partial":
      return `Finished with gaps · ${elapsed} · ${q}`;
    case "failed":
      return `Run failed · ${q}`;
    case "cancelled":
      return `Stopped · ${elapsed} · ${q}`;
    case "unreachable":
      return "Sourcing backend unreachable";
    case "missing":
      return "Run not found on the sourcing backend";
    case "no_credits":
      return "Not enough credits: buy credits to start this run";
  }
}

/** What a row says about its line while it has no final offer. */
export function lineStatus(lp: LineProgress | undefined, active: boolean): string {
  if (!lp) return active ? "Waiting for the run" : "";
  switch (lp.phase) {
    case "queued":
      return "Queued";
    case "identifying":
      return "Identifying…";
    case "identified":
    case "searching":
      return "Searching distributors…";
    case "offers":
      return `${lp.nOffers} offers · ${lp.nSellers} sellers`;
    case "verdict":
      return `${lp.verdict ?? "Verdict"} · ${lp.nOffers} offers · ${lp.nSellers} sellers`;
    case "alternatives":
      return `Checking alternatives · ${lp.nOffers} offers`;
    case "done":
      return `Final · ${lp.nOffers} offers · ${lp.nSellers} sellers`;
    case "no_data":
      return "No offers found";
    case "failed":
      return "Not sourced";
  }
}

export default function RunStrip({
  progress,
  timing,
  now,
  priced,
  actions,
}: {
  progress: RunProgress;
  timing: Timing;
  now: number;
  /** Lines with an offer so far. */
  priced: number;
  actions: React.ReactNode;
}) {
  const runLines = Object.values(progress.lines);
  const nRun = runLines.length;
  const identified = runLines.filter(
    (lp) => lp.manufacturer || lp.orderableMpn || !(lp.phase === "queued" || lp.phase === "identifying"),
  ).length;
  const final = runLines.filter((lp) => FINAL_PHASES.has(lp.phase)).length;
  const active = RUN_ACTIVE.has(progress.status);
  const waiting = progress.status !== "running" || identified === 0;
  const pct = nRun ? Math.round(((0.3 * identified + 0.5 * Math.min(priced, nRun) + 0.2 * final) / nRun) * 100) : 0;
  const step = phaseOf(progress.activity);
  return (
    <div className={`runstrip ${progress.status}`} role="status">
      <span className="runstrip-state">
        <i className="runstrip-dot" aria-hidden />
        {runLabel(progress, timing, now)}
      </span>
      {progress.shards.length > 0 && (
        <span className="runstrip-shards" aria-label="Search shards">
          {progress.shards.map((shard) => (
            <i key={shard.label} className={shardTone(shard.status)} title={`${shard.label}: ${shard.status}`} />
          ))}
        </span>
      )}
      {nRun > 0 && (
        <span className="runstrip-count">
          {identified}/{nRun} identified · {Math.min(priced, nRun)}/{nRun} priced · {final}/{nRun} final
        </span>
      )}
      {active && (
        <div className="runstrip-activity">
          <div
            className={`runbar${waiting ? " indeterminate" : ""}`}
            role="progressbar"
            aria-label="Sourcing progress"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={waiting ? undefined : pct}
          >
            <i style={waiting ? undefined : { width: `${pct}%` }} />
          </div>
          <div className="runstrip-current">
            {progress.status === "queued"
              ? `${queued(progress)} · starts automatically`
              : progress.status === "connecting"
                ? "Connecting to the sourcing backend…"
                : (progress.current ?? "Working…")}
          </div>
          {waiting && (
            <div className="runstrip-hint">
              First part data usually arrives within a minute, first offers after about 4–5 minutes.
            </div>
          )}
          {progress.status === "running" && (
            <ol className="runsteps" aria-label="Pipeline phases">
              {PHASES.map((name, i) => (
                <li key={name} className={i === step ? "on" : i < step ? "past" : ""}>
                  {name}
                </li>
              ))}
            </ol>
          )}
        </div>
      )}
      <span className="runstrip-actions">{actions}</span>
    </div>
  );
}
