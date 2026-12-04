import { requireAdmin } from "@/lib/account";
import { isConfigured as creemConfigured, isTestMode } from "@/lib/creem";
import { db, dbConfigured } from "@/lib/db";
import { backendConfigured, getOps } from "@/lib/sourcer/server";
import { marginPct, promoCodes } from "@/lib/config";

// Admin: the real state of every integration on this deployment. Nothing secret leaves the server.
//   { checks: [{ name, state: "on" | "off" | "error" | "test", detail }], workers: integration_status rows }

type State = "on" | "off" | "error" | "test";
interface Check {
  name: string;
  state: State;
  detail: string;
}

export async function GET() {
  const admin = await requireAdmin();
  if (admin instanceof Response) return admin;
  const checks: Check[] = [];
  const add = (name: string, state: State, detail: string) => checks.push({ name, state, detail });

  if (!creemConfigured()) add("Creem payments", "off", "CREEM_API_KEY is not set: orders cannot be paid.");
  else add("Creem payments", isTestMode() ? "test" : "on", isTestMode() ? "Test API: no real money moves." : "Live API.");
  add("Creem webhook", process.env.CREEM_WEBHOOK_SECRET ? "on" : "off", process.env.CREEM_WEBHOOK_SECRET ? "Signed deliveries are accepted at /api/webhooks/creem." : "CREEM_WEBHOOK_SECRET is not set: payments are never confirmed.");
  add("Monitoring plan", process.env.CREEM_PLAN_PRODUCT_ID ? "on" : creemConfigured() ? "on" : "off", process.env.CREEM_PLAN_PRODUCT_ID ? "CREEM_PLAN_PRODUCT_ID is set." : "Product is looked up or created by name on first use.");
  const codes = Object.keys(promoCodes());
  add("Promo codes", codes.length ? "on" : "off", codes.length ? codes.join(", ") : "SOURCERY_PROMO_CODES is empty: no discounts.");
  add("Margin", "on", `${marginPct()} % on the Mouser cart (SOURCERY_MARGIN_PCT).`);

  const search = Boolean(process.env.MOUSER_SEARCH_API_KEY);
  const order = Boolean(process.env.MOUSER_ORDER_API_KEY);
  add("Mouser search", search ? "on" : "off", search ? "Part numbers are looked up at Mouser." : "MOUSER_SEARCH_API_KEY is not set: only lines with a Mouser order number go into the cart.");
  add(
    "Mouser orders",
    !order ? "off" : process.env.MOUSER_SUBMIT_ORDERS === "true" ? "on" : "test",
    !order
      ? "MOUSER_ORDER_API_KEY is not set: carts are mocks and nothing is ordered."
      : process.env.MOUSER_SUBMIT_ORDERS === "true"
        ? `Paid orders up to ${process.env.MOUSER_MAX_ORDER_EUR ?? 50} EUR are submitted automatically.`
        : "Orders are previewed only (MOUSER_SUBMIT_ORDERS is not true); the team submits them.",
  );

  if (!dbConfigured()) add("Account database", "off", "DATABASE_URL is not set: boards, profiles and plans are not stored.");
  else {
    try {
      await db()`select 1`;
      add("Account database", "on", "Neon Postgres answers.");
    } catch (error) {
      add("Account database", "error", error instanceof Error ? error.message : "Postgres did not answer.");
    }
  }

  let workers: { name: string; state: string; detail: string; checked_at: string }[] = [];
  if (!backendConfigured()) add("Sourcing backend", "off", "NEXT_PUBLIC_SOURCER_URL or SOURCER_MCP_SECRET is not set.");
  else {
    try {
      workers = (await getOps()).integrations;
      add("Sourcing backend", "on", "The module answers its web routes.");
    } catch (error) {
      add("Sourcing backend", "error", error instanceof Error ? error.message : "Unreachable.");
    }
  }
  const glb = Boolean(process.env.VERDA_PCB_EXPORT_URL && process.env.VERDA_INFERENCE_KEY);
  add("3D export", glb ? "on" : "off", glb ? "KiCad boards get a 3D model (12 exports per customer and hour)." : "VERDA_PCB_EXPORT_URL or VERDA_INFERENCE_KEY is not set.");
  add("Admins", "on", `${(process.env.ADMIN_EMAILS ?? "").split(",").filter((e) => e.trim()).length} emails in ADMIN_EMAILS.`);
  return Response.json({ checks, workers });
}
