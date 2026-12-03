"use client";

import Lenis from "lenis";
import { useEffect, useState } from "react";

/** Page-level behaviour: loading counter, inertial scrolling, reveal-on-scroll. */
export default function Chrome() {
  const [count, setCount] = useState(0);
  const [done, setDone] = useState(false);

  useEffect(() => {
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            entry.target.classList.add("in");
            observer.unobserve(entry.target);
          }
        }
      },
      { threshold: 0.15 },
    );
    document.querySelectorAll(".reveal").forEach((el) => observer.observe(el));

    if (still) {
      setDone(true);
      return () => observer.disconnect();
    }

    const lenis = new Lenis({ autoRaf: true, anchors: true });
    const start = performance.now();
    let frame = requestAnimationFrame(function tick(now) {
      const progress = Math.min((now - start) / 1300, 1);
      setCount(Math.round(100 * (1 - Math.pow(1 - progress, 3))));
      if (progress < 1) frame = requestAnimationFrame(tick);
      else setTimeout(() => setDone(true), 250);
    });

    return () => {
      cancelAnimationFrame(frame);
      lenis.destroy();
      observer.disconnect();
    };
  }, []);

  return (
    <div className={`preloader${done ? " done" : ""}`} aria-hidden>
      <span>{count}</span>
    </div>
  );
}
