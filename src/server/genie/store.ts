import type { Sql } from '../db';
import type { GenieMessage } from './agent';
import { freshState, type GenieState } from './policy';

const KEEP = 40;
export const isChatId = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v);

/** History and pending previews live on the server, so a client cannot forge either. */
export async function loadChat(db: Sql, userId: string, id: string): Promise<{ messages: GenieMessage[]; state: GenieState }> {
  const [c] = await db.query<{ messages: GenieMessage[]; state: GenieState }>('SELECT messages, state FROM chats WHERE id = $1 AND user_id = $2', [id, userId]);
  return { messages: c?.messages ?? [], state: { ...freshState(), ...c?.state } };
}
export async function saveChat(db: Sql, userId: string, id: string, messages: GenieMessage[], state: GenieState) {
  await db.query(
    `INSERT INTO chats (id, user_id, messages, state, updated_at) VALUES ($1,$2,$3,$4,now())
     ON CONFLICT (id) DO UPDATE SET messages = EXCLUDED.messages, state = EXCLUDED.state, updated_at = now() WHERE chats.user_id = EXCLUDED.user_id`,
    [id, userId, JSON.stringify(messages.slice(-KEEP)), JSON.stringify(state)],
  );
}
export async function latestChat(db: Sql, userId: string) {
  const [c] = await db.query<{ id: string }>('SELECT id FROM chats WHERE user_id = $1 ORDER BY updated_at DESC LIMIT 1', [userId]);
  return c?.id ?? null;
}
