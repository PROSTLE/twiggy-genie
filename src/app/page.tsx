import { headers } from 'next/headers';
import { Door } from '@/components/door';
import { Genie } from '@/components/genie';
import { CITIES } from '@/core/catalogue';
import { getProfile, usualDishes, viewCart } from '@/server/commerce';
import { getDb } from '@/server/db';
import { latestChat, loadChat } from '@/server/genie/store';
import { currentUser } from '@/server/http';
import { suggestionsFor } from '@/server/suggestions';

export const dynamic = 'force-dynamic';

export default async function Page() {
  const h = await headers();
  const db = await getDb();
  const userId = await currentUser(db, new Request('http://internal', { headers: { cookie: h.get('cookie') ?? '' } }));
  if (!userId) return <Door cities={CITIES} />;
  const [profile, cart, usual, chatId] = await Promise.all([getProfile(db, userId), viewCart(db, userId), usualDishes(db, userId), latestChat(db, userId)]);
  const chat = chatId ? await loadChat(db, userId, chatId) : null;
  return (
    <Genie
      cities={CITIES}
      profile={{
        name: profile.name, diet: profile.diet, allergens: [...profile.allergens, ...profile.other_allergies], city: profile.city,
        address: profile.address, location_exact: profile.location_exact, budget: profile.budget,
      }}
      initialCart={cart}
      usual={usual}
      suggestions={suggestionsFor(profile)}
      chatId={chatId ?? crypto.randomUUID()}
      initialMessages={chat?.messages ?? []}
    />
  );
}
