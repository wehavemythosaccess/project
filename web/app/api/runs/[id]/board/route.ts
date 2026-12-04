import { getCustomer, unauthorized } from "@/lib/account";
import { db, ensureSchema } from "@/lib/db";
import { getRun } from "@/lib/sourcer/server";

type Context = { params: Promise<{ id: string }> };

const RUN_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Below Vercel's 4.5 MB request limit; a larger board is stored without its file (parts as boxes). */
const MAX_FILE = 4 * 1024 * 1024;
const MAX_SESSION = 2 * 1024 * 1024;

const unknown = () => Response.json({ error: "Unknown run." }, { status: 404 });

// The board of a sourcing run: the order page stores it when the run starts, so the run opens
// with its board on any device. Owner only. GET answers { session, hasFile }; the file is at ./file.
// A run without a stored board (an agent's, or one from before) gets its lines from the backend's
// run document: no placements, so no board drawing, but its offers and its order work.
export async function GET(_: Request, { params }: Context) {
  const customer = await getCustomer();
  if (!customer) return unauthorized();
  const { id } = await params;
  if (!RUN_ID.test(id)) return unknown();
  await ensureSchema();
  const [row] = await db()`
    select session, file is not null as has_file from run_boards where run_id = ${id} and user_id = ${customer.id}`;
  if (row) return Response.json({ session: row.session, hasFile: row.has_file });
  const fromRun = await getRun(id).catch(() => null);
  if (!fromRun?.doc || fromRun.run.owner_id !== customer.id) return unknown();
  const session = {
    id,
    name: fromRun.run.bom_name || "Sourcing run",
    createdAt: Date.parse(fromRun.run.created_at) || Date.now(),
    bomFile: "",
    // The backend's part term is the line's value: termOf(val, "", "") === val.
    lines: fromRun.doc.lines.map((l) => ({ id: `run-${l.line_id}`, val: l.mpn, pkg: "", category: "", refs: [], qty: l.need_qty })),
    mode: "best",
    status: fromRun.run.status,
    placements: [],
  };
  return Response.json({ session, hasFile: false });
}

// Multipart: `session` (the OrderSession as JSON) and an optional `file`. The first write wins.
export async function PUT(request: Request, { params }: Context) {
  const customer = await getCustomer();
  if (!customer) return unauthorized();
  const { id } = await params;
  if (!RUN_ID.test(id)) return unknown();
  const form = await request.formData().catch(() => null);
  const raw = form?.get("session");
  const file = form?.get("file");
  if (typeof raw !== "string" || raw.length > MAX_SESSION) return Response.json({ error: "A run board needs its session." }, { status: 400 });
  let session: Record<string, unknown>;
  try {
    session = JSON.parse(raw);
  } catch {
    return Response.json({ error: "The session is not JSON." }, { status: 400 });
  }
  if (!session || typeof session !== "object" || !Array.isArray(session.lines) || typeof session.name !== "string") {
    return Response.json({ error: "The session needs a name and lines." }, { status: 400 });
  }
  const blob = file instanceof Blob && file.size > 0 && file.size <= MAX_FILE ? file : null;
  const data = blob ? Buffer.from(await blob.arrayBuffer()).toString("base64") : null;
  const fileName = blob instanceof File ? blob.name.slice(0, 200) : null;
  await ensureSchema();
  await db()`
    insert into run_boards (run_id, user_id, session, file, file_name)
    values (${id}, ${customer.id}, ${JSON.stringify({ ...session, id })}::jsonb,
            decode(${data}, 'base64'), ${fileName})
    on conflict (run_id) do nothing`;
  return Response.json({ ok: true, file: Boolean(blob) });
}
