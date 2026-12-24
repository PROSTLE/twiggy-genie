/** Whole Genie turns against the real /mcp endpoint. Models are scripted, so these run without a network or a key. */
import { MockLanguageModelV4, simulateReadableStream } from 'ai/test';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { getProfile, listOrders, trackOrder, viewCart, addToCart, placeOrder } from '../src/server/commerce';
import type { Db } from '../src/server/db';
import { genieTurn, type GenieMessage, type ToolOutput } from '../src/server/genie/agent';
import { setTestModels, type Candidate } from '../src/server/genie/model';
import { loadChat, saveChat } from '../src/server/genie/store';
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
  it('never asks twice in a row', () => expect(decide('anything', { ...freshState(), asked: { kind: 'clarification', question: '' } }, [], who, 'Bengaluru').kind).toBe('agent'));
  it('a bare "yes" only orders if ordering was the last question', () => {
    const pending = { confirmationId: 'c', total: 1 };
    expect(decide('yes', { ...freshState(), pending, asked: { kind: 'place', question: '' } }, [line('x')], who, 'Pune').kind).toBe('place');
    expect(decide('yes', { ...freshState(), pending }, [line('x')], who, 'Pune').kind).toBe('agent');
    // Even in so many words: something else was said last, so the card comes back first. Only its own button is an answer by itself.
    expect(decide('yes, place the order', { ...freshState(), pending }, [line('x')], who, 'Pune').kind).toBe('preview');
    expect(decide('Yes, place order', { ...freshState(), pending: { ...pending, pressed: true } }, [line('x')], who, 'Pune').kind).toBe('place');
    expect(decide('yes but make it two', { ...freshState(), pending, asked: { kind: 'place', question: '' } }, [line('x')], who, 'Pune').kind).toBe('agent');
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
    expect(offered).toEqual(['add_to_cart', 'get_menu', 'preview_order', 'search_restaurants', 'track_order', 'view_cart']); // nor cancel_order
    expect(await listOrders(db, u)).toHaveLength(0);
    expect(r.text).toContain('nothing in your cart has been ordered yet'); // the false claim is corrected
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
  it('after correcting a false claim, the order question is still the last thing on the screen', async () => {
    const u = await user(db, 'veg');
    await addToCart(db, u, { dishId: 'D2118' });
    setTestModels([scripted('liar', [{ call: ['preview_order', {}] }, { text: 'Done, your order has been placed! Shall I place it?' }])]);
    expect((await chat(u).send('show me what I would be ordering')).text).toMatch(/nothing in your cart has been ordered yet\..*Shall I place it\?$/);
    expect(await listOrders(db, u)).toHaveLength(0);
  });
  it('does not "correct" a reply that is true', async () => {
    const u = await user(db, 'veg');
    const c = chat(u);
    setTestModels([]);
    await c.send('masala dosa');
    await c.send('yes');
    setTestModels([scripted('m', [{ call: ['track_order', {}] }, { text: 'Your order is on its way.' }])]);
    expect((await c.send('where is my order?')).text).toBe('Your order is on its way.');
  });
  it('a restriction only the model understood still holds for the rest of the chat', async () => {
    const u = await user(db, 'veg');
    const c = chat(u);
    setTestModels([]);
    await c.send('peanut chikki');
    setTestModels([scripted('m', [{ call: ['search_restaurants', { query: 'dosa', avoid_allergens: ['peanut'] }] }, { text: 'Theek hai.' }])]);
    await c.send('எனக்கு வேர்க்கடலை ஒத்துக்காது'); // Tamil, which our patterns do not cover
    setTestModels([]);
    const r = await c.send('Yes, place order');
    expect(await listOrders(db, u)).toHaveLength(0);
    expect(r.text).toContain('contains peanut');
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
  it('the check sees the same dish as the server, however a model writes its id', async () => {
    const u = await user(db, 'veg');
    setTestModels([]);
    const c = chat(u);
    await c.send('masala dosa');
    const id = (await viewCart(db, u)).items[0]!.dish_id;
    setTestModels([scripted('sloppy', [{ call: ['add_to_cart', { dish_id: ` ${id.toLowerCase()} `, mode: 'set', quantity: '0' }] }, { text: 'Done.' }]).model].map((model) => ({ id: 'sloppy', model })));
    const r = await c.send('something sweet');
    expect(r.tools[0]?.output.error?.code).toBe('NOT_ASKED');
    expect((await viewCart(db, u)).items).toHaveLength(1);
  });
  it('leaves no Genie token behind', async () => {
    const u = await user(db, 'veg');
    await chat(u).send('masala dosa');
    expect((await getProfile(db, u)).user_id).toBe(u);
    expect(await db.query(`SELECT 1 FROM api_tokens WHERE user_id = $1 AND label = 'genie'`, [u])).toHaveLength(0);
  });
});

describe('the last question is ours', () => {
  const placed = async (u: string, c: ReturnType<typeof chat>, dish = 'masala dosa') => { await c.send(dish); await c.send('yes'); return (await listOrders(db, u))[0]!; };
  beforeEach(() => setTestModels([]));

  it('an allergy told late: explains, offers to remove the dish, and still holds after an order', async () => {
    const u = await user(db, 'veg');
    const c = chat(u);
    const first = (await c.send('peanut chikki')).preview!.confirmation_id as string;
    const told = await c.send('I am allergic to peanuts');
    expect(told.text).toMatch(/contains peanut.*Should I remove it\?/);
    await expect(placeOrder(db, u, first)).rejects.toMatchObject({ code: 'CART_CHANGED' }); // no caller can use the old preview, not only Genie
    expect((await c.send('Yes, remove it')).text).toContain('What would you like instead?');
    expect((await viewCart(db, u)).items).toEqual([]);
    await placed(u, c, 'gulab jamun');
    const again = await c.send('peanut chikki');
    expect(again.text).toMatch(/contains peanut/);
    expect((await viewCart(db, u)).items).toEqual([]);
  });
  it('notes an allergy without buying anything', async () => {
    const u = await user(db, 'veg');
    const r = await chat(u).send('I am allergic to peanuts');
    expect(r.names).toEqual([]);
    expect(r.text).toContain('keep peanut out');
  });
  it('asks before cancelling when it was only a question, and obeys the answer', async () => {
    const u = await user(db, 'veg');
    const c = chat(u);
    const o = await placed(u, c);
    const q = await c.send('Can I cancel my order?');
    expect(q.text).toMatch(/can still be cancelled.*Should I cancel it\?/);
    expect((await c.send('No, keep it')).text).toContain('stays as it is');
    expect((await trackOrder(db, u, o.order_id)).status).not.toBe('CANCELLED');
    await c.send('Can I cancel my order?');
    await c.send('yes');
    expect((await trackOrder(db, u, o.order_id)).status).toBe('CANCELLED');
  });
  it('asks which order when there are two', async () => {
    const u = await user(db, 'veg');
    const c = chat(u);
    const a = await placed(u, c);
    const b = await placed(u, c, 'gulab jamun');
    const r = await c.send('cancel my order');
    expect(r.choices.sort()).toEqual([a, b].map((o) => `Cancel order ${o.order_id}`).sort());
    await c.send(`Cancel order ${a.order_id}`);
    expect((await trackOrder(db, u, a.order_id)).status).toBe('CANCELLED');
    expect((await trackOrder(db, u, b.order_id)).status).not.toBe('CANCELLED');
  });
  it('"cancel" on an unplaced preview cancels nothing that was placed', async () => {
    const u = await user(db, 'veg');
    const c = chat(u);
    const o = await placed(u, c);
    await c.send('gulab jamun');
    await c.send('cancel');
    expect((await trackOrder(db, u, o.order_id)).status).not.toBe('CANCELLED');
    await c.send('gulab jamun');
    expect((await c.send('cancel my order')).text).toContain('Should I cancel it?'); // two things it could mean
  });
  it('a model cannot cancel, whatever it is told', async () => {
    const u = await user(db, 'veg');
    const c = chat(u);
    const o = await placed(u, c);
    setTestModels([scripted('m', [{ call: ['cancel_order', { order_id: o.order_id }] }, { text: 'Cancelled!' }])]);
    await c.send("don't cancel my order, how long will it take?");
    expect((await trackOrder(db, u, o.order_id)).status).not.toBe('CANCELLED');
  });
  it('drops "veg" only after a yes, then does what was asked', async () => {
    const u = await user(db, 'nonveg');
    const c = chat(u);
    await c.send('veg fried rice');
    const q = await c.send('butter chicken instead');
    expect(q.text).toContain('You asked for veg food earlier. Should I include non-veg');
    const r = await c.send('Yes, include non-veg');
    expect(r.preview?.items[0].name).toMatch(/butter chicken/i);
    expect(r.preview?.items).toHaveLength(1);
  });
  it('never offers to drop the saved diet', async () => {
    const u = await user(db, 'veg');
    const c = chat(u);
    await c.send('veg fried rice');
    expect((await c.send('butter chicken')).text).toContain('nothing that matches is vegetarian');
  });
  it('asks before breaking a time limit, and a new limit voids the old preview', async () => {
    const u = await user(db, 'veg');
    const c = chat(u);
    await c.send('masala dosa');
    await addToCart(db, u, { dishId: (await viewCart(db, u)).items[0]!.dish_id });
    const old = c.state.pending!.confirmationId;
    const r = await c.send('Yes, place order');
    expect(r.names).toEqual(['place_order', 'preview_order']);
    expect(c.state.pending!.confirmationId).not.toBe(old);
    const slow = await c.send('it must arrive in 5 minutes');
    expect(await listOrders(db, u)).toHaveLength(0);
    expect(slow.text).not.toContain('Shall I place it?');
    await c.send('Yes, place order'); // the card is gone, so this shows the current version
    expect(await listOrders(db, u)).toHaveLength(0);
  });
  it('one yes in Hindi script is enough', async () => {
    const u = await user(db, 'veg');
    const c = chat(u);
    await c.send('masala dosa');
    await c.send('हाँ');
    expect(await listOrders(db, u)).toHaveLength(1);
  });
  it('the Add button needs no model and no guess', async () => {
    const u = await user(db, 'veg');
    setTestModels([broken('never called')]);
    const r = await chat(u).send('Add Mysore Masala Dosa (D2114) from Sweet Corner 85');
    expect(r.names).toEqual(['add_to_cart', 'preview_order']);
    expect(r.meta.engine).toBe('code');
  });
});

describe('answers belong to their question', () => {
  beforeEach(() => setTestModels([]));
  const withCardAndOrder = async () => {
    const u = await user(db, 'veg');
    const c = chat(u);
    await c.send('masala dosa');
    await c.send('yes');
    const order = (await listOrders(db, u))[0]!;
    await c.send('gulab jamun');
    return { u, c, order };
  };
  it('cancels the order it named, keeps the new card, and asks about the card separately', async () => {
    const { u, c, order } = await withCardAndOrder();
    await c.send('Can I cancel my order?');
    const r = await c.send('Yes, cancel it');
    expect(r.names).toEqual(['cancel_order']);
    expect(r.text).toMatch(/is cancelled\..*still waiting\. Shall I place it\?$/);
    await c.send('yes');
    expect((await listOrders(db, u)).map((o) => o.status === 'CANCELLED').sort()).toEqual([false, true]);
    expect((await trackOrder(db, u, order.order_id)).status).toBe('CANCELLED');
  });
  it('asks again when an answer could mean two things', async () => {
    const { u, c } = await withCardAndOrder();
    const q = await c.send('Can I cancel my order?');
    for (const vague of ['order it', 'confirm the order', '...', 'thanks']) {
      const r = await c.send(vague);
      expect(r.names, vague).toEqual([]);
      expect(r.text, vague).toBe(`Sorry, I want to be sure. ${q.text}`);
    }
    expect(await listOrders(db, u)).toHaveLength(1);
  });
  it('cancels a named order at once, even with a card open', async () => {
    const { u, c, order } = await withCardAndOrder();
    await c.send(`cancel order ${order.order_id}`);
    expect((await trackOrder(db, u, order.order_id)).status).toBe('CANCELLED');
  });
  it('"don\'t cancel it" and "don\'t remove it" keep the card usable', async () => {
    const { u, c } = await withCardAndOrder();
    for (const t of ["don't cancel it", 'please do not remove it', 'no changes please']) expect((await c.send(t)).text, t).toMatch(/Shall I place it\?$/);
    await c.send('yes');
    expect(await listOrders(db, u)).toHaveLength(2);
  });
  it('stops for an allergy it cannot identify, whatever is said, until it is named', async () => {
    const u = await user(db, 'veg');
    const c = chat(u);
    const card = (await c.send('peanut chikki')).preview!.confirmation_id as string;
    const q = await c.send('oh, my son has a severe allergy');
    await expect(placeOrder(db, u, card)).rejects.toMatchObject({ code: 'CART_CHANGED' });
    expect(q.text).toContain('which foods should I keep out');
    for (const t of ['yes', 'Yes, place order', 'ok', '...', 'review my order']) expect((await c.send(t)).text, t).toContain('which foods should I keep out');
    expect(await listOrders(db, u)).toHaveLength(0);
    expect((await c.send('peanuts and milk')).text).toContain('contains peanut');
    expect(c.state.avoid).toEqual(['dairy', 'peanut']);
  });
  it('"none" ends the allergy question, and the request that came with it is not forgotten', async () => {
    const u = await user(db, 'veg');
    const c = chat(u);
    expect((await c.send('I have an allergy, get me a masala dosa')).names).toEqual([]);
    expect((await c.send('none')).preview?.items[0].name).toMatch(/dosa/i);
  });
  it('does not ask about an allergy that is already on file', async () => {
    const u = await user(db, 'veg', ['peanut']);
    expect((await chat(u).send('get me a dosa that is safe for my allergies')).preview?.items[0].name).toMatch(/dosa/i);
  });
  it('drops a limit when told to, asks when asked, and only touches the one named', async () => {
    const u = await user(db, 'veg');
    const c = chat(u);
    await c.send('masala dosa under 300 within 60 minutes');
    expect((await c.send('Can we ignore my budget?')).text).toBe('Should I drop your limit of ₹299?');
    await c.send('No, keep it');
    expect(c.state.limits).toEqual({ maxTotal: 299, maxEtaMinutes: 60 });
    await c.send('ignore my budget');
    expect(c.state.limits).toEqual({ maxTotal: undefined, maxEtaMinutes: 60 });
  });
  it('does part of a message and refuses the other part', async () => {
    const u = await user(db, 'veg');
    const c = chat(u);
    await c.send('masala dosa');
    await c.send("don't remove it, make it two");
    expect((await viewCart(db, u)).items.map((i) => i.quantity)).toEqual([2]);
    await c.send('should I remove it?');
    expect((await viewCart(db, u)).items).toHaveLength(1);
  });
  it('does not put a random dish in the cart when it understood nothing', async () => {
    const u = await user(db, 'veg');
    const c = chat(u);
    await c.send('masala dosa');
    const before = (await viewCart(db, u)).items;
    for (const t of ['can I remove it?', 'hmm', 'what do you think', 'thanks', '???']) await c.send(t);
    expect((await viewCart(db, u)).items).toEqual(before);
  });
});

describe('the fallback changes only what was named', () => {
  beforeEach(() => setTestModels([]));
  const names = async (u: string) => (await viewCart(db, u)).items.map((i) => `${i.quantity} ${i.name.split(' (')[0]}`);
  it.each([
    ['change my address', ['1 Idli Sambar']], ['remove the vada', ['1 Idli Sambar']], ['is it veg?', ['1 Idli Sambar']], ['can I pay with cash?', ['1 Idli Sambar']], ['not that one', ['1 Idli Sambar']], ["I don't want this", ['1 Idli Sambar']],
    ['add a vada too', ['1 Idli Sambar', '1 Medu Vada']], ['aur ek vada bhi', ['1 Idli Sambar', '1 Medu Vada']], ['swap the idli for a vada', ['1 Medu Vada']], ['make it 3 not 2', ['3 Idli Sambar']], ['I want 2 of them', ['2 Idli Sambar']], ['yes but make it two', ['2 Idli Sambar']], ['yes, only make it double', ['2 Idli Sambar']],
    ["I don't want the idli", []], ['remove it', []],
  ] as [string, string[]][])('%s', async (text, cart) => {
    const u = await user(db, 'veg');
    const c = chat(u);
    await c.send('idli');
    await c.send(text);
    expect(await names(u)).toEqual(cart);
  });
  it('keeps the dish in "egg fried rice please, nut allergy" and offers choices when it did not understand', async () => {
    const u = await user(db, 'nonveg');
    const c = chat(u);
    expect((await c.send('egg fried rice please, nut allergy')).preview?.items[0].name).toMatch(/egg fried rice/i);
    expect(c.state.avoid).toEqual(['peanut', 'tree_nut']);
    expect((await c.send('I do not know what to eat')).choices).toHaveLength(3);
  });
  it('shows the card for "can you place it?" and orders only after the yes', async () => {
    const u = await user(db, 'veg');
    const c = chat(u);
    await c.send('idli');
    expect((await c.send('can you place it?')).names).toEqual(['preview_order']);
    expect(await listOrders(db, u)).toHaveLength(0);
    await c.send('yes');
    expect(await listOrders(db, u)).toHaveLength(1);
  });
});

describe('two messages at once', () => {
  it('a slow reply does not erase an allergy learned meanwhile, or leave its own order waiting', async () => {
    const u = await user(db, 'veg');
    const id = crypto.randomUUID();
    const msg = (text: string) => ({ id: crypto.randomUUID(), role: 'user' as const, parts: [{ type: 'text' as const, text }] });
    const first = await loadChat(db, u, id), second = await loadChat(db, u, id); // both start from the same state
    await saveChat(db, u, id, [msg('I am allergic to peanuts')], { ...second.state, avoid: ['peanut'], limits: { maxTotal: 300 } });
    await saveChat(db, u, id, [msg('peanut chikki')], { ...first.state, limits: { maxTotal: 500 }, pending: { confirmationId: 'x', total: 124 }, asked: { kind: 'place', question: '' } });
    const { state, messages } = await loadChat(db, u, id);
    expect(state).toMatchObject({ avoid: ['peanut'], limits: { maxTotal: 300 }, turn: 2 });
    expect([state.pending, state.asked, messages.length]).toEqual([undefined, undefined, 2]);
    await saveChat(db, u, id, messages, { ...state, limits: {} }); // the normal case: one after the other, nothing is merged
    expect((await loadChat(db, u, id)).state.limits).toEqual({});
  });
  it('cannot write to another person\'s chat', async () => {
    const [a, b] = [await user(db, 'veg'), await user(db, 'veg')];
    const id = crypto.randomUUID();
    await saveChat(db, a, id, [], { ...freshState(), avoid: ['peanut'] });
    await saveChat(db, b, id, [], freshState());
    expect((await loadChat(db, a, id)).state.avoid).toEqual(['peanut']);
  });
});

describe('what the first live run with Muse showed', () => {
  const pick = (text: string): Step[] => [{ call: ['add_to_cart', { dish_id: 'D2118' }] }, { text }];
  const again = async (u: string, say: ReturnType<typeof chat>, first: string, then: string) => { setTestModels([scripted('m', pick(first))]); const a = await say.send('masala dosa'); const b = await say.send(then); return { a, b, orders: await listOrders(db, u) }; };
  it('"Hungry for a dosa?" is a greeting, so one yes is enough', async () => {
    const u = await user(db, 'veg');
    const { a, orders } = await again(u, chat(u), 'Hungry for a masala dosa? I picked the top rated one.', 'yes');
    expect(a.text).toContain('Shall I place it?');
    expect(orders).toHaveLength(1);
  });
  it.each(['Craving a lassi with that? I picked the dosa.', 'Hungry for something more? I picked the dosa.', 'I picked the dosa. Hungry for dessert?', 'Feeling like adding a lassi? I picked the dosa.'])('"%s" is a question, and a yes to it orders nothing', async (reply) => {
    const u = await user(db, 'veg');
    expect((await again(u, chat(u), reply, 'yes')).orders).toEqual([]);
  });
  it('"No, keep it" after a side question keeps the food, and the order goes on', async () => {
    const u = await user(db, 'veg'), c = chat(u);
    setTestModels([scripted('m', [...pick('I picked the top rated one.'), { text: 'Yes, removing it would empty your cart. I left it in.' }])]);
    await c.send('masala dosa');
    expect((await c.send('will my order change if I remove the dosa')).text).toContain('is still waiting. Shall I place it?');
    expect((await c.send('No, keep it')).text).toMatch(/not changed anything\..*Shall I place it\?/);
    expect(await listOrders(db, u)).toEqual([]);
    await c.send('yes');
    expect(await listOrders(db, u)).toHaveLength(1);
  });
  it('what was asked for one order is not read again for the next', async () => {
    const u = await user(db, 'veg'), c = chat(u);
    const m = scripted('m', [...pick('I picked a spicy one.'), ...pick('I picked the top rated one.'), { text: 'You can swap it.' }]);
    setTestModels([m]);
    await c.send('something spicy under 300, a masala dosa');
    await c.send('yes');
    expect(await listOrders(db, u)).toHaveLength(1);
    await c.send('ek masala dosa');
    await c.send('is it big enough for two');
    const calls = m.model.doStreamCalls.map((x) => JSON.stringify(x.prompt));
    expect(calls[0]).toContain('something spicy under 300');
    expect(calls[2]).toContain('Already ordered in this chat: 1 x Masala Dosa (Large) [D2118]');
    expect(calls[2]).not.toContain('something spicy under 300');
    expect(calls.at(-1)).toContain('ek masala dosa'); // within one order it still remembers
    expect(calls.at(-1)).not.toContain('something spicy under 300');
  });
  it('but a side question that ends with a question of its own leaves the card alone', async () => {
    const u = await user(db, 'veg'), c = chat(u);
    setTestModels([scripted('m', [...pick('I picked the top rated one.'), { text: 'About 20 minutes. Do you want a lassi too?' }])]);
    await c.send('masala dosa');
    expect((await c.send('how long will it take')).text).not.toContain('Shall I place it?');
    await c.send('yes');
    expect(await listOrders(db, u)).toEqual([]);
  });
  it('asks in Hindi when the request was in Hindi', async () => {
    const u = await user(db, 'veg'), c = chat(u);
    setTestModels([scripted('m', pick('सबसे अच्छा मसाला डोसा चुना है।'))]);
    expect((await c.send('एक मसाला डोसा चाहिए')).text).toContain('क्या मैं इसे प्लेस कर दूँ?');
    await c.send('हाँ');
    expect(await listOrders(db, u)).toHaveLength(1);
  });
  it('goes on with rules when the budget for the model is used up', async () => {
    const u = await user(db, 'veg'), m = scripted('m', pick('Hello.'));
    setTestModels([m]);
    let last: GenieMessage[] = [];
    for await (const _ of genieTurn({ db, userId: u, text: 'masala dosa', history: [], state: freshState(), noModel: true }, async (all) => { last = all; }) as unknown as AsyncIterable<unknown>);
    expect(m.model.doStreamCalls).toHaveLength(0);
    expect(last.at(-1)!.metadata!.engine).toBe('rules');
    expect((await viewCart(db, u)).items).toHaveLength(1);
  });
});
