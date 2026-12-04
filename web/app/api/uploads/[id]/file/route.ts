import { getUploadFile, uploadError, uploadOwner } from "@/lib/uploadStore";

type Context = { params: Promise<{ id: string }> };

// The file of an upload (see ../route.ts), owner only; 404 for an upload without one.
export async function GET(_: Request, { params }: Context) {
  const owner = await uploadOwner();
  if (owner instanceof Response) return owner;
  const file = await getUploadFile(owner.id, (await params).id);
  if (!file) return uploadError("This upload has no stored file.", 404);
  return new Response(new Uint8Array(file.data), {
    headers: {
      "Content-Type": "application/octet-stream",
      // An ASCII fallback plus the exact name (RFC 6266): a header value must not carry other characters.
      "Content-Disposition": `attachment; filename="${file.name.replace(/[^\x20-\x7e]|["\\]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(file.name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`,
      "Cache-Control": "private, no-store",
    },
  });
}
