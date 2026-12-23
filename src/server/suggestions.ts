/** Starter ideas for this hour of the day. Every one is checked against the catalogue, so it can really be ordered. */
import { search } from '../core/catalogue';
import { restrictionsIn } from '../core/language';
import type { Profile } from './commerce';

const BY_TIME: { until: number; meal: string; ideas: string[] }[] = [
  { until: 5, meal: 'Late-night', ideas: ['spicy fried rice', 'butter chicken', 'pav bhaji', 'chicken biryani', 'masala dosa', 'millet khichdi'] },
  { until: 11, meal: 'Breakfast', ideas: ['idli sambar', 'rava upma', 'medu vada', 'aloo paratha', 'masala dosa', 'sprouts chaat', 'vada pav'] },
  { until: 16, meal: 'Lunch', ideas: ['chicken biryani for two', 'veg dum biryani', 'dal makhani', 'chole bhature', 'paneer butter masala', 'millet khichdi', 'lemon rice', 'fish fry'] },
  { until: 19, meal: 'Evening snack', ideas: ['vada pav', 'pani puri', 'bhel puri', 'dabeli', 'medu vada', 'sprouts chaat', 'gulab jamun', 'chicken kathi roll'] },
  { until: 24, meal: 'Dinner', ideas: ['kadai paneer', 'butter chicken', 'chicken biryani for two', 'chilli paneer', 'veg hakka noodles', 'prawn curry', 'masala dosa', 'millet khichdi', 'jeera rice'] },
];

export function suggestionsFor(p: Profile, now = new Date()) {
  const hour = Number(new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', hour12: false }).format(now)) % 24;
  const slot = BY_TIME.find((b) => hour < b.until)!;
  const who = { diet: p.diet, allergens: p.allergens, otherAllergies: p.other_allergies };
  const works = (query: string) => search({ city: p.city, origin: p, who, query, limit: 1 }).total_matching_dishes > 0 && restrictionsIn(query).allergens.length === 0;
  return { meal: slot.meal, ideas: slot.ideas.filter(works).slice(0, 3) };
}
