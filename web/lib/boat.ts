// Server only (reads the API key). Client for Boat sandboxes (https://docs.boat.dev/api/v1): a
// sandbox is a Linux machine in the cloud that we start per job, write files into, run one command
// in and delete. Plain fetch, so the web app needs no SDK.
//
// Env: BOAT_API_KEY (starts with boat_), optional BOAT_API_BASE.

const BASE = (process.env.BOAT_API_BASE || "https://boat.dev/api/v1").replace(/\/$/, "");
const KEY = process.env.BOAT_API_KEY?.trim() ?? "";
export const boatConfigured = KEY !== "";

export class BoatError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(message: string, status: number, code = "") {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function call<T>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}, timeoutMs = 90_000): Promise<T> {
  const send = () =>
    fetch(`${BASE}${path}`, {
      method,
      headers: { Authorization: `Bearer ${KEY}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  // A connection that never opened did not reach Boat, so sending again cannot run anything twice.
  const unopened = (e: unknown) => (e as { cause?: { code?: string } })?.cause?.code === "UND_ERR_CONNECT_TIMEOUT";
  const res = await send().catch((e) => (unopened(e) ? send() : Promise.reject(e)));
  const data = (await res.json().catch(() => null)) as (T & { ok?: boolean; code?: string; message?: string }) | null;
  if (!res.ok || !data || data.ok === false) {
    throw new BoatError(data?.message || `Boat answered ${res.status}.`, res.status, data?.code ?? "");
  }
  return data;
}

const READY = new Set(["ready", "idle", "running"]);
const DEAD = new Set(["error", "cancelled", "archived", "archiving"]);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface SandboxFile {
  path: string;
  content: string;
  encoding?: "utf8" | "base64";
}

/** Starts a sandbox, from a saved snapshot when `from` is given. It stops by itself after `ttlSeconds`. */
export async function createSandbox(opts: { from?: string; ttlSeconds: number; name?: string }): Promise<string> {
  const data = await call<{ sandbox: { id: string } }>("POST", "/sandboxes", opts, { "Idempotency-Key": crypto.randomUUID() });
  return data.sandbox.id;
}

/** Waits until the sandbox takes commands: mostly a few seconds, now and then over a minute. */
export async function waitReady(id: string, timeoutMs = 150_000): Promise<void> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const { sandbox } = await call<{ sandbox: { state: string } }>("GET", `/sandboxes/${id}`);
    if (READY.has(sandbox.state)) return;
    if (DEAD.has(sandbox.state)) throw new BoatError(`The sandbox ended up ${sandbox.state}.`, 502, sandbox.state);
    if (Date.now() > until) throw new BoatError("The sandbox did not start in time.", 504, "start_timeout");
    await sleep(1000);
  }
}

/** Writes a file of up to 5 MiB; a relative path is under /home/user. */
export async function writeFile(id: string, file: SandboxFile): Promise<void> {
  await call("PUT", `/sandboxes/${id}/files`, file);
}

export interface CommandResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

/** Runs a command and waits for it, at most 600 s. `env` is not kept in the sandbox's history. */
export async function runCommand(
  id: string,
  command: string,
  opts: { cwd?: string; env?: Record<string, string>; timeoutSeconds?: number; user?: string } = {},
): Promise<CommandResult> {
  const timeoutSeconds = opts.timeoutSeconds ?? 30;
  return call<CommandResult>("POST", `/sandboxes/${id}/commands`, { command, ...opts, timeoutSeconds }, {}, (timeoutSeconds + 75) * 1000);
}

/** Deletes the sandbox and its disk for good. Never throws: it is cleanup, and the sandbox stops by itself anyway. */
export async function deleteSandbox(id: string): Promise<void> {
  await call("DELETE", `/sandboxes/${id}`, undefined, { "X-Ascii-Confirm-Delete": id }, 20_000).catch(() => undefined);
}

/** Saves the sandbox's disk under a name that later sandboxes start from. Returns once it is usable. */
export async function saveSnapshot(id: string, name: string, timeoutMs = 600_000): Promise<void> {
  await call("POST", "/saved-snapshots", { sandboxId: id, name });
  const until = Date.now() + timeoutMs;
  for (;;) {
    await sleep(4000);
    const { snapshot } = await call<{ snapshot: { status: string; error?: string } }>("GET", `/saved-snapshots/${name}`);
    if (snapshot.status === "ready") return;
    if (snapshot.status === "failed") throw new BoatError(`Saving the snapshot failed: ${snapshot.error ?? "no reason given"}.`, 502);
    if (Date.now() > until) throw new BoatError("Saving the snapshot took too long.", 504);
  }
}
