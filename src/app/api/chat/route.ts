import { createUIMessageStreamResponse } from 'ai';
import { Refusal } from '@/core/errors';
import { rateLimit } from '@/server/accounts';
import { genieTurn } from '@/server/genie/agent';
import { isChatId, latestChat, loadChat, openTurn, saveChat } from '@/server/genie/store';
import { json, limitByIp, readJson, userRoute } from '@/server/http';

export const maxDuration = 120;
const perHour = Number(process.env.CHAT_LIMIT_PER_HOUR ?? 60);
const perDay = Number(process.env.CHAT_LIMIT_PER_DAY_TOTAL ?? 1000);

export const POST = userRoute(async (c) => {
  const { db, userId, req } = c;
  const body = await readJson(req);
  const text = typeof body.text === 'string' ? body.text.trim().slice(0, 1000) : '';
  if (!text) throw new Refusal('INVALID_INPUT', 'Say something first');
  if (!isChatId(body.id)) throw new Refusal('INVALID_INPUT', 'id must be a UUID');
  const chatId = body.id;
  await rateLimit(db, `chat:${userId}`, perHour, 3600);
  await limitByIp(c, 'chat-ip', perHour * 3, 3600);
  // Protects the model budget. Over it, everyone still gets an answer, from the rules.
  const noModel = await rateLimit(db, 'chat-all', perDay, 86_400).then(() => false, (e) => { if (e instanceof Refusal) return true; throw e; });
  // The question and the order card on this client's screen. Without them, a "yes" answers nothing.
  const id = (v: unknown) => (typeof v === 'string' ? v : null);
  const { messages, state } = await openTurn(db, userId, chatId, id(body.seen), id(body.card), id(body.pressed));
  const stream = genieTurn(
    { db, userId, text, history: messages, state, noModel, signal: req.signal, cartSeen: typeof body.cart === 'number' ? body.cart : undefined },
    (all, next) => saveChat(db, userId, chatId, all, next),
  );
  return createUIMessageStreamResponse({ stream });
});

/** The most recent conversation, so a reload does not lose it. */
export const GET = userRoute(async ({ db, userId }) => {
  const id = await latestChat(db, userId);
  if (!id) return json({ id: null, messages: [], pending: null });
  const { messages, state } = await loadChat(db, userId, id);
  return json({ id, messages, pending: state.pending?.confirmationId ?? null });
});
