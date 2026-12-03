"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Card, PageHead } from "@/components/dashboard/ui";

// MCP setup: a prompt to paste into an AI agent, which then connects itself to the Sourcery MCP
// server (in the SpacetimeDB sourcing backend) and signs in through the dashboard (OAuth, Clerk).
// Keys, revocation and agent orders are on /dashboard/agents.

const BASE = process.env.NEXT_PUBLIC_SOURCER_URL?.replace(/\/$/, "");
const DB = process.env.NEXT_PUBLIC_SOURCER_DB || "sourcer";
const MCP_URL = BASE ? `${BASE}/v1/database/${DB}/route/mcp` : null;

type Agent = "codex" | "claude-code" | "cursor" | "other";
const AGENTS: [Agent, string][] = [
  ["codex", "Codex"],
  ["claude-code", "Claude Code"],
  ["cursor", "Cursor"],
  ["other", "Other agent"],
];

const USAGE = `How to use Sourcery once it is connected:
- Send my bill of materials with source_bom (part number or value, package for passives, total quantity).
- Sourcing takes a few minutes: call get_quote about once a minute until its status is "ready".
- Show me the total for each plan (cheapest, best, fastest) and the lines that are unavailable.
- Only call place_order after I have confirmed a plan. It returns a checkout link: give it to me, I pay there myself.
- list_orders and get_order show my orders and whether they are paid.`;

function prompt(agent: Agent, url: string, origin: string): string {
  const intro = "Set up the Sourcery MCP server so you can source and order PCB parts for me.";
  switch (agent) {
    case "codex":
      return `${intro}

1. Run: codex mcp add sourcery --url ${url}
2. Run: codex mcp login sourcery
   It opens a Sourcery sign-in page in my browser. Tell me to sign in and click Allow, then wait until the command prints "Successfully logged in".
3. Run: codex mcp list and check that sourcery shows Auth "OAuth".
4. Tell me it is ready. The Sourcery tools are available in a new Codex session.

${USAGE}`;
    case "claude-code":
      return `${intro}

1. Run: claude mcp add --transport http --scope user sourcery ${url}
2. Tell me to type /mcp in Claude Code, pick "sourcery" and choose Authenticate. My browser opens a Sourcery sign-in page where I sign in and click Allow.
3. After I say it is done, run: claude mcp list and check that sourcery is connected.
4. Tell me it is ready.

${USAGE}`;
    case "cursor":
      return `${intro}

1. Open ~/.cursor/mcp.json (create it if it does not exist) and add this server under "mcpServers", keeping every server that is already there:
   "sourcery": { "url": "${url}" }
2. Tell me to open Cursor Settings → MCP, find sourcery and click its login button. My browser opens a Sourcery sign-in page where I sign in and click Allow.
3. After I say it is done, check that the sourcery tools are listed.

${USAGE}`;
    case "other":
      return `${intro}

Add a remote MCP server with these settings:
- Name: sourcery
- Transport: Streamable HTTP
- URL: ${url}
- Authentication: OAuth. The server advertises its sign-in (RFC 9728); when the browser opens, tell me to sign in to Sourcery and click Allow.
If your client cannot do OAuth, ask me for an API key from ${origin}/dashboard/agents and send it as the header "Authorization: Bearer <key>".

Then check that the tools source_bom, get_quote, place_order, list_orders and get_order are available and tell me it is ready.

${USAGE}`;
  }
}

function Copy({ text, label = "Copy" }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      className="btn"
      onClick={() => {
        navigator.clipboard?.writeText(text).then(() => {
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        });
      }}
    >
      {done ? "Copied" : label}
    </button>
  );
}

export default function McpSetup() {
  const [agent, setAgent] = useState<Agent>("codex");
  const [origin, setOrigin] = useState("");
  useEffect(() => setOrigin(window.location.origin), []);

  const url = MCP_URL ?? "https://<sourcer-host>/v1/database/sourcer/route/mcp";
  const text = prompt(agent, url, origin);

  return (
    <>
      <PageHead title="MCP setup" note="Copy one prompt into your AI agent and it connects itself to Sourcery" />

      {!MCP_URL && (
        <Card title="Not connected on this deployment">
          <p className="muted">
            <code>NEXT_PUBLIC_SOURCER_URL</code> is not set, so the prompt below has a placeholder URL.
          </p>
        </Card>
      )}

      <Card
        title="Setup prompt"
        note="Paste it into a new chat with your agent"
        action={
          <div className="seg" role="tablist">
            {AGENTS.map(([id, label]) => (
              <button key={id} role="tab" aria-selected={agent === id} onClick={() => setAgent(id)}>
                {label}
              </button>
            ))}
          </div>
        }
      >
        <pre className="mcp-prompt mcp-setup-prompt">{text}</pre>
        <div className="mcp-setup-actions">
          <Copy text={text} label="Copy prompt" />
        </div>
      </Card>

      <Card title="What happens">
        <ol className="mcp-steps">
          <li>
            <strong>Paste the prompt.</strong> The agent adds the Sourcery server to its settings.
          </li>
          <li>
            <strong>Sign in when your browser opens.</strong> Sign in to Sourcery and click Allow. The agent gets its own
            key; no key to copy.
          </li>
          <li>
            <strong>Ask it to order.</strong> For example: &quot;Source the BOM in bom.csv for 10 boards with Sourcery and
            show me the totals.&quot; It places an order only after you confirm, and you pay each order yourself.
          </li>
        </ol>
        <p className="muted small mcp-note">
          Keys your agents got, and the orders they placed, are on the <Link href="/dashboard/agents">Agents</Link> page,
          where you can revoke a key at any time.
        </p>
      </Card>

      <Card title="Server">
        <div className="mcp-url">
          <code>{url}</code>
          <button className="btn-s" onClick={() => navigator.clipboard?.writeText(url)}>
            Copy URL
          </button>
        </div>
      </Card>
    </>
  );
}
