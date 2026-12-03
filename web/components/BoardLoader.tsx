"use client";

import { useEffect, useState } from "react";

/**
 * Loading state for the 3D board: the board's outline, traced by a light running around
 * its edge, filling up as the wait goes on.
 */
export default function BoardLoader({
  label,
  progress,
  expect = 3,
  aspect = 1,
}: {
  label: string;
  /** 0 to 100 when the loader can measure it; shown as a number too. */
  progress?: number;
  /** Without measured progress: roughly how many seconds the wait takes. The outline then
   *  fills along that estimate, slowing down near the top, with no number shown. */
  expect?: number;
  /** Board width over height, so the outline has the board's shape. */
  aspect?: number;
}) {
  const estimate = useEstimate(progress === undefined ? expect : null);
  const fill = progress ?? estimate;

  // Fit the outline into a 100 x 100 box, keeping the board's proportions.
  const w = aspect >= 1 ? 100 : 100 * aspect;
  const h = aspect >= 1 ? 100 / aspect : 100;
  const x = (100 - w) / 2;
  const y = (100 - h) / 2;
  return (
    <div className="board-loader" role="status" aria-label={label}>
      <svg viewBox="-4 -4 108 108" aria-hidden>
        <rect className="board-loader-edge" x={x} y={y} width={w} height={h} rx="2" pathLength="100" />
        <rect className="board-loader-run" x={x} y={y} width={w} height={h} rx="2" pathLength="100" />
        <rect className="board-loader-fill" x={x} y={y + h * (1 - fill / 100)} width={w} height={(h * fill) / 100} />
      </svg>
      <p className="label">
        {label}
        {progress !== undefined && <span className="dim"> · {Math.round(progress)}%</span>}
      </p>
    </div>
  );
}

/** Estimated progress for a wait of about `seconds`: never reaches 100 on its own. */
function useEstimate(seconds: number | null) {
  const [value, setValue] = useState(0);
  useEffect(() => {
    if (seconds === null) return;
    const start = performance.now();
    const timer = setInterval(() => {
      const t = (performance.now() - start) / 1000;
      setValue(95 * (1 - Math.exp(-t / (seconds / 2))));
    }, 200);
    return () => clearInterval(timer);
  }, [seconds]);
  return value;
}
