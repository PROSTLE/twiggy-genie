import { endSession } from '@/server/accounts';
import { json, publicRoute, readSession, sessionCookie } from '@/server/http';

export const POST = publicRoute(async ({ db, req }) => {
  const token = readSession(req);
  if (token) await endSession(db, token);
  return json({ ok: true }, 200, { 'set-cookie': sessionCookie('') });
});
