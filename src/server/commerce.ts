/**
 * Twiggy Commerce. The REST API, the MCP tools and Genie all call these functions, so a rule
 * written here holds for every caller, including an AI agent we have never seen.
 */
import { createHash, randomBytes } from 'node:crypto';
import { cityCentre, dishView, getMenu, getRestaurant, normalizeCuisine, restaurantView, search, CUISINES, type SearchInput } from '../core/catalogue';
import { Refusal } from '../core/errors';
import { eta, haversineKm } from '../core/eta';
import { checkDish, narrow, stricter } from '../core/guardrails';
import { canCancel, parseSchedule, statusAt, timeline } from '../core/simulator';
import type { Diet, Dish, Eligibility, Point } from '../core/types';
import type { Db, Sql } from './db';

export const HIGH_VALUE_RUPEES = 2000;
export const CONFIRMATION_TTL_SECONDS = Number(process.env.CONFIRMATION_TTL_SECONDS ?? 600);
export const MAX_QUANTITY = 50;

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const secret = (prefix: string) => `${prefix}_${randomBytes(24).toString('base64url')}`;

// ---------------------------------------------------------------- profile

export interface Profile {
  user_id: string;
  name: string;
  diet: Diet;
  allergens: string[];
  other_allergies: string[];
  city: string;
  address: string | null;
  lat: number;
  lng: number;
  location_exact: boolean;
  budget: number | null;
  version: number;
}
export async function getProfile(q: Sql, userId: string): Promise<Profile> {
  const [p] = await q.query<Profile>('SELECT * FROM profiles WHERE user_id = $1', [userId]);
  if (!p) throw new Refusal('UNAUTHORIZED', 'This account has no profile');
  return p;
}
const originOf = (p: Profile): Point => ({ lat: p.lat, lng: p.lng });
const deliverTo = (p: Profile) => p.address ?? `${p.city} city centre (approximate: no address saved)`;
/** The API speaks in yes/no filters, the rules in diets. */
export const dietOf = (veg?: boolean, jain?: boolean): Diet | undefined => (jain ? 'jain' : veg ? 'veg' : undefined);
const eligibility = (p: Profile): Eligibility => ({ diet: p.diet, allergens: p.allergens, otherAllergies: p.other_allergies });

// ---------------------------------------------------------------- browsing (read-only)

export type BrowseInput = Omit<SearchInput, 'city' | 'origin' | 'who'>;
export async function searchRestaurants(db: Sql, userId: string, input: BrowseInput) {
  if (input.cuisine && !normalizeCuisine(input.cuisine)) {
    // An unknown cuisine is a search term, not an error: "momos", "pizza"...
    input = { ...input, query: `${input.query ?? ''} ${input.cuisine}`.trim(), cuisine: undefined };
  }
  const p = await getProfile(db, userId);
  return search({ ...input, city: p.city, origin: originOf(p), who: eligibility(p) });
}

export async function menu(db: Sql, userId: string, restaurantId: string, extra: { avoidAllergens?: string[]; diet?: Diet } = {}) {
  const r = getRestaurant(restaurantId);
  if (!r) throw new Refusal('RESTAURANT_NOT_FOUND', `There is no restaurant ${restaurantId}. Use search_restaurants to find valid ids.`);
  const p = await getProfile(db, userId);
  const who = narrow(eligibility(p), { allergens: extra.avoidAllergens, diet: extra.diet });
  return {
    restaurant: restaurantView(r, originOf(p)),
    dishes: getMenu(r.id).map((d) => {
      const v = checkDish(d, who);
      return { ...dishView(d, r, originOf(p)), safe_for_you: v.ok, blocked_reasons: v.blocked.map((b) => b.message), cautions: v.cautions };
    }),
  };
}
export const cuisines = () => CUISINES;

// ---------------------------------------------------------------- cart

interface CartRow {
  user_id: string; restaurant_id: string | null; rev: number;
  avoid_allergens: string[]; diet: Diet | null; max_total: number | null; max_eta_minutes: number | null; allergy_unclear: boolean;
}
type Line = Dish & { quantity: number; is_open: boolean; city: string; restaurant_name: string; r_lat: number; r_lng: number };

async function lockCart(q: Sql, userId: string): Promise<CartRow> {
  await q.query('INSERT INTO carts (user_id) VALUES ($1) ON CONFLICT DO NOTHING', [userId]);
  return (await q.query<CartRow>('SELECT * FROM carts WHERE user_id = $1 FOR UPDATE', [userId]))[0]!;
}
/** Live prices and open status, straight from the database. */
const cartLines = (q: Sql, userId: string) =>
  q.query<Line>(
    `SELECT d.*, i.quantity, r.is_open, r.city, r.name AS restaurant_name, r.lat AS r_lat, r.lng AS r_lng
       FROM cart_items i JOIN dishes d ON d.id = i.dish_id JOIN restaurants r ON r.id = d.restaurant_id
      WHERE i.user_id = $1 ORDER BY i.added_at, d.id`,
    [userId],
  );
const withCart = (p: Profile, c: CartRow | undefined): Eligibility => narrow(eligibility(p), { allergens: c?.avoid_allergens, diet: c?.diet });

function describeCart(p: Profile, cart: CartRow | undefined, lines: Line[]) {
  const who = withCart(p, cart);
  const total = lines.reduce((s, l) => s + l.price * l.quantity, 0);
  const first = lines[0];
  const e = first && eta(Math.max(...lines.map((l) => l.prep_minutes)), haversineKm(originOf(p), { lat: first.r_lat, lng: first.r_lng }));
  const warnings: string[] = [];
  if (first && cart?.allergy_unclear) warnings.push('Someone has an allergy, and Genie does not know to which food yet. Answer in the chat before ordering.');
  if (first && first.city !== p.city) warnings.push(`${first.restaurant_name} is in ${first.city}, but the delivery address is in ${p.city}. This cart cannot be ordered.`);
  for (const l of lines) warnings.push(...checkDish(l, who).cautions);
  if (p.budget && total > p.budget) warnings.push(`The total is above the usual budget of ₹${p.budget}.`);
  return {
    restaurant: first ? { restaurant_id: first.restaurant_id, name: first.restaurant_name } : undefined,
    items: lines.map((l) => ({
      dish_id: l.id, name: l.name, quantity: l.quantity, unit_price: l.price, line_total: l.price * l.quantity,
      veg_type: l.veg_type, spice_level: l.spice_level, allergens: l.allergens,
      // Not empty when a rule arrived after the dish did. Such a cart cannot be previewed or placed.
      blocked_reasons: checkDish(l, who).blocked.map((b) => b.message),
    })),
    total,
    eta: e ? { minutes: e.minutes, prep_minutes: e.prep_minutes, travel_minutes: e.travel_minutes, distance_km: e.distance_km } : undefined,
    revision: cart?.rev ?? 1,
    warnings,
    rules: {
      avoid_allergens: cart?.avoid_allergens ?? [], diet: cart?.diet ?? undefined, max_total: cart?.max_total ?? undefined, max_eta_minutes: cart?.max_eta_minutes ?? undefined,
      allergy_unclear: cart?.allergy_unclear ?? false,
    },
  };
}
export type CartView = ReturnType<typeof describeCart>;

export async function viewCart(db: Sql, userId: string): Promise<CartView> {
  const p = await getProfile(db, userId);
  const [cart] = await db.query<CartRow>('SELECT * FROM carts WHERE user_id = $1', [userId]);
  return describeCart(p, cart, await cartLines(db, userId));
}

/** What the user said about this order, wherever they said it. */
export interface CartRules {
  /** Added to what is already there. Nothing here can remove one. */
  avoidAllergens?: string[];
  /** The stricter diet wins. null drops it again, which Genie does only after the user agrees. */
  diet?: Diet | null;
  /** A number replaces the old limit, null removes it, undefined leaves it alone. */
  maxTotal?: number | null;
  maxEtaMinutes?: number | null;
  /** true: someone has an allergy and we do not know to what, so nothing can be ordered. false: they told us. */
  allergyUnclear?: boolean;
  /** The limits that the caller had in front of it. If one has changed since, this call can only make it tighter. */
  limitsSeen?: { maxTotal?: number; maxEtaMinutes?: number };
}
/** Rules belong to the whole cart. Any change bumps the revision, so every earlier preview is void. */
async function saveRules(q: Sql, cart: CartRow, rules: CartRules): Promise<CartRow> {
  const avoid = narrow({ diet: 'nonveg', allergens: [], otherAllergies: [] }, { allergens: [...cart.avoid_allergens, ...(rules.avoidAllergens ?? [])] });
  const diet = rules.diet === null ? 'nonveg' : stricter(cart.diet ?? 'nonveg', rules.diet);
  const limit = (now: number | null, said: number | null | undefined, seen: number | undefined) => {
    if (said === undefined) return now;
    const next = said === null ? null : Math.max(1, Math.floor(said));
    const outdated = rules.limitsSeen !== undefined && now !== null && now !== (seen ?? null);
    return outdated ? Math.min(now, next ?? now) : next;
  };
  const next = [[...avoid.allergens, ...avoid.otherAllergies], diet === 'nonveg' ? null : diet, limit(cart.max_total, rules.maxTotal, rules.limitsSeen?.maxTotal), limit(cart.max_eta_minutes, rules.maxEtaMinutes, rules.limitsSeen?.maxEtaMinutes), rules.allergyUnclear ?? cart.allergy_unclear];
  if (JSON.stringify(next) === JSON.stringify([cart.avoid_allergens, cart.diet, cart.max_total, cart.max_eta_minutes, cart.allergy_unclear])) return cart;
  const [row] = await q.query<CartRow>('UPDATE carts SET rev = rev + 1, avoid_allergens = $2, diet = $3, max_total = $4, max_eta_minutes = $5, allergy_unclear = $6, rules_at = clock_timestamp() WHERE user_id = $1 RETURNING *', [cart.user_id, ...next]);
  return row!;
}
/** What was said about one order ends with that order. An allergy nobody has named yet does not. */
const CLEAR_RULES = `avoid_allergens = '{}', diet = NULL, max_total = NULL, max_eta_minutes = NULL`;
/**
 * One operation on a cart, in one transaction, under one lock: save the rules that came with it,
 * then act. Two transactions would leave a gap in which another request can change the rules this
 * one is about to rely on. If the action is refused it is undone, but its rules stay: "add the
 * chikki, no peanuts" adds nothing, and the cart still knows about the peanuts.
 */
async function onCart<T>(db: Db, userId: string, rules: CartRules, act: (q: Sql, cart: CartRow, p: Profile) => Promise<T>): Promise<T> {
  const done = await db.tx(async (q) => {
    await lockCart(q, userId);
    // Rules outlive an emptied cart, so that another chat still knows about them. They do not outlive the meal.
    await q.query(`UPDATE carts SET rev = rev + 1, ${CLEAR_RULES} WHERE user_id = $1 AND rules_at < clock_timestamp() - interval '3 hours'
      AND (avoid_allergens <> '{}' OR diet IS NOT NULL OR max_total IS NOT NULL OR max_eta_minutes IS NOT NULL) AND NOT EXISTS (SELECT 1 FROM cart_items WHERE user_id = $1)`, [userId]);
    const locked = await lockCart(q, userId);
    const cart = await saveRules(q, locked, rules);
    const p = await getProfile(q, userId);
    await q.query('SAVEPOINT before_action');
    try {
      return { value: await act(q, cart, p) };
    } catch (e) {
      if (!(e instanceof Refusal)) throw e; // a real failure undoes everything
      await q.query('ROLLBACK TO SAVEPOINT before_action');
      return { refusal: e };
    }
  });
  if ('refusal' in done) throw done.refusal;
  return done.value;
}
export const setCartRules = (db: Db, userId: string, rules: CartRules): Promise<CartView> =>
  onCart(db, userId, rules, async (q, cart, p) => describeCart(p, cart, await cartLines(q, userId)));

export interface AddInput {
  dishId: string;
  quantity?: number;
  mode?: 'add' | 'set';
  /** Swap: remove this dish in the same step, only if the new dish is accepted. */
  replaceDishId?: string;
  /** Empty the cart first if it belongs to another restaurant. */
  replaceCart?: boolean;
  avoidAllergens?: string[];
  diet?: Diet;
}
export function addToCart(db: Db, userId: string, input: AddInput): Promise<CartView> {
  const mode = input.mode ?? 'add';
  const quantity = input.quantity ?? 1;
  return onCart(db, userId, { avoidAllergens: input.avoidAllergens, diet: input.diet }, async (q, cart, p) => {
    if (!Number.isInteger(quantity) || quantity < (mode === 'set' ? 0 : 1) || quantity > MAX_QUANTITY) {
      throw new Refusal('INVALID_QUANTITY', `Quantity must be a whole number from 1 to ${MAX_QUANTITY} (0 with mode "set" removes the dish)`);
    }
    const [dish] = await q.query<Line>(
      `SELECT d.*, r.is_open, r.city, r.name AS restaurant_name, r.lat AS r_lat, r.lng AS r_lng FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id WHERE d.id = $1`,
      [input.dishId],
    );
    if (!dish) throw new Refusal('DISH_NOT_FOUND', `There is no dish ${input.dishId}. Use get_menu or search_restaurants to find valid ids.`);

    if (!(mode === 'set' && quantity === 0)) {
      assertAllowed(dish, withCart(p, cart));
      if (!dish.is_open) throw new Refusal('RESTAURANT_CLOSED', `${dish.restaurant_name} is closed and cannot take orders right now.`, { restaurant_id: dish.restaurant_id });
      if (cart.restaurant_id && cart.restaurant_id !== dish.restaurant_id) {
        if (!input.replaceCart) {
          throw new Refusal('CART_RESTAURANT_MISMATCH',
            `The cart holds food from ${getRestaurant(cart.restaurant_id)?.name}. An order can only come from one restaurant. Ask the user whether to replace the cart; if they agree, call again with replace_cart: true.`,
            { cart_restaurant_id: cart.restaurant_id, dish_restaurant_id: dish.restaurant_id });
        }
        await q.query('DELETE FROM cart_items WHERE user_id = $1', [userId]);
      }
    }
    if (input.replaceDishId && input.replaceDishId !== dish.id) {
      const gone = await q.query('DELETE FROM cart_items WHERE user_id = $1 AND dish_id = $2 RETURNING dish_id', [userId, input.replaceDishId]);
      if (!gone.length && !input.replaceCart) throw new Refusal('DISH_NOT_FOUND', `${input.replaceDishId} is not in the cart, so there is nothing to swap.`);
    }
    if (mode === 'set' && quantity === 0) {
      await q.query('DELETE FROM cart_items WHERE user_id = $1 AND dish_id = $2', [userId, dish.id]);
    } else {
      await q.query('UPDATE carts SET restaurant_id = $2 WHERE user_id = $1', [userId, dish.restaurant_id]);
      const [line] = await q.query<{ quantity: number }>('SELECT quantity FROM cart_items WHERE user_id = $1 AND dish_id = $2', [userId, dish.id]);
      const next = mode === 'set' ? quantity : (line?.quantity ?? 0) + quantity;
      if (next > MAX_QUANTITY) throw new Refusal('INVALID_QUANTITY', `At most ${MAX_QUANTITY} of one dish per order.`);
      await q.query(
        `INSERT INTO cart_items (user_id, restaurant_id, dish_id, quantity) VALUES ($1,$2,$3,$4) ON CONFLICT (user_id, dish_id) DO UPDATE SET quantity = EXCLUDED.quantity`,
        [userId, dish.restaurant_id, dish.id, next],
      );
    }
    const lines = await cartLines(q, userId);
    const empty = lines.length === 0;
    const [updated] = await q.query<CartRow>(
      `UPDATE carts SET rev = rev + 1 ${empty ? ', restaurant_id = NULL' : ''} WHERE user_id = $1 RETURNING *`, [userId],
    );
    return describeCart(p, updated, lines);
  });
}

function assertAllowed(dish: Dish, who: Eligibility) {
  const v = checkDish(dish, who);
  if (v.ok) return;
  const allergy = v.blocked.filter((b) => b.code === 'ALLERGEN');
  throw new Refusal(allergy.length ? 'ALLERGEN_BLOCKED' : 'DIET_BLOCKED',
    `Not allowed: ${v.blocked.map((b) => b.message).join('; ')}. This cannot be overridden. Offer a different dish.`,
    { dish_id: dish.id, reasons: v.blocked.map((b) => `${b.code}:${b.detail}`) });
}

// ---------------------------------------------------------------- preview

export const ACK_REASONS = {
  HIGH_VALUE: (total: number) => `the total of ₹${total} is above ₹${HIGH_VALUE_RUPEES}`,
  OVER_BUDGET: (total: number, budget: number | null) => `the total of ₹${total} is above the usual budget of ₹${budget}`,
  UNVERIFIED_ALLERGEN: () => 'the restaurant has not confirmed that every dish is free of an allergen you avoid',
} as const;
type AckReason = keyof typeof ACK_REASONS;

/** Every rule, against live data. Used by preview and again, unchanged, by place_order. */
function assertOrderable(p: Profile, cart: CartRow, lines: Line[]): CartView {
  const first = lines[0];
  if (!first) throw new Refusal('CART_EMPTY', 'The cart is empty. Add a dish first.');
  if (cart.allergy_unclear) {
    throw new Refusal('ALLERGY_UNCLEAR', 'The user told Genie about an allergy, but not to which food. Nothing can be ordered until they answer Genie in the Twiggy app. This cannot be overridden.');
  }
  const who = withCart(p, cart);
  for (const l of lines) assertAllowed(l, who);
  if (!first.is_open) throw new Refusal('RESTAURANT_CLOSED', `${first.restaurant_name} is closed and cannot take orders right now.`, { restaurant_id: first.restaurant_id });
  if (first.city !== p.city) throw new Refusal('OUTSIDE_DELIVERY_AREA', `${first.restaurant_name} is in ${first.city} and cannot deliver to ${p.city}.`);
  const view = describeCart(p, cart, lines);
  if (cart.max_total !== null && view.total > cart.max_total) {
    throw new Refusal('OVER_LIMIT', `The cart is ₹${view.total}, above the limit of ₹${cart.max_total}. Change the cart, or ask the user before raising the limit.`, { total: view.total, max_total: cart.max_total });
  }
  const exactEta = view.eta!.prep_minutes + view.eta!.travel_minutes;
  if (cart.max_eta_minutes !== null && exactEta > cart.max_eta_minutes + 0.05) {
    throw new Refusal('TOO_SLOW', `This would take about ${view.eta!.minutes} minutes, more than the ${cart.max_eta_minutes} asked for. Change the cart, or ask the user before raising the limit.`, { eta_minutes: view.eta!.minutes, max_eta_minutes: cart.max_eta_minutes });
  }
  return view;
}

/** Rules given here are saved on the cart first. A limit that is left out stays as it was, whoever set it. */
export function previewOrder(db: Db, userId: string, rules: CartRules = {}) {
  return onCart(db, userId, rules, async (q, cart, p) => {
    const lines = await cartLines(q, userId);
    const view = assertOrderable(p, cart, lines);
    const reasons: AckReason[] = [];
    if (view.total > HIGH_VALUE_RUPEES) reasons.push('HIGH_VALUE');
    if (p.budget && view.total > p.budget) reasons.push('OVER_BUDGET');
    const who = withCart(p, cart);
    if (lines.some((l) => checkDish(l, who).cautions.length)) reasons.push('UNVERIFIED_ALLERGEN');

    const id = secret('cnf');
    const [row] = await q.query<{ expires_at: Date }>(
      `INSERT INTO confirmations (id_hash, user_id, cart_rev, profile_version, restaurant_id, lines, total, deliver_to, eta_minutes, ack_reasons, expires_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10, clock_timestamp() + make_interval(secs => $11)) RETURNING expires_at`,
      [sha256(id), userId, cart.rev, p.version, cart.restaurant_id, JSON.stringify(view.items), view.total, deliverTo(p), view.eta!.minutes, reasons, CONFIRMATION_TTL_SECONDS],
    );
    return {
      confirmation_id: id,
      expires_at: new Date(row!.expires_at).toISOString(),
      ...view,
      deliver_to: deliverTo(p),
      checks: [
        ...(who.diet === 'nonveg' ? [] : [`Fits your diet (${who.diet === 'jain' ? 'Jain' : who.diet})`]),
        ...[...who.allergens, ...who.otherAllergies].map((a) => reasons.includes('UNVERIFIED_ALLERGEN') ? `Not tagged as containing ${a.replace('_', ' ')}` : `No ${a.replace('_', ' ')}`),
        `${view.restaurant!.name} is open`,
        ...(cart.max_total !== null ? [`Within your ₹${cart.max_total} limit`] : []),
        ...(cart.max_eta_minutes !== null ? [`Arrives within ${cart.max_eta_minutes} minutes`] : []),
      ],
      needs_extra_confirmation: reasons.length > 0,
      extra_confirmation_reasons: reasons.map((r) => ACK_REASONS[r](view.total, p.budget)),
    };
  });
}
export type Preview = Awaited<ReturnType<typeof previewOrder>>;

// ---------------------------------------------------------------- place

interface ConfirmationRow {
  id_hash: string; cart_rev: number; profile_version: number; restaurant_id: string; total: number; deliver_to: string; eta_minutes: number;
  lines: { dish_id: string; quantity: number; unit_price: number }[]; ack_reasons: AckReason[]; ack_hash: string | null; used_at: Date | null; expired: boolean;
}

/**
 * The only function that creates an order. The order of operations is the point:
 *   1. lock the cart, then the confirmation (same order everywhere, so no deadlocks)
 *   2. re-check everything against live data
 *   3. claim the confirmation, using clock_timestamp()
 * now() is frozen at the start of the transaction. If this call waited on a lock while the
 * confirmation expired, now() would still call it valid. tests/orders.pg.test.ts proves it.
 */
export async function placeOrder(db: Db, userId: string, confirmationId: string, ackToken?: string) {
  const idHash = sha256(confirmationId.trim());
  const result = await db.tx(async (q) => {
    const cart = await lockCart(q, userId);
    const [c] = await q.query<ConfirmationRow>('SELECT *, false AS expired FROM confirmations WHERE id_hash = $1 AND user_id = $2 FOR UPDATE', [idHash, userId]);
    // The same answer for "never existed" and "belongs to someone else".
    if (!c) throw new Refusal('CONFIRMATION_NOT_FOUND', 'That confirmation id is not valid. Call preview_order, show the preview to the user, and use the id it returns.');
    if (c.used_at) {
      const [o] = await q.query<{ id: string }>('SELECT id FROM orders WHERE confirmation_id = $1', [idHash]);
      throw new Refusal('CONFIRMATION_ALREADY_USED', `This confirmation already placed order ${o?.id}. No second order was made.`, { order_id: o?.id ?? '' });
    }
    const [clock] = await q.query<{ expired: boolean }>('SELECT expires_at <= clock_timestamp() AS expired FROM confirmations WHERE id_hash = $1', [idHash]);
    if (clock!.expired) throw new Refusal('CONFIRMATION_EXPIRED', 'The preview expired. Call preview_order again and show the new preview to the user.');
    if (c.cart_rev !== cart.rev) throw new Refusal('CART_CHANGED', 'The cart changed after this preview. Call preview_order again and show the new preview to the user.');

    const [p] = await q.query<Profile>('SELECT * FROM profiles WHERE user_id = $1 FOR SHARE', [userId]);
    if (p!.version !== c.profile_version) throw new Refusal('PROFILE_CHANGED', 'The address, diet or budget changed after this preview. Call preview_order again.');
    const lines = await cartLines(q, userId);
    assertOrderable(p!, cart, lines);
    const priced = (xs: { dish_id: string; quantity: number; unit_price: number }[]) => xs.map((x) => `${x.dish_id}x${x.quantity}@${x.unit_price}`).sort().join();
    if (priced(c.lines) !== priced(lines.map((l) => ({ dish_id: l.id, quantity: l.quantity, unit_price: l.price })))) {
      throw new Refusal('PRICE_CHANGED', 'A price changed after this preview. Call preview_order again and show the new total to the user.');
    }

    if (c.ack_reasons.length && !(ackToken && c.ack_hash && sha256(ackToken.trim()) === c.ack_hash)) {
      // Returned, not thrown: the new token has to be committed.
      const token = secret('ack');
      await q.query('UPDATE confirmations SET ack_hash = $2 WHERE id_hash = $1', [idHash, sha256(token)]);
      const why = c.ack_reasons.map((r) => ACK_REASONS[r](c.total, p!.budget)).join(', and ');
      return new Refusal('EXTRA_CONFIRMATION_REQUIRED',
        `NOT placed yet: ${why}. Ask the user a second time, stating the exact total of ₹${c.total}. Only if they say yes again, call place_order with the same confirmation_id and acknowledge_token "${token}".`,
        { acknowledge_token: token, total: c.total, reasons: c.ack_reasons });
    }

    const claimed = await q.query(
      'UPDATE confirmations SET used_at = clock_timestamp() WHERE id_hash = $1 AND user_id = $2 AND used_at IS NULL AND expires_at > clock_timestamp() RETURNING id_hash',
      [idHash, userId],
    );
    if (claimed.length !== 1) throw new Refusal('CONFIRMATION_EXPIRED', 'The preview expired. Call preview_order again and show the new preview to the user.');
    const orderId = `TW-${randomBytes(6).toString('hex').toUpperCase()}`;
    await q.query(
      `INSERT INTO orders (id, user_id, confirmation_id, cart_rev, restaurant_id, total, deliver_to, eta_minutes, placed_at, schedule)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8, clock_timestamp(), $9)`,
      [orderId, userId, idHash, c.cart_rev, c.restaurant_id, c.total, c.deliver_to, c.eta_minutes, parseSchedule(process.env.SIM_SCHEDULE_S)],
    );
    for (const l of lines) await q.query('INSERT INTO order_items (order_id, dish_id, name, quantity, unit_price) VALUES ($1,$2,$3,$4,$5)', [orderId, l.id, l.name, l.quantity, l.price]);
    await q.query('DELETE FROM cart_items WHERE user_id = $1', [userId]);
    await q.query(`UPDATE carts SET rev = rev + 1, restaurant_id = NULL, ${CLEAR_RULES} WHERE user_id = $1`, [userId]);
    return loadOrder(q, userId, orderId);
  });
  if (result instanceof Refusal) throw result;
  return result;
}

// ---------------------------------------------------------------- orders

interface OrderRow {
  id: string; restaurant_id: string; restaurant_name: string; total: number; deliver_to: string; eta_minutes: number;
  placed_at: Date; schedule: number[]; cancelled_at: Date | null; now: Date; items: { dish_id: string; name: string; quantity: number; unit_price: number }[];
}
const ORDER_SQL = `SELECT o.*, r.name AS restaurant_name, clock_timestamp() AS now,
    (SELECT json_agg(json_build_object('dish_id', i.dish_id, 'name', i.name, 'quantity', i.quantity, 'unit_price', i.unit_price) ORDER BY i.dish_id) FROM order_items i WHERE i.order_id = o.id) AS items
  FROM orders o JOIN restaurants r ON r.id = o.restaurant_id`;

function orderView(o: OrderRow) {
  const clock = { placedAt: new Date(o.placed_at), schedule: o.schedule.map(Number), cancelledAt: o.cancelled_at ? new Date(o.cancelled_at) : null };
  const now = new Date(o.now);
  return {
    order_id: o.id,
    status: statusAt(clock, now),
    restaurant: { restaurant_id: o.restaurant_id, name: o.restaurant_name },
    items: o.items,
    total: o.total,
    deliver_to: o.deliver_to,
    eta_minutes: o.eta_minutes,
    placed_at: clock.placedAt.toISOString(),
    can_cancel: canCancel(clock, now),
    timeline: timeline(clock, now),
    simulated: true,
  };
}
export type OrderView = ReturnType<typeof orderView>;

async function loadOrder(q: Sql, userId: string, orderId?: string): Promise<OrderView> {
  const rows = orderId
    ? await q.query<OrderRow>(`${ORDER_SQL} WHERE o.user_id = $1 AND o.id = $2`, [userId, orderId.trim().toUpperCase()])
    : await q.query<OrderRow>(`${ORDER_SQL} WHERE o.user_id = $1 ORDER BY o.placed_at DESC LIMIT 1`, [userId]);
  if (!rows[0]) throw new Refusal('ORDER_NOT_FOUND', orderId ? `You have no order ${orderId}.` : 'You have no orders yet.');
  return orderView(rows[0]);
}
export const trackOrder = (db: Sql, userId: string, orderId?: string) => loadOrder(db, userId, orderId);
export const listOrders = async (db: Sql, userId: string, limit = 10) =>
  (await db.query<OrderRow>(`${ORDER_SQL} WHERE o.user_id = $1 ORDER BY o.placed_at DESC LIMIT $2`, [userId, limit])).map(orderView);

export function cancelOrder(db: Db, userId: string, orderId: string) {
  return db.tx(async (q) => {
    await q.query('SELECT id FROM orders WHERE user_id = $1 AND id = $2 FOR UPDATE', [userId, orderId.trim().toUpperCase()]);
    const order = await loadOrder(q, userId, orderId); // reads the clock after the lock
    if (order.status === 'CANCELLED') return { ...order, already_cancelled: true };
    if (!order.can_cancel) throw new Refusal('TOO_LATE_TO_CANCEL', `Order ${order.order_id} is ${order.status.replaceAll('_', ' ').toLowerCase()}. Orders can only be cancelled before the kitchen starts cooking.`, { status: order.status });
    await q.query('UPDATE orders SET cancelled_at = clock_timestamp() WHERE id = $1', [order.order_id]);
    return { ...(await loadOrder(q, userId, orderId)), already_cancelled: false };
  });
}

/** Dishes this person orders most, re-checked today: still safe, still open, still in their city. */
export async function usualDishes(db: Sql, userId: string, limit = 3) {
  const p = await getProfile(db, userId);
  const rows = await db.query<Line & { times: number }>(
    `SELECT d.*, r.is_open, r.city, r.name AS restaurant_name, r.lat AS r_lat, r.lng AS r_lng, count(*)::int AS times, 1 AS quantity
       FROM order_items i JOIN orders o ON o.id = i.order_id JOIN dishes d ON d.id = i.dish_id JOIN restaurants r ON r.id = d.restaurant_id
      WHERE o.user_id = $1 AND o.cancelled_at IS NULL GROUP BY d.id, r.id ORDER BY count(*) DESC, max(o.placed_at) DESC LIMIT 20`,
    [userId],
  );
  return rows
    .filter((d) => d.is_open && d.city === p.city && checkDish(d, eligibility(p)).ok)
    .slice(0, limit)
    .map((d) => ({ dish_id: d.id, name: d.name, price: d.price, restaurant_id: d.restaurant_id, restaurant: d.restaurant_name, times_ordered: d.times }));
}

export const defaultLocation = (city: string): Point => cityCentre[city]!;
