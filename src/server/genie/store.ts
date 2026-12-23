import type { Db, Sql } from '../db';
import type { GenieMessage } from './agent';
import { freshState, mergeStates, type Asked, type GenieState } from './policy';

const KEEP = 40;
export const isChatId = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v);

/** History and pending previews live on the server, so a client cannot forge either. */
export async function loadChat(db: Sql, userId: string, id: string): Promise<{ messages: GenieMessage[]; state: GenieState }> {
  const [c] = await db.query<{ messages: GenieMessage[]; state: GenieState }>('SELECT messages, state FROM chats WHERE id = $1 AND user_id = $2', [id, userId]);
  return { messages: c?.messages ?? [], state: { ...freshState(), ...c?.state } };
}
/**
 * Starts a turn. `seen` is the id of the last question this client received, or null if it sent none, and
 * `card` is the id of the order card it still shows as open. (After "can I cancel?" those are two things.)
 * `pressed` is the id of the card whose button was pressed, if this message is that button.
 *
 * The question is compared and taken out of the row under a lock, so exactly one message can ever
 * answer it: not a second tab, not the same request delivered twice, and never a "yes" that was meant
 * for an older question. A question the client has not seen is passed on as `stale`: it can be asked
 * again, but not answered.
 */
export async function openTurn(db: Db, userId: string, id: string, seen: string | null, card: string | null = null, pressed: string | null = null): Promise<{ messages: GenieMessage[]; state: GenieState }> {
  return db.tx(async (q) => {
    await q.query(`INSERT INTO chats (id, user_id, messages, state) VALUES ($1,$2,'[]','{}') ON CONFLICT (id) DO NOTHING`, [id, userId]);
    await q.query('SELECT id FROM chats WHERE id = $1 AND user_id = $2 FOR UPDATE', [id, userId]);
    const { messages, state } = await loadChat(q, userId, id);
    const { asked, pending } = state;
    if (asked && asked.id === seen) await q.query('UPDATE chats SET state = $3 WHERE id = $1 AND user_id = $2', [id, userId, JSON.stringify({ ...state, asked: undefined })]);
    return {
      messages,
      state: {
        ...state,
        ...(asked && asked.id !== seen ? { asked: { ...asked, stale: true as const } } : {}),
        ...(asked?.id !== seen && seen?.includes(':') ? { screen: seen.split(':')[0] as Asked['kind'] } : {}),
        ...(pending && pending.askId === pressed ? { pending: { ...pending, pressed: true as const } }
          : pending && pending.askId !== seen && pending.askId !== card ? { pending: { ...pending, stale: true as const } } : {}),
      },
    };
  });
}
/** `state.turn` is the turn this reply started from. If the chat has moved on since, merge instead of overwriting. */
export async function saveChat(db: Db, userId: string, id: string, messages: GenieMessage[], state: GenieState) {
  await db.tx(async (q) => {
    await q.query(`INSERT INTO chats (id, user_id, messages, state) VALUES ($1,$2,'[]','{}') ON CONFLICT (id) DO NOTHING`, [id, userId]);
    const [row] = await q.query<{ messages: GenieMessage[]; state: Partial<GenieState> }>('SELECT messages, state FROM chats WHERE id = $1 AND user_id = $2 FOR UPDATE', [id, userId]);
    if (!row) return; // someone else's chat id
    const saved: GenieState = { ...freshState(), ...row.state };
    const overlapped = saved.turn !== state.turn;
    const next = { ...(overlapped ? mergeStates(saved, state) : state), turn: saved.turn + 1 };
    const known = new Set(row.messages.map((m) => m.id));
    const all = overlapped ? [...row.messages, ...messages.filter((m) => !known.has(m.id))] : messages;
    await q.query('UPDATE chats SET messages = $3, state = $4, updated_at = now() WHERE id = $1 AND user_id = $2', [id, userId, JSON.stringify(all.slice(-KEEP)), JSON.stringify(next)]);
  });
}
export async function latestChat(db: Sql, userId: string) {
  const [c] = await db.query<{ id: string }>('SELECT id FROM chats WHERE user_id = $1 ORDER BY updated_at DESC LIMIT 1', [userId]);
  return c?.id ?? null;
}
