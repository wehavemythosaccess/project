import { getCustomer, unauthorized } from "@/lib/account";
import { askPartChat, BackendError, partChatTurn } from "@/lib/sourcer/server";

// Part chat of the schematic page (components/schematic/PartChat.tsx): a model asks the questions that
// decide one open part, using what the schematic says about it, and ends with a search spec that a
// one-line sourcing run turns into concrete parts (plan in issue #96). The sourcing backend holds the
// prompt and the model (sourcer-backend CONTRACT.md, "Part chat"): this route queues the turn there,
// polls until the backend's chat worker has answered and returns the answer as JSON.
//   POST { context: PartContext (lib/kicad/nets.ts), messages: [{ role, content }] }
//     -> 200 { answer: {say, questions, spec, pick?} } | 4xx/5xx { error }
// An empty `messages` starts the conversation. Signed-in users only: every request costs tokens.

// The backend fails a turn after 120 s; this route stops polling after POLL_LIMIT_MS.
export const maxDuration = 130;

const POLL_MS = 700;
const POLL_LIMIT_MS = 110_000;

const MAX_MESSAGES = 30;
const MAX_MESSAGE_CHARS = 6_000;
const MAX_CONTEXT_CHARS = 20_000;

interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

function clean(body: unknown): { context: object; messages: ChatMessage[] } | string {
  const b = body as { context?: unknown; messages?: unknown } | null;
  if (!b || typeof b.context !== "object" || b.context === null) return "Send the part context.";
  const context = b.context;
  if (JSON.stringify(context).length > MAX_CONTEXT_CHARS) return "The part context is too large.";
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

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => (clearTimeout(timer), resolve()), { once: true });
  });

export async function POST(request: Request) {
  const customer = await getCustomer();
  if (!customer) return unauthorized();
  const input = clean(await request.json().catch(() => null));
  if (typeof input === "string") return Response.json({ error: input }, { status: 400 });

  try {
    const { id } = await askPartChat(customer.id, input.context, input.messages);
    const until = Date.now() + POLL_LIMIT_MS;
    let misses = 0;
    while (Date.now() < until && !request.signal.aborted) {
      await sleep(POLL_MS, request.signal);
      let turn;
      try {
        turn = await partChatTurn(id, customer.id);
        misses = 0;
      } catch (error) {
        // A lost poll is retried; the turn itself keeps running in the backend.
        if (!(error instanceof BackendError) || error.status !== 502 || ++misses >= 3) throw error;
        continue;
      }
      if (turn.status === "done") return Response.json({ answer: turn.answer }, { headers: { "Cache-Control": "no-store" } });
      if (turn.status === "failed") return Response.json({ error: turn.error || "The assistant could not answer. Try again." }, { status: 502 });
    }
    return Response.json({ error: "The assistant did not answer in time. Try again." }, { status: 504 });
  } catch (error) {
    if (error instanceof BackendError && error.status === 409) {
      return Response.json({ error: "The assistant is still answering your last message. Wait a moment, then try again." }, { status: 409 });
    }
    if (error instanceof BackendError) return Response.json({ error: error.message }, { status: error.status });
    return Response.json({ error: "The assistant could not be reached." }, { status: 502 });
  }
}
