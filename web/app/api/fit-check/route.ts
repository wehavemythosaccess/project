// Checks whether a replacement part fits the customer's board (contract: web/lib/fit.ts).
//
// Each check gets its own Boat sandbox (boat.dev), started from an image that has KiCad
// (web/scripts/boat-image.mjs builds it). In the sandbox, web/lib/fitScript.ts lets KiCad read the
// pads and nets of the part from the board, fetches both datasheets and has a model on Verda
// compare them pin by pin. The sandbox is deleted afterwards: the board stays nowhere.
//
// Body: multipart form with `job` (FitJob as JSON) and either `board` (a .kicad_pcb or a zip with
// one) or `runId`: the board the customer uploaded for that sourcing run, as stored in run_boards
// (the components tab, which has no board in the browser).
// Signed-in customers only, at most CHECKS_PER_HOUR each: every check costs sandbox and model time.
//
// Before that the server looks both datasheets up by part number (web/lib/fitSheets.ts).
//
// Env: BOAT_API_KEY, VERDA_INFERENCE_API_KEY (or VERDA_INFERENCE_KEY); optional BOAT_SNAPSHOT (default "sourcery-kicad"),
// VERDA_INFERENCE_MODEL, VERDA_INFERENCE_BASE_URL, MOUSER_SEARCH_API_KEY, BRAVE_SEARCH_API_KEY (both for the datasheet lookup). Without the two keys the route answers 503.

import { getCustomer, unauthorized } from "@/lib/account";
import { BoatError, boatConfigured, createSandbox, deleteSandbox, runCommand, waitReady, writeFile } from "@/lib/boat";
import { db, ensureSchema, withinLimit } from "@/lib/db";
import { FIT_VERDICTS, type FitJob, type FitPart, type FitResult } from "@/lib/fit";
import { FIT_SCRIPT } from "@/lib/fitScript";
import { withSheets } from "@/lib/fitSheets";

export const maxDuration = 300;
const CHECKS_PER_HOUR = 20;
// Vercel functions take at most 4.5 MB per request body.
const MAX_BYTES = 4_400_000;
// The script's own budget; the rest of maxDuration is for starting and deleting the sandbox.
const SCRIPT_SECONDS = 130;
// Tried in this order: the first one the Verda project has enabled answers.
const MODELS = "deepseek-4-1-flash-1017,glm-5-4,kimi-k3-1-pro";

const RUN_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const fail = (error: string, status: number) => Response.json({ error }, { status });

const text = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined);

function part(raw: unknown): FitPart | null {
  if (!raw || typeof raw !== "object") return null;
  const p = raw as Record<string, unknown>;
  const mpn = text(p.mpn, 80);
  if (!mpn) return null;
  const urls = Array.isArray(p.urls)
    ? p.urls.filter((u): u is string => typeof u === "string" && /^https?:\/\//i.test(u) && u.length < 600).slice(0, 5)
    : [];
  return { mpn, manufacturer: text(p.manufacturer, 80), package: text(p.package, 80), urls };
}

function parseJob(raw: FormDataEntryValue | null): FitJob | null {
  if (typeof raw !== "string") return null;
  try {
    const job = JSON.parse(raw) as Record<string, unknown>;
    const refs = Array.isArray(job.refs) ? job.refs.filter((r): r is string => typeof r === "string" && /^[\w.+-]{1,24}$/.test(r)).slice(0, 40) : [];
    const original = part(job.original);
    const replacement = part(job.replacement);
    return refs.length && original && replacement ? { refs, original, replacement } : null;
  } catch {
    return null;
  }
}

/** The stored upload of the customer's run, when it is (or zips) a KiCad board. */
async function storedBoard(runId: string, userId: string): Promise<Blob | null> {
  if (!RUN_ID.test(runId)) return null;
  await ensureSchema();
  const [row] = await db()`
    select encode(file, 'base64') as data from run_boards
    where run_id = ${runId} and user_id = ${userId} and file is not null`;
  if (!row) return null;
  const data = Buffer.from(row.data as string, "base64");
  // A zip lists its file names in plain text; a placement CSV or Gerbers alone have no board.
  return data.includes(".kicad_pcb") || data.includes("(kicad_pcb") ? new Blob([data]) : null;
}

/** The script's answer: the JSON after the last FIT_RESULT marker on stdout. */
function parseResult(stdout: string): FitResult | null {
  const at = stdout.lastIndexOf("FIT_RESULT ");
  if (at < 0) return null;
  try {
    const r = JSON.parse(stdout.slice(at + 11).split("\n")[0]) as FitResult;
    return (FIT_VERDICTS as readonly string[]).includes(r.verdict) && typeof r.summary === "string" ? r : null;
  } catch {
    return null;
  }
}

export async function POST(request: Request) {
  const customer = await getCustomer();
  if (!customer) return unauthorized();
  if (Number(request.headers.get("content-length")) > MAX_BYTES) return fail("Send a board of up to 4.4 MB.", 413);
  // VERDA_INFERENCE_KEY is the name the 3D export already uses for a Verda inference key.
  const verdaKey = (process.env.VERDA_INFERENCE_API_KEY || process.env.VERDA_INFERENCE_KEY || "").trim();
  if (!boatConfigured || !verdaKey) return fail("The fit check is not configured.", 503);

  const form = await request.formData().catch(() => null);
  const runId = form?.get("runId");
  const job = parseJob(form?.get("job") ?? null);
  const board = typeof runId === "string" ? await storedBoard(runId, customer.id) : form?.get("board");
  if (typeof runId === "string" && !board) return fail("No KiCad board is stored for this run.", 404);
  if (!(board instanceof Blob) || board.size === 0 || !job) return fail("Send the board and the two parts to compare.", 400);
  if (board.size > MAX_BYTES) return fail("Send a board of up to 4.4 MB.", 413);
  if (!(await withinLimit(customer.id, "fit-check", CHECKS_PER_HOUR, 3_600_000))) {
    return fail(`At most ${CHECKS_PER_HOUR} fit checks per hour. Try again later.`, 429);
  }

  const started = Date.now();
  let sandbox = "";
  // While the sandbox starts, look both datasheets up by part number: the links a part comes with
  // are often distributor pages that refuse the sandbox.
  const sheets = Promise.all([withSheets(job.original), withSheets(job.replacement)]);
  try {
    sandbox = await createSandbox({ from: process.env.BOAT_SNAPSHOT?.trim() || "sourcery-kicad", ttlSeconds: 600, name: "fit-check" });
    await waitReady(sandbox);
    const [original, replacement] = await sheets;
    await Promise.all([
      writeFile(sandbox, { path: "fit/board.zip", content: Buffer.from(await board.arrayBuffer()).toString("base64"), encoding: "base64" }),
      writeFile(sandbox, { path: "fit/job.json", content: JSON.stringify({ ...job, original, replacement }) }),
      writeFile(sandbox, { path: "fit/check.py", content: FIT_SCRIPT }),
    ]);
    const run = await runCommand(sandbox, "python3 check.py", {
      cwd: "fit",
      timeoutSeconds: SCRIPT_SECONDS,
      env: {
        VERDA_KEY: verdaKey,
        VERDA_BASE: process.env.VERDA_INFERENCE_BASE_URL?.trim() || "https://inference.verda.com",
        VERDA_MODEL: process.env.VERDA_INFERENCE_MODEL?.trim() || MODELS,
      },
    });
    const result = parseResult(run.stdout ?? "");
    if (!result) {
      console.error("fit-check: no result", { exitCode: run.exitCode, timedOut: run.timedOut, stderr: (run.stderr ?? "").slice(-600) });
      return fail(run.timedOut ? "The check took too long. Try again." : "The check did not finish in the sandbox.", 502);
    }
    result.seconds = Math.round((Date.now() - started) / 100) / 10;
    return Response.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    const boat = e instanceof BoatError ? e : null;
    console.error("fit-check:", boat ? `${boat.status} ${boat.code} ${boat.message}` : e);
    if (boat?.status === 429) return fail("All sandboxes are busy. Try again in a minute.", 429);
    if (boat?.status === 404) return fail("The sandbox image for the fit check is missing.", 503);
    return fail("The sandbox for the fit check could not be reached.", 502);
  } finally {
    if (sandbox) await deleteSandbox(sandbox);
  }
}
