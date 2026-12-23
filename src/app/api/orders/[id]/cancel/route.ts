import { cancelOrder } from '@/server/commerce';
import { json, userRoute } from '@/server/http';

export const POST = userRoute(async ({ db, userId, params }) => json(await cancelOrder(db, userId, params.id!)));
