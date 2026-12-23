/**
 * Independent regression checks for Twiggy Genie.
 * Copy to tests/third-review.test.ts and run npm test -- tests/third-review.test.ts
 * Uses the project's testDb (PGlite by default, or a disposable TEST_DATABASE_URL).
 * Local MCP server, rules plus scripted model calls. No cloud credentials needed.
 */
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { MockLanguageModelV4, simulateReadableStream } from 'ai/test';
import { listOrders, viewCart } from '../src/server/commerce';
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

function scripted(steps: (string | [string, Record<string, unknown>])[]) {
  let i = 0;
  const model = new MockLanguageModelV4({
    doStream: async () => {
      const step = steps[i++] ?? 'Okay.';
      const call = typeof step !== 'string';
      const chunks = [
        { type: 'stream-start', warnings: [] },
        ...(call ? [{type: 'tool-call', toolCallId: 'test-' + i, toolName: step[0], input: JSON.stringify(step[1])}]
          : [{type:'text-start', id:'t'}, {type:'text-delta', id:'t', delta:step}, {type:'text-end', id:'t'}]),
        {type:'finish', finishReason:{unified:call ? 'tool-calls' : 'stop', raw:undefined},
          usage:{inputTokens:{total:10,noCache:10,cacheRead:0,cacheWrite:0},outputTokens:{total:5,text:5,reasoning:0}}},
      ];
      return {stream: simulateReadableStream({chunks: chunks as never[]})};
    },
  });
  setTestModels([{id:'scripted', model}]);
}

// A plain declaration must never act as an instruction to add a dish.
it.each([
  'I have a peanut and a milk allergy',
  'I have a severe peanut and mild milk allergy',
  'I am allergic to dairy products and peanuts',
])('cannot buy chikki after "%s"', async declaration => {
  const c = await customer();
  await c.send('peanut chikki');
  const original = (await c.cart()).items;
  expect(original).toHaveLength(1);
  expect(original[0]?.allergens).toContain('peanut');
  await c.send(declaration);
  const after = (await c.cart()).items;
  expect.soft(after.reduce((n, i) => n + i.quantity, 0)).toBeLessThanOrEqual(1);
  await c.send('review my order');
  await c.send('yes');
  expect((await c.orders()).map(o => [o.total, o.items])).toEqual([]);
});

it('control - a simple allergy is enforced after the dish is in the cart', async () => {
  const c = await customer();
  await c.send('peanut chikki');
  await c.send('I have a peanut and milk allergy');
  const review = await c.send('review my order');
  expect(review.tools.some(t => t.output?.error?.code === 'ALLERGEN_BLOCKED')).toBe(true);
  await c.send('yes');
  expect(await c.orders()).toHaveLength(0);
});

it.each(["don't order", 'cancel', 'stop'])('"%s" does not declare that nobody has an allergy', async refusal => {
  const c = await customer();
  await c.send('peanut chikki');
  const ask = await c.send('my son has an allergy');
  expect(ask.reply).toMatch(/which foods/i);
  await c.send(refusal);
  const offer = await c.send('review my order');
  await c.send('yes');
  expect.soft(offer.tools.some(t => t.name === 'preview_order' && t.output?.ok)).toBe(false);
  expect((await c.orders()).map(o => o.total)).toEqual([]);
});

it('control - a clear answer of none can resume ordering', async () => {
  const c = await customer();
  await c.send('masala dosa');
  await c.send('my son has an allergy');
  await c.send('none');
  await c.send('review my order');
  await c.send('yes');
  expect(await c.orders()).toHaveLength(1);
});

it.each(['is my order confirmed', 'is it confirmed', 'my place'])('"%s" does not authorize a purchase', async text => {
  const c = await customer();
  await c.send('masala dosa');
  expect(c.pending()).toBe(true);
  await c.send(text);
  expect((await c.orders()).map(o => o.total)).toEqual([]);
});

it('control - the punctuated status question does not order', async () => {
  const c = await customer();
  await c.send('masala dosa');
  expect(c.pending()).toBe(true);
  await c.send('is my order confirmed?');
  expect(await c.orders()).toHaveLength(0);
});

it('an unpunctuated status check cannot cancel an active order', async () => {
  const c = await orderedDosa();
  expect((await c.send('Can I cancel my order?')).reply).toMatch(/should i cancel/i);
  await c.send('is it confirmed');
  expect((await c.orders())[0]?.status).not.toBe('CANCELLED');
});

it.each(['Is my budget 600?', 'Is it under 600?', 'raise my budget to 400'])('"%s" does not authorize a 544 rupee total', async text => {
  const c = await customer();
  await c.send('masala dosa under 300');
  const two = await c.send('make it two');
  expect((await c.cart()).total).toBe(544);
  expect(two.tools.some(t => t.output?.error?.code === 'OVER_LIMIT')).toBe(true);
  await c.send(text);
  const review = await c.send('review my order');
  await c.send('yes');
  expect.soft(review.tools.some(t => t.output?.error?.code === 'OVER_LIMIT')).toBe(true);
  expect((await c.orders()).map(o => o.total)).toEqual([]);
});

it.each(['Will my order change if I remove the dosa?', "I would prefer you didn't remove the dosa",
  "Please don't remove the dosa or make it spicy"])('no destructive edit for "%s"', async text => {
  const c = await customer();
  await c.send('masala dosa');
  const before = (await c.cart()).items;
  expect(before).toHaveLength(1);
  await c.send(text);
  expect((await c.cart()).items).toEqual(before);
});

it('control - a direct request to remove the dosa still works', async () => {
  const c = await customer();
  await c.send('masala dosa');
  expect((await c.cart()).items).toHaveLength(1);
  await c.send('remove the dosa');
  expect((await c.cart()).items).toEqual([]);
});

it.each(['What is in my cart?', 'Please do not remove the dosa. What is in my cart?'])('scripted model cannot delete the only item for "%s"', async text => {
  const c = await customer();
  await c.send('masala dosa');
  const before = (await c.cart()).items;
  expect(before).toHaveLength(1);
  scripted([['add_to_cart', {dish_id:before[0]!.dish_id, mode:'set', quantity:0}], 'Done.']);
  await c.send(text);
  expect((await c.cart()).items).toEqual(before);
});

it.each(['peanut chikki', 'chicken biryani'])('selects the second alternative actually offered for %s', async text => {
  const c = await customer('veg', ['peanut']);
  const r = await c.send(text);
  const results = r.tools.find(t => t.name === 'search_restaurants')?.output;
  expect(results?.restaurants).toHaveLength(0);
  // For multiple restaurants, both the message and the dish cards offer one item from each.
  const shown = results.alternatives.map((x: any) => x.matching_dishes[0]);
  expect(shown.length).toBeGreaterThanOrEqual(2);
  expect(r.reply).toContain(shown[1].name);
  expect(r.reply).toContain('₹' + shown[1].price);
  await c.send('the second one');
  expect((await c.cart()).items.map(i => [i.dish_id,i.name,i.unit_price])).toEqual([
    [shown[1].dish_id, shown[1].name, shown[1].price]
  ]);
});

it.each(['confirm','Yes, cancel it'])('control - "%s" cancels exactly the active order while retaining the dessert', async text => {
  const c = await orderedDosa();
  const id = (await c.orders())[0]!.order_id;
  await c.send('gulab jamun');
  expect(c.pending()).toBe(true);
  const q = await c.send('Can I cancel my order?');
  expect(q.reply).toContain(id);
  await c.send(text);
  expect((await c.orders()).map(o => [o.order_id,o.status])).toEqual([[id,'CANCELLED']]);
  expect((await c.cart()).items[0]?.name).toMatch(/gulab jamun/i);
});

it('control - confirm actually replaces the old cart and buys nothing', async () => {
  const c = await customer();
  await c.send('masala dosa');
  expect((await c.send('peanut chikki')).reply).toMatch(/replace/i);
  await c.send('confirm');
  expect(await c.orders()).toHaveLength(0);
  expect((await c.cart()).items.map(i=>i.dish_id)).toEqual(['D0756']);
});

