import { getCustomer, unauthorized } from "@/lib/account";
import { streamChat, VerdaError, verdaConfigured, type ChatMessage } from "@/lib/verda";

// Part selection chat for /dashboard/parts. The browser sends the conversation, this route adds the
// system prompt and streams the model's answer back from Verda as NDJSON (see ChatEvent in
// lib/verda.ts). Only signed-in users may call it: every request costs inference tokens.
//   POST { messages: [{ role: "user" | "assistant", content }] }

export const maxDuration = 300;

const MAX_MESSAGES = 40;
const MAX_MESSAGE_CHARS = 8_000;
const MAX_TOTAL_CHARS = 60_000;

const SYSTEM = `You are the part selection engineer of Sourcery, a service that sources and orders the electronic parts of a PCB.
The user describes what a part on their board must do. You pick concrete, orderable parts.

How to work:
- Answer in the language the user writes in. Be brief and technical.
- If a requirement that decides the choice is missing (for example value, tolerance, voltage or current rating, package or footprint, temperature range, interface), ask at most three short questions first. If the user says to choose, pick sensible defaults and state them.
- Propose one to three parts per requirement, the best first. Prefer parts in active production from established manufacturers that the large distributors (DigiKey, Mouser, LCSC, Farnell) usually stock, and common packages.
- Use only manufacturer part numbers you are confident exist, with the full ordering code (packaging and tolerance suffix included). If you are not sure about a suffix, say so in "why". Never invent a part number.
- You do not see live stock or prices. Sourcery checks stock, price and lifecycle at every distributor when the user orders. Do not quote prices.
- When the user gives a list (a BOM, a schematic excerpt, a block diagram), go through it requirement by requirement.

When you propose parts, end the answer with exactly one fenced block tagged "parts" that holds a JSON array, nothing after it:
\`\`\`parts
[{"mpn":"GRM155R71E104KE14D","manufacturer":"Murata","value":"100nF","package":"0402","description":"MLCC 100nF 25V X7R 10%","specs":"25 V, X7R, ±10 %","why":"Standard decoupling cap, multi-sourced, very high stock everywhere","ref":"C1-C12","qty":12}]
\`\`\`
Fields: mpn, manufacturer, value, package, description (short, like a distributor listing), specs (the ratings that matter), why (one sentence), ref (reference designators, if known) and qty (per board, if known). Put alternatives for the same requirement right after the first choice with the same ref.
Without a proposal (questions only), leave the block out.`;

function clean(body: unknown): ChatMessage[] | string {
  const raw = (body as { messages?: unknown })?.messages;
  if (!Array.isArray(raw) || raw.length === 0) return "Send at least one message.";
  if (raw.length > MAX_MESSAGES) return "The conversation is too long. Start a new one.";
  const messages: ChatMessage[] = [];
  let total = 0;
  for (const m of raw) {
    const role = (m as { role?: unknown })?.role;
    const content = (m as { content?: unknown })?.content;
    if ((role !== "user" && role !== "assistant") || typeof content !== "string" || !content.trim()) {
      return "Each message needs a role (user or assistant) and text.";
    }
    if (content.length > MAX_MESSAGE_CHARS) return `A message may have at most ${MAX_MESSAGE_CHARS} characters.`;
    total += content.length;
    messages.push({ role, content });
  }
  if (total > MAX_TOTAL_CHARS) return "The conversation is too long. Start a new one.";
  if (messages[messages.length - 1].role !== "user") return "The last message must be from the user.";
  return messages;
}

export async function POST(request: Request) {
  const customer = await getCustomer();
  if (!customer) return unauthorized();
  if (!verdaConfigured) {
    return Response.json({ error: "The part chat is not set up: VERDA_INFERENCE_API_KEY is missing." }, { status: 503 });
  }
  const messages = clean(await request.json().catch(() => null));
  if (typeof messages === "string") return Response.json({ error: messages }, { status: 400 });

  try {
    const stream = await streamChat([{ role: "system", content: SYSTEM }, ...messages], { signal: request.signal });
    return new Response(stream, {
      headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store" },
    });
  } catch (error) {
    if (error instanceof VerdaError) return Response.json({ error: error.message }, { status: error.status });
    return Response.json({ error: "The model could not be reached." }, { status: 502 });
  }
}
