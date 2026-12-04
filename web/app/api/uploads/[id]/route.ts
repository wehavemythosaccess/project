import { deleteUpload, getUpload, noStore, patchUpload, unknownUpload, uploadError, uploadOwner, type UploadChange } from "@/lib/uploadStore";
import { MAX_UPLOAD_NAME } from "@/lib/uploads";

type Context = { params: Promise<{ id: string }> };

// One upload with its state, owner only; the file is at ./file.
export async function GET(_: Request, { params }: Context) {
  const owner = await uploadOwner();
  if (owner instanceof Response) return owner;
  const upload = await getUpload(owner.id, (await params).id);
  return upload ? noStore(Response.json({ upload })) : unknownUpload();
}

// JSON { name?, runId?, state? }. `state` keys are merged at the top level into the stored state,
// so writers of different keys keep each other's; a key set to null is removed.
export async function PATCH(request: Request, { params }: Context) {
  const owner = await uploadOwner();
  if (owner instanceof Response) return owner;
  const { id } = await params;
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== "object" || Array.isArray(body)) return uploadError("Send a JSON object.", 400);
  const change: UploadChange = {};
  if (body.name !== undefined) {
    const name = typeof body.name === "string" ? body.name.trim().slice(0, MAX_UPLOAD_NAME) : "";
    if (!name) return uploadError("An upload needs a name.", 400);
    change.name = name;
  }
  if (body.runId !== undefined) {
    if (body.runId !== null && (typeof body.runId !== "string" || !body.runId || body.runId.length > 200)) {
      return uploadError("runId must be a run id or null.", 400);
    }
    change.runId = body.runId;
  }
  if (body.state !== undefined) {
    if (!body.state || typeof body.state !== "object" || Array.isArray(body.state)) return uploadError("The state must be a JSON object.", 400);
    change.state = body.state as Record<string, unknown>;
  }
  const result = await patchUpload(owner.id, id, change);
  if (result === "too-large") return uploadError("The upload's state would be larger than 2 MB; nothing was saved.", 413);
  return result ? noStore(Response.json({ upload: result })) : unknownUpload();
}

export async function DELETE(_: Request, { params }: Context) {
  const owner = await uploadOwner();
  if (owner instanceof Response) return owner;
  return (await deleteUpload(owner.id, (await params).id)) ? noStore(Response.json({ ok: true })) : unknownUpload();
}
