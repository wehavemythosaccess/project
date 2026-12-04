import { getCustomer, unauthorized } from "@/lib/account";
import { backendFailure } from "@/lib/api";
import { listRuns } from "@/lib/sourcer/server";

// The signed-in customer's sourcing runs, newest first: { runs }.
export async function GET() {
  const customer = await getCustomer();
  if (!customer) return unauthorized();
  try {
    return Response.json({ runs: await listRuns(customer.id) });
  } catch (error) {
    return backendFailure(error);
  }
}
