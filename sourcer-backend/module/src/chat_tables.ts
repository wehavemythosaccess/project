// Part chat of the web app's schematic page: the web server queues one turn per question
// (`POST /route/web/part-chat`, web_routes.ts), the chat worker (worker/sourcer/part_chat.py) answers
// it with a model on Verda inference and the web server polls the answer (`GET /route/web/part-chat`).
// Turns are free (no credits). The table is private: only the module's routes and the worker's
// view `part_chat_queue` (index.ts) read it.
import { table, t } from 'spacetimedb/server';
import { ms } from './http_util';

type Any = any;

export const partChatTurn = table(
  { name: 'part_chat_turn' },
  {
    id: t.string().primaryKey(), // `pc-<uuid>`
    ownerId: t.string().index('btree'), // Clerk user id passed by the web server
    status: t.string().index('btree'), // queued | running | done | failed
    requestJson: t.string(), // {context, messages}; emptied once the turn ends
    answerJson: t.string(), // the model's turn as one JSON object, '' until done
    error: t.string(),
    model: t.string(), // model id that answered, '' until claimed
    createdAt: t.timestamp(),
    updatedAt: t.timestamp(),
  }
);

export const chatTables = { partChatTurn };

export const CHAT_OPEN = ['queued', 'running'];
/** Limits of one turn, the same as the web app's route had (web/app/api/part-chat/route.ts). */
export const CHAT_MAX_MESSAGES = 30;
export const CHAT_MAX_MESSAGE_CHARS = 6_000;
export const CHAT_MAX_CONTEXT_CHARS = 20_000;
export const CHAT_MAX_ANSWER_CHARS = 60_000;
/** Open turns across all customers; more are refused until the worker catches up. */
export const CHAT_MAX_OPEN = 100;
/** A turn open this long is failed: the worker gives up after 120 s, so it died or never ran. */
export const CHAT_STALE_MS = 180_000;
/** Turns are deleted this long after they were created. */
export const CHAT_KEEP_MS = 24 * 3_600_000;

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

/** The checked request, or the error text for the caller (same rules as the web app's route). */
export function cleanChatRequest(context: unknown, rawMessages: unknown): { context: unknown; messages: ChatMessage[] } | string {
  if (typeof context !== 'object' || context === null || Array.isArray(context)) return 'Send the part context.';
  if (JSON.stringify(context).length > CHAT_MAX_CONTEXT_CHARS) return 'The part context is too large.';
  const raw = Array.isArray(rawMessages) ? rawMessages : [];
  if (raw.length > CHAT_MAX_MESSAGES) return 'The conversation is too long. Start again.';
  const messages: ChatMessage[] = [];
  for (const m of raw) {
    const role = (m as Any)?.role;
    const content = (m as Any)?.content;
    if ((role !== 'user' && role !== 'assistant') || typeof content !== 'string' || !content.trim())
      return 'Each message needs a role (user or assistant) and text.';
    if (content.length > CHAT_MAX_MESSAGE_CHARS) return `A message may have at most ${CHAT_MAX_MESSAGE_CHARS} characters.`;
    messages.push({ role, content });
  }
  if (messages.length > 0 && messages[messages.length - 1].role !== 'user') return 'The last message must be from the user.';
  return { context, messages };
}

/** Fails an open turn that is older than CHAT_STALE_MS. True if it did. */
export function expireTurn(tx: Any, turn: Any): boolean {
  if (!CHAT_OPEN.includes(turn.status) || ms(tx.timestamp) - ms(turn.updatedAt) <= CHAT_STALE_MS) return false;
  tx.db.partChatTurn.id.update({
    ...turn, status: 'failed', error: 'The assistant did not answer in time.', requestJson: '', updatedAt: tx.timestamp,
  });
  return true;
}

/** Deletes turns created more than CHAT_KEEP_MS ago. */
export function pruneTurns(tx: Any): void {
  const cutoff = ms(tx.timestamp) - CHAT_KEEP_MS;
  const old = [...tx.db.partChatTurn.iter()].filter((r: Any) => ms(r.createdAt) < cutoff).map((r: Any) => r.id);
  for (const id of old) tx.db.partChatTurn.id.delete(id);
}

/** What the web server gets for a turn. */
export function turnJson(turn: Any): { status: string; answer?: unknown; error?: string } {
  if (turn.status === 'done') {
    try {
      return { status: 'done', answer: JSON.parse(turn.answerJson) };
    } catch {
      return { status: 'failed', error: 'The answer could not be read.' };
    }
  }
  if (turn.status === 'failed') return { status: 'failed', error: turn.error || 'The assistant could not answer.' };
  return { status: turn.status };
}
