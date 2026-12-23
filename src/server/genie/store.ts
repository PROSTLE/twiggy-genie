import type { Db, Sql } from '../db';
import type { GenieMessage } from './agent';
import { freshState, mergeStates, type GenieState } from './policy';

const KEEP = 40;
export const isChatId = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v);

/** History and pending previews live on the server, so a client cannot forge either. */
export async function loadChat(db: Sql, userId: string, id: string): Promise<{ messages: GenieMessage[]; state: GenieState }> {
  const [c] = await db.query<{ messages: GenieMessage[]; state: GenieState }>('SELECT messages, state FROM chats WHERE id = $1 AND user_id = $2', [id, userId]);
  return { messages: c?.messages ?? [], state: { ...freshState(), ...c?.state } };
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
