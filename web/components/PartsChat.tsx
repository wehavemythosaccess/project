"use client";

import Link from "next/link";
import { Fragment, useEffect, useRef, useState } from "react";

// Part selection chat. Talks to POST /api/parts-chat (DeepSeek on Verda); the model ends a proposal
// with a ```parts JSON block, shown here as cards. Picked parts collect in a list that downloads as a
// BOM CSV with the columns the upload on /dashboard/order reads (lib/board.ts parseBom).

interface Part {
  mpn: string;
  manufacturer?: string;
  value?: string;
  package?: string;
  description?: string;
  specs?: string;
  why?: string;
  ref?: string;
  qty?: number;
}

interface Message {
  role: "user" | "assistant";
  content: string;
}

type Pick = Part & { qty: number };

const STORE = "sourcery.parts-chat.v1";
const EXAMPLES = [
  "Decoupling caps for a 3.3 V STM32G4, 0402",
  "A 48 V, 40 A three-phase gate driver with integrated current sense amps",
  "CAN FD transceiver, 3.3 V logic, automotive grade",
  "Buck converter 24 V to 5 V at 3 A, small footprint",
];

/** Splits an answer into its text and the parts of its ```parts block (also while it streams). */
function splitAnswer(content: string): { text: string; parts: Part[]; pending: boolean } {
  const at = content.search(/```parts\b/);
  if (at < 0) return { text: content, parts: [], pending: false };
  const text = content.slice(0, at).trimEnd();
  const rest = content.slice(at).replace(/^```parts\s*/, "");
  const end = rest.indexOf("```");
  if (end < 0) return { text, parts: [], pending: true };
  try {
    const parsed = JSON.parse(rest.slice(0, end));
    const parts = (Array.isArray(parsed) ? parsed : [])
      .filter((p): p is Part => p && typeof p.mpn === "string" && p.mpn.trim() !== "")
      .map((p) => ({ ...p, qty: Number.isFinite(Number(p.qty)) && Number(p.qty) > 0 ? Math.round(Number(p.qty)) : undefined }));
    return { text, parts, pending: false };
  } catch {
    return { text, parts: [], pending: false };
  }
}

/** Plain text with **bold** and `code`; lines starting with "- " become bullets. */
function Rich({ text }: { text: string }) {
  const inline = (line: string) =>
    line.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).map((s, i) =>
      s.startsWith("**") && s.endsWith("**") ? (
        <strong key={i}>{s.slice(2, -2)}</strong>
      ) : s.startsWith("`") && s.endsWith("`") ? (
        <code key={i}>{s.slice(1, -1)}</code>
      ) : (
        <Fragment key={i}>{s}</Fragment>
      ),
    );
  return (
    <div className="pc-text">
      {text.split("\n").map((line, i) => {
        const bullet = /^\s*[-*•]\s+/.test(line);
        const heading = /^#{1,4}\s+/.test(line);
        const body = line.replace(/^\s*[-*•]\s+/, "").replace(/^#{1,4}\s+/, "");
        if (!body.trim()) return <div key={i} className="pc-gap" />;
        return (
          <p key={i} className={bullet ? "pc-li" : heading ? "pc-h" : undefined}>
            {inline(body)}
          </p>
        );
      })}
    </div>
  );
}

function csvCell(value: string | number | undefined): string {
  const s = String(value ?? "");
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function bomCsv(picks: Pick[]): string {
  const head = ["Reference", "Value", "MPN", "Manufacturer", "Package", "Description", "Qty"];
  const rows = picks.map((p) => [p.ref, p.value, p.mpn, p.manufacturer, p.package, p.description, p.qty].map(csvCell).join(","));
  return [head.join(","), ...rows].join("\n") + "\n";
}

export default function PartsChat() {
  const [messages, setMessages] = useState<Message[]>([]);
  const [picks, setPicks] = useState<Pick[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [thinking, setThinking] = useState(false);
  const [error, setError] = useState("");
  const abort = useRef<AbortController | null>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const loaded = useRef(false);

  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(STORE) ?? "null");
      if (Array.isArray(saved?.messages)) setMessages(saved.messages);
      if (Array.isArray(saved?.picks)) setPicks(saved.picks);
    } catch {}
    loaded.current = true;
  }, []);

  useEffect(() => {
    if (!loaded.current || busy) return;
    try {
      localStorage.setItem(STORE, JSON.stringify({ messages, picks }));
    } catch {}
  }, [messages, picks, busy]);

  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "end" });
  }, [messages, thinking]);

  async function send(text: string) {
    const content = text.trim();
    if (!content || busy) return;
    const history: Message[] = [...messages, { role: "user", content }];
    setMessages([...history, { role: "assistant", content: "" }]);
    setInput("");
    setError("");
    setBusy(true);
    setThinking(true);
    const controller = new AbortController();
    abort.current = controller;
    let answer = "";
    const show = () =>
      setMessages((all) => [...all.slice(0, -1), { role: "assistant", content: answer }]);
    try {
      const res = await fetch("/api/parts-chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: history }),
        signal: controller.signal,
      });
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
          const line = buffer.slice(0, nl);
          buffer = buffer.slice(nl + 1);
          if (!line.trim()) continue;
          const event = JSON.parse(line);
          if (event.t === "content") {
            answer += event.d;
            setThinking(false);
            show();
          } else if (event.t === "error") {
            setError(event.message);
          }
        }
      }
      if (!answer.trim()) throw new Error("The model sent no answer. Try again.");
    } catch (e) {
      if (!(e instanceof DOMException && e.name === "AbortError")) {
        setError(e instanceof Error ? e.message : "Something went wrong.");
      }
      // Without an answer, undo the turn and give the text back, so the next request stays valid.
      if (!answer.trim()) {
        setMessages(messages);
        setInput(content);
      }
    } finally {
      setBusy(false);
      setThinking(false);
      abort.current = null;
    }
  }

  const add = (p: Part) =>
    setPicks((all) => (all.some((x) => x.mpn === p.mpn) ? all : [...all, { ...p, qty: p.qty ?? 1 }]));
  const picked = new Set(picks.map((p) => p.mpn));

  function download() {
    const url = URL.createObjectURL(new Blob([bomCsv(picks)], { type: "text/csv" }));
    const a = Object.assign(document.createElement("a"), { href: url, download: "sourcery-bom.csv" });
    a.click();
    URL.revokeObjectURL(url);
  }

  function reset() {
    abort.current?.abort();
    setMessages([]);
    setError("");
  }

  return (
    <div className="pc">
      <section className="card pc-chat">
        <div className="card-head">
          <h2>Chat</h2>
          {messages.length > 0 && (
            <button className="btn-s" onClick={reset}>
              New chat
            </button>
          )}
        </div>
        <div className="pc-log" aria-live="polite">
          {messages.length === 0 && (
            <div className="pc-empty">
              <p className="muted">
                Describe what a part has to do, paste a few BOM lines or a block of your schematic. The assistant asks
                what is missing and proposes concrete parts. Stock and prices are checked when you order.
              </p>
              <div className="pc-examples">
                {EXAMPLES.map((e) => (
                  <button key={e} className="btn-s" onClick={() => send(e)}>
                    {e}
                  </button>
                ))}
              </div>
            </div>
          )}
          {messages.map((m, i) => {
            if (m.role === "user") {
              return (
                <div key={i} className="pc-msg user">
                  <Rich text={m.content} />
                </div>
              );
            }
            const last = i === messages.length - 1;
            const { text, parts, pending } = splitAnswer(m.content);
            return (
              <div key={i} className="pc-msg bot">
                {last && thinking && <p className="muted pc-wait">Thinking…</p>}
                {text && <Rich text={text} />}
                {pending && <p className="muted pc-wait">Preparing part suggestions…</p>}
                {parts.length > 0 && (
                  <div className="pc-parts">
                    {parts.map((p, j) => (
                      <article key={`${p.mpn}-${j}`} className="pc-part">
                        <header>
                          <strong>{p.mpn}</strong>
                          <span className="muted">{p.manufacturer}</span>
                        </header>
                        <p>{p.description}</p>
                        <p className="small muted">
                          {[p.value, p.package, p.specs].filter(Boolean).join(" · ")}
                          {p.ref ? ` · ${p.ref}` : ""}
                        </p>
                        {p.why && <p className="small">{p.why}</p>}
                        <button className="btn-s" disabled={picked.has(p.mpn)} onClick={() => add(p)}>
                          {picked.has(p.mpn) ? "In the list" : "Add to BOM"}
                        </button>
                      </article>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
          {error && <p className="pc-error">{error}</p>}
          <div ref={bottom} />
        </div>
        <form
          className="pc-input"
          onSubmit={(e) => {
            e.preventDefault();
            send(input);
          }}
        >
          <textarea
            value={input}
            rows={2}
            maxLength={8000}
            placeholder="e.g. a 3.3 V LDO for 500 mA, low noise, SOT-23-5"
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                send(input);
              }
            }}
          />
          {busy ? (
            <button type="button" className="btn" onClick={() => abort.current?.abort()}>
              Stop
            </button>
          ) : (
            <button type="submit" className="btn" disabled={!input.trim()}>
              Send
            </button>
          )}
        </form>
      </section>

      <section className="card pc-bom">
        <div className="card-head">
          <h2>Your BOM</h2>
          <span className="muted small">{picks.length} parts</span>
        </div>
        <div className="card-body">
          {picks.length === 0 ? (
            <p className="muted small">Parts you add from the chat collect here.</p>
          ) : (
            <ul className="pc-picks">
              {picks.map((p) => (
                <li key={p.mpn}>
                  <div>
                    <strong>{p.mpn}</strong>
                    <span className="small muted">
                      {[p.manufacturer, p.ref].filter(Boolean).join(" · ")}
                    </span>
                  </div>
                  <input
                    type="number"
                    min={1}
                    aria-label={`Quantity of ${p.mpn}`}
                    value={p.qty}
                    onChange={(e) => {
                      const qty = Math.max(1, Math.round(Number(e.target.value) || 1));
                      setPicks((all) => all.map((x) => (x.mpn === p.mpn ? { ...x, qty } : x)));
                    }}
                  />
                  <button
                    className="btn-s danger"
                    aria-label={`Remove ${p.mpn}`}
                    onClick={() => setPicks((all) => all.filter((x) => x.mpn !== p.mpn))}
                  >
                    ×
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="pc-actions">
            <button className="btn" disabled={picks.length === 0} onClick={download}>
              Download BOM (CSV)
            </button>
            <Link className="link small" href="/dashboard/order">
              Upload it on New order to source and buy →
            </Link>
          </div>
        </div>
      </section>
    </div>
  );
}
