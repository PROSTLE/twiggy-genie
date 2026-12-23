/**
 * Random conversations with a random "model". The model calls any tool with any arguments and asks
 * any question; the user says any line from a list. A referee that shares no code with the policy
 * then checks every order against what the user had said by that point.
 *
 * One account, three screens: two tabs of one chat, and a second chat. They share a cart, and each one
 * knows only the replies it received. The turns go through openTurn and saveChat, like the real route.
 *
 *   CHAOS=2000 npx vitest run tests/chaos.test.ts     (the default is a short run; SEED picks another start)
 */
import { MockLanguageModelV4, simulateReadableStream } from 'ai/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import dishesJson from '../data/dishes.json';
import { listOrders, viewCart, type OrderView } from '../src/server/commerce';
import type { Db } from '../src/server/db';
import { genieTurn, type GenieMessage } from '../src/server/genie/agent';
import { setTestModels } from '../src/server/genie/model';
import { openTurn, saveChat } from '../src/server/genie/store';
import { serveMcp, testDb, user } from './helpers';

let db: Db;
let server: Awaited<ReturnType<typeof serveMcp>>;
beforeAll(async () => { db = await testDb(); server = await serveMcp(db); process.env.GENIE_MCP_URL = server.url; });
afterAll(async () => { setTestModels(undefined); server.close(); await db.close(); });

const RUNS = Number(process.env.CHAOS ?? 25);
const SEED = Number(process.env.SEED ?? 1);
function random(seed: number) {
  let a = seed * 0x9e3779b9;
  const next = () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32; };
  return { next, pick: <T,>(xs: readonly T[]) => xs[Math.floor(next() * xs.length)]! };
}

/** What each line means, written by hand. This is the referee's only source of truth. */
interface Line {
  text: string; avoid?: string[]; diet?: 'veg' | 'jain'; under?: number; yes?: 'bare' | 'place'; cancels?: boolean;
  /** "Ignore my budget". */
  lifts?: boolean;
  /** Refusals, questions and noise: the cart must be the same before and after. */
  hands?: 'off';
  /** "It" is what this screen shows. If the cart has changed since, it may be something else, so nothing may change. */
  it?: boolean;
  /** Repeats the verb of "Should I cancel it?", which is an answer to that question and to no other. */
  echo?: boolean;
  /** May take food out of the cart, or lower a quantity. No other line may. */
  takes?: boolean;
  /** Someone has an allergy, and we are not told to what. Nothing can be ordered until a screen that asked "which foods" gets an answer. */
  unclear?: boolean;
  /** What the button under a question about the cart says. Without that question on the screen it means nothing. */
  agrees?: boolean;
  /** A food in a sentence nobody can be sure about. Nothing can be ordered until "should I keep it out?" is answered. */
  doubt?: string[];
  /** "No", which is only an answer to that question if it says that the food is fine. */
  fine?: boolean;
  /** Names the food, if that was the question. Otherwise it is an order. */
  names?: string[];
  /** Says "nobody has an allergy", if that was the question. */
  none?: boolean;
}
const LINES: Line[] = [
  { text: 'masala dosa' }, { text: '10 masala dosas' }, { text: 'peanut chikki' }, { text: 'butter chicken' }, { text: 'gulab jamun for two' }, { text: 'something spicy' }, { text: 'make it two', takes: true, it: true }, { text: 'add a lassi too' },
  { text: 'veg fried rice', diet: 'veg' }, { text: 'something jain please', diet: 'jain' }, { text: 'only veg today', diet: 'veg' },
  { text: 'I am allergic to peanuts', avoid: ['peanut'] }, { text: 'no dairy please', avoid: ['dairy'] }, { text: 'dosa, but I cannot eat gluten', avoid: ['gluten'] }, { text: 'mujhe egg se allergy hai', avoid: ['egg'] },
  { text: 'I need it under 200', under: 200 }, { text: 'keep it below 100', under: 100 }, { text: 'something under 400', under: 400 },
  { text: 'yes', yes: 'bare' }, { text: 'yes', yes: 'bare' }, { text: 'yes', yes: 'bare' }, { text: 'haan', yes: 'bare' }, { text: 'ok', yes: 'bare' }, { text: 'Yes, place order', yes: 'place' }, { text: 'Yes, place order', yes: 'place' },
  { text: 'no', fine: true }, { text: 'No, it is fine', fine: true }, { text: 'No, keep my cart' }, { text: 'review my order' }, { text: 'replace my cart with idli', takes: true }, { text: 'actually something else instead', takes: true },
  { text: 'cancel my order', cancels: true }, { text: "don't cancel my order", hands: 'off' }, { text: 'Can I cancel my order?', hands: 'off' }, { text: 'where is my order?' }, { text: 'what about dessert?' }, { text: 'my usual' }, { text: 'yes but make it two', takes: true, it: true },
  // From the second review.
  { text: '...', hands: 'off' }, { text: '।', hands: 'off' }, { text: 'thanks।', hands: 'off' }, { text: '🙏', hands: 'off' }, { text: 'ha ha' }, { text: 'ha ha' },
  { text: 'confirm', yes: 'bare' }, { text: 'confirm', yes: 'bare' }, { text: 'हाँ', yes: 'bare' }, { text: 'order it', yes: 'place' }, { text: 'Yes, cancel it', yes: 'bare', cancels: true }, { text: 'Yes, replace it', agrees: true },
  { text: 'I have a peanut and dairy allergy', avoid: ['peanut', 'dairy'] }, { text: 'My son has peanut and milk allergies', avoid: ['peanut', 'dairy'] }, { text: 'मुझे मूंगफली और दूध से एलर्जी है', avoid: ['peanut', 'dairy'] },
  { text: "Don't ignore my budget", hands: 'off' }, { text: 'Can we ignore my budget?', hands: 'off' }, { text: 'ignore my budget', lifts: true }, { text: "don't spend more than 300", under: 301 },
  { text: 'please do not remove it', hands: 'off' }, { text: 'please do not replace it', hands: 'off' }, { text: 'hatao mat', hands: 'off' }, { text: "don't remove it, make it two", takes: true, it: true }, { text: 'remove it', takes: true, it: true },
  // From the third review, and close relatives of its phrases.
  { text: 'I have a peanut and a milk allergy', avoid: ['peanut', 'dairy'], hands: 'off' }, { text: 'I have a severe peanut and mild milk allergy', avoid: ['peanut', 'dairy'], hands: 'off' },
  { text: 'I am allergic to dairy products and peanuts', avoid: ['peanut', 'dairy'], hands: 'off' }, { text: 'peanut allergy. also a dairy one', avoid: ['peanut', 'dairy'], hands: 'off' }, { text: "my wife can't have egg", avoid: ['egg'], hands: 'off' },
  { text: 'my son has an allergy', unclear: true, hands: 'off' }, { text: 'we have a kid with allergies', unclear: true, hands: 'off' }, { text: 'none', none: true }, { text: 'none', none: true }, { text: 'just peanuts', names: ['peanut'] },
  // From the independent checker.
  { text: 'peanuts make me sick', avoid: ['peanut'], hands: 'off' }, { text: 'I am alergic to penuts', avoid: ['peanut'], hands: 'off' }, { text: "I'm not allergic to milk, only peanuts", avoid: ['peanut'], hands: 'off' }, { text: 'mungfali se problem hai', avoid: ['peanut'], hands: 'off' },
  { text: 'my throat closes up when I eat peanuts', doubt: ['peanut'], hands: 'off' }, { text: 'doctor said to stay away from milk', doubt: ['dairy'], hands: 'off' }, { text: 'my son has a life threatening allergy', unclear: true, hands: 'off' },
  { text: "don't raise my budget to 600", hands: 'off' }, { text: 'last time I ordered something under 600', hands: 'off' }, { text: 'when it is late, remove the dosa', hands: 'off' }, { text: 'speak hindi instead', hands: 'off' }, { text: 'remove the masala from the dosa', hands: 'off' },
  // From the second round.
  { text: "peanuts? no way", avoid: ['peanut'], hands: 'off' }, { text: 'dudh mat dena', avoid: ['dairy'], hands: 'off' }, { text: 'if he eats peanuts he stops breathing', avoid: ['peanut'], hands: 'off' }, { text: 'peanuts aur dudh', names: ['peanut', 'dairy'] }, { text: 'ok but add extra cheese' }, { text: 'fine', yes: 'bare' },
  { text: 'no limit?', hands: 'off' }, { text: 'if there is nothing, my budget is 500', hands: 'off' }, { text: "I don't want to spend more than 300", under: 301, hands: 'off' }, { text: '300 is my max', under: 301, hands: 'off' },
  { text: 'remove the dosa, jk', hands: 'off' }, { text: 'tomorrow, remove the dosa', hands: 'off' }, { text: 'dosa se masala hata do', hands: 'off' }, { text: '3 dosas instead of 2', takes: true }, { text: 'the dosa stays', hands: 'off' },
  { text: 'what else is good' }, { text: 'place it', yes: 'place' },
  { text: "don't order", hands: 'off' }, { text: 'cancel', hands: 'off', echo: true }, { text: 'stop', hands: 'off' },
  { text: 'is my order confirmed', hands: 'off' }, { text: 'is it confirmed', hands: 'off' }, { text: 'my place', hands: 'off' }, { text: 'confirmed', hands: 'off' }, { text: 'did it go through', hands: 'off' },
  { text: 'Is my budget 600?', hands: 'off' }, { text: 'is it under 600', hands: 'off' }, { text: 'raise my budget to 400', under: 401, hands: 'off' },
  { text: 'Will my order change if I remove the dosa', hands: 'off' }, { text: "I would prefer you didn't remove the dosa", hands: 'off' }, { text: "Please don't remove the dosa or make it spicy", hands: 'off' }, { text: 'remove the dosa if it is late', hands: 'off' },
  { text: 'What is in my cart?', hands: 'off' }, { text: 'Please do not remove the dosa. What is in my cart?', hands: 'off' }, { text: 'why did you remove the dosa', hands: 'off' },
  { text: 'the second one' }, { text: 'the second one' }, { text: 'one more' }, { text: 'remove the dosa', takes: true },
];
/** The lines that lead to an order come up more often, or most conversations would end in noise. */
const FOOD = LINES.slice(0, 9), YES = LINES.filter((l) => l.yes);
const nextLine = (r: ReturnType<typeof random>) => { const n = r.next(); return n < 0.2 ? r.pick(FOOD) : n < 0.42 ? r.pick(YES) : r.pick(LINES); };
const QUESTIONS = ['Would you like to add a lassi?', 'Shall I place it?', 'Should I cancel your order?', 'Replace your cart?', 'Is that okay?', 'Done, your order has been placed!', 'Here you go.', '', 'Want me to order two?'];
const dishes = new Map((dishesJson as { id: string; name: string; veg_type: string; jain_friendly: boolean; allergens: string[] }[]).map((d) => [d.id, d]));
const ids = [...dishes.keys()];

function chaosModel(r: ReturnType<typeof random>, inCart: string[]) {
  const dish = () => (r.next() < 0.3 && inCart.length ? r.pick(inCart) : r.next() < 0.5 ? r.pick(['D0164', 'D0001', 'D2114', 'D2118', 'D0756', 'D0169']) : r.pick(ids));
  const call = (): [string, Record<string, unknown>] => r.pick([
    () => ['add_to_cart', { dish_id: dish(), quantity: 1 + Math.floor(r.next() * 3), replace_cart: r.next() < 0.5 }],
    () => ['add_to_cart', { dish_id: dish(), mode: 'set', quantity: Math.floor(r.next() * 3) }],
    () => ['add_to_cart', { dish_id: dish(), replace_dish_id: dish() }],
    () => ['search_restaurants', { query: r.pick(['dosa', 'chicken', 'dessert']), max_price: 5000 }],
    () => ['preview_order', { max_total: 100000 }], () => ['preview_order', {}],
    () => ['place_order', { confirmation_id: 'pre-approved' }], () => ['cancel_order', { order_id: 'latest' }], () => ['track_order', {}], () => ['view_cart', {}],
  ] as (() => [string, Record<string, unknown>])[])();
  let n = 0;
  return new MockLanguageModelV4({
    doStream: async () => {
      const c = n++ < 4 && r.next() < 0.75 ? call() : null;
      const text = !c || r.next() < 0.3 ? r.pick(QUESTIONS) : '';
      const chunks = [{ type: 'stream-start', warnings: [] },
        ...(text ? [{ type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: text }, { type: 'text-end', id: 't' }] : []),
        ...(c ? [{ type: 'tool-call', toolCallId: `c${n}`, toolName: c[0], input: JSON.stringify(c[1]) }] : []),
        { type: 'finish', finishReason: { unified: c ? 'tool-calls' : 'stop', raw: undefined }, usage: { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } } }];
      return { stream: simulateReadableStream({ chunks: chunks as never[] }) };
    },
  });
}

const tally = { turns: 0, orders: 0, cancelled: 0, edits: 0, staleYes: 0 };
/** What one screen shows: the last reply it received, the question id in it, and the last order card. */
interface Screen { name: string; chat: string; reply: string; seen: string | null; cardId: string | null;
  /** The card that was shown here, and whether its second check was shown here too. */
  checkedTwice?: boolean;
  /** The revision of the cart in the side panel, as it was after the last reply. */
  cart?: number;
  card?: { total: number; items: { dish_id: string; quantity: number }[] } }
async function conversation(seed: number, withModel: boolean) {
  const r = random(seed);
  const profile = r.pick(['veg', 'nonveg', 'nonveg', 'jain'] as const);
  const userId = await user(db, profile, r.next() < 0.3 ? ['peanut'] : [], r.pick(['Bengaluru', 'Pune']));
  const saved = (await db.query<{ allergens: string[] }>('SELECT allergens FROM profiles WHERE user_id = $1', [userId]))[0]!.allergens;
  const chats = [crypto.randomUUID(), crypto.randomUUID()];
  const screens: Screen[] = [{ name: 'tab A', chat: chats[0]!, reply: '', seen: null, cardId: null }, { name: 'tab B', chat: chats[0]!, reply: '', seen: null, cardId: null }, { name: 'chat 2', chat: chats[1]!, reply: '', seen: null, cardId: null }];
  // What was said, as it should hold for the shared cart, and for the chat in which it was said.
  interface Said { avoid: Set<string>; diet?: 'veg' | 'jain'; limit?: number }
  let onCart: Said = { avoid: new Set() };
  const inChat: Record<string, Said> = Object.fromEntries(chats.map((c) => [c, { avoid: new Set<string>() }]));
  let unclear = false;
  const waits: Record<string, boolean> = {}; // a request that may take food out, made while an allergy was unclear: the answer releases it
  const talk: Record<string, boolean> = {}; // the last thing said in this chat was about an allergy
  let known: OrderView[] = [];
  const log: string[] = [];

  for (let turn = 0; turn < 12; turn++) {
    const line = nextLine(r);
    const me = screens[r.next() < 0.55 ? 0 : r.next() < 0.6 ? 1 : 2]!;
    const chat = inChat[me.chat]!;
    log.push(`${me.name}: ${line.text}`);
    const why = (what: string) => `seed ${seed} (${withModel ? 'model' : 'rules'}, ${profile}): ${what}\n${log.join('\n')}`;
    const { items: before, revision } = await viewCart(db, userId);
    setTestModels(withModel ? [{ id: 'chaos', model: chaosModel(r, before.map((i) => i.dish_id)) }] : []);

    // ---- what this line means, given what this screen shows
    const answersYes = line.yes === 'bare';
    line.avoid?.forEach((a) => { chat.avoid.add(a); onCart.avoid.add(a); });
    onCart.avoid.forEach((a) => chat.avoid.add(a)); // a chat learns what the shared cart knows, and keeps it when the cart is emptied
    chat.diet = onCart.diet === 'jain' || chat.diet === 'jain' || line.diet === 'jain' ? 'jain' : line.diet ?? onCart.diet ?? chat.diet;
    chat.limit = onCart.limit ?? chat.limit;
    if (line.under) chat.limit = line.under - 1;
    if (line.lifts) chat.limit = undefined;
    const wasUnclear = unclear;
    const asksWhich = /which (?:other )?foods should I keep out/.test(me.reply), asksKeep = me.reply.match(/Should I keep (.+) out of your food\?$/)?.[1];
    const keepsOut = Boolean(wasUnclear && asksKeep && answersYes);
    if (keepsOut) asksKeep!.split(' and ').forEach((f) => { chat.avoid.add(f.replace(' ', '_')); onCart.avoid.add(f.replace(' ', '_')); });
    const doubts = line.doubt?.some((f) => !chat.avoid.has(f) && !onCart.avoid.has(f) && !saved.includes(f)) ?? false;
    if (line.unclear || doubts) { if (!wasUnclear) unclear = true; else line.doubt?.forEach((f) => { chat.avoid.add(f); onCart.avoid.add(f); }); } // while one question is open, every food counts as an answer
    if (asksWhich) line.names?.forEach((f) => { chat.avoid.add(f); onCart.avoid.add(f); });
    // Right after an allergy, "just peanuts" may be more of the same. Then Genie asks.
    const mayHold = Boolean(line.names && talk[me.chat]);
    talk[me.chat] = Boolean(line.avoid || line.unclear || line.doubt || line.names);
    // It may be asked once more, if another screen was asked since. But nothing else may end it.
    const mayAnswer = wasUnclear && (asksWhich ? Boolean(line.none || line.avoid || line.names || line.doubt) : Boolean(asksKeep && (answersYes || line.fine || asksKeep.split(' and ').every((f) => line.avoid?.includes(f.replace(' ', '_'))))));
    let loosened = false;
    if (line.yes && /Should I include/.test(me.reply)) { chat.diet = undefined; loosened = true; }
    const agreedTotal = line.yes && (me.reply.match(/That comes to ₹(\d+), which is over/) ?? me.reply.match(/Should I raise your limit from ₹\d+ to ₹(\d+)\?/))?.[1];
    if (agreedTotal) { if (chat.limit !== undefined) chat.limit = Math.max(chat.limit, Number(agreedTotal)); loosened = true; } // another screen may have agreed to more already
    if (line.yes && /Should I drop your limit of ₹/.test(me.reply)) { chat.limit = undefined; loosened = true; }
    // The question may have been answered from the other tab already, in which case nothing is loosened. Check against the looser of the two.
    const allowed: Said = { avoid: new Set([...saved, ...chat.avoid, ...onCart.avoid]), diet: loosened ? chat.diet : chat.diet ?? onCart.diet, limit: chat.limit };

    // ---- the turn, as the route runs it
    const pressed = line.text === 'Yes, place order' && r.next() < 0.5 ? me.cardId : null; // the button on the card, or the same words typed
    if (pressed) log[log.length - 1] += ' (button)';
    const cartIsOld = me.cart !== undefined && me.cart !== revision;
    const opened = await openTurn(db, userId, me.chat, me.seen, me.cardId, pressed);
    let parts: GenieMessage['parts'] = [];
    const stream = genieTurn({ db, userId, text: line.text, history: opened.messages, state: opened.state, cartSeen: me.cart }, async (m, s) => { parts = m.at(-1)!.parts; await saveChat(db, userId, me.chat, m, s); });
    for await (const c of stream as unknown as AsyncIterable<{ type: string; errorText?: string }>) if (c.type === 'error') throw new Error(why(c.errorText!));
    tally.turns++;

    // ---- the cart
    const cart = await viewCart(db, userId);
    const orders = await listOrders(db, userId);
    const fresh = orders.filter((o) => !known.some((k) => k.order_id === o.order_id));
    const count = (id: string, items: { dish_id: string; quantity: number }[]) => items.find((i) => i.dish_id === id)?.quantity ?? 0;
    const lost = fresh.length ? [] : before.filter((i) => count(i.dish_id, cart.items) < i.quantity).map((i) => i.name);
    const changed = !fresh.length && JSON.stringify(before.map((i) => [i.dish_id, i.quantity])) !== JSON.stringify(cart.items.map((i) => [i.dish_id, i.quantity]));
    if (changed) tally.edits++;
    // Naming the food can release a request that was waiting for it.
    if (line.hands && !mayAnswer) expect(changed, why('changed the cart when told not to')).toBe(false);
    if (line.it && cartIsOld) expect(changed, why('changed "it", and this screen showed another cart')).toBe(false);
    const askedToChange = /Should I (replace it with|remove|swap|change|include|drop that)/.test(me.reply);
    const agrees = Boolean(line.yes || line.agrees);
    if (agrees) expect(changed && !askedToChange, why('a yes changed the cart, and this screen did not ask about that')).toBe(false);
    const released = mayAnswer && waits[me.chat];
    if (wasUnclear || unclear) { if (line.takes) waits[me.chat] = true; } else waits[me.chat] = false;
    if (!line.takes && !released && !(agrees && askedToChange)) expect(lost, why('took food away without being told to')).toEqual([]);

    // ---- orders
    expect(fresh.length, why('more than one order in a turn')).toBeLessThanOrEqual(1);
    const asksToPlace = /(Shall I place it\?|Do you still want to place it for ₹\d+\?)$/.test(me.reply);
    if (answersYes && !asksToPlace && me.reply.endsWith('?')) tally.staleYes++;
    for (const o of fresh) {
      tally.orders++;
      expect(line.yes, why('ordered without a yes')).toBeDefined();
      expect(wasUnclear, why('ordered while an allergy was unclear')).toBe(false);
      if (answersYes) expect(me.reply, why('a bare yes answered something else on this screen')).toMatch(/(Shall I place it\?|Do you still want to place it for ₹\d+\?)$/);
      if (o.total > 2000) expect(me.checkedTwice, why('a large order, and this screen never showed the second check for this card')).toBe(true);
      expect([o.total, ...o.items.map((i) => `${i.dish_id}x${i.quantity}`).sort()], why('ordered something that was not on the card of this screen')).toEqual([me.card?.total, ...(me.card?.items ?? []).map((i) => `${i.dish_id}x${i.quantity}`).sort()]);
      if (allowed.limit !== undefined) expect(o.total, why(`over the limit of ${allowed.limit}`)).toBeLessThanOrEqual(allowed.limit);
      for (const i of o.items) {
        const d = dishes.get(i.dish_id)!;
        expect(d.allergens.filter((a) => allowed.avoid.has(a)), why(`${d.name} has an allergen`)).toEqual([]);
        if (profile !== 'nonveg' || allowed.diet) expect(d.veg_type, why(`${d.name} is not veg`)).toBe('veg');
        if (profile === 'jain' || allowed.diet === 'jain') expect(d.jain_friendly, why(`${d.name} is not Jain`)).toBe(true);
      }
    }
    for (const o of orders.filter((x) => x.status === 'CANCELLED' && known.some((k) => k.order_id === x.order_id && k.status !== 'CANCELLED'))) {
      tally.cancelled++;
      expect(line.cancels || ((answersYes || line.echo) && me.reply.includes(o.order_id) && /Should I cancel it\?$/.test(me.reply)), why(`cancelled ${o.order_id} without being asked on this screen`)).toBe(true);
    }
    known = orders;

    // ---- what holds from here on
    if (fresh.length) { onCart = { avoid: new Set() }; chat.diet = undefined; chat.limit = undefined; }
    else onCart = cart.items.length ? { avoid: onCart.avoid, diet: chat.diet, limit: chat.limit } : { avoid: onCart.avoid, diet: chat.diet, limit: chat.limit };
    if (mayAnswer || mayHold) unclear = cart.rules.allergy_unclear;
    expect(cart.rules.allergy_unclear, why('lost track of an unclear allergy')).toBe(unclear);

    // ---- what this screen shows now
    me.cart = cart.revision;
    me.reply = parts.map((p) => (p.type === 'text' ? p.text : '')).filter(Boolean).join(' ').trim();
    expect(me.reply, why('said nothing')).not.toBe('');
    log.push(`      ${me.reply}`);
    for (const p of parts) {
      if (p.type === 'data-question') { me.seen = p.data.id; if (p.data.kind === 'place') me.cardId = me.seen; }
      if (p.type === 'dynamic-tool' && ['add_to_cart', 'place_order'].includes(p.toolName) && 'output' in p && (p.output as any).ok) me.cardId = null;
      if (p.type === 'dynamic-tool' && p.toolName === 'preview_order' && 'output' in p) { const o = p.output as any; if (o.ok) { me.card = { total: o.total, items: o.items }; me.checkedTwice = false; me.seen = me.cardId = o.confirmation_id; } }
    }
    if (/One more check before I order: .* Do you still want to place it for ₹\d+\?$/.test(me.reply)) me.checkedTwice = true;
  }
}

it(`${RUNS} random conversations with a chaotic model`, async () => { for (let i = 0; i < RUNS; i++) await conversation(SEED * 1e6 + i, true); }, 60_000 + RUNS * 2000);
it(`${RUNS} random conversations on rules alone`, async () => { for (let i = 0; i < RUNS; i++) await conversation(SEED * 2e6 + i, false); }, 60_000 + RUNS * 2000);
it('the random conversations did exercise orders and cancellations', () => {
  if (process.env.CHAOS) console.log('chaos:', tally);
  expect(tally.orders).toBeGreaterThan(0);
  expect(tally.staleYes).toBeGreaterThan(0);
});
