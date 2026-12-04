import type { BomLine, Mode, Placement, RunProgress } from "./types";

// Order sessions of the real flow (/dashboard/order): one per sourcing run, kept in this
// browser's IndexedDB with the uploaded file, so a reload shows the same board and re-attaches
// to its run. The order itself lives on the server; a session that ordered only keeps its id.
// Every call is best-effort: without IndexedDB nothing is stored and reads come back empty.

export type SessionStatus = RunProgress["status"] | "ordered";

export interface OrderSession {
  /** The sourcing run id. */
  id: string;
  name: string;
  createdAt: number;
  bomFile: string;
  lines: BomLine[];
  mode: Mode;
  status: SessionStatus;
  /** Boards without an uploaded file (a saved board) keep their placements here. */
  placements?: Placement[];
  /** Name of the stored file, when there is one. */
  fileName?: string;
  timing?: { running?: number; ended?: number };
  /** Lines with an offer so far, as last seen on the order page. */
  priced?: number;
  /** The server's order for this run (POST /api/orders), once ordered. */
  orderId?: string;
  /** Parts the server left off that order because they had no price. */
  unpriced?: string[];
}

const DB_NAME = "sourcery-order-sessions";
const SESSIONS = "sessions";
const FILES = "files";

let opening: Promise<IDBDatabase | null> | null = null;

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  opening ??= new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(SESSIONS)) db.createObjectStore(SESSIONS, { keyPath: "id" });
        if (!db.objectStoreNames.contains(FILES)) db.createObjectStore(FILES);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return opening;
}

async function run<T>(
  stores: string[],
  mode: IDBTransactionMode,
  fn: (tx: IDBTransaction) => IDBRequest<T> | void,
): Promise<T | undefined> {
  const db = await openDb();
  if (!db) return undefined;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(stores, mode);
      const req = fn(tx);
      tx.oncomplete = () => resolve(req ? req.result : undefined);
      tx.onerror = () => resolve(undefined);
      tx.onabort = () => resolve(undefined);
    } catch {
      resolve(undefined);
    }
  });
}

/** Stores a session, and its file when given. */
export const saveSession = (session: OrderSession, file?: Blob) =>
  run([SESSIONS, FILES], "readwrite", (tx) => {
    tx.objectStore(SESSIONS).put(session);
    if (file) tx.objectStore(FILES).put(file, session.id);
  });

export const getSession = (id: string) =>
  run<OrderSession | undefined>([SESSIONS], "readonly", (tx) => tx.objectStore(SESSIONS).get(id));

export const getSessionFile = (id: string) =>
  run<Blob | undefined>([FILES], "readonly", (tx) => tx.objectStore(FILES).get(id));

/** Merges `patch` into a stored session; a session that is not stored stays absent. */
export async function updateSession(id: string, patch: Partial<OrderSession>) {
  const current = await getSession(id);
  if (current) await saveSession({ ...current, ...patch, id });
}

export const deleteSession = (id: string) =>
  run([SESSIONS, FILES], "readwrite", (tx) => {
    tx.objectStore(SESSIONS).delete(id);
    tx.objectStore(FILES).delete(id);
  });

/** All stored sessions, newest first. */
export async function listSessions(): Promise<OrderSession[]> {
  const all = await run<OrderSession[]>([SESSIONS], "readonly", (tx) => tx.objectStore(SESSIONS).getAll());
  return sortSessions(all ?? []);
}

const ACTIVE = new Set<SessionStatus>(["connecting", "queued", "running"]);
/** A session whose run was still going when it was last seen. */
export const isUnfinished = (s: Pick<OrderSession, "status">) => ACTIVE.has(s.status);

export const sortSessions = (sessions: OrderSession[]) => [...sessions].sort((a, b) => b.createdAt - a.createdAt);

/**
 * The session to restore on page load: the one named by `?run=`, else the one this tab last
 * showed (finished or not), else the most recent unfinished one. Undefined when there is none.
 */
export function pickSession(
  sessions: OrderSession[],
  runParam: string | null,
  lastShown: string | null = null,
): OrderSession | undefined {
  if (runParam) return sessions.find((s) => s.id === runParam);
  return (lastShown ? sessions.find((s) => s.id === lastShown) : undefined) ?? sortSessions(sessions).find(isUnfinished);
}

const LAST_SHOWN = "order:last-session";

/** The session this tab showed last, so leaving the order page and coming back reopens it. */
export function lastShownSession(): string | null {
  try {
    return window.sessionStorage.getItem(LAST_SHOWN);
  } catch {
    return null;
  }
}

/**
 * Puts the session's run id in the address bar (or removes it), without navigating, and
 * remembers it for this tab.
 */
export function setRunParam(id: string | null) {
  const url = new URL(window.location.href);
  if (id) url.searchParams.set("run", id);
  else url.searchParams.delete("run");
  window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
  try {
    if (id) window.sessionStorage.setItem(LAST_SHOWN, id);
    else window.sessionStorage.removeItem(LAST_SHOWN);
  } catch {
    // storage blocked: only the address bar keeps the run
  }
}

/** The session's state in words, for the recent boards and the orders page. */
export function sessionStateLabel(s: Pick<OrderSession, "status">): string {
  switch (s.status) {
    case "connecting":
    case "queued":
      return "Queued";
    case "running":
      return "Running";
    case "complete":
    case "partial":
      return "Ready to order";
    case "cancelled":
      return "Stopped";
    case "ordered":
      return "Ordered";
    case "failed":
      return "Run failed";
    case "unreachable":
      return "Backend unreachable";
    case "missing":
      return "Run not found";
    case "no_credits":
      return "No credits left";
  }
}
