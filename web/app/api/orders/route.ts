import { getCustomer, getProfile, unauthorized } from "@/lib/account";
import { backendFailure } from "@/lib/api";
import { createOrder, getRun, listOrders } from "@/lib/sourcer/server";

// The signed-in customer's orders.
//   GET                                       { orders }, newest first, with lines and events
//   POST { runId, mode, picks?, board? }      a new order from one of the customer's runs, priced by
//                                             the sourcing backend; answers { order, unpriced }

const MODES = ["cheapest", "best", "fastest"];

export async function GET() {
  const customer = await getCustomer();
  if (!customer) return unauthorized();
  try {
    return Response.json({ orders: await listOrders(customer.id) });
  } catch (error) {
    return backendFailure(error);
  }
}

export async function POST(request: Request) {
  const customer = await getCustomer();
  if (!customer) return unauthorized();
  const body = await request.json().catch(() => null);
  const runId = typeof body?.runId === "string" ? body.runId : "";
  const mode = MODES.includes(body?.mode) ? body.mode : "";
  if (!runId || !mode) return Response.json({ error: "runId and mode are required." }, { status: 400 });
  const picks: Record<string, string> = {};
  for (const [line, mpn] of Object.entries(body?.picks ?? {})) if (typeof mpn === "string") picks[line] = mpn.slice(0, 120);
  try {
    const { run } = await getRun(runId);
    if (run.owner_id !== customer.id) return Response.json({ error: "No such run on this account." }, { status: 404 });
    const profile = await getProfile(customer.id);
    const created = await createOrder({
      userId: customer.id,
      runId,
      mode,
      picks,
      board: typeof body?.board === "string" ? body.board.slice(0, 200) : run.bom_name,
      destination: profile.country,
    });
    return Response.json(created);
  } catch (error) {
    return backendFailure(error);
  }
}
