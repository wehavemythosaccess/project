"use client";

import { useEffect, useRef, useState } from "react";
import type { PartContext } from "@/lib/kicad/nets";
import { searchSpec, type Candidate, type SearchState } from "@/lib/kicad/search";

// Chat beside a part in the KiCad window. DeepSeek (POST /api/part-chat) asks the questions that decide
// the part and ends with a search spec; Keenable then finds the matching parts (issue #96).

export interface Question {
  id: string;
  text: string;
  options: string[];
}

export interface Spec {
  summary: string;
  category: string;
  package: string;
  must: string[];
  nice: string[];
  queries: string[];
  assumptions: string[];
}

interface Turn {
  say: string;
  questions: Question[];
  spec: Spec | null;
  /** Part number the assistant recommends among the search results. */
  pick: string;
}

/** Marks the user message that hands the search results to the assistant. */
const RESULTS = "Keenable search results (JSON): ";

/** Candidates from the last results message of a conversation. */
function resultsOf(messages: ChatMessage[]): Candidate[] {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role !== "user" || !m.content.startsWith(RESULTS)) continue;
    try {
      const json = m.content.slice(RESULTS.length).split("\n")[0];
      return JSON.parse(json) as Candidate[];
    } catch {
      return [];
    }
  }
  return [];
}

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

const strings = (v: unknown, max = 12): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.trim() !== "").slice(0, max) : [];

/** The model's JSON turn, tolerant of code fences and missing fields. */
export function parseTurn(content: string): Turn | null {
  const start = content.indexOf("{");
  const end = content.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const o = JSON.parse(content.slice(start, end + 1));
    const questions: Question[] = (Array.isArray(o.questions) ? o.questions : [])
      .filter((q: { text?: unknown }) => typeof q?.text === "string")
      .slice(0, 3)
      .map((q: { id?: unknown; text: string; options?: unknown }, i: number) => ({
        id: typeof q.id === "string" ? q.id : `q${i}`,
        text: q.text,
        options: strings(q.options, 6),
      }));
    const s = o.spec;
    const spec: Spec | null =
      s && typeof s === "object" && typeof s.summary === "string"
        ? {
            summary: s.summary,
            category: typeof s.category === "string" ? s.category : "",
            package: typeof s.package === "string" ? s.package : "",
            must: strings(s.must),
            nice: strings(s.nice),
            queries: strings(s.queries, 3),
            assumptions: strings(s.assumptions),
          }
        : null;
    return {
      say: typeof o.say === "string" ? o.say : "",
      questions: spec ? [] : questions,
      spec,
      pick: typeof o.pick === "string" ? o.pick : "",
    };
  } catch {
    return null;
  }
}

const strip = (o: string) => o.replace(/\s*\(recommended\)\s*$/i, "");

export default function PartChat({
  context,
  messages,
  onMessages,
  onClose,
  onPick,
  style,
}: {
  context: PartContext;
  messages: ChatMessage[];
  onMessages: (m: ChatMessage[]) => void;
  onClose: () => void;
  /** The user took a part; it applies to every part in `context.sameParts`. */
  onPick: (c: Candidate) => void;
  style?: React.CSSProperties;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  /** The server saw no signed-in user (the chat costs inference tokens, so it needs an account). */
  const [signedOut, setSignedOut] = useState(false);
  const [input, setInput] = useState("");
  const [picked, setPicked] = useState<Record<string, string>>({});
  const abort = useRef<AbortController | null>(null);
  const [search, setSearch] = useState<SearchState | null>(null);
  const searchAbort = useRef<AbortController | null>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const started = useRef(false);

  async function send(history: ChatMessage[]) {
    setBusy(true);
    setError("");
    setPicked({});
    const controller = new AbortController();
    abort.current = controller;
    let content = "";
    try {
      const res = await fetch("/api/part-chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ context, messages: history }),
        signal: controller.signal,
      });
      if (res.status === 401) {
        setSignedOut(true);
        return;
      }
      if (!res.ok || !res.body) {
        const body = await res.json().catch(() => null);
        throw new Error(body?.error ?? `Request failed (${res.status}).`);
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let nl: number;
        while ((nl = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, nl).trim();
          buffer = buffer.slice(nl + 1);
          if (!line) continue;
          const event = JSON.parse(line);
          if (event.t === "content") content += event.d;
          else if (event.t === "error") throw new Error(event.message);
        }
      }
      if (!parseTurn(content)) throw new Error("The assistant's answer could not be read. Try again.");
      onMessages([...history, { role: "assistant", content }]);
    } catch (e) {
      if (!(e instanceof DOMException && e.name === "AbortError")) setError(e instanceof Error ? e.message : "Something went wrong.");
      // The user's last answer stays in the list only with a reply; give the text back instead.
      if (history.length && history[history.length - 1].role === "user") {
        onMessages(history.slice(0, -1));
        setInput(history[history.length - 1].content);
      }
    } finally {
      setBusy(false);
      abort.current = null;
    }
  }

  // A new conversation starts with the assistant reading the context.
  useEffect(() => {
    if (started.current || messages.length > 0) return;
    started.current = true;
    send([]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(
    () => () => {
      abort.current?.abort();
      searchAbort.current?.abort();
    },
    [],
  );
  useEffect(() => bottom.current?.scrollIntoView({ block: "end" }), [messages, busy]);

  const answer = (text: string) => {
    const t = text.trim();
    if (!t || busy) return;
    const history: ChatMessage[] = [...messages, { role: "user", content: t }];
    onMessages(history);
    setInput("");
    send(history);
  };

  const last = [...messages].reverse().find((m) => m.role === "assistant");
  const found = search?.status === "done" ? search.candidates : resultsOf(messages);
  const pick = [...messages]
    .reverse()
    .filter((m) => m.role === "assistant")
    .map((m) => parseTurn(m.content)?.pick ?? "")
    .find(Boolean);
  const current = last ? parseTurn(last.content) : null;
  const open = current && !current.spec ? current.questions : [];

  /** Runs the Keenable search for the spec, then hands the results to the assistant to pick one. */
  async function find(spec: Spec) {
    searchAbort.current?.abort();
    const controller = new AbortController();
    searchAbort.current = controller;
    const qty = Math.max(1, context.sameParts.length);
    let last: SearchState | null = null;
    for await (const state of searchSpec(`Part search: ${context.ref}`, spec.summary, spec.category || context.value, qty, controller.signal)) {
      last = state;
      setSearch(state);
    }
    if (controller.signal.aborted || !last || last.status !== "done") return;
    if (last.candidates.length === 0) return;
    const history: ChatMessage[] = [
      ...messages,
      {
        role: "user",
        content:
          RESULTS +
          JSON.stringify(last.candidates) +
          "\nCompare them with the spec and the answers. Recommend the one that fits best: reply with \"say\" (why, one or two sentences, " +
          "and anything that does not match) and \"pick\" (its part number), no questions and no spec.",
      },
    ];
    onMessages(history);
    send(history);
  }

  function choose(q: Question, option: string) {
    if (open.length <= 1) {
      answer(`${q.text} → ${strip(option)}`);
      return;
    }
    setPicked((p) => ({ ...p, [q.id]: strip(option) }));
  }
  const allPicked = open.length > 1 && open.every((q) => picked[q.id]);

  return (
    <div className="pchat" style={style} role="dialog" aria-label={`Choose a part for ${context.ref}`} onClick={(e) => e.stopPropagation()}>
      <header className="pchat-head">
        <div>
          <strong>{context.ref}</strong> <span>{context.value}</span>
          <div className="pchat-sub">{context.footprint.split(":").pop()}</div>
        </div>
        <button className="kc-close" onClick={onClose} aria-label="Close">
          ×
        </button>
      </header>

      <div className="pchat-log">
        {messages.map((m, i) => {
          if (m.role === "user" && m.content.startsWith(RESULTS)) {
            return (
              <p key={i} className="pchat-user">
                Here is what Keenable found. Which one fits?
              </p>
            );
          }
          if (m.role === "user") {
            return (
              <p key={i} className="pchat-user">
                {m.content}
              </p>
            );
          }
          const turn = parseTurn(m.content);
          if (!turn) return null;
          const isLast = m === last;
          return (
            <div key={i} className="pchat-bot">
              {turn.say && <p>{turn.say}</p>}
              {turn.questions.map((q) => (
                <div key={q.id} className="pchat-q">
                  <p className="pchat-qtext">{q.text}</p>
                  {isLast && (
                    <div className="pchat-opts">
                      {q.options.map((o) => {
                        const rec = /\(recommended\)\s*$/i.test(o);
                        return (
                          <button
                            key={o}
                            className={`pchat-opt${rec ? " rec" : ""}${picked[q.id] === strip(o) ? " on" : ""}`}
                            disabled={busy}
                            onClick={() => choose(q, o)}
                          >
                            {strip(o)}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              ))}
              {turn.spec && (
                <div className="pchat-spec">
                  <p className="kc-label">Search spec</p>
                  <strong>{turn.spec.summary}</strong>
                  {turn.spec.must.length > 0 && (
                    <ul>
                      {turn.spec.must.map((m) => (
                        <li key={m}>{m}</li>
                      ))}
                    </ul>
                  )}
                  {turn.spec.nice.length > 0 && <p className="pchat-small">Preferred: {turn.spec.nice.join(" · ")}</p>}
                  {turn.spec.assumptions.length > 0 && <p className="pchat-small">Assumed: {turn.spec.assumptions.join(" · ")}</p>}
                  {isLast && (
                    <button
                      className="btn"
                      disabled={busy || (search !== null && !["done", "failed", "no_credits"].includes(search.status))}
                      onClick={() => find(turn.spec!)}
                    >
                      {search?.status === "done" ? "Search again" : "Find 3 parts with Keenable"}
                    </button>
                  )}
                </div>
              )}
            </div>
          );
        })}
        {signedOut && (
          <p className="pchat-signin">
            The assistant needs an account.{" "}
            <a className="kc-crumb" href={`/sign-in?redirect_url=${encodeURIComponent(typeof window === "undefined" ? "/dashboard/order" : window.location.pathname + window.location.search)}`}>
              Sign in
            </a>{" "}
            and open the part again; your KiCad folder has to be chosen once more.
          </p>
        )}
        {search && search.status !== "done" && (
          <p className={search.status === "failed" || search.status === "no_credits" ? "pchat-error" : "pchat-wait"}>
            {search.status === "starting" && "Starting the Keenable search…"}
            {search.status === "queued" && "Waiting for a free search slot…"}
            {search.status === "running" && `Keenable is searching LCSC… ${search.queries} queries so far`}
            {search.status === "no_credits" && (
              <>
                No run credits left. <a className="kc-crumb" href="/dashboard/credits">Get credits</a>
              </>
            )}
            {search.status === "failed" && (search.error || "The search failed.")}
          </p>
        )}
        {search && search.runId && (
          <p className="pchat-small">
            Searched for “{search.term}” · run {search.runStatus ?? search.status}
            {search.verdict ? ` · verdict ${search.verdict}` : ""} · {search.queries} queries ·{" "}
            <a className="kc-crumb" href={`/dashboard/runs/${encodeURIComponent(search.runId)}`} target="_blank" rel="noreferrer">
              open the run ↗
            </a>
          </p>
        )}
        {search?.status === "done" && found.length === 0 && (
          <p className="pchat-error">
            Keenable found no matching part. This search works best for resistors, capacitors and inductors; change the spec or ask
            the assistant to widen it.
          </p>
        )}
        {found.length > 0 && (
          <div className="pchat-found">
            {found.map((c) => {
              const rec = pick && c.mpn.toUpperCase() === pick.toUpperCase();
              return (
                <div key={c.mpn} className={`pchat-cand${rec ? " rec" : ""}`}>
                  <div>
                    <strong>{c.mpn}</strong>
                    {rec && <span className="pchat-badge">Recommended</span>}
                  </div>
                  <p className="pchat-small">
                    {c.unitPrice != null ? `${c.unitPrice.toFixed(4)} ${c.currency}` : "no price"} · {c.stock.toLocaleString()} in stock ·{" "}
                    {c.seller}
                    {c.url && (
                      <>
                        {" · "}
                        <a href={c.url} target="_blank" rel="noreferrer" className="kc-crumb">
                          offer ↗
                        </a>
                      </>
                    )}
                  </p>
                  <button className="btn-s" onClick={() => onPick(c)}>
                    {context.sameParts.length > 1 ? `Use for all ${context.sameParts.length} parts` : "Use this part"}
                  </button>
                </div>
              );
            })}
          </div>
        )}
        {busy && <p className="pchat-wait">{messages.length === 0 ? "Reading the schematic…" : "Thinking…"}</p>}
        {error && (
          <p className="pchat-error" role="alert">
            {error}{" "}
            {!busy && (
              <button className="kc-crumb" onClick={() => send(messages)}>
                Try again
              </button>
            )}
          </p>
        )}
        <div ref={bottom} />
      </div>

      {allPicked && (
        <button className="btn pchat-send-all" disabled={busy} onClick={() => answer(open.map((q) => `${q.text} → ${picked[q.id]}`).join("\n"))}>
          Send answers
        </button>
      )}
      <form
        className="pchat-input"
        onSubmit={(e) => {
          e.preventDefault();
          answer(input);
        }}
      >
        <input
          value={input}
          maxLength={1000}
          placeholder={current?.spec ? "Change something…" : "Answer or ask…"}
          onChange={(e) => setInput(e.target.value)}
          disabled={busy}
        />
        <button type="submit" className="btn-s" disabled={busy || !input.trim()}>
          Send
        </button>
      </form>
    </div>
  );
}
