// The demo deployment: the web app (on unless NEXT_PUBLIC_DEMO=0) answers every API call from the fixtures
// in public/demo/ (scripts/demo-fixtures.ts), needs no Clerk, database or sourcing backend, and steps
// through the demo script with the arrow keys (components/demo/DemoMode.tsx). One step per beat of
// the script; steps on the same page change only the state the page shows.

/** Always on in this branch: its Vercel preview is the demo. NEXT_PUBLIC_DEMO=0 turns it off. */
export const DEMO = process.env.NEXT_PUBLIC_DEMO !== "0";

/** The uDriver schematic upload, its sourcing run (from production) and the R4 part chat's search run. */
export const DEMO_UPLOAD = "demo-omodri";
export const DEMO_BOARD_RUN = "72f3cc45-e2a3-4252-ab1a-895b57663699";
export const DEMO_SEARCH_RUN = "5d3e1f0a-7c2b-4e8d-9a61-0b4c2f9e7d13";

export interface DemoStep {
  /** Where the step is shown. */
  href: string;
  /** Schematic: which state the upload has and what is selected; none shows the drop card. */
  schematic?: {
    /** Messages of R4's part chat shown (0: none, chat closed). */
    chat: number;
    /** The search run of the chat is stored. */
    search?: boolean;
    /** R4 got its part. */
    pick?: boolean;
    /** The upload has its (finished) sourcing run. */
    run?: boolean;
    /** R4 is selected (its chat or its pick opens). */
    select?: boolean;
  };
}

const SCHEMATIC = `/dashboard/schematic?upload=${DEMO_UPLOAD}`;

/** From the schematic page's drop card (with the uDriver among the recent uploads) to the overview. */
export const STEPS: DemoStep[] = [
  { href: "/dashboard/schematic" },
  { href: SCHEMATIC, schematic: { chat: 0 } },
  { href: SCHEMATIC, schematic: { chat: 1, select: true } },
  { href: SCHEMATIC, schematic: { chat: 3, select: true } },
  { href: SCHEMATIC, schematic: { chat: 5, search: true, select: true } },
  { href: SCHEMATIC, schematic: { chat: 5, search: true, pick: true, select: true } },
  { href: SCHEMATIC, schematic: { chat: 5, search: true, pick: true, run: true } },
  { href: "/dashboard/components?mpn=RCA0310RJLF" },
  { href: "/dashboard/credits" },
  { href: "/dashboard" },
];

const KEY = "sourcery-demo-step";
const EVENT = "sourcery-demo-step";
let current: number | null = null;

/** The step on screen: the last one stepped to, else the first one shown on this page. */
export function demoStep(): number {
  if (current !== null) return current;
  try {
    const stored = Number(window.sessionStorage.getItem(KEY));
    if (Number.isInteger(stored) && STEPS[stored] && samePage(STEPS[stored].href)) return (current = stored);
  } catch {}
  const i = STEPS.findIndex((s) => samePage(s.href));
  return (current = Math.max(0, i));
}

export function setDemoStep(i: number) {
  current = i;
  try {
    window.sessionStorage.setItem(KEY, String(i));
  } catch {}
  window.dispatchEvent(new Event(EVENT));
}

export function onDemoStep(cb: (step: number) => void): () => void {
  const listener = () => cb(demoStep());
  window.addEventListener(EVENT, listener);
  return () => window.removeEventListener(EVENT, listener);
}

export const samePage = (href: string) => new URL(href, window.location.href).pathname === window.location.pathname;
