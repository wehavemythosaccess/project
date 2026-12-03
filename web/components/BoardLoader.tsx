/**
 * Loading state for the 3D board: the board's outline, traced by a light running around
 * its edge, with a label and, when known, how much has loaded.
 */
export default function BoardLoader({
  label,
  progress,
  aspect = 1,
}: {
  label: string;
  /** 0 to 100, or undefined when the wait has no measurable progress. */
  progress?: number;
  /** Board width over height, so the outline has the board's shape. */
  aspect?: number;
}) {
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
        {progress !== undefined && (
          <rect
            className="board-loader-fill"
            x={x}
            y={y + h * (1 - progress / 100)}
            width={w}
            height={(h * progress) / 100}
          />
        )}
      </svg>
      <p className="label">
        {label}
        {progress !== undefined && <span className="dim"> · {Math.round(progress)}%</span>}
      </p>
    </div>
  );
}
