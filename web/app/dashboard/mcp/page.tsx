"use client";

import Link from "next/link";
import { Card, PageHead } from "@/components/workspace/ui";
import { SOURCER_DB, SOURCER_ROUTES } from "@/lib/config";
import { ConnectMenu } from "./connect";

// MCP setup: the Connect menu opens the user's AI agent with a setup prompt already filled in.
// The agent connects itself to the Sourcery MCP server (in the SpacetimeDB sourcing backend) and
// signs in through the dashboard (OAuth, Clerk). Connected agents, revocation and agent orders are
// on /dashboard/agents.

const MCP_URL = SOURCER_ROUTES ? `${SOURCER_ROUTES}/mcp` : null;

export default function McpSetup() {
  const url = MCP_URL ?? `https://<sourcer-host>/v1/database/${SOURCER_DB}/route/mcp`;

  return (
    <>
      <PageHead title="MCP setup" note="Pick your agent. It opens with a setup prompt and connects itself to Sourcery">
        <ConnectMenu url={url} />
      </PageHead>

      {!MCP_URL && (
        <Card title="Not connected on this deployment">
          <p className="muted">
            <code>NEXT_PUBLIC_SOURCER_URL</code> is not set, so the setup prompt has a placeholder URL.
          </p>
        </Card>
      )}

      <Card title="What happens">
        <ol className="mcp-steps">
          <li>
            <strong>Pick your agent under Connect Sourcery.</strong> It opens with the setup prompt filled in. Send it,
            and the agent adds the Sourcery server to its settings.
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
          Connected agents, and the orders they placed, are on the <Link href="/dashboard/agents">Agents</Link> page,
          where you can revoke one at any time.
        </p>
      </Card>
    </>
  );
}
