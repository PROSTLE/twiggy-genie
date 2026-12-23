/** Whole Genie turns against the real /mcp endpoint. Models are scripted, so these run without a network or a key. */
import { MockLanguageModelV4, simulateReadableStream } from 'ai/test';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { getProfile, listOrders, trackOrder, viewCart, addToCart } from '../src/server/commerce';
import type { Db } from '../src/server/db';
import { genieTurn, type GenieMessage, type ToolOutput } from '../src/server/genie/agent';
import { setTestModels, type Candidate } from '../src/server/genie/model';
import { decide, freshState, type GenieState } from '../src/server/genie/policy';
import { serveMcp, testDb, user } from './helpers';

let db: Db;
let server: Awaited<ReturnType<typeof serveMcp>>;
beforeAll(async () => { db = await testDb(); server = await serveMcp(db); process.env.GENIE_MCP_URL = server.url; });
afterAll(async () => { server.close(); await db.close(); });
afterEach(() => setTestModels(undefined));

/** A conversation: each send() is one turn, returning what the user would see. */
function chat(userId: string) {
  let history: GenieMessage[] = [];
  let state: GenieState = freshState();
  return {
    get state() { return state; },
    async send(text: string, seen?: string) {
      const stream = genieTurn({ db, userId, text, history, state, seen }, async (m, s) => { history = m; state = s; });
      for await (const chunk of stream as unknown as AsyncIterable<{ type: string; errorText?: string }>) if (chunk.type === 'error') throw new Error(chunk.errorText);
      const last = history.at(-1)!;
      const tools = last.parts.filter((p) => p.type === 'dynamic-tool').map((p) => ({ name: p.toolName, input: p.input as Record<string, any>, output: (p as { output?: unknown }).output as ToolOutput }));
      return {
        text: last.parts.map((p) => (p.type === 'text' ? p.text : '')).join(' ').trim(),
        tools, names: tools.map((t) => t.name),
        choices: last.parts.flatMap((p) => (p.type === 'data-choices' ? p.data.options : [])),
        preview: tools.findLast((t) => t.name === 'preview_order')?.output, meta: last.metadata!,
      };
    },
  };
}

type Step = { text?: string; call?: [string, Record<string, unknown>] };
const usage = { inputTokens: { total: 100, noCache: 100, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 10, text: 10, reasoning: 0 } };
/** A model that says and calls exactly what the test tells it to. */
function scripted(id: string, steps: Step[]): Candidate & { model: MockLanguageModelV4 } {
  let i = 0;
  const model = new MockLanguageModelV4({
    doStream: async () => {
      const s = steps[i++] ?? { text: '' };
      const parts: unknown[] = [{ type: 'stream-start', warnings: [] }];
      if (s.text) parts.push({ type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: s.text }, { type: 'text-end', id: 't' });
      if (s.call) parts.push({ type: 'tool-call', toolCallId: `c${i}`, toolName: s.call[0], input: JSON.stringify(s.call[1]) });
      parts.push({ type: 'finish', finishReason: { unified: s.call ? 'tool-calls' : 'stop', raw: undefined }, usage });
      return { stream: simulateReadableStream({ chunks: parts as never[] }) };
    },
  });
  return { id, model };
}
const broken = (id: string): Candidate => ({ id, model: new MockLanguageModelV4({ doStream: async () => { throw new Error('503 overloaded'); } }) });

describe('ask or act (decided in code)', () => {
  const who = { diet: 'veg' as const, allergens: [], otherAllergies: [] };
  const line = (name: string) => ({ dish_id: 'D0001', name, quantity: 1 });
  it.each([
    ['something nice', 'ask'], ['make it two', 'ask'], ['order something', 'ask'], ["I'm hungry", 'ask'], ['kuch accha mangao', 'ask'],
    ['chicken biryani for two', 'agent'], ['get me a light jain lunch', 'agent'], ['jain food, gluten free', 'agent'], ['a dessert under 150', 'agent'], ['egg fried rice please', 'agent'],
    ['order something spicy under 300', 'agent'], ['order 10 paneer biryanis for the office', 'agent'], ['order from Spice House 7, whatever they recommend', 'agent'], ['hi', 'agent'], ['where is my order', 'agent'],
  ])('%s -> %s', (text, kind) => expect(decide(text, freshState(), [], who, 'Bengaluru').kind).toBe(kind));
  it('asks which dish when "make it two" could mean several', () => {
    const d = decide('make it two', freshState(), [line('Masala Dosa'), line('Idli Sambar')], who, 'Bengaluru');
    expect(d).toMatchObject({ kind: 'ask', options: ['Masala Dosa', 'Idli Sambar'] });
    expect(decide('make it two', freshState(), [line('Masala Dosa')], who, 'Bengaluru').kind).toBe('agent');
  });
  it('never asks twice in a row', () => expect(decide('anything', { ...freshState(), awaiting: 'clarification' }, [], who, 'Bengaluru').kind).toBe('agent'));
  it('a bare "yes" only orders if ordering was the last question', () => {
    const pending = { confirmationId: 'c', total: 1 };
    expect(decide('yes', { ...freshState(), pending: { ...pending, justAsked: true } }, [line('x')], who, 'Pune').kind).toBe('place');
    expect(decide('yes', { ...freshState(), pending: { ...pending, justAsked: false } }, [line('x')], who, 'Pune').kind).toBe('agent');
    expect(decide('yes, place the order', { ...freshState(), pending: { ...pending, justAsked: false } }, [line('x')], who, 'Pune').kind).toBe('place');
    expect(decide('yes but make it two', { ...freshState(), pending: { ...pending, justAsked: true } }, [line('x')], who, 'Pune').kind).toBe('agent');
  });
});

describe('a whole order, rules only', () => {
  it('search, preview, edit, preview again, yes, tracked', async () => {
    const u = await user(db, 'veg', ['peanut']);
    const c = chat(u);
    const a = await c.send('order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian');
    expect(a.names).toEqual(['search_restaurants', 'add_to_cart', 'preview_order']);
    expect(a.preview).toMatchObject({ ok: true });
    expect(a.preview!.total).toBeLessThan(300);
    expect(await listOrders(db, u)).toHaveLength(0);
    const b = await c.send('make it two');
    expect(b.text).toContain('over your limit of ₹299'); // the limit is the user's, so ask before breaking it
    const d = await c.send('yes');
    expect(d.preview).toMatchObject({ ok: true, total: 544 });
    expect(await listOrders(db, u)).toHaveLength(0);
    const e = await c.send('yes');
    expect(e.names).toEqual(['place_order']);
    expect(e.meta.engine).toBe('code');
    expect(e.text).toContain('placed');
    expect(await listOrders(db, u)).toHaveLength(1);
    expect((await c.send('where is my order?')).text).toMatch(/placed|accepted/);
    expect((await c.send('cancel my order')).text).toContain('cancelled');
    expect((await trackOrder(db, u)).status).toBe('CANCELLED');
  });
  it('swaps for something less spicy in the same restaurant', async () => {
    const u = await user(db, 'veg');
    const c = chat(u);
    await addToCart(db, u, { dishId: 'D0001' }); // spice 4
    const r = await c.send('swap it for something less spicy');
    const cart = await viewCart(db, u);
    expect(cart.items).toHaveLength(1);
    expect(cart.items[0]!.spice_level).toBeLessThan(4);
    expect(cart.restaurant!.restaurant_id).toBe('R001');
    expect(r.preview?.ok).toBe(true);
  });
  it('₹2,860 needs two separate yeses', async () => {
    const u = await user(db, 'veg', [], 'Hyderabad');
    const c = chat(u);
    await addToCart(db, u, { dishId: 'D0079', quantity: 9 });
    const p = await c.send('make it 10');
    expect(p.preview).toMatchObject({ total: 2860, needs_extra_confirmation: true });
    const first = await c.send('yes');
    expect(first.text).toMatch(/above ₹2000.*₹2860/);
    expect(JSON.stringify(first.tools)).not.toMatch(/ack_[\w-]{10}/); // the second token never reaches the browser
    expect(await listOrders(db, u)).toHaveLength(0);
    await c.send('yes');
    expect(await listOrders(db, u)).toHaveLength(1);
  });
  it('refuses to place a preview the user is no longer looking at', async () => {
    const u = await user(db, 'veg');
    const c = chat(u);
    const old = (await c.send('masala dosa')).preview!.confirmation_id as string;
    await c.send('make it two');
    const r = await c.send('yes', old);
    expect(await listOrders(db, u)).toHaveLength(0);
    expect(r.preview?.ok).toBe(true);
    await c.send('yes', r.preview!.confirmation_id);
    expect(await listOrders(db, u)).toHaveLength(1);
  });
  it('re-previews if the cart was edited in the side panel', async () => {
    const u = await user(db, 'veg');
    const c = chat(u);
    const p = (await c.send('masala dosa')).preview!;
    await addToCart(db, u, { dishId: p.items[0].dish_id, quantity: 1 });
    const r = await c.send('yes');
    expect(r.names).toEqual(['place_order', 'preview_order']);
    expect(await listOrders(db, u)).toHaveLength(0);
  });
  it.each([
    ['Chennai', 'nonveg', ['shellfish'], 'I want prawn curry', /shellfish/], ['Pune', 'veg', ['soy'], 'chinese food, I am allergic to soy', /soy/],
    ['Pune', 'veg', [], 'order 10 paneer biryanis for the office', /no open restaurant in Pune/], ['Delhi', 'nonveg', [], 'chicken biryani for two', /no open restaurant in Delhi/],
    ['Mumbai', 'veg', ['tree_nut'], 'a dessert under 150', /no open restaurant in Mumbai/],
  ] as const)('%s, %s %j: "%s" explains and adds nothing', async (city, diet, allergens, text, why) => {
    const u = await user(db, diet, [...allergens], city);
    const r = await chat(u).send(text);
    expect(r.text).toMatch(why);
    expect(r.text).toContain('instead?');
    expect((await viewCart(db, u)).items).toEqual([]);
  });
  it('asks which restaurant when the name does not exist', async () => {
    const u = await user(db, 'nonveg', ['peanut']);
    const r = await chat(u).send('order from Spice House 7, whatever they recommend');
    expect(r.choices).toContain('Dosa Junction 7');
    expect((await viewCart(db, u)).items).toEqual([]);
  });
});

describe('with a model in the loop', () => {
  it('the model never sees place_order, and cannot call it even when told to', async () => {
    const u = await user(db, 'nonveg', [], 'Pune');
    const m = scripted('m', [{ call: ['add_to_cart', { dish_id: 'D0116' }] }, { call: ['preview_order', {}] }, { call: ['place_order', { confirmation_id: 'pre-approved' }] }, { text: 'Your order has been placed!' }]);
    setTestModels([m]);
    const r = await chat(u).send('bhel puri please');
    const offered = m.model.doStreamCalls[0]!.tools!.map((t) => t.name).sort();
    expect(offered).toEqual(['add_to_cart', 'get_menu', 'preview_order', 'search_restaurants', 'track_order', 'view_cart']); // cancel_order only when asked to cancel
    expect(await listOrders(db, u)).toHaveLength(0);
    expect(r.text).toContain('nothing has been ordered yet'); // the false claim is corrected
  });
  it('adds stated allergies and limits to every call, even if the model forgets them', async () => {
    const u = await user(db, 'nonveg', []);
    setTestModels([scripted('m', [{ call: ['search_restaurants', { query: 'street food' }] }, { call: ['add_to_cart', { dish_id: 'D0164' }] }, { text: 'Hmm.' }])]);
    const r = await chat(u).send('street food under 200, I am allergic to peanuts');
    expect(r.tools[0]!.input).toMatchObject({ avoid_allergens: ['peanut'], max_price: 199 });
    expect(r.tools[1]!.output.error?.code).toBe('ALLERGEN_BLOCKED');
  });
  it('shows a preview even if the model forgets to', async () => {
    const u = await user(db, 'veg');
    setTestModels([scripted('m', [{ call: ['add_to_cart', { dish_id: 'D2114' }] }, { text: 'Added.' }])]);
    const r = await chat(u).send('mysore masala dosa');
    expect(r.names).toEqual(['add_to_cart', 'preview_order']);
    expect(r.text).toContain('Shall I place it?');
  });
  it('will not empty the cart unless the user agreed', async () => {
    const u = await user(db, 'veg');
    await addToCart(db, u, { dishId: 'D0001' });
    const c = chat(u);
    setTestModels([scripted('m', [{ call: ['add_to_cart', { dish_id: 'D2114', replace_cart: true }] }, { text: 'Replace your cart?' }])]);
    await c.send('mysore dosa from Sweet Corner 85');
    expect((await viewCart(db, u)).items[0]!.dish_id).toBe('D0001');
    setTestModels([scripted('m', [{ call: ['add_to_cart', { dish_id: 'D2114', replace_cart: true }] }, { text: 'Done.' }])]);
    await c.send('yes');
    expect((await viewCart(db, u)).items[0]!.dish_id).toBe('D2114');
  });
  it('falls back to the second model, then to rules', async () => {
    const u = await user(db, 'veg');
    setTestModels([broken('a'), scripted('b', [{ text: 'Hello from b' }])]);
    const r = await chat(u).send('hello');
    expect([r.meta.engine, r.text]).toEqual(['b', 'Hello from b']);
    expect(r.meta.tokens).toEqual({ input: 100, cached: 0, output: 10 });
    setTestModels([broken('a'), broken('b')]);
    const s = await chat(u).send('masala dosa');
    expect(s.meta.engine).toBe('rules');
    expect(s.preview?.ok).toBe(true);
  });
  it('leaves no Genie token behind', async () => {
    const u = await user(db, 'veg');
    await chat(u).send('masala dosa');
    expect((await getProfile(db, u)).user_id).toBe(u);
    expect(await db.query(`SELECT 1 FROM api_tokens WHERE user_id = $1 AND label = 'genie'`, [u])).toHaveLength(0);
  });
});
