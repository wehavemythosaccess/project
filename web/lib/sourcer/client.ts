import { SOURCER_DB, SOURCER_URL } from "../config";
import { DEMO } from "../demo";
import { sourcerToken } from "./auth";
import { altsPending, isFinished, type QueryRow, type Rates, type RunDoc } from "./doc";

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
  "alt_request",
];
// A run in flight during a backend deploy stays `running` forever. Not counted while it is queued.
const IDLE_MS = 5 * 60_000;
// Rows of one stage arrive in bursts; build the document at most this often.
const THROTTLE_MS = 500;
// The SDK only reconnects a connection that once stood; the first connect is retried here.
const CONNECT_ATTEMPTS = 4;
// A dropped connection is reconnected by the SDK with backoff; longer offline counts as unreachable.
const OFFLINE_MS = 2 * 60_000;
// Errors of a reducer call that never reached the backend, or whose result got lost with the socket.
const CALL_LOST = new Set(["UnknownCallResultError", "DisconnectedError"]);

interface Watched {
  onInsert(cb: () => void): void;
  onUpdate(cb: () => void): void;
  onDelete(cb: () => void): void;
}

/** Boards per run: a whole number from 1 to MAX_BOARDS, else 1. */
export const MAX_BOARDS = 100_000;
export const boardCount = (n: number | undefined) =>
  n !== undefined && Number.isInteger(n) && n >= 1 && n <= MAX_BOARDS ? n : 1;

/**
 * Starts a run for the CSV and yields its document each time its rows change, with the number
 * of runs queued or running before ours. Ends after the finished document, after IDLE_MS without
 * a row change while running, at `deadline` or on abort. Throws when the connection, the
 * subscription or the run start fails. Always disconnects; it never cancels the run: leaving the
 * page only stops watching, and `cancelRun` (./orders.ts) is for an explicit cancel.
 * Connects as the signed-in user; row-level security shows only that user's runs.
 *
 * A dropped connection is reconnected with backoff and a fresh session token, and the
 * subscriptions are replayed; `options.onReconnecting` is called when it drops. It throws only
 * after the first connect failed CONNECT_ATTEMPTS times or the connection stayed down OFFLINE_MS.
 * When the drop swallowed the run start, the start is sent again: the backend rejects a second
 * run with the same id, so this never starts a run twice.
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
  options: { destination: string; buildQty?: number; runId?: string; resume?: boolean; onReconnecting?: () => void },
): AsyncGenerator<{ runId: string; doc: RunDoc; queueAhead: number; createdAt: number; queries: QueryRow[] }> {
  if (DEMO) {
    // The demo deployment (lib/demo.ts) plays the recorded document of the run.
    const runId = options.runId ?? "";
    const res = await fetch(`/demo/runs/${encodeURIComponent(runId)}.json`, { signal });
    if (!res.ok) throw new RunNotFoundError(runId);
    const doc = (await res.json()) as RunDoc;
    yield { runId, doc, queueAhead: 0, createdAt: Date.parse((doc.run as { created_at?: string }).created_at ?? "") || Date.now(), queries: [] };
    return;
  }
  const [{ DbConnection }, { assembleRunDoc }] = await Promise.all([
    import("./module_bindings"),
    import("./assemble"),
  ]);
  const runId = options.runId ?? crypto.randomUUID();
  let failure: Error | null = null;
  let changed = false;
  let lastChange = Date.now();
  let connected = false;
  let offlineSince: number | null = null; // set while the SDK reconnects
  let applied = false; // the run subscription is applied on the current socket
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

  const step = async (ready: () => boolean, what: string) => {
    while (!ready() && !failure && !signal?.aborted) {
      if (Date.now() > deadline) throw new Error(`Sourcing backend timed out (${what})`);
      if (offlineSince !== null && Date.now() - offlineSince > OFFLINE_MS) throw new Error("Sourcing connection lost");
      await wait(1000);
    }
    if (failure) throw failure;
  };

  // Callbacks of a connection given up on must not touch the next one.
  let generation = 0;
  const open = async () => {
    const gen = ++generation;
    const mine = (cb: () => void) => () => gen === generation && cb();
    const token = await sourcerToken();
    const builder = DbConnection.builder()
      .withUri(SOURCER_URL!.replace(/^http/, "ws"))
      .withDatabaseName(SOURCER_DB)
      .withToken(token)
      .withAutomaticReconnect()
      .onConnect(mine(() => {
        connected = true;
        wake();
      }))
      // With a next attempt the SDK retries on its own; without one the connection is over.
      .onConnectError((_ctx, error, next) => mine(() => next === undefined && fail(error))())
      .onDisconnect((_ctx, error, next) =>
        mine(() => {
          if (next === undefined) return fail(error ?? new Error("Sourcing connection closed"));
          if (offlineSince === null) options.onReconnecting?.();
          offlineSince ??= Date.now();
          applied = false;
          wake();
        })(),
      )
      .onAutomaticReconnect(mine(() => {
        offlineSince = null;
        wake();
      }));
    // Clerk session tokens live about a minute: every reconnect needs a fresh one.
    if (token) builder.withTokenProvider(async () => (await sourcerToken()) ?? token);
    return builder.build();
  };

  let conn = await open();
  try {
    for (let attempt = 1; ; attempt++) {
      try {
        await step(() => connected, "connect");
        break;
      } catch (error) {
        if (attempt >= CONNECT_ATTEMPTS || signal?.aborted || Date.now() > deadline) throw error;
        console.warn(`Sourcing connect failed (attempt ${attempt} of ${CONNECT_ATTEMPTS}), retrying:`, error);
        generation++; // disconnect() reports synchronously: mute the old connection first
        conn.disconnect();
        failure = null;
        await wait(1000 * 2 ** (attempt - 1));
        conn = await open();
      }
    }
    if (signal?.aborted) return;

    const db = conn.db;
    const watched = [db.run, db.runRequestLine, db.shard, db.query, db.lineStage, db.bomLine, db.prelim, db.offer, db.offerCheck, db.verdict, db.alternative, db.altRequest, db.runQueue];
    for (const table of watched as Watched[]) {
      table.onInsert(bump);
      table.onUpdate(bump);
      table.onDelete(bump);
    }
    // The SDK replays this after every reconnect: rows missed while offline arrive with it.
    conn
      .subscriptionBuilder()
      .onApplied(() => {
        applied = true;
        bump();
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
      // The boards the customer wants to build (default one), delivered to the customer's country.
      for (;;) {
        try {
          await conn.reducers.uploadBomCsv({ runId, bomName, csv, buildQty: boardCount(options.buildQty), destination: options.destination });
          break;
        } catch (error) {
          // An earlier try landed after all.
          if (error instanceof Error && error.name === "SenderError" && error.message.includes("already exists")) break;
          if (!(error instanceof Error && CALL_LOST.has(error.name))) throw error;
          // The socket dropped around the call: wait for the replayed subscription, then look.
          await step(() => offlineSince === null && applied, "reconnect");
          if (signal?.aborted) return;
          if (db.run.runId.find(runId)) break;
        }
      }
    }
    lastChange = Date.now();

    let status = "queued";
    let altQueued = false; // an alternatives request waits for a worker: no idle limit, as for a queued run
    while (!signal?.aborted && Date.now() < deadline) {
      if (failure) throw failure;
      if (offlineSince !== null) {
        if (Date.now() - offlineSince > OFFLINE_MS) throw new Error("Sourcing connection lost");
        await wait(5_000);
        continue;
      }
      if (status !== "queued" && !altQueued && Date.now() - lastChange > IDLE_MS) {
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
            altRequests: [...db.altRequest.iter()],
          });
          yield { runId, doc, queueAhead, createdAt: mine, queries };
          // A finished run is watched on while alternatives asked for after it are searched.
          if (isFinished(doc) && !altsPending(doc)) return;
          altQueued = doc.lines.some((l) => l.alt_search === "queued");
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
