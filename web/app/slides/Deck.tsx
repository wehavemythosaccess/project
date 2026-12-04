"use client";

import { useEffect, useRef } from "react";
import Chrome from "@/components/Chrome";
import ShaderBackground from "@/components/ShaderBackground";
import { DECK_MARKUP } from "./deckMarkup";

/**
 * Pitch deck. Slide 1 is the landing hero, live shader included, behind a fixed
 * 1920x1080 stage that holds the other slides and scales to fit the window.
 * Keys: → / space next build, ← back, ↑ ↓ whole slides, O overview, F fullscreen, T reset timer.
 * The URL hash keeps the position: #3.2 is slide 3 after two builds.
 */
export default function Deck() {
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const deck = root.current;
    if (!deck) return;
    const stage = deck.querySelector<HTMLElement>(".stage")!;
    const ov = deck.querySelector<HTMLElement>(".overview")!;
    const timer = deck.querySelector<HTMLElement>(".timer")!;
    const slides = [...stage.querySelectorAll<HTMLElement>(":scope > .slide")];
    let cur = 0;
    let step = 0;
    let t0 = Date.now();
    const counters = new Map<HTMLElement, number>();

    // Path lengths for draw-on strokes
    stage.querySelectorAll<SVGPathElement>(".draw").forEach((p) => {
      p.style.setProperty("--len", String(Math.ceil(p.getTotalLength()) + 1));
    });

    const steps = (s: HTMLElement) =>
      Math.max(0, ...[...s.querySelectorAll<HTMLElement>("[data-step]")].map((e) => +e.dataset.step!));

    const fit = () => {
      const k = Math.min(innerWidth / 1920, innerHeight / 1080);
      stage.style.transform = `translate(-50%,-50%) scale(${k})`;
    };

    const countUp = (el: HTMLElement, on: boolean) => {
      const to = +el.dataset.count!;
      clearInterval(counters.get(el));
      counters.delete(el);
      if (!on) {
        delete el.dataset.done;
        el.textContent = `$${to}B`;
        return;
      }
      if ("done" in el.dataset) return;
      el.dataset.done = "";
      const start = Date.now();
      const iv = window.setInterval(() => {
        const k = Math.min(1, (Date.now() - start) / 900);
        el.textContent = `$${Math.round(to * (1 - Math.pow(1 - k, 3)))}B`;
        if (k >= 1) clearInterval(iv);
      }, 30);
      counters.set(el, iv);
    };

    const render = () => {
      deck.dataset.slide = String(cur);
      slides.forEach((s, i) => {
        s.classList.toggle("active", i === cur);
        s.querySelectorAll(".track span").forEach((t, j) => t.classList.toggle("on", j === +s.dataset.section!));
        // Strokes without a step draw on with their slide
        s.querySelectorAll(".draw:not([data-step])").forEach((p) => p.classList.toggle("in", i === cur));
        s.querySelectorAll<HTMLElement>("[data-step]").forEach((e) =>
          e.classList.toggle("in", i === cur && +e.dataset.step! <= step),
        );
      });
      stage.querySelectorAll<HTMLElement>("[data-count]").forEach((el) => {
        const on = !!el.closest(".b")?.classList.contains("in");
        if (on && "done" in el.dataset) return;
        countUp(el, on);
      });
      history.replaceState(history.state, "", `#${cur + 1}${step ? `.${step}` : ""}`);
    };

    const go = (i: number, st = 0) => {
      cur = Math.max(0, Math.min(slides.length - 1, i));
      step = st;
      render();
    };
    const next = () => {
      if (step < steps(slides[cur])) {
        step++;
        render();
      } else if (cur < slides.length - 1) go(cur + 1);
    };
    const prev = () => {
      if (step > 0) {
        step--;
        render();
      } else if (cur > 0) go(cur - 1, steps(slides[cur - 1]));
    };

    const buildOverview = () => {
      ov.innerHTML = "";
      slides.forEach((s, i) => {
        const t = document.createElement("div");
        t.className = `thumb${i === cur ? " cur" : ""}`;
        const inner = document.createElement("div");
        inner.className = "inner";
        const c = s.cloneNode(true) as HTMLElement;
        c.removeAttribute("id");
        c.id = `${s.id}-thumb`;
        c.classList.add("active");
        c.querySelectorAll("[data-step]").forEach((e) => e.classList.add("in"));
        inner.appendChild(c);
        t.appendChild(inner);
        t.onclick = () => {
          toggleOverview(false);
          go(i);
        };
        ov.appendChild(t);
        requestAnimationFrame(() => {
          inner.style.transform = `scale(${t.clientWidth / 1920})`;
        });
      });
    };
    const toggleOverview = (force?: boolean) => {
      const open = force ?? !ov.classList.contains("open");
      ov.classList.toggle("open", open);
      if (open) buildOverview();
    };
    const fullscreen = () => {
      if (document.fullscreenElement) document.exitFullscreen();
      else document.documentElement.requestFullscreen?.();
    };

    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const k = e.key;
      if (ov.classList.contains("open")) {
        if (k === "Escape" || k === "o" || k === "O") toggleOverview(false);
        return;
      }
      if (["ArrowRight", " ", "PageDown", "Enter"].includes(k)) {
        e.preventDefault();
        next();
      } else if (["ArrowLeft", "PageUp", "Backspace"].includes(k)) {
        e.preventDefault();
        prev();
      } else if (k === "ArrowDown") {
        e.preventDefault();
        go(cur + 1);
      } else if (k === "ArrowUp") {
        e.preventDefault();
        go(cur - 1);
      } else if (k === "Home") go(0);
      else if (k === "End") go(slides.length - 1);
      else if (k === "o" || k === "O" || k === "Escape") toggleOverview();
      else if (k === "f" || k === "F") fullscreen();
      else if (k === "t" || k === "T") t0 = Date.now();
    };
    // Click the left third to go back, anywhere else to go on. Links and the HUD keep their own clicks.
    const onClick = (e: MouseEvent) => {
      if (ov.classList.contains("open")) return;
      if ((e.target as Element).closest("a, button, .hud, .overview")) return;
      if (e.clientX < innerWidth / 3) prev();
      else next();
    };
    let sx: number | null = null;
    let sy = 0;
    const onTouchStart = (e: TouchEvent) => {
      sx = e.touches[0].clientX;
      sy = e.touches[0].clientY;
    };
    const onTouchEnd = (e: TouchEvent) => {
      if (sx === null) return;
      const dx = e.changedTouches[0].clientX - sx;
      const dy = e.changedTouches[0].clientY - sy;
      if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) {
        if (dx < 0) next();
        else prev();
      }
      sx = null;
    };
    const onOverview = (e: MouseEvent) => {
      e.stopPropagation();
      toggleOverview();
    };
    const onFullscreen = (e: MouseEvent) => {
      e.stopPropagation();
      fullscreen();
    };
    const ovButton = deck.querySelector<HTMLButtonElement>(".btn-ov")!;
    const fsButton = deck.querySelector<HTMLButtonElement>(".btn-fs")!;

    const tick = window.setInterval(() => {
      const s = Math.floor((Date.now() - t0) / 1000);
      timer.textContent = `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
    }, 1000);

    fit();
    addEventListener("resize", fit);
    addEventListener("keydown", onKey);
    addEventListener("click", onClick);
    addEventListener("touchstart", onTouchStart, { passive: true });
    addEventListener("touchend", onTouchEnd);
    ovButton.addEventListener("click", onOverview);
    fsButton.addEventListener("click", onFullscreen);

    const m = location.hash.match(/^#(\d+)(?:\.(\d+))?/);
    if (m) go(+m[1] - 1, +(m[2] || 0));
    else render();

    return () => {
      clearInterval(tick);
      counters.forEach((iv) => clearInterval(iv));
      removeEventListener("resize", fit);
      removeEventListener("keydown", onKey);
      removeEventListener("click", onClick);
      removeEventListener("touchstart", onTouchStart);
      removeEventListener("touchend", onTouchEnd);
      ovButton.removeEventListener("click", onOverview);
      fsButton.removeEventListener("click", onFullscreen);
    };
  }, []);

  return (
    <div className="deck" ref={root} data-slide="0">
      {/* Slide 1: the landing hero, unchanged */}
      <ShaderBackground />
      <Chrome />
      <main>
        <section className="hero">
          <div className="hero-top label enter">
            <p>
              Hardware
              <br />
              shipped like software
            </p>
          </div>
          <h1 className="enter">
            <span className="wordmark ink" data-mark>
              Sourcery
            </span>
          </h1>
          <a
            className="hero-credit label enter"
            href="https://iterate.inc/arctic-express-hackathon"
            target="_blank"
            rel="noreferrer"
          >
            Built at
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/arctic-express-hero.png" alt="Arctic Express Hackathon, by Aaltoes and Iterate" width={1085} height={362} />
          </a>
        </section>
      </main>

      <div className="viewport">
        <div className="stage" dangerouslySetInnerHTML={{ __html: DECK_MARKUP }} />
      </div>

      <div className="hud">
        <span className="timer">00:00</span>
        <button className="btn-ov" title="Overview (O)">
          Overview
        </button>
        <button className="btn-fs" title="Fullscreen (F)">
          Fullscreen
        </button>
      </div>
      <div className="overview" />
    </div>
  );
}
