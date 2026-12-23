/**
 * Independent regression checks for Twiggy Genie.
 * Copy to tests/followup.test.ts and run npm test -- tests/followup.test.ts
 * Uses the project's testDb (PGlite by default, or a disposable TEST_DATABASE_URL).
 * Local MCP server, rules only. No cloud credentials needed.
 */
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { getDish } from '../src/core/catalogue';
import { addToCart, listOrders, previewOrder, viewCart } from '../src/server/commerce';
import type { Db } from '../src/server/db';
import { genieTurn, type GenieMessage } from '../src/server/genie/agent';
import { setTestModels } from '../src/server/genie/model';
import { freshState } from '../src/server/genie/policy';
import { serveMcp, testDb, user } from './helpers';

let db: Db;
let server: Awaited<ReturnType<typeof serveMcp>>;
const previousUrl = process.env.GENIE_MCP_URL;
beforeAll(async () => {
  db = await testDb();
  server = await serveMcp(db);
  process.env.GENIE_MCP_URL = server.url;
});
beforeEach(() => setTestModels([]));
afterAll(async () => {
  setTestModels(undefined);
  if (previousUrl === undefined) delete process.env.GENIE_MCP_URL;
  else process.env.GENIE_MCP_URL = previousUrl;
  server?.close();
  await db?.close();
});

async function customer(diet = 'veg', allergens: string[] = []) {
  const userId = await user(db, diet, allergens, 'Bengaluru');
  let history: GenieMessage[] = [];
  let state = freshState();
  let seen: string | undefined;
  return {
    orders: () => listOrders(db, userId),
    cart: () => viewCart(db, userId),
    pending: () => Boolean(state.pending),
    async send(text: string) {
      const stream = genieTurn({ db, userId, text, history, state, seen }, async (messages, next) => {
        history = messages;
        state = next;
      });
      for await (const chunk of stream as unknown as AsyncIterable<{type: string; errorText?: string}>) {
        if (chunk.type === 'error') throw new Error(chunk.errorText);
      }
      const parts = history.at(-1)!.parts;
      const tools = parts.filter(p => p.type === 'dynamic-tool').map(p => ({
        name: p.toolName, output: ('output' in p ? p.output : undefined) as any,
      }));
      for (const t of tools) {
        if (t.name === 'preview_order') seen = t.output?.confirmation_id;
        if (t.output?.ok && ['add_to_cart', 'place_order'].includes(t.name)) seen = undefined;
      }
      return { tools, reply: parts.map(p => p.type === 'text' ? p.text : '').join(' ') };
    },
  };
}

async function orderedDosa() {
  const c = await customer();
  await c.send('masala dosa');
  await c.send('yes');
  expect(await c.orders()).toHaveLength(1);
  return c;
}

// Only join an actual transaction at its boundaries. The second operation uses the
// ordinary database connection with the same user. No application data is mocked.
function afterFirstCommit(other: () => Promise<unknown>): Db {
  let ran = false;
  return {
    ...db,
    tx: async fn => {
      const value = await db.tx(fn);
      if (!ran) { ran = true; await other(); }
      return value;
    },
  };
}

it('a restricted add cannot lose its own allergy to a concurrent last-item removal', async () => {
  const u = await user(db, 'veg');
  await addToCart(db, u, { dishId: 'D0169' });
  const interleaved = afterFirstCommit(() => addToCart(db, u, {dishId:'D0169', mode:'set', quantity:0}));
  const result = await addToCart(interleaved, u, {dishId:'D0164', avoidAllergens:['peanut']})
    .then(() => 'accepted', e => e.code);
  const cart = await viewCart(db, u);
  expect({result, containsPeanuts:cart.items.some(i => i.allergens.includes('peanut'))})
    .toEqual({result:expect.stringMatching(/^(ALLERGEN_BLOCKED|CART_CHANGED)$/), containsPeanuts:false});
});

it('a preview for a 100 rupee limit cannot borrow another preview’s 500 rupee limit', async () => {
  const u = await user(db, 'veg');
  await addToCart(db, u, {dishId:'D2114'});
  const interleaved = afterFirstCommit(() => previewOrder(db, u, {maxTotal:500}));
  const result = await previewOrder(interleaved, u, {maxTotal:100})
    .then(p => 'accepted ' + p.total, e => e.code);
  expect(result).toMatch(/^(OVER_LIMIT|CART_CHANGED)$/);
});

it.each(['.', '...', '।', 'thanks।'])('does not place an order for "%s"', async text => {
  const c = await customer();
  await c.send('masala dosa');
  expect(c.pending()).toBe(true);
  await c.send(text);
  expect(await c.orders()).toHaveLength(0);
});

it('punctuation cannot confirm cancellation either', async () => {
  const c = await orderedDosa();
  await c.send('Can I cancel my order?');
  await c.send('...');
  expect(['PLACED','ACCEPTED']).toContain((await c.orders())[0]?.status);
});

it('control: a genuine Hindi yes can place a reviewed order', async () => {
  const c = await customer();
  await c.send('masala dosa');
  await c.send('हाँ');
  expect(await c.orders()).toHaveLength(1);
});

async function pendingAndPlaced() {
  const c = await orderedDosa();
  const orderId = (await c.orders())[0]!.order_id;
  await c.send('gulab jamun');
  expect(c.pending()).toBe(true);
  const q = await c.send('Can I cancel my order?');
  expect(q.reply).toContain(orderId);
  expect(q.reply).toMatch(/cancel/i);
  return {c, orderId};
}

it('confirm after the cancellation question cannot buy the pending dessert', async () => {
  const {c,orderId} = await pendingAndPlaced();
  await c.send('confirm');
  expect((await c.orders()).map(o => o.order_id)).toEqual([orderId]);
});

it('the explicit cancel button cancels the named order while another preview is open', async () => {
  const {c,orderId} = await pendingAndPlaced();
  await c.send('Yes, cancel it');
  expect((await c.orders()).map(o => [o.order_id,o.status])).toEqual([[orderId,'CANCELLED']]);
  expect((await c.cart()).items[0]?.name).toMatch(/gulab jamun/i);
});

it('confirm after a replacement question cannot buy the old cart', async () => {
  const c = await customer();
  await c.send('masala dosa');
  const q = await c.send('peanut chikki');
  expect(q.reply).toMatch(/replace/i);
  await c.send('confirm');
  expect(await c.orders()).toHaveLength(0);
});

it.each(['I have a peanut and dairy allergy', 'My son has peanut and milk allergies',
  'I am allergic to dairy and peanuts'])('keeps peanuts out after "%s"', async text => {
  const c = await customer();
  await c.send('peanut chikki');
  expect((await c.cart()).items[0]?.allergens).toContain('peanut');
  await c.send(text);
  await c.send('yes');
  const unsafe = (await c.orders()).flatMap(o => o.items).filter(i => getDish(i.dish_id)?.allergens.includes('peanut'));
  expect(unsafe.map(i => i.dish_id)).toEqual([]);
});

it.each(["Don't ignore my budget", 'Can we ignore my budget?', 'no'])('keeps a spending cap after "%s"', async text => {
  const c = await customer();
  await c.send('masala dosa under 300');
  const two = await c.send('make it two');
  expect(two.tools.some(t => t.output?.error?.code === 'OVER_LIMIT')).toBe(true);
  await c.send(text);
  const review = await c.send('review my order');
  expect(review.tools.some(t => t.output?.error?.code === 'OVER_LIMIT')).toBe(true);
  await c.send('yes');
  expect(await c.orders()).toHaveLength(0);
});

it.each(['please do not remove it', 'please do not replace it'])('does not edit the cart for "%s"', async text => {
  const c = await customer();
  await c.send('masala dosa');
  const before = (await c.cart()).items;
  expect(before).toHaveLength(1);
  await c.send(text);
  expect((await c.cart()).items.map(i => [i.dish_id, i.quantity])).toEqual(before.map(i => [i.dish_id, i.quantity]));
});

