import { json, publicRoute } from '@/server/http';

export const GET = publicRoute(async ({ db }) => {
  const [row] = await db.query<{ restaurants: number; dishes: number }>('SELECT (SELECT count(*)::int FROM restaurants) AS restaurants, (SELECT count(*)::int FROM dishes) AS dishes');
  return json({ ok: true, ...row });
});
