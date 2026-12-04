"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { DEMO, DEMO_BOARD_RUN, DEMO_UPLOAD, STEPS, demoStep, samePage, setDemoStep, type DemoStep } from "@/lib/demo";
import type { PartChatMessage, PartSearch, SchematicPick, SchematicState } from "@/lib/kicad/uploadState";
import type { UploadMeta } from "@/lib/uploads";

// The demo deployment's runtime (lib/demo.ts): answers /api/* from public/demo/api.json, and the
// a click or → steps through the demo script, ← goes back.

interface Fixtures {
  upload: UploadMeta;
  r4: { key: string; ref: string };
  chat: PartChatMessage[];
  search: PartSearch;
  pick: SchematicPick;
  credits: unknown;
  fx: unknown;
  runs: unknown;
  orders: unknown;
  account: unknown;
  components: unknown;
  partRisk: Record<string, unknown>;
}

let fixtures: Promise<Fixtures> | null = null;
export const demoFixtures = () => (fixtures ??= fetch("/demo/api.json").then((r) => r.json()));

/** The schematic upload's stored state at a step. */
export function demoUploadState(f: Fixtures, step: DemoStep["schematic"]): { state: SchematicState; runId: string | null } {
  const s = step ?? { chat: 0 };
  const key = f.r4.key;
  return {
    state: {
      settings: { boards: 1, deliverTo: "DE" },
      picks: s.pick ? { [key]: f.pick } : {},
      chats: s.chat ? { [key]: f.chat.slice(0, s.chat) } : {},
      searches: s.search ? { [key]: f.search } : {},
    },
    runId: s.run ? DEMO_BOARD_RUN : null,
  };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

async function answer(url: URL, method: string): Promise<Response> {
  const f = await demoFixtures();
  const path = url.pathname;
  const step = STEPS[demoStep()]?.schematic;
  const { state, runId } = demoUploadState(f, step);
  const upload = { ...f.upload, runId };
  if (path === "/api/uploads") return json(method === "GET" ? { uploads: [upload] } : { upload: { ...upload, state } });
  if (path === `/api/uploads/${DEMO_UPLOAD}/file`) return fetch("/demo/project.zip");
  if (path === `/api/uploads/${DEMO_UPLOAD}`) return method === "DELETE" ? json({ ok: true }) : json({ upload: { ...upload, state } });
  if (path === "/api/account/credits") return json(f.credits);
  if (path === "/api/account") return json(f.account);
  if (path === "/api/runs") return json(f.runs);
  if (path === "/api/orders") return json(f.orders);
  if (path === "/api/fx") return json(f.fx);
  if (path === "/api/components") return json(f.components);
  if (path === "/api/part-risk" && method === "GET") {
    const found = f.partRisk[(url.searchParams.get("val") ?? "").toLowerCase()];
    return found ? json(found) : json({ error: "No such line in a run on this account." }, 404);
  }
  return json({ error: "Not available in the demo." }, 503);
}

if (DEMO && typeof window !== "undefined") {
  const real = window.fetch.bind(window);
  window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "string" || input instanceof URL ? input.toString() : input.url, window.location.href);
    if (url.origin !== window.location.origin || !url.pathname.startsWith("/api/")) return real(input, init);
    const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
    return answer(url, method);
  };
  demoFixtures();
}

/** A click anywhere or → goes to the next step of the demo script, ← back. "/" starts at the first step. */
export default function DemoMode() {
  const router = useRouter();
  /** The layer above the page, mounted once hydration is done (a portal into <body>). */
  const [layer, setLayer] = useState<HTMLDivElement | null>(null);
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => setHydrated(true), []);
  useEffect(() => {
    if (window.location.pathname === "/") {
      setDemoStep(0);
      router.replace(STEPS[0].href);
    }
    const go = (i: number) => {
      const step = STEPS[i];
      if (!step || i === demoStep()) return;
      setDemoStep(i);
      if (!samePage(step.href)) router.push(step.href);
      else if (step.href.includes("?") && !window.location.search) window.history.replaceState(window.history.state, "", step.href);
    };
    const next = () => go(Math.min(STEPS.length - 1, demoStep() + 1));
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName))) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "ArrowRight") next();
      else if (e.key === "ArrowLeft") go(Math.max(0, demoStep() - 1));
      else return;
      e.preventDefault();
    };
    // Every click only steps on: links and buttons of the page do nothing in the demo. The layer above
    // the page takes the clicks; this also catches those in a modal dialog, which sits above any layer.
    const onClick = (e: MouseEvent) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      next();
    };
    // The wheel still works on what is under the pointer: handed on to it (the schematic zooms), else
    // it scrolls the nearest scrollable panel (the chat, the parts table).
    const onWheel = (e: WheelEvent) => {
      const under = document.elementsFromPoint(e.clientX, e.clientY).find((el) => el !== layer);
      if (!under) return;
      const copy = new WheelEvent("wheel", e);
      under.dispatchEvent(copy);
      if (copy.defaultPrevented) return e.preventDefault();
      for (let n: Element | null = under; n && n !== document.body && n !== document.documentElement; n = n.parentElement) {
        const style = getComputedStyle(n);
        const y = /(auto|scroll)/.test(style.overflowY) && n.scrollHeight > n.clientHeight;
        const x = /(auto|scroll)/.test(style.overflowX) && n.scrollWidth > n.clientWidth;
        if (y || x) {
          e.preventDefault();
          n.scrollBy({ top: y ? e.deltaY : 0, left: x ? e.deltaX : 0 });
          return;
        }
      }
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("click", onClick, true);
    layer?.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("click", onClick, true);
      layer?.removeEventListener("wheel", onWheel);
    };
  }, [router, layer]);
  return hydrated
    ? createPortal(
        <div ref={setLayer} aria-hidden style={{ position: "fixed", inset: 0, zIndex: 2147483647, background: "transparent", cursor: "default" }} />,
        document.body,
      )
    : null;
}
