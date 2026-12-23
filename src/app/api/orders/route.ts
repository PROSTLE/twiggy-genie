import { listOrders, placeOrder } from '@/server/commerce';
import { json, readJson, userRoute } from '@/server/http';

export const GET = userRoute(async ({ db, userId }) => json({ orders: await listOrders(db, userId) }));
export const POST = userRoute(async ({ db, userId, req }) => {
  const b = await readJson(req);
  return json(await placeOrder(db, userId, String(b.confirmation_id ?? ''), typeof b.acknowledge_token === 'string' ? b.acknowledge_token : undefined), 201);
});
