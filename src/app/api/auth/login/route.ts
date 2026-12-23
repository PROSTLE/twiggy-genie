import { createSession, logIn, rateLimit } from '@/server/accounts';
import { json, limitByIp, publicRoute, readJson, sessionCookie } from '@/server/http';

export const POST = publicRoute(async (c) => {
  const { email, password } = await readJson(c.req);
  await limitByIp(c, 'login', 30, 900);
  await rateLimit(c.db, `login-email:${String(email).toLowerCase().slice(0, 254)}`, 10, 900);
  const userId = await logIn(c.db, email, password);
  return json({ ok: true }, 200, { 'set-cookie': sessionCookie(await createSession(c.db, userId)) });
});
