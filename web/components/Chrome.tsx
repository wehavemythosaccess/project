"use client";

import Lenis from "lenis";
import { useEffect, useState } from "react";

/**
 * Page-level behaviour: loading counter, inertial scrolling, blur-in on scroll,
 * film grain and the filters that roughen the edges of large type.
 */
export default function Chrome() {
  const [count, setCount] = useState(0);
  const [done, setDone] = useState(false);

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

    return () => {
      cancelAnimationFrame(counter);
      lenis.destroy();
      observer.disconnect();
    };
  }, []);

  return (
    <>
      <div className={`preloader${done ? " done" : ""}`} aria-hidden>
        <span style={{ filter: `blur(${((100 - count) / 100) * 0.35}em)` }}>{count}</span>
      </div>
      <div className="grain" aria-hidden />
      <svg className="defs" aria-hidden>
        <filter id="rough-lg">
          <feTurbulence type="turbulence" baseFrequency="0.02" numOctaves="2" result="noise" />
          <feDisplacementMap
            in="SourceGraphic"
            in2="noise"
            scale="3.2"
            xChannelSelector="R"
            yChannelSelector="G"
          />
        </filter>
        <filter id="rough-md">
          <feTurbulence type="turbulence" baseFrequency="0.04" numOctaves="2" result="noise" />
          <feDisplacementMap
            in="SourceGraphic"
            in2="noise"
            scale="1.7"
            xChannelSelector="R"
            yChannelSelector="G"
          />
        </filter>
      </svg>
    </>
  );
}
