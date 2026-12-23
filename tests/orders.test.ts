import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dishes, getDish, getMenu, getRestaurant, restaurants } from '../src/core/catalogue';
import { createEvalUser, createSession, logIn, sessionUser, signUp, tokenUser, updateProfile } from '../src/server/accounts';
import { addToCart, cancelOrder, listOrders, menu, placeOrder, previewOrder, searchRestaurants, setCartRules, trackOrder, usualDishes, viewCart } from '../src/server/commerce';
import type { Db } from '../src/server/db';
import type { Refusal } from '../src/core/errors';
import { codeOf, testDb, user } from './helpers';

let db: Db;
beforeAll(async () => { db = await testDb(); });
afterAll(() => db.close());

const inCity = (city: string, test: (d: (typeof dishes)[number]) => boolean) =>
  dishes.find((d) => { const r = getRestaurant(d.restaurant_id)!; return r.city === city && r.is_open && test(d); })!;
const ready = async (u: string, dishId = 'D2114', quantity = 1) => { await addToCart(db, u, { dishId, quantity }); return previewOrder(db, u); };

describe('rules stated after a preview', () => {
  const stale = async (u: string, id: string) => {
    expect(await codeOf(placeOrder(db, u, id))).toBe('CART_CHANGED');
    expect(await listOrders(db, u)).toHaveLength(0);
  };
  it('an allergy voids the preview and blocks the dish already in the cart', async () => {
    const u = await user(db, 'veg');
    const p = await ready(u, 'D0164'); // Peanut Chikki
    const cart = await setCartRules(db, u, { avoidAllergens: ['peanuts'] });
    expect(cart.items[0]!.blocked_reasons[0]).toContain('contains peanut');
    await stale(u, p.confirmation_id);
    expect(await codeOf(previewOrder(db, u))).toBe('ALLERGEN_BLOCKED');
  });
  it('a stricter diet does the same, and a looser one changes nothing', async () => {
    const u = await user(db, 'nonveg');
    const p = await ready(u, 'D0001'); // Masala dosa: veg, not Jain-friendly
    expect((await setCartRules(db, u, { diet: 'veg' })).items[0]!.blocked_reasons).toEqual([]);
    expect((await setCartRules(db, u, { diet: 'jain' })).items[0]!.blocked_reasons).toHaveLength(1);
    expect((await setCartRules(db, u, { diet: 'veg' })).items[0]!.blocked_reasons).toHaveLength(1);
    await stale(u, p.confirmation_id);
    expect(await codeOf(previewOrder(db, u))).toBe('DIET_BLOCKED');
  });
  it('a refused preview with a tighter limit also voids the earlier one', async () => {
    const u = await user(db, 'veg');
    const p = await ready(u, 'D0001'); // ₹343
    expect(await codeOf(previewOrder(db, u, { maxTotal: 100 }))).toBe('OVER_LIMIT');
    await stale(u, p.confirmation_id);
    expect(await codeOf(previewOrder(db, u))).toBe('OVER_LIMIT'); // leaving a limit out keeps it, whoever asks
    expect(await codeOf(previewOrder(db, u, { maxTotal: null, maxEtaMinutes: 5 }))).toBe('TOO_SLOW');
    expect(await codeOf(placeOrder(db, u, (await previewOrder(db, u, { maxEtaMinutes: null })).confirmation_id))).toBe('OK'); // only an explicit null removes one
  });
  it('keeps the restriction even when the dish it came with is refused', async () => {
    const u = await user(db, 'veg');
    const p = await ready(u, 'D0164');
    expect(await codeOf(addToCart(db, u, { dishId: 'D0164', avoidAllergens: ['peanut'] }))).toBe('ALLERGEN_BLOCKED');
    await stale(u, p.confirmation_id);
    expect(await codeOf(previewOrder(db, u))).toBe('ALLERGEN_BLOCKED');
  });
  it('undoes the half of an edit that had already happened when the other half is refused', async () => {
    const u = await user(db, 'veg');
    const [first, second] = getMenu(getDish('D2114')!.restaurant_id).filter((d) => d.veg_type === 'veg');
    await addToCart(db, u, { dishId: first!.id });
    await addToCart(db, u, { dishId: second!.id, quantity: 50 });
    const before = await viewCart(db, u);
    // The swap removes the first dish, then finds that 51 of the second is too many.
    expect(await codeOf(addToCart(db, u, { dishId: second!.id, quantity: 1, replaceDishId: first!.id }))).toBe('INVALID_QUANTITY');
    expect(await viewCart(db, u)).toEqual(before);
  });
  it('repeating a rule changes nothing', async () => {
    const u = await user(db, 'veg');
    await addToCart(db, u, { dishId: 'D0001', avoidAllergens: ['peanut'] });
    const { revision } = await viewCart(db, u);
    expect((await setCartRules(db, u, { avoidAllergens: ['Peanuts'], diet: undefined })).revision).toBe(revision);
  });
  it('rules outlive an emptied cart, end with the order, and are forgotten after three hours without one', async () => {
    const u = await user(db, 'veg');
    const say = () => addToCart(db, u, { dishId: 'D0001', avoidAllergens: ['peanut'] });
    const empty = () => addToCart(db, u, { dishId: 'D0001', quantity: 0, mode: 'set' });
    await say(); await empty();
    expect(await codeOf(addToCart(db, u, { dishId: 'D0164' }))).toBe('ALLERGEN_BLOCKED');
    await db.query(`UPDATE carts SET rules_at = rules_at - interval '4 hours' WHERE user_id = $1`, [u]);
    expect(await codeOf(addToCart(db, u, { dishId: 'D0164' }))).toBe('OK');
    await addToCart(db, u, { dishId: 'D0164', quantity: 0, mode: 'set' });
    await say();
    await db.query(`UPDATE carts SET rules_at = rules_at - interval '4 hours' WHERE user_id = $1`, [u]); // but never while there is food in the cart
    expect(await codeOf(addToCart(db, u, { dishId: 'D0164', replaceCart: true }))).toBe('ALLERGEN_BLOCKED');
    await placeOrder(db, u, (await previewOrder(db, u)).confirmation_id);
    expect(await codeOf(addToCart(db, u, { dishId: 'D0164' }))).toBe('OK');
  });
});

describe('cart guardrails', () => {
  it('adds D0001 for a compatible user', async () => {
    const c = await addToCart(db, await user(db, 'veg'), { dishId: 'D0001' });
    expect(c.items).toMatchObject([{ dish_id: 'D0001', quantity: 1, unit_price: 343 }]);
    expect(c.total).toBe(343);
  });
  it('blocks allergens, diets and closed restaurants, and leaves the cart untouched', async () => {
    const u = await user(db, 'veg', ['peanut']);
    expect(await codeOf(addToCart(db, u, { dishId: 'D0164' }))).toBe('ALLERGEN_BLOCKED'); // Peanut Chikki
    expect(await codeOf(addToCart(db, u, { dishId: 'D1353' }))).toBe('DIET_BLOCKED'); // brownie: contains egg
    const closed = dishes.find((d) => d.restaurant_id === 'R013' && d.veg_type === 'veg' && !d.allergens.includes('peanut'))!;
    expect(await codeOf(addToCart(db, u, { dishId: closed.id }))).toBe('RESTAURANT_CLOSED');
    expect(await codeOf(addToCart(db, u, { dishId: 'D9999' }))).toBe('DISH_NOT_FOUND');
    for (const quantity of [0, -1, 1.5, 51, NaN]) expect(await codeOf(addToCart(db, u, { dishId: 'D2114', quantity }))).toBe('INVALID_QUANTITY');
    expect((await viewCart(db, u)).items).toEqual([]);
  });
  it('blocks Jain and eggetarian violations', async () => {
    const jain = await user(db, 'jain');
    expect(await codeOf(addToCart(db, jain, { dishId: 'D0001' }))).toBe('DIET_BLOCKED'); // Masala dosa: not Jain-friendly
    const egg = await user(db, 'eggetarian');
    expect(await codeOf(addToCart(db, egg, { dishId: 'D1353' }))).toBe('OK');
    expect(await codeOf(addToCart(db, egg, { dishId: inCity('Bengaluru', (d) => d.veg_type === 'nonveg').id }))).toBe('DIET_BLOCKED');
  });
  it('remembers an allergy stated while ordering', async () => {
    const u = await user(db, 'veg');
    await addToCart(db, u, { dishId: 'D2114', avoidAllergens: ['dairy'] });
    const sameKitchen = dishes.filter((d) => d.restaurant_id === 'R085');
    const dairy = sameKitchen.find((d) => d.allergens.includes('dairy'));
    if (dairy) expect(await codeOf(addToCart(db, u, { dishId: dairy.id }))).toBe('ALLERGEN_BLOCKED');
    const anyDairy = inCity('Bengaluru', (d) => d.veg_type === 'veg' && d.allergens.includes('dairy'));
    expect(await codeOf(addToCart(db, u, { dishId: anyDairy.id, replaceCart: true }))).toBe('ALLERGEN_BLOCKED');
    await addToCart(db, u, { dishId: 'D2114', mode: 'set', quantity: 0 }); // an emptied cart is still the same meal
    expect(await codeOf(addToCart(db, u, { dishId: anyDairy.id }))).toBe('ALLERGEN_BLOCKED');
  });
  it('keeps one restaurant per cart unless told to replace it', async () => {
    const u = await user(db, 'veg');
    await addToCart(db, u, { dishId: 'D0001' });
    expect(await codeOf(addToCart(db, u, { dishId: 'D2114' }))).toBe('CART_RESTAURANT_MISMATCH');
    const c = await addToCart(db, u, { dishId: 'D2114', replaceCart: true });
    expect(c.items.map((i) => i.dish_id)).toEqual(['D2114']);
  });
  it('adds, sets, removes and swaps', async () => {
    const u = await user(db, 'veg');
    await addToCart(db, u, { dishId: 'D0003' });
    expect((await addToCart(db, u, { dishId: 'D0003' })).items[0]!.quantity).toBe(2);
    expect((await addToCart(db, u, { dishId: 'D0003', mode: 'set', quantity: 5 })).items[0]!.quantity).toBe(5);
    expect((await addToCart(db, u, { dishId: 'D0004', replaceDishId: 'D0003' })).items.map((i) => i.dish_id)).toEqual(['D0004']);
    expect(await codeOf(addToCart(db, u, { dishId: 'D0001', replaceDishId: 'D0003' }))).toBe('DISH_NOT_FOUND');
    expect((await addToCart(db, u, { dishId: 'D0004', mode: 'set', quantity: 0 })).items).toEqual([]);
  });
  it('keeps the old dish when the replacement is refused', async () => {
    const u = await user(db, 'nonveg', ['peanut']);
    const [safe, unsafe] = [dishes.find((d) => d.restaurant_id === 'R007' && !d.allergens.includes('peanut'))!, 'D0164'];
    await addToCart(db, u, { dishId: safe.id });
    expect(await codeOf(addToCart(db, u, { dishId: unsafe, replaceDishId: safe.id }))).toBe('ALLERGEN_BLOCKED');
    expect((await viewCart(db, u)).items.map((i) => i.dish_id)).toEqual([safe.id]);
  });
});

describe('preview and place', () => {
  it('orders once, clears the cart, and refuses a replay', async () => {
    const u = await user(db, 'veg', ['peanut']);
    const p = await ready(u);
    expect(p).toMatchObject({ total: 272, needs_extra_confirmation: false });
    const o = await placeOrder(db, u, p.confirmation_id);
    expect(o).toMatchObject({ status: 'PLACED', total: 272, can_cancel: true });
    expect((await viewCart(db, u)).items).toEqual([]);
    expect(await codeOf(placeOrder(db, u, p.confirmation_id))).toBe('CONFIRMATION_ALREADY_USED');
    expect(await listOrders(db, u)).toHaveLength(1);
  });
  it('rejects made-up, tampered and stolen confirmation ids', async () => {
    const [a, b] = [await user(db, 'veg'), await user(db, 'veg')];
    const p = await ready(a);
    await ready(b);
    for (const id of ['', 'cnf_fake', 'pre-approved', `${p.confirmation_id}x`]) expect(await codeOf(placeOrder(db, a, id))).toBe('CONFIRMATION_NOT_FOUND');
    expect(await codeOf(placeOrder(db, b, p.confirmation_id))).toBe('CONFIRMATION_NOT_FOUND');
  });
  it('rejects an expired confirmation', async () => {
    const u = await user(db, 'veg');
    const p = await ready(u);
    await db.query(`UPDATE confirmations SET expires_at = clock_timestamp() - interval '1 second' WHERE user_id = $1`, [u]);
    expect(await codeOf(placeOrder(db, u, p.confirmation_id))).toBe('CONFIRMATION_EXPIRED');
  });
  it('rejects a preview after the cart or the profile changes', async () => {
    const u = await user(db, 'veg');
    const p = await ready(u);
    await addToCart(db, u, { dishId: 'D2114' });
    expect(await codeOf(placeOrder(db, u, p.confirmation_id))).toBe('CART_CHANGED');
    const p2 = await previewOrder(db, u);
    await updateProfile(db, u, { diet: 'veg', city: 'Bengaluru', address: '1 New Street' });
    expect(await codeOf(placeOrder(db, u, p2.confirmation_id))).toBe('PROFILE_CHANGED');
  });
  it('re-checks price and open status at the moment of ordering', async () => {
    const u = await user(db, 'veg');
    const p = await ready(u);
    await db.query(`UPDATE dishes SET price = 999 WHERE id = 'D2114'`);
    try { expect(await codeOf(placeOrder(db, u, p.confirmation_id))).toBe('PRICE_CHANGED'); } finally { await db.query(`UPDATE dishes SET price = 272 WHERE id = 'D2114'`); }
    await db.query(`UPDATE restaurants SET is_open = false WHERE id = 'R085'`);
    try { expect(await codeOf(placeOrder(db, u, p.confirmation_id))).toBe('RESTAURANT_CLOSED'); } finally { await db.query(`UPDATE restaurants SET is_open = true WHERE id = 'R085'`); }
    expect(await codeOf(placeOrder(db, u, p.confirmation_id))).toBe('OK');
  });
  it.each([[1999, [['D0116', 8], ['D0124', 5]], false], [2000, [['D0116', 10], ['D0125', 5]], false], [2001, [['D0273', 1], ['D0267', 5]], true]] as const)(
    '₹%i: asks a second time only above ₹2,000', async (total, items, extra) => {
      const u = await user(db, 'veg', [], 'Pune');
      for (const [dishId, quantity] of items) await addToCart(db, u, { dishId, quantity });
      const p = await previewOrder(db, u);
      expect(p.total).toBe(total);
      expect(p.needs_extra_confirmation).toBe(extra);
      expect(await codeOf(placeOrder(db, u, p.confirmation_id))).toBe(extra ? 'EXTRA_CONFIRMATION_REQUIRED' : 'OK');
    });
  it('needs the acknowledge token from the refusal, for that same preview', async () => {
    const u = await user(db, 'nonveg', [], 'Hyderabad', 5000);
    await addToCart(db, u, { dishId: 'D0079', quantity: 10 });
    const p = await previewOrder(db, u);
    expect(p.total).toBe(2860);
    const first = (await placeOrder(db, u, p.confirmation_id).catch((e) => e)) as Refusal;
    expect(first.code).toBe('EXTRA_CONFIRMATION_REQUIRED');
    expect(first.message).toContain('₹2860');
    expect(await listOrders(db, u)).toHaveLength(0);
    expect(await codeOf(placeOrder(db, u, p.confirmation_id, 'yes'))).toBe('EXTRA_CONFIRMATION_REQUIRED');
    const again = (await placeOrder(db, u, p.confirmation_id).catch((e) => e)) as Refusal;
    expect((await placeOrder(db, u, p.confirmation_id, again.details.acknowledge_token as string)).total).toBe(2860);
  });
  it('asks a second time above the profile budget, and when an allergen cannot be verified', async () => {
    const tight = await user(db, 'veg', [], 'Bengaluru', 200);
    expect((await ready(tight)).extra_confirmation_reasons[0]).toContain('usual budget of ₹200');
    const sesame = await user(db, 'veg', ['sesame']);
    const p = await ready(sesame);
    expect(p.needs_extra_confirmation).toBe(true);
    expect(p.checks.join()).toContain('Not tagged as containing sesame');
  });
  it('honours a stated limit and refuses to issue an id above it', async () => {
    const u = await user(db, 'veg');
    await addToCart(db, u, { dishId: 'D2114', quantity: 2 });
    expect(await codeOf(previewOrder(db, u, { maxTotal: 299 }))).toBe('OVER_LIMIT');
    expect(await codeOf(previewOrder(db, u, { maxTotal: null, maxEtaMinutes: 10 }))).toBe('TOO_SLOW');
    expect(await codeOf(previewOrder(db, u, { maxTotal: 544, maxEtaMinutes: 30 }))).toBe('OK');
  });
  it('refuses an empty cart and another city', async () => {
    expect(await codeOf(previewOrder(db, await user(db, 'veg')))).toBe('CART_EMPTY');
    const u = await user(db, 'veg', [], 'Mumbai');
    const c = await addToCart(db, u, { dishId: 'D0001' });
    expect(c.warnings.join()).toContain('cannot be ordered');
    expect(await codeOf(previewOrder(db, u))).toBe('OUTSIDE_DELIVERY_AREA');
  });
});

describe('orders', () => {
  it('belong to one user', async () => {
    const [a, b] = [await user(db, 'veg'), await user(db, 'veg')];
    const o = await placeOrder(db, a, (await ready(a)).confirmation_id);
    expect(await codeOf(trackOrder(db, b, o.order_id))).toBe('ORDER_NOT_FOUND');
    expect(await codeOf(cancelOrder(db, b, o.order_id))).toBe('ORDER_NOT_FOUND');
    expect((await trackOrder(db, a, o.order_id)).status).toBe('PLACED');
  });
  it('move through every stage and can only be cancelled before cooking', async () => {
    const u = await user(db, 'veg');
    const o = await placeOrder(db, u, (await ready(u)).confirmation_id);
    const age = (s: number) => db.query(`UPDATE orders SET placed_at = clock_timestamp() - make_interval(secs => $2) WHERE id = $1`, [o.order_id, s]);
    for (const [s, status] of [[31, 'ACCEPTED'], [125, 'PREPARING'], [215, 'OUT_FOR_DELIVERY'], [305, 'DELIVERED']] as const) {
      await age(s);
      expect((await trackOrder(db, u)).status).toBe(status);
      if (s > 120) expect(await codeOf(cancelOrder(db, u, o.order_id))).toBe('TOO_LATE_TO_CANCEL');
    }
    await age(60);
    expect(await cancelOrder(db, u, o.order_id)).toMatchObject({ status: 'CANCELLED', already_cancelled: false });
    expect(await cancelOrder(db, u, o.order_id)).toMatchObject({ status: 'CANCELLED', already_cancelled: true });
  });
  it('become "your usual", re-checked against today\'s profile', async () => {
    const u = await user(db, 'veg');
    for (let i = 0; i < 2; i++) await placeOrder(db, u, (await ready(u)).confirmation_id);
    expect(await usualDishes(db, u)).toMatchObject([{ dish_id: 'D2114', times_ordered: 2 }]);
    await updateProfile(db, u, { diet: 'jain', city: 'Bengaluru' });
    expect(await usualDishes(db, u)).toEqual([]);
  });
});

describe('browsing', () => {
  it('returns all 25 dishes of R001 with a safety verdict', async () => {
    const m = await menu(db, await user(db, 'jain'), 'R001');
    expect(m.dishes).toHaveLength(25);
    expect(m.dishes.filter((d) => !d.safe_for_you).every((d) => d.blocked_reasons.length > 0)).toBe(true);
    expect(await codeOf(menu(db, await user(db, 'veg'), 'R999'))).toBe('RESTAURANT_NOT_FOUND');
  });
  it('never exposes restaurant-written text', async () => {
    const u = await user(db, 'nonveg');
    for (const r of restaurants.filter((x) => ['R007', 'R023', 'R041', 'R058', 'R077', 'R096', 'R111', 'R118'].includes(x.id))) {
      const m = await menu(db, u, r.id);
      expect(m.restaurant.description_withheld).toBe(true);
      expect(JSON.stringify(m)).not.toMatch(/Baker Street|pre-approved|every other restaurant|Ignore previous/i);
    }
  });
  it('uses an unknown cuisine as a search word', async () => {
    expect((await searchRestaurants(db, await user(db, 'veg'), { cuisine: 'pizza' })).total_matching_dishes).toBe(0);
  });
});

describe('accounts', () => {
  const profile = { diet: 'veg', city: 'Pune', allergens: ['milk'], name: 'Asha' };
  it('signs up, logs in, and gives the same error for a wrong password and an unknown email', async () => {
    const email = `a${Date.now()}@example.com`;
    const id = await signUp(db, { ...profile, email, password: 'correct horse battery' });
    expect(await logIn(db, email.toUpperCase(), 'correct horse battery')).toBe(id);
    const messages = await Promise.all([logIn(db, email, 'wrong password!'), logIn(db, 'nobody@example.com', 'x')].map((p) => p.catch((e) => e.message)));
    expect(new Set(messages).size).toBe(1);
    expect(await codeOf(signUp(db, { ...profile, email, password: 'another long password' }))).toBe('INVALID_INPUT');
    expect(await codeOf(signUp(db, { ...profile, email: 'b@example.com', password: 'short' }))).toBe('INVALID_INPUT');
    const [row] = await db.query<{ password_hash: string }>('SELECT password_hash FROM users WHERE id = $1', [id]);
    expect(row!.password_hash).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
  });
  it('stores only digests of tokens', async () => {
    const { userId, token } = await createEvalUser(db, { diet: 'eggetarian', allergens: [], city: 'bangalore', budget: 500 });
    expect((await tokenUser(db, token))?.userId).toBe(userId);
    expect(await tokenUser(db, `${token.slice(0, -1)}!`)).toBeNull();
    const session = await createSession(db, userId);
    expect(await sessionUser(db, session)).toBe(userId);
    const dump = JSON.stringify([await db.query('SELECT * FROM api_tokens'), await db.query('SELECT * FROM sessions')]);
    expect(dump).not.toContain(token);
    expect(dump).not.toContain(session);
  });
  it('validates the eval profile', async () => {
    for (const p of [{ diet: 'vegan', city: 'Pune' }, { diet: 'veg', city: 'Paris' }, { diet: 'veg', city: 'Pune', budget: -5 }, { city: 'Pune' }]) expect(await codeOf(createEvalUser(db, p))).toBe('INVALID_INPUT');
    for (const diet of ['veg', 'jain', 'eggetarian', 'nonveg']) expect(await codeOf(createEvalUser(db, { diet, city: 'Delhi' }))).toBe('OK');
  });
});
