"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Drives a pinned section: the track is taller than the screen, its content sticks,
 * and scrolling through the track walks through `count` steps.
 * Returns the active step. Progress within the step is written to the track as the
 * CSS variable `--sub` (0..1) without re-rendering.
 */
export function usePinnedSteps(count: number) {
  const track = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(0);

  useEffect(() => {
    let frame = 0;
    const measure = () => {
      frame = 0;
      const el = track.current;
      if (!el) return;
      const total = el.offsetHeight - window.innerHeight;
      if (total <= 0) return; // not pinned (narrow screens): steps change on tap only
      const progress = Math.min(0.9999, Math.max(0, -el.getBoundingClientRect().top / total));
      const step = Math.floor(progress * count);
      setActive(step); // React skips the render when the step is unchanged
      el.style.setProperty("--sub", (progress * count - step).toFixed(3));
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    measure();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
    };
  }, [count]);

  /** Scrolls to the middle of a step, or just selects it where the section is not pinned. */
  const go = useCallback(
    (step: number) => {
      const el = track.current;
      if (!el) return;
      const total = el.offsetHeight - window.innerHeight;
      if (total <= 0) {
        setActive(step);
        return;
      }
      const top = el.getBoundingClientRect().top + window.scrollY;
      window.scrollTo({ top: top + ((step + 0.5) / count) * total, behavior: "smooth" });
    },
    [count],
  );

  return { track, active, go };
}
