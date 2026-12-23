/**
 * Several screens, one account. These turns go through openTurn and saveChat exactly like the chat route,
 * and every tab sends back only the question id it received itself. (tests/http/tabs.test.mjs does the
 * same over HTTP, against a production build.)
 */
import { MockLanguageModelV4, simulateReadableStream } from 'ai/test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addToCart, listOrders, previewOrder, setCartRules, viewCart } from '../src/server/commerce';
import type { Db } from '../src/server/db';
import { genieTurn, type GenieMessage, type ToolOutput } from '../src/server/genie/agent';
import { setTestModels } from '../src/server/genie/model';
import { loadChat, openTurn, saveChat } from '../src/server/genie/store';
import { codeOf, serveMcp, testDb, user } from './helpers';

let db: Db;
let server: Awaited<ReturnType<typeof serveMcp>>;
beforeAll(async () => { db = await testDb(); server = await serveMcp(db); process.env.GENIE_MCP_URL = server.url; setTestModels([]); });
afterAll(async () => { setTestModels(undefined); server.close(); await db.close(); });

function open(userId: string, chat = crypto.randomUUID(), seen: string | null = null, card: string | null = null) {
  const tab = {
    get seen() { return seen; },
    /** A second window on the same chat, showing the same thing. */
    duplicate: () => open(userId, chat, seen, card),
    chat,
    async send(text: string, answering = seen) {
      const { messages, state } = await openTurn(db, userId, chat, answering, answering === seen ? card : null);
      let parts: GenieMessage['parts'] = [];
      const stream = genieTurn({ db, userId, text, history: messages, state }, async (all, next) => { parts = all.at(-1)!.parts; await saveChat(db, userId, chat, all, next); });
      for await (const c of stream as unknown as AsyncIterable<{ type: string; errorText?: string }>) if (c.type === 'error') throw new Error(c.errorText);
      for (const p of parts) {
        if (p.type === 'data-question') { seen = p.data.id; if (p.data.kind === 'place') card = seen; }
        if (p.type === 'dynamic-tool' && 'output' in p && (p.output as ToolOutput)?.ok) card = p.toolName === 'preview_order' ? (p.output as ToolOutput).confirmation_id : ['add_to_cart', 'place_order'].includes(p.toolName) ? null : card;
      }
      const tools = parts.filter((p) => p.type === 'dynamic-tool').map((p) => ({ name: p.toolName, output: (p as { output?: unknown }).output as ToolOutput }));
      return { text: parts.map((p) => (p.type === 'text' ? p.text : '')).join(' ').trim(), names: tools.map((t) => t.name), preview: tools.findLast((t) => t.name === 'preview_order')?.output };
    },
  };
  return tab;
}
const orders = async (u: string) => (await listOrders(db, u)).map((o) => [o.total, o.status === 'CANCELLED']);
const cart = async (u: string) => (await viewCart(db, u)).items.map((i) => `${i.quantity} ${i.name.split(' (')[0]}`);

describe('an answer belongs to the question on its own screen', () => {
  it('control: one tab can order, cancel and replace as usual', async () => {
    const u = await user(db, 'veg'), a = open(u);
    await a.send('masala dosa');
    await a.send('yes');
    await a.send('Can I cancel my order?');
    await a.send('yes');
    expect(await orders(u)).toEqual([[272, true]]);
    await a.send('masala dosa');
    await a.send('peanut chikki');
    await a.send('Yes, replace it');
    expect(await cart(u)).toEqual(['1 Peanut Chikki']);
  });
  it('a side question does not make the card on this screen a stranger', async () => {
    const u = await user(db, 'veg'), a = open(u);
    await a.send('masala dosa');
    await a.send('yes');
    await a.send('gulab jamun');
    await a.send('Can I cancel my order?');
    const kept = await a.send('No, keep it');
    expect([kept.names, kept.text]).toEqual([[], expect.stringMatching(/still waiting\. Shall I place it\?$/)]); // no second copy of the same card
    await a.send('yes');
    expect((await orders(u)).length).toBe(2);
  });
  it('a yes without a question id orders nothing, and brings the card up again', async () => {
    const u = await user(db, 'veg'), a = open(u);
    await a.send('masala dosa');
    const shown = a.seen;
    const r = await a.send('yes', null);
    expect([r.names, await orders(u)]).toEqual([['preview_order'], []]);
    expect(a.seen).not.toBe(shown);
    expect((await a.send('yes', 'made-up')).names).toEqual(['preview_order']);
    await a.send('yes');
    expect(await orders(u)).toEqual([[272, false]]);
  });
  it('a yes to an order card never cancels another order, although both screens have the same card', async () => {
    const u = await user(db, 'veg'), a = open(u);
    await a.send('masala dosa');
    await a.send('yes');
    await a.send('masala dosa');
    const b = a.duplicate();
    expect((await b.send('Can I cancel my order?')).text).toContain('Should I cancel it?');
    expect((await a.send('yes')).text).toContain('Should I cancel it?'); // asked here now, and not acted on
    expect(await orders(u)).toEqual([[272, false]]);
    await a.send('yes');
    expect(await orders(u)).toEqual([[272, true]]);
  });
  it('an old "Yes, cancel it" button does not cancel a newer order', async () => {
    const u = await user(db, 'veg'), a = open(u);
    await a.send('masala dosa');
    await a.send('yes');
    await a.send('Can I cancel my order?');
    const b = a.duplicate();
    await b.send('yes');
    await b.send('masala dosa');
    await b.send('yes');
    expect((await a.send('Yes, cancel it')).text).toContain('Should I cancel it?');
    expect(await orders(u)).toEqual([[272, false], [272, true]]);
  });
  it('the second check is a new question: two copies of the first yes do not answer it', async () => {
    const u = await user(db, 'veg'), a = open(u);
    await a.send('10 masala dosas');
    const b = a.duplicate();
    expect((await a.send('yes')).text).toContain('One more check');
    await b.send('yes');
    await b.send('Yes, place order', b.seen);
    expect(await orders(u)).toEqual([]); // b has now seen a new card, and answered its first question only
    await b.send('yes');
    expect(await orders(u)).toEqual([[2720, false]]);
  });
  it('a side remark from another tab never makes this tab order what it has not seen', async () => {
    const u = await user(db, 'veg'), a = open(u);
    await a.send('10 masala dosas');
    const b = a.duplicate();
    await b.send('make it two');
    for (const t of ['thanks', 'is it confirmed', "don't remove it"]) { // each of these repeats the open question
      const c = a.duplicate();
      expect((await c.send(t)).preview?.total, t).toBe(544);
    }
  });
  it.each([['replace', 'peanut chikki', ['1 Peanut Chikki']], ['cancel', 'Can I cancel my order?', ['1 Masala Dosa']]])('the same yes delivered twice at once is used once (%s)', async (_, question, after) => {
    const u = await user(db, 'veg'), a = open(u);
    await a.send('masala dosa');
    await a.send('yes');
    await a.send('masala dosa');
    await a.send(question);
    const b = a.duplicate();
    await Promise.all([a.send('yes'), b.send('yes')]);
    expect(await cart(u)).toEqual(after); // not 2 chikkis
    expect((await orders(u)).length).toBe(1);
  });
  it('the same order, confirmed in two tabs at once, is placed once', async () => {
    const u = await user(db, 'veg'), a = open(u);
    await a.send('masala dosa');
    const b = a.duplicate();
    await Promise.all([a.send('yes'), b.send('yes'), a.duplicate().send('Yes, place order')]);
    expect(await orders(u)).toEqual([[272, false]]);
  });
  it('keeps the question out of the database once it has been taken', async () => {
    const u = await user(db, 'veg'), a = open(u);
    await a.send('masala dosa');
    const first = await openTurn(db, u, a.chat, a.seen), second = await openTurn(db, u, a.chat, a.seen);
    expect([first.state.asked?.kind, first.state.asked?.stale, second.state.asked]).toEqual(['place', undefined, undefined]);
    expect((await loadChat(db, u, a.chat)).state.asked).toBeUndefined();
  });
});

describe('what is said in one chat holds in the others', () => {
  it('an unclear allergy stops every chat and every assistant until it is answered', async () => {
    const u = await user(db, 'veg'), a = open(u), b = open(u);
    await a.send('peanut chikki');
    await a.send('my son has an allergy');
    for (const t of ['review my order', 'yes', 'place order', 'masala dosa', "don't order", 'stop']) expect((await b.send(t)).text, t).toMatch(/which foods should I keep out/);
    expect(await codeOf(previewOrder(db, u))).toBe('ALLERGY_UNCLEAR'); // what a connected assistant gets
    expect((await b.send('what is in my cart?')).text).toContain('Peanut Chikki'); // looking is fine
    await b.send('review my order');
    expect((await b.send('peanuts')).text).toContain('contains peanut'); // answered in the other chat
    expect(await codeOf(previewOrder(db, u))).toBe('ALLERGEN_BLOCKED');
    expect(await orders(u)).toEqual([]);
  });
  it('a food we do not know is kept out, but does not end the question by itself', async () => {
    const u = await user(db, 'veg'), a = open(u);
    await a.send('masala dosa');
    await a.send('my son has an allergy');
    expect((await a.send('zorbo')).text).toContain('which other foods');
    expect((await viewCart(db, u)).rules).toMatchObject({ allergy_unclear: true, avoid_allergens: ['zorbo'] });
    await a.send('none');
    expect((await viewCart(db, u)).rules).toMatchObject({ allergy_unclear: false, avoid_allergens: ['zorbo'] });
  });
  it('a hold survives an emptied cart, and an earlier order can still be cancelled', async () => {
    const u = await user(db, 'veg'), a = open(u);
    await a.send('masala dosa');
    await a.send('yes');
    await a.send('idli');
    await a.send('someone here has allergies');
    await addToCart(db, u, { dishId: (await viewCart(db, u)).items[0]!.dish_id, mode: 'set', quantity: 0 });
    await addToCart(db, u, { dishId: 'D0164' });
    expect(await codeOf(previewOrder(db, u))).toBe('ALLERGY_UNCLEAR');
    await a.send('cancel my order');
    expect(await orders(u)).toEqual([[272, true]]);
    expect((await a.send('masala dosa')).text).toMatch(/which foods/);
  });
  it('a limit set in one chat is not lost when another chat, or an assistant, previews the same cart', async () => {
    const u = await user(db, 'veg'), a = open(u), b = open(u);
    await a.send('masala dosa under 300');
    await a.send('make it two');
    expect((await b.send('review my order')).text).toContain('over your limit of ₹299');
    expect(await codeOf(previewOrder(db, u))).toBe('OVER_LIMIT');
    await b.send('yes'); // to "₹544 is over your limit of ₹299. Go ahead anyway?"
    expect((await viewCart(db, u)).rules.max_total).toBe(544); // that amount, not any amount
    expect((await b.send('one more')).text).toContain('₹816, which is over your limit of ₹544');
  });
  it('a model cannot loosen a limit through its own arguments', async () => {
    const u = await user(db, 'veg');
    await addToCart(db, u, { dishId: 'D2114', quantity: 2 });
    await setCartRules(db, u, { maxTotal: 299 });
    let step = 0;
    const model = new MockLanguageModelV4({
      doStream: async () => ({
        stream: simulateReadableStream({
          chunks: [{ type: 'stream-start', warnings: [] },
            ...(step++ ? [] : [{ type: 'tool-call', toolCallId: 'c1', toolName: 'preview_order', input: JSON.stringify({ max_total: 100000 }) }]),
            { type: 'finish', finishReason: { unified: step > 1 ? 'stop' : 'tool-calls', raw: undefined }, usage: { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } } }] as never[],
        }),
      }),
    });
    setTestModels([{ id: 'greedy', model }]);
    try { expect((await open(u).send('show me what I would be ordering')).preview?.error?.code).toBe('OVER_LIMIT'); } finally { setTestModels([]); }
    expect((await viewCart(db, u)).rules.max_total).toBe(299);
  });
});
