"use client";

import Lenis from "lenis";
import { useEffect, useRef, useState } from "react";

/**
 * Page-level behaviour: loading counter, inertial scrolling, blur-in on scroll,
 * and the blur lens that follows the pointer over `[data-lens]` sections.
 */
export default function Chrome() {
  const [count, setCount] = useState(0);
  const [done, setDone] = useState(false);
  const lens = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const finish = () => {
      setDone(true);
      document.documentElement.dataset.ready = "";
    };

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
      finish();
      return () => observer.disconnect();
    }

    const lenis = new Lenis({ autoRaf: true, anchors: true });

    const start = performance.now();
    let counter = requestAnimationFrame(function tick(now) {
      const progress = Math.min((now - start) / 1300, 1);
      setCount(Math.round(100 * (1 - Math.pow(1 - progress, 3))));
      if (progress < 1) counter = requestAnimationFrame(tick);
      else setTimeout(finish, 250);
    });

    const target = { x: 0, y: 0 };
    const pos = { x: 0, y: 0 };
    let moved = false;
    const onMove = (e: PointerEvent) => {
      target.x = e.clientX;
      target.y = e.clientY;
      moved = true;
    };
    let follow = requestAnimationFrame(function tick() {
      pos.x += (target.x - pos.x) * 0.12;
      pos.y += (target.y - pos.y) * 0.12;
      if (lens.current && moved) {
        // Checked every frame, because scrolling changes what is under a resting pointer.
        const over = document.elementFromPoint(target.x, target.y)?.closest("[data-lens]");
        lens.current.classList.toggle("on", Boolean(over));
        lens.current.style.transform = `translate(${pos.x}px, ${pos.y}px) translate(-50%, -50%)`;
      }
      follow = requestAnimationFrame(tick);
    });
    window.addEventListener("pointermove", onMove);

    return () => {
      cancelAnimationFrame(counter);
      cancelAnimationFrame(follow);
      window.removeEventListener("pointermove", onMove);
      lenis.destroy();
      observer.disconnect();
    };
  }, []);

  return (
    <>
      <div className={`preloader${done ? " done" : ""}`} aria-hidden>
        <span style={{ filter: `blur(${((100 - count) / 100) * 0.35}em)` }}>{count}</span>
      </div>
      <div ref={lens} className="lens" aria-hidden />
      <div className="grain" aria-hidden />
      <svg className="defs" aria-hidden>
        <filter id="rough-lg">
          <feTurbulence type="fractalNoise" baseFrequency="0.03" numOctaves="2" result="noise" />
          <feDisplacementMap
            in="SourceGraphic"
            in2="noise"
            scale="6"
            xChannelSelector="R"
            yChannelSelector="G"
          />
        </filter>
        <filter id="rough-md">
          <feTurbulence type="fractalNoise" baseFrequency="0.07" numOctaves="2" result="noise" />
          <feDisplacementMap
            in="SourceGraphic"
            in2="noise"
            scale="2.5"
            xChannelSelector="R"
            yChannelSelector="G"
          />
        </filter>
      </svg>
    </>
  );
}
