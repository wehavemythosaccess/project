import type { Alternative, BomLine, ChosenAlternatives, Mode, Placement, RunProgress, SourcedItem } from "@/lib/types";
import type { BoardArt } from "../BoardView";
import { RUN_ACTIVE, type Timing } from "./RunStrip";

// State of the order page (./OrderFlow.tsx). One board at a time, in one of these phases:
//   idle      no board
//   loaded    a board is shown whose (paid) sourcing run has not been started
//   sourcing  its run streams in
//   ready     the run ended (or was stopped); it can be ordered unless `orderId` is set
// The run's progress, the offers and the choices belong to the board and reset with it.

export type Phase = "idle" | "loaded" | "sourcing" | "ready";

/** One real event of a live run, for the feed over the board. */
export interface FeedEvent {
  id: number;
  lead: string;
  text: string;
}

export interface Board {
  name: string;
  placements: Placement[];
  lines: BomLine[];
  bomFile: string;
}

export interface OrderState extends Board {
  phase: Phase;
  /** Outline, Gerber renders and 3D model of an uploaded board. */
  art?: BoardArt;
  model: "" | "exporting" | "ready" | "failed";
  /** Why there is no 3D model, when the export was refused. */
  modelNote: string;
  sourced: Record<string, SourcedItem>;
  /** Alternatives chosen to replace a part, by BOM line id. */
  chosen: ChosenAlternatives;
  mode: Mode;
  progress: RunProgress | null;
  feed: FeedEvent[];
  timing: Timing;
  /** The run id, which is also the id of the stored session (lib/session.ts). */
  sessionId: string;
  /** The server's order, once placed. */
  orderId: string;
  /** Parts the server left off the order because they had no price. */
  unpriced: string[];
  today: number;
  busy: boolean;
  error: string;
}

export const initialState: OrderState = {
  phase: "idle",
  name: "",
  placements: [],
  lines: [],
  bomFile: "",
  model: "",
  modelNote: "",
  sourced: {},
  chosen: {},
  mode: "best",
  progress: null,
  feed: [],
  timing: {},
  sessionId: "",
  orderId: "",
  unpriced: [],
  today: 0,
  busy: false,
  error: "",
};

export type Action =
  /** A new board (and its run, when `sessionId` is set). Keeps the 3D art unless given. */
  | { type: "board"; board: Board; phase: "loaded" | "sourcing"; sessionId: string; at: number; timing?: Timing; mode?: Mode; orderId?: string; unpriced?: string[] }
  | { type: "art"; art?: BoardArt; model: OrderState["model"]; modelNote?: string }
  | { type: "item"; item: SourcedItem }
  | { type: "progress"; progress: RunProgress; events: FeedEvent[]; at: number; resumed: boolean }
  /** The stream ended by itself. */
  | { type: "ended" }
  /** The run was stopped: what was found is final. */
  | { type: "stopped"; at: number }
  | { type: "mode"; mode: Mode }
  | { type: "choose"; lineId: string; alt?: Alternative }
  | { type: "busy"; busy: boolean }
  | { type: "error"; error: string }
  | { type: "ordered"; orderId: string; unpriced: string[] }
  | { type: "reset" };

export function orderReducer(state: OrderState, action: Action): OrderState {
  switch (action.type) {
    case "board":
      return {
        ...initialState,
        ...action.board,
        art: state.art,
        model: state.model,
        modelNote: state.modelNote,
        phase: action.phase,
        sessionId: action.sessionId,
        mode: action.mode ?? state.mode,
        timing: action.timing ?? {},
        orderId: action.orderId ?? "",
        unpriced: action.unpriced ?? [],
        today: action.at,
      };
    case "art":
      return { ...state, art: action.art, model: action.model, modelNote: action.modelNote ?? "" };
    case "item":
      return { ...state, sourced: { ...state.sourced, [action.item.lineId]: action.item } };
    case "progress": {
      const p = action.progress;
      let timing = state.timing;
      if (p.status === "running" && !timing.running) timing = { running: action.resumed ? p.startedAt : action.at };
      if (!RUN_ACTIVE.has(p.status) && !timing.ended) timing = { running: timing.running ?? action.at, ended: action.at };
      const feed = action.events.length ? [...state.feed, ...action.events].slice(-4) : state.feed;
      return { ...state, progress: p, timing, feed };
    }
    case "ended":
      return state.phase === "sourcing" ? { ...state, phase: "ready" } : state;
    case "stopped": {
      // A stopped run is terminal: every line priced so far is final, as the server will see it.
      const sourced: Record<string, SourcedItem> = {};
      for (const [id, item] of Object.entries(state.sourced)) sourced[id] = { ...item, provisional: false };
      return {
        ...state,
        phase: "ready",
        sourced,
        progress: state.progress && { ...state.progress, status: "cancelled", current: undefined },
        timing: { running: state.timing.running, ended: state.timing.ended ?? action.at },
      };
    }
    case "mode":
      return { ...state, mode: action.mode };
    case "choose": {
      const chosen = { ...state.chosen };
      if (action.alt?.offer) chosen[action.lineId] = { mpn: action.alt.mpn, offer: action.alt.offer };
      else delete chosen[action.lineId];
      return { ...state, chosen };
    }
    case "busy":
      return { ...state, busy: action.busy, error: action.busy ? "" : state.error };
    case "error":
      return { ...state, error: action.error, busy: false };
    case "ordered":
      return { ...state, orderId: action.orderId, unpriced: action.unpriced };
    case "reset":
      return { ...initialState, mode: state.mode };
  }
}
