// Client-safe types and fetch helpers for /api/uploads: every file a customer drops into the
// board or schematic tool, stored server-side from the moment it is dropped (lib/uploadStore.ts).
// The helpers never throw, except createUpload, whose error carries the server's reason.

export type UploadKind = "board" | "schematic";

export const UPLOAD_KINDS: readonly UploadKind[] = ["board", "schematic"];

export interface UploadMeta {
  id: string;
  kind: UploadKind;
  name: string;
  runId: string | null;
  fileName: string | null;
  hasFile: boolean;
  /** Bytes of the stored file, 0 without one. */
  fileSize: number;
  createdAt: string;
  updatedAt: string;
}

export interface Upload<S = Record<string, unknown>> extends UploadMeta {
  state: S;
}

/** Below Vercel's 4.5 MB request limit. */
export const MAX_UPLOAD_FILE = 4 * 1024 * 1024;
/** The serialised state, on create and after a merge. */
export const MAX_UPLOAD_STATE = 2 * 1024 * 1024;
export const MAX_UPLOAD_NAME = 200;

export const FILE_TOO_LARGE = `The file is larger than ${MAX_UPLOAD_FILE / 1024 / 1024} MB, the most we can store for an upload.`;

/** `state` keys replace the stored keys of the same name; a key set to null is removed. */
export interface UploadPatch {
  name?: string;
  runId?: string | null;
  state?: Record<string, unknown>;
}

const json = async <T>(response: Response): Promise<T | undefined> =>
  response.ok ? ((await response.json().catch(() => undefined)) as T | undefined) : undefined;

const path = (id: string) => `/api/uploads/${encodeURIComponent(id)}`;

export async function listUploads(kind?: UploadKind): Promise<UploadMeta[]> {
  try {
    const query = kind ? `?kind=${kind}` : "";
    const body = await json<{ uploads: UploadMeta[] }>(await fetch(`/api/uploads${query}`, { cache: "no-store" }));
    return body?.uploads ?? [];
  } catch {
    return [];
  }
}

/** Throws an Error with the server's message (too large, not signed in, ...) when it is refused. */
export async function createUpload<S extends Record<string, unknown> = Record<string, unknown>>(
  kind: UploadKind,
  name: string,
  state: S,
  file?: File | Blob,
): Promise<Upload<S>> {
  if (file && file.size > MAX_UPLOAD_FILE) throw new Error(FILE_TOO_LARGE);
  const form = new FormData();
  form.set("kind", kind);
  form.set("name", name);
  form.set("state", JSON.stringify(state ?? {}));
  if (file) form.set("file", file, file instanceof File ? file.name : name);
  let response: Response;
  try {
    response = await fetch("/api/uploads", { method: "POST", body: form });
  } catch {
    throw new Error("The upload could not reach the server. Check the connection and try again.");
  }
  const body = (await response.json().catch(() => undefined)) as { upload?: Upload<S>; error?: string } | undefined;
  if (!response.ok || !body?.upload) {
    if (response.status === 413) throw new Error(body?.error ?? FILE_TOO_LARGE);
    throw new Error(body?.error ?? `The upload was refused (HTTP ${response.status}).`);
  }
  return body.upload;
}

export async function getUpload<S = Record<string, unknown>>(id: string): Promise<Upload<S> | undefined> {
  try {
    const body = await json<{ upload: Upload<S> }>(await fetch(path(id), { cache: "no-store" }));
    return body?.upload;
  } catch {
    return undefined;
  }
}

/** The stored file under its stored name, or undefined without one. */
export async function getUploadFile(id: string): Promise<File | undefined> {
  try {
    const response = await fetch(`${path(id)}/file`, { cache: "no-store" });
    if (!response.ok) return undefined;
    const blob = await response.blob();
    const disposition = response.headers.get("content-disposition") ?? "";
    const exact = /filename\*=UTF-8''([^;]+)/i.exec(disposition)?.[1];
    let name = /filename="([^"]*)"/.exec(disposition)?.[1] || "upload";
    if (exact) {
      try {
        name = decodeURIComponent(exact);
      } catch {}
    }
    return new File([blob], name, { type: blob.type || "application/octet-stream" });
  } catch {
    return undefined;
  }
}

export async function patchUpload<S = Record<string, unknown>>(id: string, patch: UploadPatch): Promise<Upload<S> | undefined> {
  try {
    const response = await fetch(path(id), {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    });
    return (await json<{ upload: Upload<S> }>(response))?.upload;
  } catch {
    return undefined;
  }
}

export async function deleteUpload(id: string): Promise<boolean> {
  try {
    const response = await fetch(path(id), { method: "DELETE" });
    return response.ok;
  } catch {
    return false;
  }
}

export interface DebouncedStatePatch {
  /** Queues top-level state keys; later calls override earlier ones for the same key. */
  patch(state: Record<string, unknown>): void;
  /** Sends what is queued now and resolves once every PATCH sent so far has finished. */
  flush(): Promise<void>;
  /** Drops what is queued without sending it. */
  cancel(): void;
}

/**
 * Coalesces successive top-level state patches of one upload into a single PATCH, sent `delayMs`
 * after the last call. PATCHes go out one after another, so the stored state follows call order.
 */
export function debouncedStatePatch(id: string, delayMs = 800): DebouncedStatePatch {
  let pending: Record<string, unknown> | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let inflight: Promise<unknown> = Promise.resolve();

  const send = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    if (pending) {
      const state = pending;
      pending = null;
      inflight = inflight.then(() => patchUpload(id, { state }));
    }
    return inflight;
  };

  return {
    patch(state) {
      pending = { ...pending, ...state };
      if (timer) clearTimeout(timer);
      timer = setTimeout(send, delayMs);
    },
    flush: () => send().then(() => undefined),
    cancel() {
      if (timer) clearTimeout(timer);
      timer = null;
      pending = null;
    },
  };
}
