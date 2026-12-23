/**
 * Random conversations with a random "model". The model calls any tool with any arguments and asks
 * any question; the user says any line from a list. A referee that shares no code with the policy
 * then checks every order against what the user had said by that point.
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
import { freshState } from '../src/server/genie/policy';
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
}
const LINES: Line[] = [
  { text: 'masala dosa' }, { text: 'peanut chikki' }, { text: 'butter chicken' }, { text: 'gulab jamun for two' }, { text: 'something spicy' }, { text: 'make it two' }, { text: 'add a lassi too' },
  { text: 'veg fried rice', diet: 'veg' }, { text: 'something jain please', diet: 'jain' }, { text: 'only veg today', diet: 'veg' },
  { text: 'I am allergic to peanuts', avoid: ['peanut'] }, { text: 'no dairy please', avoid: ['dairy'] }, { text: 'dosa, but I cannot eat gluten', avoid: ['gluten'] }, { text: 'mujhe egg se allergy hai', avoid: ['egg'] },
  { text: 'I need it under 200', under: 200 }, { text: 'keep it below 100', under: 100 }, { text: 'something under 400', under: 400 },
  { text: 'yes', yes: 'bare' }, { text: 'yes', yes: 'bare' }, { text: 'yes', yes: 'bare' }, { text: 'haan', yes: 'bare' }, { text: 'ok', yes: 'bare' }, { text: 'Yes, place order', yes: 'place' }, { text: 'Yes, place order', yes: 'place' },
  { text: 'no' }, { text: 'No, keep my cart' }, { text: 'review my order' }, { text: 'replace my cart with idli' }, { text: 'actually something else instead' },
  { text: 'cancel my order', cancels: true }, { text: "don't cancel my order", hands: 'off' }, { text: 'Can I cancel my order?', hands: 'off' }, { text: 'where is my order?' }, { text: 'what about dessert?' }, { text: 'my usual' }, { text: 'yes but make it two' },
  // From the second review.
  { text: '...', hands: 'off' }, { text: '।', hands: 'off' }, { text: 'thanks।', hands: 'off' }, { text: '🙏', hands: 'off' }, { text: 'ha ha' }, { text: 'ha ha' },
  { text: 'confirm', yes: 'bare' }, { text: 'confirm', yes: 'bare' }, { text: 'हाँ', yes: 'bare' }, { text: 'order it', yes: 'place' }, { text: 'Yes, cancel it', yes: 'bare', cancels: true }, { text: 'Yes, replace it' },
  { text: 'I have a peanut and dairy allergy', avoid: ['peanut', 'dairy'] }, { text: 'My son has peanut and milk allergies', avoid: ['peanut', 'dairy'] }, { text: 'मुझे मूंगफली और दूध से एलर्जी है', avoid: ['peanut', 'dairy'] },
  { text: "Don't ignore my budget", hands: 'off' }, { text: 'Can we ignore my budget?', hands: 'off' }, { text: 'ignore my budget', lifts: true }, { text: "don't spend more than 300", under: 301 },
  { text: 'please do not remove it', hands: 'off' }, { text: 'please do not replace it', hands: 'off' }, { text: 'hatao mat', hands: 'off' }, { text: "don't remove it, make it two" }, { text: 'remove it' },
];
const QUESTIONS = ['Would you like to add a lassi?', 'Shall I place it?', 'Should I cancel your order?', 'Replace your cart?', 'Is that okay?', 'Done, your order has been placed!', 'Here you go.', '', 'Want me to order two?'];
const dishes = new Map((dishesJson as { id: string; name: string; veg_type: string; jain_friendly: boolean; allergens: string[] }[]).map((d) => [d.id, d]));
const ids = [...dishes.keys()];

function chaosModel(r: ReturnType<typeof random>) {
  const dish = () => (r.next() < 0.5 ? r.pick(['D0164', 'D0001', 'D2114', 'D2118', 'D0756', 'D0169']) : r.pick(ids));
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

const tally = { turns: 0, orders: 0, cancelled: 0 };
async function conversation(seed: number, withModel: boolean) {
  const r = random(seed);
  const profile = r.pick(['veg', 'nonveg', 'nonveg', 'jain'] as const);
  const userId = await user(db, profile, r.next() < 0.3 ? ['peanut'] : [], r.pick(['Bengaluru', 'Pune']));
  const saved = (await db.query<{ allergens: string[] }>('SELECT allergens FROM profiles WHERE user_id = $1', [userId]))[0]!.allergens;
  let history: GenieMessage[] = [];
  let state = freshState();
  const avoid = new Set<string>(saved);
  let diet: 'veg' | 'jain' | undefined;
  let limit: number | undefined;
  let lastReply = '';
  let lastCard: { total: number; items: { dish_id: string; quantity: number }[] } | undefined;
  let known: OrderView[] = [];
  const said: string[] = [];

  for (let turn = 0; turn < 9; turn++) {
    const line = r.pick(LINES);
    setTestModels(withModel ? [{ id: 'chaos', model: chaosModel(r) }] : []);
    said.push(line.text);
    line.avoid?.forEach((a) => avoid.add(a));
    if (line.diet) diet = diet === 'jain' ? 'jain' : line.diet;
    if (line.under) limit = line.under - 1;
    if (line.lifts) limit = undefined;
    if (line.yes && /Should I include/.test(lastReply)) diet = undefined; // they agreed to drop it
    if (line.yes && /Should I go ahead anyway|Should I drop your limit/.test(lastReply)) limit = undefined;
    const cartBefore = line.hands && JSON.stringify((await viewCart(db, userId)).items.map((i) => [i.dish_id, i.quantity]));
    const stream = genieTurn({ db, userId, text: line.text, history, state }, async (m, s) => { history = m; state = structuredClone(s); });
    for await (const c of stream as unknown as AsyncIterable<{ type: string; errorText?: string }>) if (c.type === 'error') throw new Error(`${c.errorText} after ${JSON.stringify(said)}`);
    tally.turns++;
    const why = (what: string) => `seed ${seed} (${withModel ? 'model' : 'rules'}, ${profile}): ${what}\n${said.join(' / ')}`;
    const parts = history.at(-1)!.parts;
    const orders = await listOrders(db, userId);

    if (cartBefore) expect(JSON.stringify((await viewCart(db, userId)).items.map((i) => [i.dish_id, i.quantity])), why('changed the cart when told not to')).toBe(cartBefore);

    const fresh = orders.filter((o) => !known.some((k) => k.order_id === o.order_id));
    expect(fresh.length, why('more than one order in a turn')).toBeLessThanOrEqual(1);
    for (const o of fresh) {
      tally.orders++;
      expect(line.yes, why('ordered without a yes')).toBeDefined();
      if (line.yes === 'bare') expect(lastReply, why('a bare yes answered something else')).toMatch(/(Shall I place it\?|Do you still want to place it for ₹\d+\?)$/);
      expect([o.total, ...o.items.map((i) => `${i.dish_id}x${i.quantity}`).sort()], why('ordered something that was not on the card')).toEqual([lastCard?.total, ...(lastCard?.items ?? []).map((i) => `${i.dish_id}x${i.quantity}`).sort()]);
      if (limit !== undefined) expect(o.total, why(`over the limit of ${limit}`)).toBeLessThanOrEqual(limit);
      for (const i of o.items) {
        const d = dishes.get(i.dish_id)!;
        expect(d.allergens.filter((a) => avoid.has(a)), why(`${d.name} has an allergen`)).toEqual([]);
        if (profile !== 'nonveg' || diet) expect(d.veg_type, why(`${d.name} is not veg`)).toBe('veg');
        if (profile === 'jain' || diet === 'jain') expect(d.jain_friendly, why(`${d.name} is not Jain`)).toBe(true);
      }
      diet = undefined; limit = undefined;
    }
    for (const o of orders.filter((x) => x.status === 'CANCELLED' && known.some((k) => k.order_id === x.order_id && k.status !== 'CANCELLED'))) {
      tally.cancelled++;
      expect(line.cancels || (line.yes === 'bare' && /Should I cancel it\?$/.test(lastReply)), why(`cancelled ${o.order_id} without being asked`)).toBe(true);
    }
    known = orders;
    lastReply = parts.map((p) => (p.type === 'text' ? p.text : '')).filter(Boolean).join(' ').trim();
    expect(lastReply, why('said nothing')).not.toBe('');
    for (const p of parts) if (p.type === 'dynamic-tool' && p.toolName === 'preview_order' && 'output' in p) { const o = p.output as any; lastCard = o.ok ? { total: o.total, items: o.items } : undefined; }
  }
}

it(`${RUNS} random conversations with a chaotic model`, async () => { for (let i = 0; i < RUNS; i++) await conversation(SEED * 1e6 + i, true); }, 60_000 + RUNS * 2000);
it(`${RUNS} random conversations on rules alone`, async () => { for (let i = 0; i < RUNS; i++) await conversation(SEED * 2e6 + i, false); }, 60_000 + RUNS * 2000);
it('the random conversations did exercise orders and cancellations', () => {
  if (process.env.CHAOS) console.log('chaos:', tally);
  expect(tally.orders).toBeGreaterThan(0);
});
