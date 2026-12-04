import { createUpload, listUploads, noStore, uploadError, uploadOwner } from "@/lib/uploadStore";
import { FILE_TOO_LARGE, MAX_UPLOAD_FILE, MAX_UPLOAD_NAME, MAX_UPLOAD_STATE, UPLOAD_KINDS, type UploadKind } from "@/lib/uploads";

const isKind = (value: unknown): value is UploadKind => UPLOAD_KINDS.includes(value as UploadKind);

// The customer's uploads in the board and schematic tools (lib/uploadStore.ts), newest first,
// without their state or file. `?kind=board|schematic` narrows the list.
export async function GET(request: Request) {
  const owner = await uploadOwner();
  if (owner instanceof Response) return owner;
  const kind = new URL(request.url).searchParams.get("kind");
  if (kind !== null && !isKind(kind)) return uploadError("Unknown upload kind.", 400);
  return noStore(Response.json({ uploads: await listUploads(owner.id, kind ?? undefined) }));
}

// Multipart: `kind`, `name`, optional `state` (a JSON object) and an optional `file`.
export async function POST(request: Request) {
  const owner = await uploadOwner();
  if (owner instanceof Response) return owner;
  const form = await request.formData().catch(() => null);
  if (!form) return uploadError("Send the upload as multipart form data.", 400);
  const kind = form.get("kind");
  const rawName = form.get("name");
  const rawState = form.get("state");
  const file = form.get("file");
  if (!isKind(kind)) return uploadError("Unknown upload kind.", 400);
  const name = typeof rawName === "string" ? rawName.trim().slice(0, MAX_UPLOAD_NAME) : "";
  if (!name) return uploadError("An upload needs a name.", 400);
  let state: Record<string, unknown> = {};
  if (rawState !== null) {
    if (typeof rawState !== "string") return uploadError("The state must be JSON text.", 400);
    if (Buffer.byteLength(rawState) > MAX_UPLOAD_STATE) return uploadError("The upload's state is larger than 2 MB.", 413);
    try {
      state = JSON.parse(rawState);
    } catch {
      return uploadError("The state is not JSON.", 400);
    }
    if (!state || typeof state !== "object" || Array.isArray(state)) return uploadError("The state must be a JSON object.", 400);
  }
  let stored: { data: Buffer; name: string } | null = null;
  if (file instanceof Blob && file.size > 0) {
    if (file.size > MAX_UPLOAD_FILE) return uploadError(FILE_TOO_LARGE, 413);
    const fileName = (file instanceof File && file.name ? file.name : name).slice(0, MAX_UPLOAD_NAME);
    stored = { data: Buffer.from(await file.arrayBuffer()), name: fileName };
  }
  const upload = await createUpload(owner.id, { kind, name, state, file: stored });
  return noStore(Response.json({ upload }));
}
