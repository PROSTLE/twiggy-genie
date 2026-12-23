import { previewOrder } from '@/server/commerce';
import { json, readJson, userRoute } from '@/server/http';

export const POST = userRoute(async ({ db, userId, req }) => {
  const b = await readJson(req);
  return json(await previewOrder(db, userId, { maxTotal: typeof b.max_total === 'number' ? b.max_total : undefined }));
});
