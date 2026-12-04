"use client";

import PartChat from "@/components/schematic/PartChat";
import SchematicFlow from "@/components/schematic/SchematicFlow";
import { useEffect, useState } from "react";
import { DEMO, demoStep, onDemoStep } from "@/lib/demo";
import { pickKey } from "@/lib/kicad/uploadState";

// The schematic page's flow with the part chat in its open-part slot. A client component, since the
// slot is a function. Keyed by the part, so each open part gets its own chat.
export default function SchematicWithChat() {
  // The demo deployment remounts the chat on each step of its script (lib/demo.ts).
  const [step, setStep] = useState(0);
  useEffect(() => (DEMO ? (setStep(demoStep()), onDemoStep(setStep)) : undefined), []);
  return <SchematicFlow openPartPanel={(ctx) => <PartChat key={`${pickKey(ctx.sheet.file, ctx.symbol.uuid)}:${step}`} ctx={ctx} />} />;
}
