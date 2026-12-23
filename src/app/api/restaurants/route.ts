import { dietOf, searchRestaurants } from '@/server/commerce';
import { json, userRoute } from '@/server/http';

const number = (v: string | null) => (v !== null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : undefined);
const SORTS = ['best', 'fastest', 'cheapest', 'rating'] as const;

export const GET = userRoute(async ({ db, userId, req }) => {
  const q = new URL(req.url).searchParams;
  return json(await searchRestaurants(db, userId, {
    query: q.get('query')?.slice(0, 200) ?? undefined,
    cuisine: q.get('cuisine')?.slice(0, 60) ?? undefined,
    diet: dietOf(q.get('veg') === 'true', q.get('jain') === 'true'),
    avoidAllergens: q.getAll('avoid').slice(0, 20),
    maxPrice: number(q.get('max_price')),
    minRating: number(q.get('min_rating')),
    maxEtaMinutes: number(q.get('max_eta_minutes')),
    minSpice: number(q.get('min_spice')),
    maxSpice: number(q.get('max_spice')),
    sort: SORTS.find((s) => s === q.get('sort')),
    limit: number(q.get('limit')),
  }));
});
