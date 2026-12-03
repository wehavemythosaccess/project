"use client";

import Lenis from "lenis";
import { useEffect } from "react";

/**
 * Page-level behaviour: hero entrance, inertial scrolling, blur-in on scroll,
 * film grain and the filters that roughen the edges of large type.
 */
export default function Chrome() {
  useEffect(() => {
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    // Starts the hero's entrance.
    document.documentElement.dataset.ready = "";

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

    if (still) return () => observer.disconnect();

    const lenis = new Lenis({ autoRaf: true, anchors: true });

    return () => {
      lenis.destroy();
      observer.disconnect();
    };
  }, []);

  return (
    <>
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
