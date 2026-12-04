// Minimal client for Verda's OpenAI-compatible inference API, server-side only.
// Mirrors sourcer-backend/worker/sourcer/verda.py: always streamed (non-streamed requests are cut
// at 60 s), JSON mode, retries on 429/5xx, model from VERDA_INFERENCE_MODEL or the first enabled
// one of PREFERRED_MODELS.
//
// Env: VERDA_INFERENCE_API_KEY (falls back to VERDA_INFERENCE_KEY), optional VERDA_INFERENCE_MODEL,
// optional VERDA_INFERENCE_URL (default https://inference.verda.com).

const PREFERRED_MODELS = ["deepseek-4-1-flash-1017", "glm-5-4", "kimi-k3-1-pro"];
const RETRY_STATUS = new Set([429, 500, 502, 503, 504]);

export class InferenceError extends Error {
  readonly status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.status = status;
  }
}

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

const apiKey = () => process.env.VERDA_INFERENCE_API_KEY || process.env.VERDA_INFERENCE_KEY || "";
const base = () => (process.env.VERDA_INFERENCE_URL || "https://inference.verda.com").replace(/\/$/, "");

export const inferenceConfigured = () => Boolean(apiKey());

let picked: string | undefined;

async function pickModel(): Promise<string> {
  if (process.env.VERDA_INFERENCE_MODEL) return process.env.VERDA_INFERENCE_MODEL;
  if (picked) return picked;
  const res = await fetch(`${base()}/v1/models`, {
    headers: { Authorization: `Bearer ${apiKey()}` },
    signal: AbortSignal.timeout(20_000),
  }).catch(() => null);
  if (!res?.ok) return PREFERRED_MODELS[0];
  const ids: string[] = ((await res.json().catch(() => null))?.data ?? []).map((m: { id?: string }) => m.id).filter(Boolean);
  picked = PREFERRED_MODELS.find((m) => ids.includes(m)) ?? ids[0] ?? PREFERRED_MODELS[0];
  return picked;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** One chat completion in JSON mode; answers the content and the model that wrote it. */
export async function chatJson(
  messages: ChatMessage[],
  opts: { maxTokens?: number; timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<{ content: string; model: string }> {
  const model = await pickModel();
  const body = JSON.stringify({
    model,
    messages,
    max_tokens: opts.maxTokens ?? 4000,
    stream: true,
    response_format: { type: "json_object" },
  });
  let last: InferenceError | undefined;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await sleep(1000 * 2 ** attempt + Math.random() * 500);
    const signals = [AbortSignal.timeout(opts.timeoutMs ?? 120_000), opts.signal].filter(Boolean) as AbortSignal[];
    let res: Response;
    try {
      res = await fetch(`${base()}/v1/chat/completions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey()}`, "Content-Type": "application/json" },
        body,
        signal: AbortSignal.any(signals),
      });
    } catch (e) {
      if (opts.signal?.aborted) throw new InferenceError("Cancelled.");
      last = new InferenceError(`Inference unreachable: ${e instanceof Error ? e.message : e}`);
      continue;
    }
    if (!res.ok || !res.body) {
      const text = await res.text().catch(() => "");
      last = new InferenceError(`Inference answered ${res.status}: ${text.slice(0, 200)}`, res.status);
      if (RETRY_STATUS.has(res.status)) continue;
      throw last;
    }
    try {
      return { content: await readStream(res.body), model };
    } catch (e) {
      if (opts.signal?.aborted) throw new InferenceError("Cancelled.");
      last = e instanceof InferenceError ? e : new InferenceError(`Inference stream broke: ${e instanceof Error ? e.message : e}`);
    }
  }
  throw last ?? new InferenceError("Inference failed.");
}

/** Collects `delta.content` from an OpenAI-style SSE stream; reasoning is dropped. */
async function readStream(stream: ReadableStream<Uint8Array>): Promise<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let content = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let nl: number;
    while ((nl = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (data === "[DONE]") return content;
      let chunk;
      try {
        chunk = JSON.parse(data);
      } catch {
        continue;
      }
      if (chunk.error) throw new InferenceError(`Inference stream error: ${String(chunk.error.message ?? "").slice(0, 200)}`);
      for (const choice of chunk.choices ?? []) if (choice.delta?.content) content += choice.delta.content;
    }
  }
  return content;
}

/** The first JSON object in a model answer (tolerates code fences and stray text). */
export function parseJsonObject(text: string): Record<string, unknown> | null {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const value = JSON.parse(text.slice(start, end + 1));
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}
