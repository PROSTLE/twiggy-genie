import { trackOrder } from '@/server/commerce';
import { json, userRoute } from '@/server/http';

export const GET = userRoute(async ({ db, userId, params }) => json(await trackOrder(db, userId, params.id)));
