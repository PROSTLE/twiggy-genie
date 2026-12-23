import { updateProfile } from '@/server/accounts';
import { getProfile, usualDishes } from '@/server/commerce';
import { json, readJson, userRoute } from '@/server/http';

const view = (p: Awaited<ReturnType<typeof getProfile>>) => ({
  name: p.name, diet: p.diet, allergens: [...p.allergens, ...p.other_allergies], city: p.city, address: p.address, location_exact: p.location_exact, budget: p.budget,
});
export const GET = userRoute(async ({ db, userId }) => {
  const [profile, usual] = await Promise.all([getProfile(db, userId), usualDishes(db, userId)]);
  return json({ profile: view(profile), usual });
});
export const PUT = userRoute(async ({ db, userId, req }) => {
  await updateProfile(db, userId, await readJson(req));
  return json({ profile: view(await getProfile(db, userId)) });
});
