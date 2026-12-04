import { SOURCER_DB, SOURCER_URL } from "../config";
import { sourcerToken } from "./auth";
import { isFinished, type QueryRow, type Rates, type RunDoc } from "./doc";

export { sourcerConfigured } from "../config";

// Connection to the sourcing backend (SpacetimeDB module `sourcer`). A run is started with the
// `upload_bom_csv` reducer over a WebSocket, and its rows come back over a subscription on the
// same connection. Bindings and the document assembler are copies, see ./assemble.ts.

// The tables `assembleRunDoc` reads, all filtered by run id.
const TABLES = [
  "run",
  "run_request_line",
  "shard",
  "query",
  "line_stage",
  "bom_line",
  "prelim",
  "offer",
  "offer_check",
  "verdict",
  "alternative",
];
// A run in flight during a backend deploy stays `running` forever. Not counted while it is queued.
const IDLE_MS = 5 * 60_000;
// Rows of one stage arrive in bursts; build the document at most this often.
const THROTTLE_MS = 500;

interface Watched {
  onInsert(cb: () => void): void;
  onUpdate(cb: () => void): void;
  onDelete(cb: () => void): void;
}

/**
 * Starts a run for the CSV and yields its document each time its rows change, with the number
 * of runs queued or running before ours. Ends after the finished document, after IDLE_MS without
 * a row change while running, at `deadline` or on abort. Throws when the connection, the
 * subscription or the run start fails. Always disconnects; it never cancels the run: leaving the
 * page only stops watching, and `cancelRun` (./orders.ts) is for an explicit cancel.
 * Connects as the signed-in user; row-level security shows only that user's runs.
 *
 * `options.runId` names the run (default: a new id). A new run is delivered to
 * `options.destination` (ISO country). With `options.resume` it watches that existing run and
 * does not start one; when the backend has no such run it throws a `RunNotFoundError`.
 * The queue count comes from the public view `run_queue` (created_at and status of every run
 * queued or running, without ids or owners).
 */
export async function* watchRun(
  bomName: string,
  csv: string,
  deadline: number,
  signal: AbortSignal | undefined,
  options: { destination: string; runId?: string; resume?: boolean },
): AsyncGenerator<{ runId: string; doc: RunDoc; queueAhead: number; createdAt: number; queries: QueryRow[] }> {
  const [{ DbConnection }, { assembleRunDoc }] = await Promise.all([
    import("./module_bindings"),
    import("./assemble"),
  ]);
  const token = await sourcerToken();
  const runId = options.runId ?? crypto.randomUUID();
  let failure: Error | null = null;
  let changed = false;
  let lastChange = Date.now();
  let wake = () => {};
  const bump = () => {
    changed = true;
    lastChange = Date.now();
    wake();
  };
  const fail = (error: Error) => {
    failure ??= error;
    wake();
  };
  const wait = (ms: number) =>
    new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, ms);
      wake = () => {
        clearTimeout(timer);
        resolve();
      };
    });
  const onAbort = () => wake();
  signal?.addEventListener("abort", onAbort);

  let connected = false;
  const conn = DbConnection.builder()
    .withUri(SOURCER_URL!.replace(/^http/, "ws"))
    .withDatabaseName(SOURCER_DB)
    .withToken(token)
    .onConnect(() => {
      connected = true;
      wake();
    })
    .onConnectError((_ctx, error) => fail(error))
    .onDisconnect((_ctx, error) => fail(error ?? new Error("Sourcing connection closed")))
    .build();
  try {
    const step = async (ready: () => boolean, what: string) => {
      while (!ready() && !failure && !signal?.aborted) {
        if (Date.now() > deadline) throw new Error(`Sourcing backend timed out (${what})`);
        await wait(1000);
      }
      if (failure) throw failure;
    };
    await step(() => connected, "connect");
    if (signal?.aborted) return;

    const db = conn.db;
    const watched = [db.run, db.runRequestLine, db.shard, db.query, db.lineStage, db.bomLine, db.prelim, db.offer, db.offerCheck, db.verdict, db.alternative, db.runQueue];
    for (const table of watched as Watched[]) {
      table.onInsert(bump);
      table.onUpdate(bump);
      table.onDelete(bump);
    }
    let applied = false;
    conn
      .subscriptionBuilder()
      .onApplied(() => {
        applied = true;
        wake();
      })
      .onError((ctx) => fail(ctx.event ?? new Error("Sourcing subscription failed")))
      .subscribe(TABLES.map((t) => `SELECT * FROM ${t} WHERE run_id = '${runId}'`));
    await step(() => applied, "subscribe");
    if (signal?.aborted) return;
    // The queue ahead of us. Optional: without the view only the count is missing.
    conn
      .subscriptionBuilder()
      .onError((ctx) => console.warn("Sourcing queue subscription failed:", ctx.event))
      .subscribe(["SELECT * FROM run_queue"]);

    if (options.resume) {
      // The subscription is applied: the run's rows are in the cache, or it does not exist.
      if (!db.run.runId.find(runId)) throw new RunNotFoundError(runId);
      changed = true;
    } else {
      // One board, delivered to the customer's country.
      await conn.reducers.uploadBomCsv({ runId, bomName, csv, buildQty: 1, destination: options.destination });
    }
    lastChange = Date.now();

    let status = "queued";
    while (!signal?.aborted && Date.now() < deadline) {
      if (failure) throw failure;
      if (status !== "queued" && Date.now() - lastChange > IDLE_MS) {
        console.warn(`Sourcing run ${runId} has not changed for ${IDLE_MS / 60_000} minutes, giving up on it`);
        return;
      }
      if (changed) {
        changed = false;
        const run = db.run.runId.find(runId);
        if (run) {
          status = run.status;
          const mine = run.createdAt.toDate().getTime();
          // The view lists our run too, at our own created_at.
          let queueAhead = 0;
          for (const other of db.runQueue.iter()) if (other.createdAt.toDate().getTime() < mine) queueAhead++;
          const queries = [...db.query.iter()];
          const doc: RunDoc = assembleRunDoc({
            run,
            requestLines: [...db.runRequestLine.iter()],
            shards: [...db.shard.iter()],
            queries,
            lineStages: [...db.lineStage.iter()],
            lines: [...db.bomLine.iter()],
            prelims: [...db.prelim.iter()],
            offers: [...db.offer.iter()],
            checks: [...db.offerCheck.iter()],
            verdicts: [...db.verdict.iter()],
            alternatives: [...db.alternative.iter()],
          });
          yield { runId, doc, queueAhead, createdAt: mine, queries };
          if (isFinished(doc)) return;
        }
        await new Promise((resolve) => setTimeout(resolve, THROTTLE_MS));
        continue;
      }
      await wait(Math.min(status === "queued" ? 30_000 : IDLE_MS, Math.max(0, deadline - Date.now())) + 10);
    }
  } finally {
    signal?.removeEventListener("abort", onAbort);
    failure ??= new Error("closed by us"); // the disconnect callback must not count as a failure
    conn.disconnect();
  }
}

/** The backend has no run with this id (never started, or expired). */
export class RunNotFoundError extends Error {
  constructor(readonly runId: string) {
    super(`Sourcing run ${runId} not found`);
    this.name = "RunNotFoundError";
  }
}

/** Today's ECB reference rates as EUR per unit of currency, via our own /api/fx. */
export async function fetchRates(signal?: AbortSignal): Promise<Rates> {
  const res = await fetch("/api/fx", { signal });
  if (!res.ok) return {};
  return (await res.json()).eurPer ?? {};
}
