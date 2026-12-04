import { getCustomer, unauthorized } from "@/lib/account";
import { streamChat, VerdaError, verdaConfigured, type ChatMessage } from "@/lib/verda";

// Part chat of the schematic page (components/schematic/PartChat.tsx): DeepSeek on Verda asks the
// questions that decide one open part, using what the schematic says about it, and ends with a search
// spec that a one-line sourcing run turns into concrete parts (plan in issue #96). Every answer is one JSON object (see SYSTEM),
// streamed back as NDJSON (ChatEvent in lib/verda.ts); the browser parses it when the stream ends.
//   POST { context: PartContext (lib/kicad/nets.ts), messages: [{ role, content }] }
// An empty `messages` starts the conversation. Signed-in users only: every request costs tokens.

export const maxDuration = 300;

const MAX_MESSAGES = 30;
const MAX_MESSAGE_CHARS = 6_000;
const MAX_CONTEXT_CHARS = 20_000;

const SYSTEM = `You are the part selection engineer of Sourcery, a service that sources and orders the parts of a PCB.
The user is choosing the concrete, orderable part for ONE symbol of their KiCad schematic. You get what the schematic says about it:
reference, value, symbol, footprint, other fields, every pin with the net it is on and what else is on that net, the parts that will
get the same choice, and similar parts the board already uses with their part numbers (the board's house style).

Your job: find out the parameters that decide the part by asking the user short questions, then write a search spec. A search engine
(Keenable, over LCSC, DigiKey and Mouser) finds the matching parts from your spec; you never name part numbers yourself.

How to ask:
- First read the context and settle what it already decides. The footprint fixes the package and size (C_0402_1005Metric = 0402,
  QFN-40-1EP_6x6mm = QFN-40 6x6 mm): never ask for it. Nets tell voltages and roles: a capacitor between 12V0 and GND is a 12 V
  bulk or decoupling cap, so propose a rating with margin (25 V or more) instead of asking open questions.
- Ask only what changes the choice and the context does not answer: ratings with margin, dielectric or technology, tolerance,
  temperature range or grade (automotive), current, interface, special features. For an IC or module: what it must do, which
  limits matter, which interfaces and features are required.
- Ask at most 2 questions per turn and finish within about 4 turns. Every question has 2 to 5 short options; put the option you
  recommend first and end it with " (recommended)". The user can also type a free answer.
- If the user says to decide, decide with sensible defaults and list them as assumptions.
- Keep "say" to one or two sentences: what you inferred, or what you need. Write in the user's language (English if unclear).

When the parameters are settled, return the spec and no questions. The spec must describe what any matching part has to meet, so
that a search engine can find several candidates:
- summary: one line like a distributor search, e.g. "1uF 0402 X7R 25V ceramic capacitor"
- category, package (as distributors write it, e.g. 0402, SOT-23-5, QFN-40 6x6mm)
- must: the hard requirements, each short and checkable ("rated voltage >= 25 V", "X7R or X5R", "3 phase gate driver", "SPI")
- nice: preferences that rank candidates (house style manufacturer, AEC-Q200, low ESR)
- queries: 2 or 3 search phrases a distributor search understands
- assumptions: what you assumed without asking

After a search, the user sends the results as JSON (part number, price at the needed quantity, stock, seller). Then reply with
"say" (which one fits best and why, and anything that does not meet a must) and "pick" (that part number exactly as given),
with no questions and no spec. If none fits, say so, set "pick" to "" and propose how to change the spec.

Answer with exactly one JSON object and nothing else:
{"say": "...", "questions": [{"id": "voltage", "text": "...", "options": ["25 V (recommended)", "50 V"]}],
 "spec": null}
or, when done:
{"say": "...", "questions": [], "spec": {"summary": "...", "category": "...", "package": "...", "must": ["..."],
 "nice": ["..."], "queries": ["..."], "assumptions": ["..."]}}`;

function clean(body: unknown): { context: string; messages: ChatMessage[] } | string {
  const b = body as { context?: unknown; messages?: unknown } | null;
  if (!b || typeof b.context !== "object" || b.context === null) return "Send the part context.";
  const context = JSON.stringify(b.context);
  if (context.length > MAX_CONTEXT_CHARS) return "The part context is too large.";
  const raw = Array.isArray(b.messages) ? b.messages : [];
  if (raw.length > MAX_MESSAGES) return "The conversation is too long. Start again.";
  const messages: ChatMessage[] = [];
  for (const m of raw) {
    const role = (m as { role?: unknown })?.role;
    const content = (m as { content?: unknown })?.content;
    if ((role !== "user" && role !== "assistant") || typeof content !== "string" || !content.trim()) {
      return "Each message needs a role (user or assistant) and text.";
    }
    if (content.length > MAX_MESSAGE_CHARS) return `A message may have at most ${MAX_MESSAGE_CHARS} characters.`;
    messages.push({ role, content });
  }
  if (messages.length > 0 && messages[messages.length - 1].role !== "user") return "The last message must be from the user.";
  return { context, messages };
}

export async function POST(request: Request) {
  const customer = await getCustomer();
  if (!customer) return unauthorized();
  if (!verdaConfigured) {
    return Response.json({ error: "The part chat is not set up: the Verda inference key is missing." }, { status: 503 });
  }
  const input = clean(await request.json().catch(() => null));
  if (typeof input === "string") return Response.json({ error: input }, { status: 400 });

  const messages: ChatMessage[] = [
    { role: "system", content: SYSTEM },
    { role: "user", content: `The part, from the schematic:\n${input.context}\n\nStart: settle what the context decides and ask your first questions.` },
    ...input.messages,
  ];
  try {
    const stream = await streamChat(messages, { signal: request.signal, json: true, maxTokens: 6000 });
    return new Response(stream, {
      headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store" },
    });
  } catch (error) {
    if (error instanceof VerdaError) return Response.json({ error: error.message }, { status: error.status });
    return Response.json({ error: "The model could not be reached." }, { status: 502 });
  }
}
