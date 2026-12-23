import { addToCart, viewCart } from '@/server/commerce';
import { json, readJson, userRoute } from '@/server/http';

export const GET = userRoute(async ({ db, userId }) => json(await viewCart(db, userId)));
export const POST = userRoute(async ({ db, userId, req }) => {
  const b = await readJson(req);
  return json(await addToCart(db, userId, {
    dishId: String(b.dish_id ?? '').trim().toUpperCase(),
    quantity: b.quantity === undefined ? undefined : Number(b.quantity),
    mode: b.mode === 'set' ? 'set' : 'add',
    replaceCart: b.replace_cart === true,
  }));
});
