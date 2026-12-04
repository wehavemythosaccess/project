"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Card, PageHead, Tag } from "@/components/workspace/ui";
import { eur } from "@/lib/format";
import type { AgentKey, AgentOrder } from "@/app/api/agents/route";

// Agents connected to the account: every key, whether an agent got it by signing in (OAuth,
// /dashboard/agents/authorize) or it was made by hand on /dashboard/mcp. Each one can be revoked
// here. Below them, the orders agents placed. Setup lives on /dashboard/mcp.

const when = (iso: string | null) =>
  iso ? new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(iso)) : "never";

// OAuth keys are named "<client> (OAuth)" by /api/oauth/token.
const OAUTH_SUFFIX = " (OAuth)";

type State = { configured: boolean; keys: AgentKey[]; orders: AgentOrder[] } | { problem: 401 | 500 } | null;

export default function Agents() {
  const [state, setState] = useState<State>(null);
  const [revoking, setRevoking] = useState<string | null>(null);

  const load = () =>
    fetch("/api/agents")
      .then(async (r) => (r.ok ? await r.json() : { problem: r.status === 401 ? 401 : 500 }))
      .then(setState)
      .catch(() => setState({ problem: 500 }));

  useEffect(() => {
    load();
  }, []);

  const revoke = async (k: AgentKey) => {
    if (!confirm(`Revoke "${k.name}"? The agent using it stops working at once.`)) return;
    setRevoking(k.id);
    try {
      await fetch(`/api/agents?id=${encodeURIComponent(k.id)}`, { method: "DELETE" });
      await load();
    } finally {
      setRevoking(null);
    }
  };

  return (
    <>
      <PageHead title="Agents" note="AI agents signed in to your account through the Sourcery MCP server" />

      <Card
        title="Connected agents"
        note="Each agent acts as your account and can place orders that you pay for. Revoke one and it stops working at once."
        action={
          <Link className="btn-s" href="/dashboard/mcp">
            Connect an agent
          </Link>
        }
      >
        {!state && <p className="muted">Loading…</p>}
        {state && "problem" in state && state.problem === 401 && (
          <div className="account-empty">
            <p className="muted">Sign in to see the agents connected to your account.</p>
            <Link className="btn" href="/sign-in?redirect_url=/dashboard/agents">
              Sign in
            </Link>
          </div>
        )}
        {state && "problem" in state && state.problem === 500 && (
          <p className="muted">The server could not read the database. Try again in a moment.</p>
        )}
        {state && "configured" in state && !state.configured && (
          <p className="muted">
            The MCP server is not connected on this deployment. It needs <code>NEXT_PUBLIC_SOURCER_URL</code> and{" "}
            <code>SOURCER_MCP_SECRET</code> here, and the same secret on the sourcing backend.
          </p>
        )}
        {state && "configured" in state && state.configured &&
          (state.keys.length > 0 ? (
            <ul className="integrations mcp-keys">
              {state.keys.map((k) => {
                const oauth = k.name.endsWith(OAUTH_SUFFIX);
                return (
                  <li key={k.id}>
                    <div>
                      <strong>{oauth ? k.name.slice(0, -OAUTH_SUFFIX.length) : k.name}</strong>
                      <p className="muted small">
                        {oauth ? "Signed in" : "API key"} · <code>{k.prefix}…</code> · connected {when(k.createdAt)} · last used {when(k.lastUsedAt)}
                      </p>
                    </div>
                    <button className="btn-s danger" disabled={revoking === k.id} onClick={() => revoke(k)}>
                      {revoking === k.id ? "Revoking…" : "Revoke"}
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="muted small mcp-note">
              No agents connected. <Link href="/dashboard/mcp">Set one up</Link> and it shows up here.
            </p>
          ))}
      </Card>

      {state && "orders" in state && state.orders.length > 0 && (
        <Card title="Orders placed by your agents" note="Paid once you complete the Creem checkout">
          <ul className="integrations mcp-keys">
            {state.orders.map((o) => (
              <li key={o.orderId}>
                <div>
                  <strong>{o.board}</strong>
                  <p className="muted small">
                    <code>{o.orderId}</code> · {o.mode} · {o.lineCount} lines · {when(o.placedAt)}
                  </p>
                </div>
                <div className="mcp-order-side">
                  <span>{eur(o.totalEur)}</span>
                  {o.paid ? (
                    <Tag kind="on">{o.status === "ordered" ? "Ordered" : "Paid"}</Tag>
                  ) : o.status === "failed" || o.status === "cancelled" ? (
                    <Tag kind="off">{o.status === "failed" ? "Failed" : "Cancelled"}</Tag>
                  ) : o.checkoutUrl ? (
                    <a className="btn-s" href={o.checkoutUrl} target="_blank" rel="noreferrer">
                      Pay
                    </a>
                  ) : (
                    <Tag kind="off">Demo, unpaid</Tag>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </>
  );
}
