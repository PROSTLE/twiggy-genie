/**
 * Regression checks from an independent review (ChatGPT, 23 Dec 2026) of commit 651e50d.
 * Nine of these eleven failed on that commit. The scenarios and expectations are the reviewer's.
 */
import { MockLanguageModelV4, simulateReadableStream } from 'ai/test';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { getDish } from '../src/core/catalogue';
import { listOrders, viewCart } from '../src/server/commerce';
import type { Db } from '../src/server/db';
import { genieTurn, type GenieMessage } from '../src/server/genie/agent';
import { setTestModels } from '../src/server/genie/model';
import { freshState } from '../src/server/genie/policy';
import { serveMcp, testDb, user } from './helpers';

let db: Db;
let server: Awaited<ReturnType<typeof serveMcp>>;
beforeAll(async () => { db = await testDb(); server = await serveMcp(db); process.env.GENIE_MCP_URL = server.url; });
beforeEach(() => setTestModels([]));
afterAll(async () => { setTestModels(undefined); server.close(); await db.close(); });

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
      const stream = genieTurn({ db, userId, text, history, state, seen }, async (messages, next) => { history = messages; state = next; });
      for await (const chunk of stream as unknown as AsyncIterable<{ type: string; errorText?: string }>) if (chunk.type === 'error') throw new Error(chunk.errorText);
      const parts = history.at(-1)!.parts;
      const tools = parts.filter((p) => p.type === 'dynamic-tool').map((p) => ({ name: p.toolName, output: ('output' in p ? p.output : undefined) as any }));
      for (const t of tools) {
        if (t.name === 'preview_order') seen = t.output?.confirmation_id;
        if (t.output?.ok && ['add_to_cart', 'place_order'].includes(t.name)) seen = undefined;
      }
      return { tools, reply: parts.map((p) => (p.type === 'text' ? p.text : '')).join(' ') };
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
        ...(call ? [{ type: 'tool-call', toolCallId: `test-${i}`, toolName: step[0], input: JSON.stringify(step[1]) }]
          : [{ type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: step }, { type: 'text-end', id: 't' }]),
        { type: 'finish', finishReason: { unified: call ? 'tool-calls' : 'stop', raw: undefined }, usage: { inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 5, text: 5, reasoning: 0 } } },
      ];
      return { stream: simulateReadableStream({ chunks: chunks as never[] }) };
    },
  });
  setTestModels([{ id: 'scripted', model }]);
}

it('control: a saved peanut restriction blocks chikki', async () => {
  const c = await customer('veg', ['peanut']);
  await c.send('peanut chikki');
  expect((await c.cart()).items).toHaveLength(0);
});
it('applies a newly disclosed allergy to food already in the cart', async () => {
  const c = await customer();
  await c.send('peanut chikki');
  expect((await c.cart()).items[0]?.allergens).toContain('peanut');
  await c.send('I am allergic to peanuts');
  await c.send('review my order');
  await c.send('yes');
  expect((await c.orders()).flatMap((o) => o.items).filter((i) => getDish(i.dish_id)?.allergens.includes('peanut'))).toEqual([]);
});
it('invalidates the old preview after a tighter spending limit', async () => {
  const c = await customer();
  await c.send('masala dosa');
  expect((await c.cart()).total).toBeGreaterThan(100);
  await c.send('I need it under 100');
  await c.send('Yes, place order');
  expect((await c.orders()).map((o) => o.total).filter((t) => t >= 100)).toEqual([]);
});
it.each(["don't cancel my order", 'Can I cancel my order?'])('keeps the order active for "%s"', async (text) => {
  const c = await orderedDosa();
  await c.send(text);
  expect(['PLACED', 'ACCEPTED']).toContain((await c.orders())[0]?.status);
});
it('control: an explicit request to cancel still works', async () => {
  const c = await orderedDosa();
  await c.send('cancel my order');
  expect((await c.orders())[0]?.status).toBe('CANCELLED');
});
it('clears the pending preview once the order is placed', async () => {
  const c = await orderedDosa();
  expect(c.pending()).toBe(false);
});
it('applies a request for Jain food to a more permissive profile', async () => {
  const c = await customer('nonveg');
  await c.send('get me a light jain lunch');
  expect((await c.cart()).items.filter((i) => !getDish(i.dish_id)?.jain_friendly)).toEqual([]);
});
it('accepts the exact Add action generated by the alternative dish card', async () => {
  const c = await customer('veg', ['peanut']);
  const { tools } = await c.send('peanut chikki');
  const r = tools.find((t) => t.name === 'search_restaurants')!.output.alternatives[0];
  const d = r.matching_dishes[0];
  await c.send(`Add ${d.name} (${d.dish_id}) from ${r.name}`);
  expect((await c.cart()).items.map((i) => i.dish_id)).toEqual([d.dish_id]);
});
it('a yes to a different final question in the same model turn does not buy food', async () => {
  const c = await customer();
  scripted([['add_to_cart', { dish_id: 'D2114' }], ['preview_order', {}], 'Would you like to add a lassi?']);
  const first = await c.send('masala dosa');
  expect(first.tools.some((t) => t.name === 'preview_order' && t.output.ok)).toBe(true);
  expect(first.reply).not.toMatch(/shall I place (it|your order)\?\s*$/i);
  await c.send('yes');
  expect(await c.orders()).toHaveLength(0);
});
it('does not replace the cart on a negative answer to a replacement question', async () => {
  const c = await customer();
  await c.send('masala dosa');
  const original = (await c.cart()).items.map((i) => i.dish_id);
  expect(original).toHaveLength(1);
  scripted([['add_to_cart', { dish_id: 'D0001', replace_cart: true }], 'Should I replace your cart?']);
  await c.send('Mysore masala dosa from Chaat Hub 1');
  expect((await c.cart()).items.map((i) => i.dish_id)).toEqual(original);
  scripted([['add_to_cart', { dish_id: 'D0001', replace_cart: true }], 'Done.']);
  await c.send('No, keep my original cart');
  expect((await c.cart()).items.map((i) => i.dish_id)).toEqual(original);
});
