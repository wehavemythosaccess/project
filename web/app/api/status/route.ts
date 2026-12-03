import { connection } from "next/server";

// Reports which integrations are configured on this deployment. No secrets leave the server.

export async function GET() {
  await connection(); // read the environment per request, not at build time
  const configured = Boolean(process.env.CREEM_API_KEY && process.env.CREEM_PRODUCT_ID);
  const base = process.env.CREEM_API_BASE ?? "https://test-api.creem.io";
  return Response.json({
    creem: configured ? (base.includes("test-api") ? "test" : "live") : "off",
  });
}
