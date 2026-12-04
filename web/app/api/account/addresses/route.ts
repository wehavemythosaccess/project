import { addAddress, getCustomer, listAddresses, unauthorized } from "@/lib/account";
import { checkAddress, hasErrors } from "@/lib/address";
import { dbConfigured } from "@/lib/db";

// The signed-in customer's saved delivery addresses.
//   GET                  { addresses }   default first
//   POST { address }     adds one (the first becomes the default); 400 { error, fields } when invalid

const noDb = () => Response.json({ error: "Accounts are not stored on this deployment (DATABASE_URL)." }, { status: 503 });

export async function GET() {
  const customer = await getCustomer();
  if (!customer) return unauthorized();
  return Response.json({ addresses: await listAddresses(customer.id) });
}

export async function POST(request: Request) {
  const customer = await getCustomer();
  if (!customer) return unauthorized();
  if (!dbConfigured()) return noDb();
  const { address, errors } = checkAddress((await request.json().catch(() => null))?.address);
  if (hasErrors(errors)) return Response.json({ error: "Check the highlighted fields.", fields: errors }, { status: 400 });
  if ((await listAddresses(customer.id)).length >= 20) return Response.json({ error: "Up to 20 addresses." }, { status: 400 });
  await addAddress(customer.id, address);
  return Response.json({ addresses: await listAddresses(customer.id) });
}
