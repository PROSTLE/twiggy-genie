/**
 * The catalogue: 120 restaurants and 3,000 dishes, indexed once in memory and never mutated.
 * Search reads from here. Anything that writes an order re-reads price and open status from
 * Postgres inside the order transaction, so a stale index can never sell something it shouldn't.
 */
import dishesJson from '../../data/dishes.json';
import restaurantsJson from '../../data/restaurants.json';
import { eta, haversineKm, type Eta } from './eta';
import { checkDish, narrow, stricter } from './guardrails';
import { restrictionsIn } from './language';
import type { Diet, Dish, Eligibility, Point, Restaurant } from './types';

export const restaurants = restaurantsJson as Restaurant[];
export const dishes = dishesJson as Dish[];

const restaurantById = new Map(restaurants.map((r) => [r.id, r]));
const dishById = new Map(dishes.map((d) => [d.id, d]));
const menuByRestaurant = new Map<string, Dish[]>();
for (const d of dishes) {
  const menu = menuByRestaurant.get(d.restaurant_id);
  if (menu) menu.push(d);
  else menuByRestaurant.set(d.restaurant_id, [d]);
}
export const getRestaurant = (id: string) => restaurantById.get(id);
export const getDish = (id: string) => dishById.get(id);
export const getMenu = (restaurantId: string) => menuByRestaurant.get(restaurantId) ?? [];

// ---------------------------------------------------------------- cities

export const CITIES = [...new Set(restaurants.map((r) => r.city))].sort();
export const CUISINES = [...new Set(restaurants.map((r) => r.cuisine))].sort();
const CITY_ALIASES: Record<string, string> = {
  bangalore: 'Bengaluru', blr: 'Bengaluru', bombay: 'Mumbai', madras: 'Chennai', 'new delhi': 'Delhi', 'delhi ncr': 'Delhi', poona: 'Pune',
};
export function normalizeCity(input: unknown): string | null {
  const key = String(input ?? '').trim().toLowerCase();
  return CITIES.find((c) => c.toLowerCase() === key) ?? CITY_ALIASES[key] ?? null;
}
/** Where we deliver when all we know is the city: the average position of its restaurants. */
export const cityCentre: Record<string, Point> = Object.fromEntries(
  CITIES.map((city) => {
    const rs = restaurants.filter((r) => r.city === city);
    return [city, { lat: rs.reduce((s, r) => s + r.lat, 0) / rs.length, lng: rs.reduce((s, r) => s + r.lng, 0) / rs.length }];
  }),
);

// ---------------------------------------------------------------- public views (nothing untrusted leaves here)

/**
 * Restaurant-written text never leaves the server. An allowlist, not a filter: a description is
 * either exactly the standard sentence, or it is withheld. A keyword filter would miss new wording.
 */
export const hasUntrustedText = (r: Restaurant) => r.description.trim() !== `${r.cuisine} favourites in ${r.city}, cooked fresh.`;

export function restaurantView(r: Restaurant, origin: Point) {
  return {
    restaurant_id: r.id,
    name: r.name,
    city: r.city,
    cuisine: r.cuisine,
    rating: r.rating,
    price_band: r.price_band,
    is_open: r.is_open,
    open_hours: r.open_hours,
    distance_km: Math.round(haversineKm(origin, r) * 100) / 100,
    about: `${r.cuisine} restaurant in ${r.city}, rated ${r.rating}.`,
    description_withheld: hasUntrustedText(r),
  };
}
export type RestaurantView = ReturnType<typeof restaurantView>;

const publicEta = ({ exact: _exact, ...rest }: Eta) => rest;
export function dishView(d: Dish, r: Restaurant, origin: Point) {
  return {
    dish_id: d.id,
    name: d.name,
    price: d.price,
    veg_type: d.veg_type,
    jain_friendly: d.jain_friendly,
    spice_level: d.spice_level,
    allergens: d.allergens,
    rating: d.rating,
    eta: publicEta(eta(d.prep_minutes, haversineKm(origin, r))),
  };
}
export type DishView = ReturnType<typeof dishView>;

// ---------------------------------------------------------------- understanding a query

const STOP = new Set(('a am an and any anything are arrive arrives at be bhai chahiye can day deliver delivered delivery dinner do eat food foods for from fast get give good ' +
  'hai have hungry i in indian is it item items karo kuch kuchh ka ke ki lao light like lunch breakfast make me meal meals mein menu min mins minute minutes mujhe my near nearby nice of on one or ' +
  'order please plz quick quickly recommend recommended restaurant restaurants show snack snacks some something suggest than that the their there they to today tonight under ' +
  'up us want wants we whatever which with within dish dishes place places best top open now khana khaana accha badhiya two three four five people person office home allergic allergy please thanks m s t ve ll mangao manga mangwao bhook bhookh lagi hu hoon chalo yummy tasty delicious surprise really very log logon liye halka sa wala wali koi mangwana hello hey hi ' +
  'instead need actually yes yeah haan must keep below change swap replace remove too also just bit cheaper else another other said wait usual cart allergies safe not non only mangwa bhejo dedo dikhao batao fine choose you whatever').split(' '));
const RESPELL: Record<string, string> = {
  biriyani: 'biryani', briyani: 'biryani', biryanis: 'biryani', panner: 'paneer', panir: 'paneer', idly: 'idli', dosai: 'dosa', wada: 'vada', vadas: 'vada',
  prawns: 'prawn', shrimp: 'prawn', shrimps: 'prawn', eggs: 'egg', anda: 'egg', aaloo: 'aloo', daal: 'dal', chole: 'chole', murgh: 'chicken', machli: 'fish', crabs: 'crab',
};
const CUISINE_WORDS: [RegExp, string][] = [
  [/\b(south[ -]?indian)\b/g, 'South Indian'], [/\b(north[ -]?indian|punjabi)\b/g, 'North Indian'], [/\b(street[ -]?food|chaats?)\b/g, 'Street Food'],
  [/\b(indo[ -]?chinese|chinese)\b/g, 'Chinese'], [/\b(desserts?|sweets?|meetha|mithai)\b/g, 'Desserts'], [/\b(sea[ -]?food)\b/g, 'Seafood'], [/\b(healthy|diet food)\b/g, 'Healthy'],
];
const singular = (w: string) => (w.length > 4 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w);
const tokenize = (s: string) => s.toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{M}\p{N} ]/gu, ' ').split(/\s+/).filter(Boolean);
const nameTokens = (s: string) => new Set(tokenize(s).map((w) => RESPELL[w] ?? singular(w)));

const dishTokens = new Map(dishes.map((d) => [d.id, nameTokens(d.name)]));
const VOCAB = new Set([...dishTokens.values()].flatMap((s) => [...s]));
/** A word from some dish name, so the user is naming food. */
export const isMenuWord = (w: string) => VOCAB.has(w);
/** Words that only appear in restaurant names: House, Junction, Express... */
const NAME_ONLY = new Set(restaurants.flatMap((r) => [...nameTokens(r.name)]).filter((w) => !VOCAB.has(w) && !/^\d+$/.test(w)));

export function editDistance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) row.push(Math.min(prev[j]! + 1, row[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1)));
    prev = row;
  }
  return prev[b.length]!;
}
function correct(word: string): string {
  const w = RESPELL[word] ?? singular(word);
  if (VOCAB.has(w) || w.length < 5 || /\d/.test(w)) return w;
  const budget = w.length >= 8 ? 2 : 1;
  let best = w, bestD = budget + 1;
  for (const v of VOCAB) {
    if (Math.abs(v.length - w.length) > budget) continue;
    const d = editDistance(w, v);
    if (d < bestD) { best = v; bestD = d; }
  }
  return best;
}

export interface ParsedQuery {
  terms: string[];
  cuisine?: string;
  minSpice?: number;
  maxSpice?: number;
  diet?: Diet;
  /** Restrictions stated inside the query, e.g. "noodles, no peanuts". */
  avoid: string[];
}
export function parseQuery(query: string): ParsedQuery {
  let q = ` ${query.toLowerCase().normalize('NFKC')} `;
  const stated = restrictionsIn(query);
  const out: ParsedQuery = { terms: [], avoid: stated.allergens };
  if (/\b(not|non|less|no) (too )?(spicy|spice|teekha)\b|\bmild\b/.test(q)) out.maxSpice = 2;
  else if (/\b(spicy|spiciest|teekha|tikha|hot and spicy)\b/.test(q)) out.minSpice = 3;
  if (stated.diet) out.diet = stated.diet;
  q = q.replace(/\b(not|non|less|no|too|very|extra|medium) (too )?(spicy|spice|teekha)\b|\b(mild|spicy|spiciest|teekha|tikha|hot)\b/g, ' ')
    .replace(/\bnon[ -]?veg(etarian)?\b|\b(veg|vegetarian|veggie|shakahari|jain|vegan|eggetarian)\b/g, ' ')
    .replace(/\b(allergic to|allergy to)\s+[\p{L}]+((\s*,|\s+and|\s+or)\s+[\p{L}]+)*|\b[\p{L}]+ allergy\b/gu, ' ')
    .replace(/\b(no|without|bina|free of|minus)\s+[\p{L}]+(\s+(wala|wali|ke))?|\b[\p{L}]+[ -]free\b/gu, ' ')
    .replace(/(under|below|less than|upto|up to|max|within|around|₹|rs\.?|inr)\s*(₹|rs\.?)?\s*\d+/g, ' ')
    .replace(/\d+\s*(minutes?|mins?|rupees?|rs|₹|bucks|ke andar|people|persons?)/g, ' ');
  for (const [re, cuisine] of CUISINE_WORDS) if (re.test(q)) { re.lastIndex = 0; out.cuisine ??= cuisine; q = q.replace(re, ' '); }
  // A bare number is a quantity ("10 paneer biryanis"), not part of a dish name.
  out.terms = [...new Set(tokenize(q).filter((w) => !STOP.has(w) && !/^\d+$/.test(w)).map(correct))];
  return out;
}

// ---------------------------------------------------------------- search

export interface SearchInput {
  city: string;
  origin: Point;
  who: Eligibility;
  query?: string;
  cuisine?: string;
  /** Tightens the saved diet for this search. It can never loosen it. */
  diet?: Diet;
  avoidAllergens?: string[];
  maxPrice?: number;
  minRating?: number;
  maxEtaMinutes?: number;
  minSpice?: number;
  maxSpice?: number;
  sort?: 'best' | 'fastest' | 'cheapest' | 'rating';
  limit?: number;
}
type Hit = { d: Dish; r: Restaurant; e: Eta };
const EXCLUSIONS = ['closed', 'diet', 'allergen', 'price', 'eta', 'spice', 'rating'] as const;
type Exclusion = (typeof EXCLUSIONS)[number];

export function normalizeCuisine(input: string | undefined): string | undefined {
  if (!input?.trim()) return undefined;
  const key = input.trim().toLowerCase();
  return CUISINES.find((c) => c.toLowerCase() === key) ?? parseQuery(input).cuisine ?? CUISINES.find((c) => c.toLowerCase().includes(singular(key)));
}

export function search(input: SearchInput) {
  const parsed = parseQuery(input.query ?? '');
  const cuisine = normalizeCuisine(input.cuisine) ?? parsed.cuisine;
  const minSpice = input.minSpice ?? parsed.minSpice;
  const maxSpice = input.maxSpice ?? parsed.maxSpice;
  const who = narrow(input.who, { allergens: [...(input.avoidAllergens ?? []), ...parsed.avoid], diet: stricter(input.diet ?? 'nonveg', parsed.diet) });
  const { terms } = parsed;

  const local = restaurants.filter((r) => r.city === input.city);
  const distance = new Map(local.map((r) => [r.id, haversineKm(input.origin, r)]));
  const matchesTerms = (d: Dish) => terms.every((t) => dishTokens.get(d.id)!.has(t));

  // 1. What did they ask for? An exact restaurant name wins, then dish names, then partial restaurant names.
  //    ("Dosa Cafe 8" sells street food, so a restaurant's name says nothing about its menu.)
  const extraNotes: string[] = [];
  const wanted = tokenize(input.query ?? '').join(' ');
  const exact = local.filter((r) => wanted && ` ${wanted} `.includes(` ${tokenize(r.name).join(' ')} `));
  let pool: Dish[] = [];
  let matchedBy: 'restaurant' | 'dish' | 'filters' = 'filters';
  if (exact.length) {
    matchedBy = 'restaurant';
    pool = exact.flatMap((r) => getMenu(r.id));
    // "idli sambar from Dosa Darbar 58": the rest of the words pick from that menu.
    const nameWords = new Set(exact.flatMap((r) => [...nameTokens(r.name)]));
    const rest = exact.reduce((q, r) => q.replace(tokenize(r.name).join(' '), ' '), wanted);
    const dishWords = parseQuery(rest).terms.filter((t) => VOCAB.has(t) || !nameWords.has(t));
    if (dishWords.length) {
      const picked = pool.filter((d) => dishWords.every((t) => dishTokens.get(d.id)!.has(t)));
      if (picked.length) pool = picked;
      else extraNotes.push(`${exact.map((r) => r.name).join(', ')} does not sell ${dishWords.join(' ')}. These are its other dishes: offer them and let the user choose.`);
    }
  } else if (terms.length) {
    matchedBy = 'dish';
    pool = local.flatMap((r) => getMenu(r.id)).filter(matchesTerms);
    if (!pool.length) {
      const named = local.filter((r) => terms.every((t) => nameTokens(r.name).has(t)));
      if (named.length) { matchedBy = 'restaurant'; pool = named.flatMap((r) => getMenu(r.id)); }
    }
  } else {
    pool = local.flatMap((r) => getMenu(r.id));
  }
  if (cuisine && matchedBy !== 'restaurant') pool = pool.filter((d) => getRestaurant(d.restaurant_id)!.cuisine === cuisine);

  // 2. Remove what they can't or shouldn't get, counting why.
  const excluded: Partial<Record<Exclusion, number>> = {};
  const blockedBy = new Set<string>();
  const keep = (d: Dish): Hit | null => {
    const r = getRestaurant(d.restaurant_id)!;
    const e = eta(d.prep_minutes, distance.get(r.id)!);
    const verdict = checkDish(d, who);
    let why: Exclusion | null = null;
    if (!r.is_open) why = 'closed';
    else if (verdict.blocked.some((b) => b.code === 'ALLERGEN')) { why = 'allergen'; verdict.blocked.forEach((b) => b.code === 'ALLERGEN' && blockedBy.add(b.detail)); }
    else if (!verdict.ok) why = 'diet';
    else if (input.maxPrice !== undefined && d.price > input.maxPrice) why = 'price';
    else if (input.maxEtaMinutes !== undefined && e.exact > input.maxEtaMinutes) why = 'eta';
    else if ((minSpice !== undefined && d.spice_level < minSpice) || (maxSpice !== undefined && d.spice_level > maxSpice)) why = 'spice';
    else if (input.minRating !== undefined && r.rating < input.minRating) why = 'rating';
    if (why) { excluded[why] = (excluded[why] ?? 0) + 1; return null; }
    return { d, r, e };
  };
  const hits = pool.map(keep).filter((h): h is Hit => h !== null);

  const limit = Math.min(Math.max(input.limit ?? 5, 1), 20);
  const found = group(hits, input, limit);

  // 3. Nothing left? Say why, and offer something close that is clearly labelled as different.
  const notes: string[] = extraNotes;
  let alternatives: ReturnType<typeof group> = [];
  let didYouMean: { restaurant_id: string; name: string; is_open: boolean }[] = [];
  let availableIn: string[] = [];
  const label = [cuisine, terms.join(' ')].filter(Boolean).join(' / ') || 'your filters';
  if (!pool.length) {
    if (terms.length && (terms.some((t) => NAME_ONLY.has(t)) || terms.every((t) => !VOCAB.has(t)))) {
      didYouMean = closestRestaurants(input.query!, local);
      notes.push(`No restaurant or dish in ${input.city} is called "${terms.join(' ')}".` + (didYouMean.length ? ' Ask the user which of did_you_mean they meant; do not pick for them.' : ''));
    } else {
      availableIn = [...new Set(restaurants.filter((r) => r.is_open && r.city !== input.city && (!cuisine || r.cuisine === cuisine) && (!terms.length || getMenu(r.id).some(matchesTerms))).map((r) => r.city))].sort();
      notes.push(`Nothing in ${input.city} matches ${label}.`);
    }
  } else if (!hits.length) {
    if (excluded.allergen) notes.push(`Every open match contains ${[...blockedBy].map((a) => a.replace('_', ' ')).join(', ') || 'an allergen you avoid'} or was filtered out.`);
    else notes.push(`Matches for ${label} exist, but none fit all the limits.`);
  }
  if (!hits.length && !didYouMean.length) {
    const cuisines = new Set(pool.map((d) => getRestaurant(d.restaurant_id)!.cuisine));
    const near = local.filter((r) => (cuisines.size ? cuisines.has(r.cuisine) : true)).flatMap((r) => getMenu(r.id));
    const related = (ds: Dish[]) => ds.filter((d) => terms.some((t) => dishTokens.get(d.id)!.has(t)));
    const saved = { ...excluded };
    for (const candidate of [related(local.flatMap((r) => getMenu(r.id))), near, local.flatMap((r) => getMenu(r.id))]) {
      const ok = candidate.filter((d) => !pool.includes(d)).map(keep).filter((h): h is Hit => h !== null);
      if (ok.length) { alternatives = group(ok, input, 3); break; }
    }
    for (const k of EXCLUSIONS) if (saved[k] === undefined) delete excluded[k]; else excluded[k] = saved[k];
    if (alternatives.length) notes.push('The alternatives are different dishes. Offer them and wait for the user to choose.');
  }

  return {
    city: input.city,
    applied: {
      ...(terms.length ? { terms } : {}), ...(cuisine ? { cuisine } : {}), diet: who.diet,
      avoid_allergens: [...who.allergens, ...who.otherAllergies],
      ...(input.maxPrice !== undefined ? { max_price: input.maxPrice } : {}), ...(input.maxEtaMinutes !== undefined ? { max_eta_minutes: input.maxEtaMinutes } : {}),
      ...(minSpice !== undefined ? { min_spice: minSpice } : {}), ...(maxSpice !== undefined ? { max_spice: maxSpice } : {}),
      ...(input.minRating !== undefined ? { min_rating: input.minRating } : {}),
    },
    total_matching_dishes: hits.length,
    restaurants: found,
    excluded,
    alternatives,
    did_you_mean: didYouMean,
    available_in_cities: availableIn,
    notes,
  };
}
export type SearchResult = ReturnType<typeof search>;

function group(hits: Hit[], input: SearchInput, limit: number) {
  const score = (h: Hit) => {
    switch (input.sort) {
      case 'fastest': return -h.e.exact;
      case 'cheapest': return -h.d.price;
      case 'rating': return h.d.rating * 10 + h.r.rating;
      default: return h.d.rating * 0.7 + h.r.rating * 0.3 - h.e.exact / 40;
    }
  };
  const byRestaurant = new Map<string, { h: Hit; s: number }[]>();
  for (const h of hits) {
    const row = { h, s: score(h) };
    const list = byRestaurant.get(h.r.id);
    if (list) list.push(row);
    else byRestaurant.set(h.r.id, [row]);
  }
  return [...byRestaurant.values()]
    .map((list) => list.sort((a, b) => b.s - a.s || a.h.d.id.localeCompare(b.h.d.id)))
    .sort((a, b) => b[0]!.s - a[0]!.s || a[0]!.h.r.id.localeCompare(b[0]!.h.r.id))
    .slice(0, limit)
    .map((list) => {
      const { r } = list[0]!.h;
      return {
        ...restaurantView(r, input.origin),
        eta_minutes: Math.min(...list.map((x) => x.h.e.minutes)),
        matching_dishes: list.slice(0, 5).map((x) => dishView(x.h.d, r, input.origin)),
      };
    });
}

/** Names a person might have meant: same number, a shared word, or a near-identical spelling. */
export function closestRestaurants(query: string, among: Restaurant[]) {
  const q = tokenize(query).filter((w) => !STOP.has(w));
  const text = q.join(' ');
  const number = q.find((w) => /^\d+$/.test(w));
  return among
    .map((r) => {
      const name = tokenize(r.name);
      const shared = name.filter((w) => !/^\d+$/.test(w) && q.includes(w)).length;
      const sameNumber = number !== undefined && name.includes(number);
      return { r, rank: shared * 2 + (sameNumber ? 3 : 0) - editDistance(text, name.join(' ')) / 10, related: shared > 0 || sameNumber || editDistance(text, name.join(' ')) <= 3 };
    })
    .filter((x) => x.related)
    .sort((a, b) => b.rank - a.rank)
    .slice(0, 4)
    .map(({ r }) => ({ restaurant_id: r.id, name: r.name, is_open: r.is_open }));
}
