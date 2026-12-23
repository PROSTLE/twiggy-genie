import { createEvalUser } from '@/server/accounts';
import { json, limitByIp, publicRoute, readJson } from '@/server/http';

/** Required by the brief: a fresh user with this profile, and a bearer token for /mcp. */
export const POST = publicRoute(async (c) => {
  await limitByIp(c, 'eval-token', 120, 60);
  await limitByIp(c, 'eval-token-day', 3000, 86_400);
  const { token } = await createEvalUser(c.db, await readJson(c.req));
  return json({ token });
});
