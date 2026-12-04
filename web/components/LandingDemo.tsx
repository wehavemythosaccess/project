"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { parsePlacements, toBom } from "@/lib/board";
import { eur } from "@/lib/format";
import { simulateBom } from "@/lib/sourcing";
import type { BomLine, Mode, Placement, SourcedItem } from "@/lib/types";
import type { PartState } from "./BoardView";
import { ModeTabs, PartsTable, SAMPLE_ART, SAMPLE_NAME, SAMPLE_URL, summarize, Viewer } from "./order/shared";

// The landing page's example: the sample board plays by itself on simulated offers. Nothing is
// uploaded, sourced or ordered here; the real flow is /dashboard/order (./order/OrderFlow.tsx).

const LABEL = "Example · simulated prices";

export default function LandingDemo() {
  const [placements, setPlacements] = useState<Placement[]>([]);
  const [lines, setLines] = useState<BomLine[]>([]);
  const [sourced, setSourced] = useState<Record<string, SourcedItem>>({});
  const [mode, setMode] = useState<Mode>("best");
  const [done, setDone] = useState(false);
  const [hover, setHover] = useState<string | null>(null);
  const [today, setToday] = useState(0);
  const [error, setError] = useState("");
  const tableRef = useRef<HTMLDivElement>(null);
  const run = useRef<AbortController | null>(null);

  // Starts the first time the board scrolls into view.
  const play = useCallback(async () => {
    run.current?.abort();
    const controller = new AbortController();
    run.current = controller;
    try {
      const parts = parsePlacements(await fetch(SAMPLE_URL).then((r) => r.text()));
      const bom = toBom(parts);
      setPlacements(parts);
      setLines(bom);
      setSourced({});
      setDone(false);
      setToday(Date.now());
      for await (const item of simulateBom(bom, controller.signal)) setSourced((prev) => ({ ...prev, [item.lineId]: item }));
      if (!controller.signal.aborted) setDone(true);
    } catch {
      setError("Could not load the sample board.");
    }
  }, []);
  useEffect(() => () => run.current?.abort(), []);

  // New rows arrive at the bottom while it plays.
  useEffect(() => {
    if (!done && tableRef.current) tableRef.current.scrollTop = tableRef.current.scrollHeight;
  }, [sourced, done]);

  const shown = lines.filter((line) => sourced[line.id]);
  const offerFor = (line: BomLine, m: Mode = mode) => sourced[line.id]?.offers[m];
  const summary = (m: Mode) => summarize(lines, offerFor, m);
  const current = summary(mode);
  const states: Record<string, PartState> = {};
  for (const line of shown) states[line.id] = "sourced";
  const recent = Object.keys(sourced)
    .slice(-4)
    .map((id) => lines.find((line) => line.id === id))
    .filter((line): line is BomLine => Boolean(line));

  return (
    <div className="demo">
      <div className="demo-main">
        <Viewer
          placements={placements}
          states={states}
          hover={hover}
          art={SAMPLE_ART}
          entrance="calm"
          title={placements.length ? `${SAMPLE_NAME} · ${LABEL}` : LABEL}
          meta={placements.length > 0 && `${shown.length} / ${lines.length} lines · ${placements.length} parts`}
          progress={lines.length ? shown.length / lines.length : undefined}
          hud={
            done ? (
              <li>All {lines.length} lines found</li>
            ) : (
              recent.map((line) => (
                <li key={line.id}>
                  <span className="dim">Found</span> {line.val} <span className="dim">×</span>
                  {line.qty} <span className="dim">→</span> {sourced[line.id].offers[mode].supplier}
                </li>
              ))
            )
          }
          empty={<div className="dropzone" />}
          onFirstView={play}
        />
      </div>

      <div className="demo-side">
        {error && (
          <p className="notice error" role="alert">
            {error}
          </p>
        )}
        {lines.length > 0 ? (
          <>
            <ModeTabs mode={mode} onMode={setMode} summary={summary} today={today} />
            <PartsTable
              lines={shown}
              offerFor={offerFor}
              today={today}
              onHover={setHover}
              tableRef={tableRef}
              detail={() => ({ tag: <span className="live est">Example</span> })}
            />
            <div className="orderbar">
              <div>
                <p className="label dim">{shown.length} lines · {LABEL}</p>
                <p className="display-s">{current.priced ? eur(current.total) : "–"}</p>
              </div>
              <Link className="btn big" href="/dashboard/order">
                Order your own board
              </Link>
            </div>
            <p className="notice label dim">
              {LABEL}: the board and its part positions are real; suppliers, prices and dates are made up. Real
              offers come from a sourcing run on the order page.
            </p>
          </>
        ) : (
          <div className="demo-empty">
            <p>{LABEL}. The sample board loads when it scrolls into view.</p>
          </div>
        )}
      </div>
    </div>
  );
}
