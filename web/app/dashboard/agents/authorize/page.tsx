"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Card, PageHead } from "@/components/workspace/ui";

// OAuth consent for an agent (Codex, Claude Code, ...) that wants to use the Sourcery MCP server.
// The agent opens this page with an authorization request; the signed-in customer allows or denies.
// Allowing creates an API key for the agent, listed and revocable on /dashboard/agents.

type State =
  | { kind: "loading" }
  | { kind: "signin" }
  | { kind: "error"; message: string }
  | { kind: "ask"; client: string; redirectHost: string; user: string };

export default function Authorize() {
  const [state, setState] = useState<State>({ kind: "loading" });
  const [query, setQuery] = useState("");

  useEffect(() => {
    const search = window.location.search;
    setQuery(search.slice(1));
    fetch(`/api/oauth/authorize${search}`)
      .then(async (r) => {
        if (r.status === 401) return setState({ kind: "signin" });
        const body = await r.json();
        if (!r.ok) return setState({ kind: "error", message: body.error ?? "This request cannot be approved." });
        setState({ kind: "ask", ...body });
      })
      .catch(() => setState({ kind: "error", message: "The server could not be reached." }));
  }, []);

  const params = new URLSearchParams(query);
  const here = `/dashboard/agents/authorize?${query}`;

  return (
    <>
      <PageHead title="Connect an agent" note="An AI agent asks to use the Sourcery MCP server with your account" />
      {state.kind === "loading" && <p className="muted">Loading…</p>}
      {state.kind === "signin" && (
        <Card title="Sign in to continue">
          <div className="account-empty">
            <p className="muted">Sign in with the account the agent should order for.</p>
            <Link className="btn" href={`/sign-in?redirect_url=${encodeURIComponent(here)}`}>
              Sign in
            </Link>
          </div>
        </Card>
      )}
      {state.kind === "error" && (
        <Card title="This request cannot be approved">
          <p className="muted">{state.message}</p>
        </Card>
      )}
      {state.kind === "ask" && (
        <Card title={`Allow ${state.client} to order for you?`} note={`Signed in as ${state.user}`}>
          <ul className="mcp-consent">
            <li>Source bills of materials and read quotes</li>
            <li>Place orders on your account. You still pay each order yourself on the Creem checkout page.</li>
            <li>Read the orders it placed</li>
          </ul>
          <p className="muted small mcp-note">
            After you allow it, you return to <code>{state.redirectHost}</code>. {state.client} gets its own API key,
            listed on the <Link href="/dashboard/agents">Agents</Link> page, where you can revoke it at any time.
          </p>
          <form method="post" action="/api/oauth/authorize" className="mcp-consent-actions">
            {[...params.entries()].map(([k, v]) => (
              <input key={k} type="hidden" name={k} value={v} />
            ))}
            <button className="btn-s" name="decision" value="deny">
              Deny
            </button>
            <button className="btn" name="decision" value="allow">
              Allow
            </button>
          </form>
        </Card>
      )}
    </>
  );
}
