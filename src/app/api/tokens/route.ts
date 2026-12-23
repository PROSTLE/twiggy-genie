import { issueToken, listTokens, rateLimit, revokeToken } from '@/server/accounts';
import { json, readJson, userRoute } from '@/server/http';

/** Personal access tokens for connecting Claude, Cursor or MCP Inspector. Shown once, stored hashed. */
export const GET = userRoute(async ({ db, userId }) => json({ tokens: await listTokens(db, userId) }));
export const POST = userRoute(async ({ db, userId }) => {
  await rateLimit(db, `token:${userId}`, 10, 3600);
  return json({ token: await issueToken(db, userId, 'personal', 60 * 24 * 60) }, 201);
});
export const DELETE = userRoute(async ({ db, userId, req }) => {
  const { id } = await readJson(req);
  if (typeof id === 'string' && /^[0-9a-f-]{36}$/i.test(id)) await revokeToken(db, userId, id);
  return json({ ok: true });
});
