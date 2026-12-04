import "server-only";
import { getCustomer, unauthorized, type Customer } from "./account";
import { db, dbConfigured, ensureSchema } from "./db";
import { MAX_UPLOAD_STATE, type Upload, type UploadKind, type UploadMeta } from "./uploads";

// Every file a customer drops into the board or schematic tool (table `uploads`, lib/db.ts), with
// the page's state for it. Rows are always read and written for one owner; another owner's id
// behaves like an unknown one. The routes are app/api/uploads/**.

/** Uploads kept per customer and kind; an insert deletes the oldest beyond this. */
export const KEEP_PER_KIND = 50;
const LIST_LIMIT = 30;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUploadId = (id: string) => UUID.test(id);

const META = `id::text, kind, name, run_id, file_name, file is not null as has_file,
  coalesce(octet_length(file), 0)::int as file_size, created_at, updated_at`;

type Row = Record<string, unknown>;

const iso = (value: unknown) => (value instanceof Date ? value.toISOString() : new Date(String(value)).toISOString());

function toMeta(row: Row): UploadMeta {
  return {
    id: String(row.id),
    kind: row.kind as UploadKind,
    name: String(row.name),
    runId: (row.run_id as string | null) ?? null,
    fileName: (row.file_name as string | null) ?? null,
    hasFile: Boolean(row.has_file),
    fileSize: Number(row.file_size ?? 0),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

const toUpload = (row: Row): Upload => ({ ...toMeta(row), state: (row.state as Record<string, unknown>) ?? {} });

export async function listUploads(userId: string, kind?: UploadKind): Promise<UploadMeta[]> {
  await ensureSchema();
  const sql = db();
  const rows = await sql.query(
    `select ${META} from uploads where user_id = $1 and ($2::text is null or kind = $2)
     order by updated_at desc limit ${LIST_LIMIT}`,
    [userId, kind ?? null],
  );
  return rows.map(toMeta);
}

export async function getUpload(userId: string, id: string): Promise<Upload | null> {
  if (!isUploadId(id)) return null;
  await ensureSchema();
  const rows = await db().query(`select ${META}, state from uploads where id = $1 and user_id = $2`, [id, userId]);
  return rows[0] ? toUpload(rows[0]) : null;
}

export interface NewUpload {
  kind: UploadKind;
  name: string;
  state: Record<string, unknown>;
  file: { data: Buffer; name: string } | null;
}

export async function createUpload(userId: string, input: NewUpload): Promise<Upload> {
  await ensureSchema();
  const sql = db();
  const rows = await sql.query(
    `insert into uploads (user_id, kind, name, state, file, file_name)
     values ($1, $2, $3, $4::jsonb, decode($5, 'base64'), $6)
     returning ${META}, state`,
    [userId, input.kind, input.name, JSON.stringify(input.state), input.file?.data.toString("base64") ?? null, input.file?.name ?? null],
  );
  await sql`
    delete from uploads where user_id = ${userId} and kind = ${input.kind} and id not in (
      select id from uploads where user_id = ${userId} and kind = ${input.kind}
      order by updated_at desc, created_at desc limit ${KEEP_PER_KIND})`;
  return toUpload(rows[0]);
}

export async function getUploadFile(userId: string, id: string): Promise<{ data: Buffer; name: string } | null> {
  if (!isUploadId(id)) return null;
  await ensureSchema();
  const [row] = await db()`
    select encode(file, 'base64') as data, file_name from uploads
    where id = ${id} and user_id = ${userId} and file is not null`;
  if (!row) return null;
  return { data: Buffer.from(row.data as string, "base64"), name: (row.file_name as string | null) ?? "upload" };
}

export interface UploadChange {
  name?: string;
  runId?: string | null;
  /** Merged at the top level into the stored state; a key set to null is removed. */
  state?: Record<string, unknown>;
}

/**
 * Applies a change in one statement, so concurrent writers of different state keys keep each
 * other's keys. Answers the upload, null for an unknown id, or "too-large" when the merged state
 * would exceed MAX_UPLOAD_STATE (nothing is written then).
 */
export async function patchUpload(userId: string, id: string, change: UploadChange): Promise<Upload | null | "too-large"> {
  if (!isUploadId(id)) return null;
  await ensureSchema();
  const sql = db();
  const set: Record<string, unknown> = {};
  const remove: string[] = [];
  for (const [key, value] of Object.entries(change.state ?? {})) {
    if (value === null) remove.push(key);
    else set[key] = value;
  }
  const merged = `((state || $3::jsonb) - array(select jsonb_array_elements_text($4::jsonb)))`;
  const rows = await sql.query(
    `update uploads set
       state = ${merged},
       name = case when $5::boolean then $6 else name end,
       run_id = case when $7::boolean then $8 else run_id end,
       updated_at = now()
     where id = $1 and user_id = $2 and octet_length(${merged}::text) <= $9
     returning ${META}, state`,
    [
      id,
      userId,
      JSON.stringify(set),
      JSON.stringify(remove),
      change.name !== undefined,
      change.name ?? null,
      change.runId !== undefined,
      change.runId ?? null,
      MAX_UPLOAD_STATE,
    ],
  );
  if (rows[0]) return toUpload(rows[0]);
  const [exists] = await sql`select 1 from uploads where id = ${id} and user_id = ${userId}`;
  return exists ? "too-large" : null;
}

export async function deleteUpload(userId: string, id: string): Promise<boolean> {
  if (!isUploadId(id)) return false;
  await ensureSchema();
  const rows = await db()`delete from uploads where id = ${id} and user_id = ${userId} returning id`;
  return rows.length > 0;
}

// ---- route helpers -----------------------------------------------------------------------

/** Every /api/uploads response is per customer and changes often. */
export function noStore(response: Response): Response {
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}

export const uploadError = (error: string, status: number) => noStore(Response.json({ error }, { status }));
export const unknownUpload = () => uploadError("Unknown upload.", 404);

/** The signed-in customer, or the response to send instead (401, or 503 without a database). */
export async function uploadOwner(): Promise<Customer | Response> {
  const customer = await getCustomer();
  if (!customer) return noStore(unauthorized());
  if (!dbConfigured()) return uploadError("Uploads cannot be stored right now: no database is configured.", 503);
  return customer;
}
