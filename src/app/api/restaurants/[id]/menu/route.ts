import { menu } from '@/server/commerce';
import { json, userRoute } from '@/server/http';

export const GET = userRoute(async ({ db, userId, params }) => json(await menu(db, userId, params.id!.toUpperCase())));
