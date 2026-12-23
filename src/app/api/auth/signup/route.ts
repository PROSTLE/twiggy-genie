import { createSession, signUp } from '@/server/accounts';
import { json, limitByIp, publicRoute, readJson, sessionCookie } from '@/server/http';

export const POST = publicRoute(async (c) => {
  await limitByIp(c, 'signup', 10, 3600);
  const userId = await signUp(c.db, await readJson(c.req));
  return json({ ok: true }, 201, { 'set-cookie': sessionCookie(await createSession(c.db, userId)) });
});
