"use client";

import PartChat from "@/components/schematic/PartChat";
import SchematicFlow from "@/components/schematic/SchematicFlow";
import { pickKey } from "@/lib/kicad/uploadState";

// The schematic page's flow with the part chat in its open-part slot. A client component, since the
// slot is a function. Keyed by the part, so each open part gets its own chat.
export default function SchematicWithChat() {
  return <SchematicFlow openPartPanel={(ctx) => <PartChat key={pickKey(ctx.sheet.file, ctx.symbol.uuid)} ctx={ctx} />} />;
}
