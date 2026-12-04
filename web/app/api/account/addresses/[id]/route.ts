import { deleteAddress, getCustomer, listAddresses, makeDefault, unauthorized, updateAddress } from "@/lib/account";
import { checkAddress, hasErrors } from "@/lib/address";
import { dbConfigured } from "@/lib/db";

// One saved delivery address of the signed-in customer.
//   PATCH { address }        replaces its fields; 400 { error, fields } when invalid
//   PATCH { default: true }  makes it the address orders ship to and runs price delivery to
//   DELETE                   removes it; deleting the default promotes the oldest remaining one
// Each answers with the updated { addresses }, or 404 when the id is not the customer's.

type Params = { params: Promise<{ id: string }> };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const notFound = () => Response.json({ error: "No such address." }, { status: 404 });
const noDb = () => Response.json({ error: "Accounts are not stored on this deployment (DATABASE_URL)." }, { status: 503 });

export async function PATCH(request: Request, { params }: Params) {
  const customer = await getCustomer();
  if (!customer) return unauthorized();
  if (!dbConfigured()) return noDb();
  const { id } = await params;
  if (!UUID.test(id)) return notFound();
  const body = await request.json().catch(() => null);
  let found: boolean;
  if (body?.default === true) {
    found = await makeDefault(customer.id, id);
  } else {
    const { address, errors } = checkAddress(body?.address);
    if (hasErrors(errors)) return Response.json({ error: "Check the highlighted fields.", fields: errors }, { status: 400 });
    found = await updateAddress(customer.id, id, address);
  }
  return found ? Response.json({ addresses: await listAddresses(customer.id) }) : notFound();
}

export async function DELETE(_request: Request, { params }: Params) {
  const customer = await getCustomer();
  if (!customer) return unauthorized();
  if (!dbConfigured()) return noDb();
  const { id } = await params;
  if (!UUID.test(id) || !(await deleteAddress(customer.id, id))) return notFound();
  return Response.json({ addresses: await listAddresses(customer.id) });
}
