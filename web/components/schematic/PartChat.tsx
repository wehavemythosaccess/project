"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { CREDITS_CHANGED } from "@/app/dashboard/credits/BuyCredits";
import { creditsText } from "@/lib/credits";
import { partContext } from "@/lib/kicad/nets";
import { partsOf } from "@/lib/kicad/schematic";
import { SEARCH_COST, searchSpec, type Candidate, type SearchState } from "@/lib/kicad/search";
import type { PartChatMessage, PartSearch } from "@/lib/kicad/uploadState";
import { sameAs } from "./picks";
import type { OpenPartContext } from "./SchematicFlow";

// The part chat of the schematic page (from #101, Severin's KiCad window), mounted in SchematicFlow's
// open-part slot. DeepSeek (POST /api/part-chat) asks the questions that decide the part and ends with
// a search spec; a one-line sourcing run (lib/kicad/search.ts) then finds up to 3 candidates, and the
// customer picks one. The messages are stored in state.chats, the search run in state.searches (before
// it starts, so a reload watches it again) and the pick, with its run id, in state.picks.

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

/** Marks the user message that hands a search run's results to the assistant. */
const RESULTS = /^Search results of run (\S+) \(JSON\): /;
const resultsMessage = (runId: string, candidates: Candidate[]) => `Search results of run ${runId} (JSON): ${JSON.stringify(candidates)}`;

/** The run and candidates of the last results message of a conversation. */
function resultsOf(messages: PartChatMessage[]): { runId: string; candidates: Candidate[] } | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    const head = m.role === "user" ? RESULTS.exec(m.content) : null;
    if (!head) continue;
    try {
      return { runId: head[1], candidates: JSON.parse(m.content.slice(head[0].length).split("\n")[0]) as Candidate[] };
    } catch {
      return { runId: head[1], candidates: [] };
    }
  }
  return null;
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
const searchOf = (spec: Spec | PartSearch["spec"]): PartSearch["spec"] => ({
  summary: spec.summary,
  category: spec.category,
  package: spec.package,
  queries: spec.queries,
});
const ACTIVE = new Set<SearchState["status"]>(["starting", "queued", "running"]);

export default function PartChat({ ctx }: { ctx: OpenPartContext }) {
  const { messages, onMessages, onClose } = ctx;
  const context = useMemo(() => partContext(ctx.project, ctx.sheet, ctx.symbol), [ctx.project, ctx.sheet, ctx.symbol]);
  /** Placed parts per board that a pick gives this part: the open ones like it (see withPick). */
  const qty = useMemo(
    () => Math.max(1, partsOf(ctx.project).filter((p) => !p.chosen && sameAs(p.symbol, ctx.symbol)).length),
    [ctx.project, ctx.symbol],
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  /** The server saw no signed-in user (the chat costs inference tokens, so it needs an account). */
  const [signedOut, setSignedOut] = useState(false);
  const [input, setInput] = useState("");
  const [picked, setPicked] = useState<Record<string, string>>({});
  const [search, setSearch] = useState<SearchState | null>(null);
  /** The spec as the customer edits it before searching; null while not editing. */
  const [edit, setEdit] = useState<{ summary: string; queries: string } | null>(null);
  const abort = useRef<AbortController | null>(null);
  const searchAbort = useRef<AbortController | null>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const started = useRef(false);
  /** The latest messages, for the async search that hands its results to the assistant. */
  const latest = useRef(messages);
  latest.current = messages;
  const busyRef = useRef(false);

  async function send(history: PartChatMessage[]) {
    setBusy(true);
    busyRef.current = true;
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
      const aborted = e instanceof DOMException && e.name === "AbortError";
      if (!aborted) setError(e instanceof Error ? e.message : "Something went wrong.");
      // The customer's last answer stays in the list only with a reply; give the text back instead.
      // A results message stays: the candidates are shown from it.
      const last = history[history.length - 1];
      if (last?.role === "user" && !RESULTS.test(last.content)) {
        onMessages(history.slice(0, -1));
        setInput(last.content);
      }
    } finally {
      setBusy(false);
      busyRef.current = false;
      abort.current = null;
    }
  }

  /**
   * Follows the search run `record`: a new one (charged when the backend takes it) or, with
   * `resume`, the stored one after a reload. Hands found candidates to the assistant once per run.
   */
  async function watch(record: PartSearch, resume: boolean) {
    searchAbort.current?.abort();
    const controller = new AbortController();
    searchAbort.current = controller;
    let charged = resume;
    let last: SearchState | null = null;
    for await (const state of searchSpec(`Part search: ${context.ref}`, record.spec, qty, controller.signal, { runId: record.runId, resume })) {
      if (controller.signal.aborted) return;
      last = state;
      setSearch(state);
      // The backend took the run (it reported it), so the credits were charged.
      if (!charged && state.runStatus) {
        charged = true;
        window.dispatchEvent(new Event(CREDITS_CHANGED));
      }
    }
    if (controller.signal.aborted || !last) return;
    // Refused for want of credits, or gone: nothing to watch after a reload.
    if (last.status === "no_credits" || last.status === "missing") {
      ctx.onSearch(null);
      return;
    }
    if (last.status !== "done" || last.candidates.length === 0) return;
    const history = latest.current;
    if (busyRef.current || resultsOf(history)?.runId === record.runId) return;
    const next: PartChatMessage[] = [
      ...history,
      {
        role: "user",
        content:
          resultsMessage(record.runId, last.candidates) +
          "\nCompare them with the spec and the answers. Recommend the one that fits best: reply with \"say\" (why, one or two sentences, " +
          "and anything that does not match) and \"pick\" (its part number), no questions and no spec.",
      },
    ];
    onMessages(next);
    send(next);
  }

  /** Starts a new (paid) search run; its id is stored on the upload first. */
  async function find(spec: PartSearch["spec"]) {
    if (busy || (search && ACTIVE.has(search.status))) return;
    setError("");
    setEdit(null);
    const record: PartSearch = { runId: crypto.randomUUID(), spec, startedAt: new Date().toISOString() };
    setSearch({ status: "starting", runId: record.runId, queries: 0, candidates: [] });
    if (!(await ctx.onSearch(record))) {
      setSearch(null);
      setError("The search could not be saved on this upload, so it was not started and nothing was charged. Try again.");
      return;
    }
    watch(record, false);
  }

  // A new conversation starts with the assistant reading the context; a stored search run is watched again.
  useEffect(() => {
    if (!started.current && messages.length === 0) {
      started.current = true;
      send([]);
    }
    if (ctx.search) watch(ctx.search, true);
    return () => {
      // Development mounts twice: the second mount starts over.
      started.current = false;
      abort.current?.abort();
      searchAbort.current?.abort();
    };
    // Once per part: the page keys this component by the part.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => bottom.current?.scrollIntoView({ block: "end" }), [messages, busy, search?.status]);

  const answer = (text: string) => {
    const t = text.trim();
    if (!t || busy) return;
    const history: PartChatMessage[] = [...messages, { role: "user", content: t }];
    onMessages(history);
    setInput("");
    send(history);
  };

  const turns = messages.map((m) => (m.role === "assistant" ? parseTurn(m.content) : null));
  const lastIndex = messages.map((m) => m.role).lastIndexOf("assistant");
  const current = lastIndex >= 0 ? turns[lastIndex] : null;
  const open = current && !current.spec ? current.questions : [];
  const latestSpec = [...turns].reverse().find((t) => t?.spec)?.spec ?? null;
  const recommended = [...turns].reverse().find((t) => t?.pick)?.pick ?? "";
  const stored = resultsOf(messages);
  const found = search?.status === "done" ? { runId: search.runId, candidates: search.candidates } : stored;
  const searching = Boolean(search && ACTIVE.has(search.status));
  /** The spec the next search starts from (the customer can edit it first): the chat's latest, else the stored run's. */
  const nextSpec = latestSpec ? searchOf(latestSpec) : ctx.search?.spec ?? null;

  function choose(q: Question, option: string) {
    if (open.length <= 1) {
      answer(`${q.text} → ${strip(option)}`);
      return;
    }
    setPicked((p) => ({ ...p, [q.id]: strip(option) }));
  }
  const allPicked = open.length > 1 && open.every((q) => picked[q.id]);

  return (
    <div className="pchat" role="dialog" aria-label={`Choose a part for ${context.ref}`} onClick={(e) => e.stopPropagation()}>
      <header className="pchat-head">
        <div>
          <span className="kc-open" aria-hidden>
            ?
          </span>{" "}
          <strong>{context.ref}</strong> <span>{context.value}</span>
          <div className="pchat-sub">
            {context.footprint.split(":").pop() || "No footprint"}
            {qty > 1 ? ` · ${qty} parts get this choice` : ""}
          </div>
        </div>
        <button className="sch-close" onClick={onClose} aria-label="Close">
          ×
        </button>
      </header>

      <div className="pchat-log">
        {messages.map((m, i) => {
          if (m.role === "user") {
            return (
              <p key={i} className="pchat-user">
                {RESULTS.test(m.content) ? "Here is what the search found. Which one fits?" : m.content}
              </p>
            );
          }
          const turn = turns[i];
          if (!turn) return null;
          const isLast = i === lastIndex;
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
                </div>
              )}
            </div>
          );
        })}
        {signedOut && (
          <p className="pchat-signin">
            The assistant needs an account.{" "}
            <a className="kc-crumb" href={`/sign-in?redirect_url=${encodeURIComponent(typeof window === "undefined" ? "/dashboard/schematic" : window.location.pathname + window.location.search)}`}>
              Sign in
            </a>{" "}
            and open the part again.
          </p>
        )}
        {search && search.status !== "done" && (
          <p className={ACTIVE.has(search.status) ? "pchat-wait" : "pchat-error"}>
            {search.status === "starting" && "Starting the search…"}
            {search.status === "queued" && "Waiting for a free search slot…"}
            {search.status === "running" && `Searching distributors… ${search.queries} queries so far`}
            {search.status === "no_credits" && (
              <>
                A search costs {creditsText(SEARCH_COST)} and this account has fewer, so it did not start and nothing was charged.{" "}
                <a className="kc-crumb" href="/dashboard/credits">
                  Buy credits
                </a>
              </>
            )}
            {(search.status === "failed" || search.status === "missing") && (search.error || "The search failed.")}
          </p>
        )}
        {search && search.runId && search.runStatus && (
          <p className="pchat-small">
            Searched for “{search.term}” · run {search.runStatus}
            {search.verdict ? ` · verdict ${search.verdict}` : ""} · {search.queries} queries ·{" "}
            <a className="kc-crumb" href={`/dashboard/runs/${encodeURIComponent(search.runId)}`} target="_blank" rel="noreferrer">
              open the run ↗
            </a>
          </p>
        )}
        {search?.status === "done" && search.candidates.length === 0 && (
          <p className="pchat-error">
            No candidates found. Edit the spec (fewer must-haves, other search phrases) or tell the assistant what to change, then search again.
          </p>
        )}
        {found && found.candidates.length > 0 && (
          <div className="pchat-found">
            {found.candidates.map((c) => {
              const rec = recommended && c.mpn.toUpperCase() === recommended.toUpperCase();
              return (
                <div key={c.mpn} className={`pchat-cand${rec ? " rec" : ""}`}>
                  <div>
                    <strong>{c.mpn}</strong>
                    {rec && <span className="pchat-badge">Recommended</span>}
                  </div>
                  <p className="pchat-small">
                    {c.unitPrice != null ? `${c.unitPrice.toFixed(4)} ${c.currency}` : "no price"} · {c.stock.toLocaleString()} in stock · {c.seller}
                    {c.url && (
                      <>
                        {" · "}
                        <a href={c.url} target="_blank" rel="noreferrer" className="kc-crumb">
                          offer ↗
                        </a>
                      </>
                    )}
                  </p>
                  <button className="btn-s" onClick={() => ctx.onPick({ mpn: c.mpn, seller: c.seller, supplierPn: c.supplierPn, runId: found.runId })}>
                    {qty > 1 ? `Use for all ${qty} parts` : "Use this part"}
                  </button>
                </div>
              );
            })}
          </div>
        )}
        {nextSpec && !searching && (
          <div className="pchat-search">
            {edit ? (
              <form
                className="pchat-edit"
                onSubmit={(e) => {
                  e.preventDefault();
                  const queries = edit.queries.split("\n").map((q) => q.trim()).filter(Boolean).slice(0, 3);
                  if (edit.summary.trim()) find({ ...nextSpec, summary: edit.summary.trim(), queries });
                }}
              >
                <label>
                  <span className="kc-label">Part</span>
                  <input value={edit.summary} maxLength={200} onChange={(e) => setEdit({ ...edit, summary: e.target.value })} />
                </label>
                <label>
                  <span className="kc-label">Search phrases, one per line (up to 3)</span>
                  <textarea rows={3} value={edit.queries} onChange={(e) => setEdit({ ...edit, queries: e.target.value })} />
                </label>
                <div className="pchat-row">
                  <button type="submit" className="btn" disabled={busy || !edit.summary.trim()}>
                    Search · {creditsText(SEARCH_COST)}
                  </button>
                  <button type="button" className="btn-s" onClick={() => setEdit(null)}>
                    Cancel
                  </button>
                </div>
              </form>
            ) : (
              <div className="pchat-row">
                <button className="btn" disabled={busy} onClick={() => find(nextSpec)} title="Starts a one-line sourcing run that returns up to 3 parts">
                  {search || ctx.search ? "Search again" : "Find up to 3 parts"} · {creditsText(SEARCH_COST)}
                </button>
                <button className="btn-s" disabled={busy} onClick={() => setEdit({ summary: nextSpec.summary, queries: nextSpec.queries.join("\n") })}>
                  Edit spec
                </button>
              </div>
            )}
          </div>
        )}
        {busy && <p className="pchat-wait">{messages.length === 0 ? "Reading the schematic…" : "Thinking…"}</p>}
        {error && (
          <p className="pchat-error" role="alert">
            {error}{" "}
            {!busy && messages[messages.length - 1]?.role !== "assistant" && (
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
