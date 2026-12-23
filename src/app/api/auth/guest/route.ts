import { createGuest, createSession } from '@/server/accounts';
import { json, limitByIp, publicRoute, readJson, sessionCookie } from '@/server/http';

/** "Try it without an account": a real, isolated user with no email or password. */
export const POST = publicRoute(async (c) => {
  await limitByIp(c, 'guest', 30, 3600);
  const userId = await createGuest(c.db, await readJson(c.req));
  return json({ ok: true }, 201, { 'set-cookie': sessionCookie(await createSession(c.db, userId)) });
});
