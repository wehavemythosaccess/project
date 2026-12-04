// Server only (reads the inference key). Verda managed inference (https://docs.verda.com/inference/): chat completions over the
// OpenAI-compatible API. Requests are streamed: Verda cuts a request without streaming off after
// 60 s, and reasoning models need longer. The key stays on the server and is never logged.

const BASE = (process.env.VERDA_INFERENCE_BASE_URL || "https://inference.verda.com").replace(/\/$/, "");
// VERDA_INFERENCE_KEY is the name already set on the Vercel project; VERDA_INFERENCE_API_KEY the worker's.
const KEY = (process.env.VERDA_INFERENCE_API_KEY || process.env.VERDA_INFERENCE_KEY || "").trim();
export const VERDA_MODEL = process.env.VERDA_INFERENCE_MODEL?.trim() || "deepseek-4-1-flash-1017";
export const verdaConfigured = KEY !== "";

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

/** One event of the stream this module hands to the browser, one JSON object per line. */
export type ChatEvent =
  | { t: "reasoning"; d: string }
  | { t: "content"; d: string }
  | { t: "done"; model: string; inputTokens: number; outputTokens: number }
  | { t: "error"; message: string };

export class VerdaError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

function errorText(status: number, raw: string): string {
  if (status === 401 || status === 403) return "The inference key was rejected.";
  if (status === 402) return "Inference is paused: the Verda project balance is too low.";
  if (status === 429) return "Too many requests to the model. Try again in a minute.";
  try {
    const message = JSON.parse(raw)?.error?.message;
    if (typeof message === "string" && message) return `Model error (${status}): ${message.slice(0, 200)}`;
  } catch {}
  return `Model error (${status}).`;
}

/**
 * Starts a streamed chat completion and returns its events as NDJSON bytes. Throws VerdaError
 * when Verda refuses the request before streaming starts.
 */
export async function streamChat(
  messages: ChatMessage[],
  { maxTokens = 8000, signal, json = false }: { maxTokens?: number; signal?: AbortSignal; json?: boolean } = {},
): Promise<ReadableStream<Uint8Array>> {
  if (!verdaConfigured) throw new VerdaError("VERDA_INFERENCE_KEY is not set.", 503);
  const res = await fetch(`${BASE}/v1/chat/completions`, {
    method: "POST",
    headers: { Authorization: `Bearer ${KEY}`, "Content-Type": "application/json", Accept: "text/event-stream" },
    body: JSON.stringify({
      model: VERDA_MODEL,
      messages,
      max_tokens: maxTokens,
      stream: true,
      stream_options: { include_usage: true },
      ...(json ? { response_format: { type: "json_object" } } : {}),
    }),
    signal,
  });
  if (!res.ok || !res.body) {
    const raw = await res.text().catch(() => "");
    throw new VerdaError(errorText(res.status, raw), res.status === 402 || res.status === 429 ? res.status : 502);
  }

  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const reader = res.body.getReader();
  const send = (c: ReadableStreamDefaultController<Uint8Array>, e: ChatEvent) =>
    c.enqueue(encoder.encode(JSON.stringify(e) + "\n"));

  return new ReadableStream<Uint8Array>({
    async start(controller) {
      let buffer = "";
      let model = VERDA_MODEL;
      let usage = { prompt_tokens: 0, completion_tokens: 0 };
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let nl: number;
          while ((nl = buffer.indexOf("\n")) >= 0) {
            const line = buffer.slice(0, nl).trim();
            buffer = buffer.slice(nl + 1);
            if (!line.startsWith("data:")) continue;
            const data = line.slice(5).trim();
            if (data === "[DONE]") continue;
            let chunk;
            try {
              chunk = JSON.parse(data);
            } catch {
              continue;
            }
            if (chunk.error) {
              send(controller, { t: "error", message: `Model error: ${String(chunk.error.message ?? "").slice(0, 200)}` });
              continue;
            }
            if (chunk.model) model = chunk.model;
            if (chunk.usage) usage = chunk.usage;
            for (const choice of chunk.choices ?? []) {
              const delta = choice.delta ?? {};
              if (delta.reasoning_content) send(controller, { t: "reasoning", d: delta.reasoning_content });
              if (delta.content) send(controller, { t: "content", d: delta.content });
            }
          }
        }
        send(controller, {
          t: "done",
          model,
          inputTokens: Number(usage.prompt_tokens) || 0,
          outputTokens: Number(usage.completion_tokens) || 0,
        });
      } catch {
        send(controller, { t: "error", message: "The connection to the model broke off." });
      } finally {
        controller.close();
      }
    },
    cancel() {
      reader.cancel().catch(() => {});
    },
  });
}
