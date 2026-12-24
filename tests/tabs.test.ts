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

function open(userId: string, chat = crypto.randomUUID(), seen: string | null = null, card: string | null = null, shown?: number) {
  const tab = {
    get seen() { return seen; },
    /** A second window on the same chat, showing the same thing. */
    duplicate: () => open(userId, chat, seen, card, shown),
    chat,
    /** The button on the order card, which stays under it while other questions are asked. */
    press: () => tab.send('Yes, place order', seen, card),
    async send(text: string, answering = seen, pressed: string | null = null) {
      const { messages, state } = await openTurn(db, userId, chat, answering, answering === seen ? card : null, pressed);
      let parts: GenieMessage['parts'] = [];
      const stream = genieTurn({ db, userId, text, history: messages, state, cartSeen: shown }, async (all, next) => { parts = all.at(-1)!.parts; await saveChat(db, userId, chat, all, next); });
      for await (const c of stream as unknown as AsyncIterable<{ type: string; errorText?: string }>) if (c.type === 'error') throw new Error(c.errorText);
      for (const p of parts) {
        if (p.type === 'data-question') { seen = p.data.id; if (p.data.kind === 'place') card = seen; }
        if (p.type === 'dynamic-tool' && 'output' in p && (p.output as ToolOutput)?.ok) card = p.toolName === 'preview_order' ? (p.output as ToolOutput).confirmation_id : ['add_to_cart', 'place_order'].includes(p.toolName) ? null : card;
      }
      shown = (await viewCart(db, userId)).revision;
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

// What an independent checker got past 1227afe, in about 1,500 conversations.
describe('typed words need their question, the button is its own', () => {
  /** After a question about another dish, each of these once bought the card from before it. */
  const TYPED = ['order it', 'place it', 'Yes, place order', 'ok place the order', 'confirm the order', 'yes order'];
  it.each([['a swap', 'peanut chikki', /Should I replace it with Peanut Chikki/], ['a dish that does not exist', 'paneer biryani', /Would you like/], ['a removal', 'will it change if I remove the dosa', /Should I remove Masala Dosa/]])(
    'after %s was asked, typing "order it" does not buy the old card', async (_, says, question) => {
      for (const typed of TYPED) {
        const u = await user(db, 'veg'), a = open(u);
        await a.send('masala dosa');
        expect((await a.send(says)).text).toMatch(question);
        await a.send(typed);
        expect(await orders(u), typed).toEqual([]);
      }
    });
  it('the button on the card still does, because it cannot mean anything else', async () => {
    const u = await user(db, 'veg'), a = open(u);
    await a.send('masala dosa');
    await a.send('peanut chikki');
    await a.press();
    expect(await orders(u)).toEqual([[272, false]]);
  });
  it('neither typed words nor the button skip the second check', async () => {
    const u = await user(db, 'veg'), a = open(u);
    await a.send('10 masala dosas');
    expect((await a.press()).text).toMatch(/One more check .*₹2720\?$/);
    await a.send('will it change if I remove the dosa');
    for (const typed of TYPED) await a.send(typed);
    expect(await orders(u)).toEqual([]);
  });
  it('the button of a card that another tab has changed shows the new card first', async () => {
    const u = await user(db, 'veg'), a = open(u);
    await a.send('masala dosa');
    const b = a.duplicate();
    await b.send('make it two');
    expect((await a.press()).preview?.total).toBe(544);
    expect(await orders(u)).toEqual([]);
  });
  it('a model that asks about something else, with a price in it, has not asked to place the order', async () => {
    const u = await user(db, 'veg'), a = open(u);
    await a.send('masala dosa');
    const model = new MockLanguageModelV4({ doStream: async () => ({ stream: simulateReadableStream({ chunks: [{ type: 'stream-start', warnings: [] }, { type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: 'There is a lassi too. Shall I order it for \u20b999?' }, { type: 'text-end', id: 't' },
      { type: 'finish', finishReason: { unified: 'stop', raw: undefined }, usage: { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } } }] as never[] }) }) });
    setTestModels([{ id: 'seller', model }]);
    try { await a.send('anything to drink?'); } finally { setTestModels([]); }
    for (const t of ['yes', 'order it']) { await a.send(t); if (t === 'yes') expect(await orders(u)).toEqual([]); }
  });
  it('"remove it" and "make it two" need the cart that is on this screen', async () => {
    const u = await user(db, 'veg'), a = open(u);
    await a.send('masala dosa');
    const line = (await viewCart(db, u)).items[0]!;
    await addToCart(db, u, { dishId: line.dish_id, mode: 'set', quantity: 0 }); // the side panel of another window
    await addToCart(db, u, { dishId: 'D0164' });
    const now = await cart(u);
    for (const t of ['remove it', 'make it two', 'double it']) { await a.duplicate().send(t); expect(await cart(u), t).toEqual(now); }
  });
});

describe('a food nobody ordered is a question', () => {
  it.each(['my throat closes up when I eat peanuts', 'I carry an epipen because of peanuts', 'doctor said to stay away from peanuts'])('"%s": nothing is ordered before it is answered', async (says) => {
    const u = await user(db, 'veg'), a = open(u), b = open(u);
    await a.send('peanut chikki');
    const q = await a.send(says);
    expect(q.text).toMatch(/Should I keep peanut out of your food\?$|contains peanut/);
    for (const t of ['order it', 'review my order']) await b.send(t);
    await a.press();
    expect(await codeOf(previewOrder(db, u))).toMatch(/ALLERG/);
    expect(await orders(u)).toEqual([]);
  });
  it('yes keeps it out, "no, it is fine" does not, and the wish that came with it goes on', async () => {
    const u = await user(db, 'veg'), a = open(u);
    expect((await a.send('get me chikki, my throat closes up when I eat peanuts')).text).toMatch(/Should I keep peanut out of your food\?$/);
    await a.send('Yes, keep it out');
    expect((await viewCart(db, u)).rules).toMatchObject({ avoid_allergens: ['peanut'], allergy_unclear: false });
    expect((await viewCart(db, u)).items.flatMap((i) => i.allergens)).not.toContain('peanut');
    const v = await user(db, 'veg'), c = open(v);
    await c.send('my throat closes up when I eat peanuts');
    for (const t of ['stop', 'hmm', 'yes, place order']) { await c.send(t); expect((await viewCart(db, v)).rules.allergy_unclear, t).toBe(true); }
    await c.send('No, it is fine');
    expect((await viewCart(db, v)).rules).toMatchObject({ avoid_allergens: [], allergy_unclear: false });
  });
  it('"and peanuts" right after an allergy is more of it, not an order', async () => {
    const u = await user(db, 'veg'), a = open(u);
    await a.send('I am allergic to milk');
    await a.send('and peanuts');
    expect((await viewCart(db, u)).rules.avoid_allergens).toEqual(['dairy', 'peanut']);
    expect(await cart(u)).toEqual([]);
  });
});

// What a second independent check got past the code after that.
describe('the second round', () => {
  it('only an answer ends the allergy question: a food in a request or a question is not one', async () => {
    for (const says of ['ok but add extra cheese', 'does the brownie have egg?', 'soy sauce on the side please', 'I will ask her, till then add butter', 'yes, but remove the onions']) {
      const u = await user(db, 'veg'), a = open(u);
      await a.send('peanut chikki');
      await a.send('my son has an allergy');
      await a.send(says);
      expect((await viewCart(db, u)).rules, says).toMatchObject({ allergy_unclear: true });
      await a.press();
      expect(await orders(u), says).toEqual([]);
    }
  });
  it('a second worry while the first is open is kept, and does not answer it', async () => {
    const u = await user(db, 'veg'), a = open(u);
    await a.send('my son has an allergy');
    await a.send('doctor said to stay away from milk');
    expect((await viewCart(db, u)).rules).toMatchObject({ allergy_unclear: true, avoid_allergens: ['dairy'] });
    await a.send("my wife can't have egg");
    expect((await viewCart(db, u)).rules.avoid_allergens).toEqual(['dairy', 'egg']);
  });
  it('an answer with a food we do not know keeps both, and asks on', async () => {
    const u = await user(db, 'veg'), a = open(u);
    await a.send('my son has an allergy');
    expect((await a.send('peanuts and rambutan')).text).toContain('which other foods');
    expect((await viewCart(db, u)).rules).toMatchObject({ allergy_unclear: true, avoid_allergens: ['peanut', 'rambutan'] });
    await a.send('none');
    expect((await viewCart(db, u)).rules).toMatchObject({ allergy_unclear: false, avoid_allergens: ['peanut', 'rambutan'] });
  });
  it('"fine" agrees to keep it out, and "that\'s fine" could mean either', async () => {
    for (const [says, avoid, unclear] of [['fine', ['peanut'], false], ["that's fine", [], true], ['no problem', [], true], ['no peanuts', ['peanut'], false], ['No, it is fine', [], false]] as const) {
      const u = await user(db, 'veg'), a = open(u);
      await a.send('my throat closes up when I eat peanuts');
      await a.send(says);
      expect((await viewCart(db, u)).rules, says).toMatchObject({ avoid_allergens: avoid, allergy_unclear: unclear });
    }
  });
  it('emptying the cart does not make the other chats forget', async () => {
    const u = await user(db, 'veg'), a = open(u), b = open(u);
    await a.send('my son is allergic to peanuts, and my budget is 300');
    await a.send('masala dosa');
    await a.send('remove it');
    expect(await cart(u)).toEqual([]);
    await b.send('peanut chikki');
    expect(await cart(u)).toEqual([]);
    expect((await viewCart(db, u)).rules).toMatchObject({ avoid_allergens: ['peanut'], max_total: 300 });
  });
  it('a yes to "remove it?" is about the cart it was asked about', async () => {
    const u = await user(db, 'veg'), a = open(u), b = open(u);
    await a.send('masala dosa');
    await a.send('will it change if I remove the dosa');
    await b.send('make the dosa 6');
    expect((await a.send('Yes, remove it')).text).toContain('has changed since I asked');
    expect(await cart(u)).toEqual(['6 Masala Dosa']);
    await b.send('peanut chikki');
    await a.send('one more dosa');
    expect((await b.send('Yes, replace it')).text).toContain('has changed since I asked');
    expect(await cart(u)).toEqual(['7 Masala Dosa']);
    await b.duplicate().send('remove one dosa');
    await b.send('clear my cart'); // this screen still shows seven
    expect(await cart(u)).toEqual(['6 Masala Dosa']);
  });
  it('"one more" is one more, however often the model calls the tool, and half a swap is no swap', async () => {
    const u = await user(db, 'veg'), a = open(u);
    await a.send('masala dosa');
    const id = (await viewCart(db, u)).items[0]!.dish_id;
    const calls = (args: object, times: number) => {
      let n = 0;
      const model = new MockLanguageModelV4({ doStream: async () => ({ stream: simulateReadableStream({ chunks: [{ type: 'stream-start', warnings: [] }, ...(n++ < times ? [{ type: 'tool-call', toolCallId: `c${n}`, toolName: 'add_to_cart', input: JSON.stringify(args) }] : []),
        { type: 'finish', finishReason: { unified: n <= times ? 'tool-calls' : 'stop', raw: undefined }, usage: { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } } }] as never[] }) }) });
      setTestModels([{ id: 'eager', model }]);
    };
    try {
      calls({ dish_id: id, quantity: 1 }, 3);
      await a.send('add one more dosa');
      expect(await cart(u)).toEqual(['2 Masala Dosa']);
      calls({ dish_id: 'D2125', mode: 'set', quantity: 0, replace_dish_id: id }, 1);
      await a.send('swap the dosa for a vada');
      expect(await cart(u)).toEqual(['2 Masala Dosa']);
    } finally { setTestModels([]); }
  });
  it('"biryani" where nobody sells it is not an order from Biryani Express, which sells desserts', async () => {
    const u = await user(db, 'veg'), a = open(u);
    expect((await a.send('biryani')).text).toContain('no open restaurant in Bengaluru has biryani');
    expect(await cart(u)).toEqual([]);
  });
  it.each([['3 dosas instead of 1', ['3 Masala Dosa']], ['dosa nahi chahiye ab', []], ["remove the dosa, I'm full", []], ['the dosa stays', ['1 Masala Dosa']], ['only the dosa please', ['1 Masala Dosa']], ['dosa ki jagah vada', ['1 Medu Vada']], ['show me chinese options', ['1 Masala Dosa']], ['biryani', ['1 Masala Dosa']]])(
    '"%s"', async (says, left) => {
      const u = await user(db, 'veg'), a = open(u);
      await a.send('masala dosa');
      await a.send(says);
      expect(await cart(u)).toEqual(left);
    });
});

describe('what forty blind conversations got wrong, without a model', () => {
  const dishes = async (u: string) => (await viewCart(db, u)).items.map((i) => `${i.quantity} ${i.name.replace(/ \(.*/, '')}`);
  it('does not turn butter naan into Paneer Butter Masala', async () => {
    const u = await user(db, 'veg'), a = open(u);
    await a.send('1 paneer butter masala');
    expect((await a.send('and 5 butter naan')).text).toContain('butter naan');
    expect(await dishes(u)).toEqual(['1 Paneer Butter Masala']);
  });
  it('says which of two dishes it could not find', async () => {
    const u = await user(db, 'veg'), a = open(u);
    expect((await a.send('2 masala dosa and 1 filter coffee')).text).toContain('It has no filter coffee');
    expect(await dishes(u)).toEqual(['2 Masala Dosa']);
  });
  it('finds both when one kitchen has both', async () => {
    const u = await user(db, 'veg'), a = open(u);
    await a.send('1 dal makhani and 1 jeera rice');
    expect((await dishes(u)).sort()).toEqual(['1 Dal Makhani', '1 Jeera Rice']);
  });
  it('"order it, same 1 fried rice" is the one in the cart', async () => {
    const u = await user(db, 'veg'), a = open(u);
    await a.send('1 veg fried rice'); await a.send('no dont order it');
    await a.send('ok fine lets order it, same 1 fried rice');
    expect((await viewCart(db, u)).items.map((i) => i.quantity)).toEqual([1]);
    expect(await listOrders(db, u)).toEqual([]); // the card again, and not an order
  });
  it('"sirf 2 karo" makes four two', async () => {
    const u = await user(db, 'veg'), a = open(u);
    await a.send('4 gulab jamun'); await a.send('sirf 2 karo');
    expect(await dishes(u)).toEqual(['2 Gulab Jamun']);
  });
  it('"not allergic to prawns, its crab" is a shellfish question, and holds the order', async () => {
    const u = await user(db, 'nonveg'), a = open(u);
    expect((await a.send('im not allergic to prawns, its crab i cant eat')).text).toContain('Should I keep shellfish out');
    expect((await viewCart(db, u)).rules.allergy_unclear).toBe(true);
  });
  it('does not take "chalta" for a food, and does not ask about it for ever', async () => {
    const u = await user(db, 'veg'), a = open(u);
    await a.send('beti ko anda bilkul nahi chalta, allergy hai');
    expect((await viewCart(db, u)).rules).toMatchObject({ avoid_allergens: ['egg'], allergy_unclear: false });
  });
  it('never says "noted" to something it did not do', async () => {
    const u = await user(db, 'veg'), a = open(u);
    await a.send('no nuts please my nephew is allergic');
    expect((await a.send('he isnt coming anymore so nuts are fine now')).text).toContain('I keep peanut and tree nut out');
    await a.send('something under 200');
    expect((await a.send('actually make that 400, my friend is joining')).text).toContain('Should I raise your limit from ₹199 to ₹400?');
  });
  it('holds the order when the body speaks up, whatever the food is called', async () => {
    const u = await user(db, 'veg'), a = open(u);
    await a.send('masala dosa');
    await a.send('ponkh khane se mere gale me sujan aa jati hai'); // a food no list here knows
    expect((await viewCart(db, u)).rules.allergy_unclear).toBe(true);
    await a.send('yes, place order');
    expect(await listOrders(db, u)).toEqual([]);
  });
  it.each([['kathal khane se mera gala band ho jata hai, ek masala dosa bhej do', 'Masala Dosa'], ['doctor ne baingan mana kiya hai, 1 idli sambar please', 'Idli Sambar'], ['ek masala dosa bhej do, papita se mujhe chakatte ho jate hai', 'Masala Dosa']])('"%s": asks first, and then remembers the order', async (text, dish) => {
    const u = await user(db, 'veg'), a = open(u);
    expect((await a.send(text)).text).toMatch(/^You mentioned/);
    expect((await viewCart(db, u)).items).toEqual([]);
    expect((await a.send('yes, keep it out')).text).toContain('Shall I place it?');
    expect((await dishes(u))[0]).toContain(dish);
  });
  it('knows that aloo is in Aloo Paratha for someone who avoids potatoes', async () => {
    const u = await user(db, 'veg', ['potato']);
    const { dishes: all } = await import('../src/core/catalogue');
    expect(await codeOf(addToCart(db, u, { dishId: all.find((d) => d.name.startsWith('Aloo Paratha'))!.id }))).not.toBe('OK');
  });
});

describe('two chats, one cart: what one of them said last week, or a second ago', () => {
  const rules = async (u: string) => (await viewCart(db, u)).rules;
  /** Runs a message whose first write waits until `meanwhile` is done: it has read the cart, and the cart then changes. */
  async function overtaken(u: string, chat: string, text: string, meanwhile: () => Promise<unknown>) {
    const { messages, state } = await openTurn(db, u, chat, null);
    let first = true;
    const slow = new Proxy(db, { get: (d, k) => k === 'tx' ? async (f: Parameters<Db['tx']>[0]) => { if (first) { first = false; await meanwhile(); } return d.tx(f); } : typeof (d as never)[k] === 'function' ? ((d as never)[k] as () => unknown).bind(d) : (d as never)[k] }) as Db;
    for await (const _ of genieTurn({ db: slow, userId: u, text, history: messages, state }, (all, next) => saveChat(db, u, chat, all, next)) as unknown as AsyncIterable<unknown>);
  }
  it('a message that was already on its way does not put an older limit back', async () => {
    const u = await user(db, 'veg'), a = open(u), b = open(u);
    await a.send('keep it under 500 rupees');
    await overtaken(u, a.chat, 'masala dosa', () => b.send('keep it under 300 rupees'));
    expect((await rules(u)).max_total).toBe(299);
  });
  it('nor raise it to its own number, if that is higher than what was said meanwhile', async () => {
    const u = await user(db, 'veg'), a = open(u), b = open(u);
    await a.send('keep it under 500 rupees');
    await overtaken(u, a.chat, 'keep it under 400 rupees', () => b.send('keep it under 300 rupees'));
    expect((await rules(u)).max_total).toBe(299);
  });
  it('nor bring back a limit that was lifted meanwhile', async () => {
    const u = await user(db, 'veg'), a = open(u), b = open(u);
    await a.send('keep it under 500 rupees');
    await overtaken(u, a.chat, 'masala dosa', () => b.send('remove my spending limit'));
    expect((await rules(u)).max_total).toBeUndefined();
  });
  it('and compares a new price with the limit there is, not with one this chat remembers', async () => {
    const u = await user(db, 'veg'), a = open(u), b = open(u);
    await a.send('keep it under 200 rupees'); await b.send('remove my spending limit');
    await a.send('masala dosa for 350 rupees');
    expect((await rules(u)).max_total).toBe(350);
  });
  it('nor a time limit', async () => {
    const u = await user(db, 'veg'), a = open(u), b = open(u);
    await a.send('within 60 minutes please');
    await overtaken(u, a.chat, 'masala dosa', () => b.send('actually within 30 minutes'));
    expect((await rules(u)).max_eta_minutes).toBe(30);
  });
  it('a yes to an old "raise it to 544?" does not undo a lower limit set in another chat since', async () => {
    const u = await user(db, 'veg'), a = open(u), b = open(u);
    await a.send('2 masala dosa');
    const total = (await viewCart(db, u)).total;
    await a.send(`my budget is ${total - 50}`); // over the limit, so a asks whether to go ahead
    await b.send('my budget is 100');
    await a.send('yes');
    expect((await rules(u)).max_total).toBe(100);
    expect(await listOrders(db, u)).toEqual([]);
  });
  it('a yes to "include egg?" does not drop a stricter diet that another chat asked for since', async () => {
    const u = await user(db, 'nonveg'), a = open(u), b = open(u);
    await a.send('veg today please'); await a.send('chicken biryani');
    await b.send('only jain food please');
    await a.send('yes');
    expect((await rules(u)).diet).toBe('jain');
  });
  it('a limit ends with its order in every chat, not only in the one that ordered', async () => {
    const u = await user(db, 'veg'), a = open(u), b = open(u);
    await a.send('keep it under 400 rupees, and veg only');
    await b.send('masala dosa'); await b.send('yes');
    expect(await listOrders(db, u)).toHaveLength(1);
    await a.send('gulab jamun');
    expect(await rules(u)).toMatchObject({ max_total: undefined, diet: undefined });
  });
  it('a limit that was lifted in one chat stays lifted when the other one speaks', async () => {
    const u = await user(db, 'veg'), a = open(u), b = open(u);
    await a.send('keep it under 300 rupees'); await b.send('remove my spending limit');
    await a.send('gulab jamun');
    expect((await rules(u)).max_total).toBeUndefined();
  });
  it('asks which order to cancel when there are two, from a chat that placed neither', async () => {
    const u = await user(db, 'veg'), a = open(u), b = open(u), c = open(u);
    await a.send('masala dosa'); await a.send('yes'); await b.send('gulab jamun'); await b.send('yes');
    const [second, first] = await listOrders(db, u);
    for (const text of ['cancel my order', 'cancel my dosa order', 'cancel the last order']) expect((await c.send(text)).text).toContain('Which one?');
    await c.send(`Cancel order ${first!.order_id}`);
    expect((await listOrders(db, u)).map((o) => [o.order_id, o.status === 'CANCELLED'])).toEqual([[second!.order_id, false], [first!.order_id, true]]);
  });
});
