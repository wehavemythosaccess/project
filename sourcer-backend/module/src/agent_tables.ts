// Tables behind the ordering MCP server (agent.ts, route /v1/database/sourcer/route/mcp).
// All private: they hold customer ids and key hashes. Only the module's own HTTP handlers read them.
// Orders themselves go into the public purchase_order tables (order_tables.ts).
import { table, t } from 'spacetimedb/server';

// An API key an agent sends as `Authorization: Bearer <key>`. The web app creates the key, shows it
// once and sends only its SHA-256 here. A key acts as the web customer (Clerk user id) who made it.
export const apiKey = table(
  { name: 'api_key' },
  {
    keyId: t.string().primaryKey(),
    hash: t.string().unique(), // hex SHA-256 of the key
    userId: t.string().index('btree'),
    userEmail: t.string(),
    userName: t.string(),
    name: t.string(), // label the customer chose
    prefix: t.string(), // first characters of the key, to tell keys apart
    createdAt: t.timestamp(),
    lastUsedAt: t.option(t.timestamp()),
    revokedAt: t.option(t.timestamp()),
  }
);

// A BOM an agent sent with source_bom: the sourcing run it queued and how agent lines map to run lines.
export const agentQuote = table(
  { name: 'agent_quote' },
  {
    quoteId: t.string().primaryKey(),
    userId: t.string().index('btree'),
    board: t.string(),
    runId: t.string(),
    linesJson: t.string(), // AgentLine[] (agent.ts), lineId = run line id
    createdAt: t.timestamp(),
  }
);

// Which customer placed an order through the MCP server. The order itself, its status and its lines
// are in purchase_order / purchase_order_line (order_tables.ts) like every other order; this row only
// adds the owner, the quote it came from and the Creem checkout link.
export const agentOrder = table(
  { name: 'agent_order' },
  {
    orderId: t.string().primaryKey(), // = purchase_order.id
    userId: t.string().index('btree'),
    quoteId: t.string(),
    checkoutUrl: t.option(t.string()),
    placedAt: t.timestamp(),
  }
);

export const agentTables = { apiKey, agentQuote, agentOrder };
