"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { DEMO, DEMO_BOARD_RUN, DEMO_UPLOAD, STEPS, demoStep, samePage, setDemoStep, type DemoStep } from "@/lib/demo";
import type { PartChatMessage, PartSearch, SchematicPick, SchematicState } from "@/lib/kicad/uploadState";
import type { UploadMeta } from "@/lib/uploads";

// The demo deployment's runtime (lib/demo.ts): answers /api/* from public/demo/api.json, and the
// arrow keys step through the demo script (→ next, ← back).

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

/** Arrow keys: next and previous step of the demo script. */
export default function DemoMode() {
  const router = useRouter();
  useEffect(() => {
    const go = (i: number) => {
      const step = STEPS[i];
      if (!step) return;
      setDemoStep(i);
      if (!samePage(step.href)) router.push(step.href);
      else if (step.href.includes("?") && !window.location.search) window.history.replaceState(window.history.state, "", step.href);
      scroll(step);
    };
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName))) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "ArrowRight") go(Math.min(STEPS.length - 1, demoStep() + 1));
      else if (e.key === "ArrowLeft") go(Math.max(0, demoStep() - 1));
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [router]);
  return null;
}

/** Landing steps: the top, or a slow scroll to below the hero. Frame by frame, since Lenis drops smooth scrollTo. */
function scroll(step: DemoStep) {
  if (step.href !== "/") return;
  const from = window.scrollY;
  const to = step.scroll ? window.innerHeight : 0;
  const ms = step.scroll ? 2500 : 0;
  const start = performance.now();
  const frame = (now: number) => {
    const t = ms ? Math.min(1, (now - start) / ms) : 1;
    const eased = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
    window.scrollTo({ top: from + (to - from) * eased, behavior: "instant" });
    if (t < 1) requestAnimationFrame(frame);
  };
  setTimeout(() => requestAnimationFrame(frame), 50);
}
