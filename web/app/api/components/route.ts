import { getCustomer, unauthorized } from "@/lib/account";
import { backendFailure } from "@/lib/api";
import { listComponents } from "@/lib/components";

// Every component the signed-in customer has sourced, one row per part across their finished runs:
// { components: ComponentRow[], runs, skipped } (lib/components.ts). `skipped`: older runs not read.
export const maxDuration = 60;

export async function GET() {
  const customer = await getCustomer();
  if (!customer) return unauthorized();
  try {
    return Response.json(await listComponents(customer.id), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return backendFailure(error);
  }
}
