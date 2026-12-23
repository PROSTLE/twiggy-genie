/** Real wording, in bulk. The lists are data, so a new phrase is one line in a text file. */
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { permissionFor } from '../src/core/commands';
import { assent, isExplicitNo, isInfoQuestion } from '../src/core/consent';
import { doubtfulIn, limitChange, limitsLifted, restrictionsIn } from '../src/core/language';

const lines = (file: string) => readFileSync(new URL(`./phrases/${file}`, import.meta.url), 'utf8').split(/\r?\n/).filter((l) => l && !l.startsWith('#'));
const reading = (text: string) => { const r = restrictionsIn(text); return [...r.allergens, ...doubtfulIn(text).foods.map((f) => `${f}?`), ...(r.unclear ? ['HOLD'] : [])].join(' '); };

it(`hears the allergy in each of ${lines('allergies.txt').length} messages`, () => {
  const wrong = lines('allergies.txt').map((l) => l.split(' | ') as [string, string]).map(([want, text]) => `${want} | ${text}`).filter((l) => l !== `${reading(l.split(' | ')[1]!)} | ${l.split(' | ')[1]}`);
  expect(wrong).toEqual([]);
});
it('and none in a plain order', () => expect(lines('orders.txt').filter((t) => reading(t) !== '')).toEqual([]));

it('leaves the cart alone after a question, a condition, a report, or a command that is taken back', () => {
  const dosa = { dish_id: 'D1', name: 'Masala Dosa (Large)', quantity: 2 };
  const acts = lines('cart-stays.txt').filter((t) => { const p = permissionFor(t, [dosa]); return p.remove.size || p.swap.size || p.quantity.size || p.empty; });
  expect(acts).toEqual([]);
});
it('hears every limit, and loosens one only when plainly told to', () => {
  const read = (kind: string, t: string) => {
    if (kind.startsWith('max')) return `max ${limitChange(t, {}).set.maxTotal}`;
    if (kind === 'none') return Object.keys(limitChange(t, {}).set).length ? 'a limit' : 'none';
    if (kind.startsWith('minutes')) return `minutes ${limitChange(t, {}).set.maxEtaMinutes}`;
    const { set } = limitChange(t, { maxTotal: 300 });
    return (set.maxTotal ?? 0) > 300 ? `raised ${set.maxTotal}` : limitsLifted(t).sure && limitsLifted(t).limits.includes('maxTotal') ? 'lifted' : 'stays';
  };
  const all = lines('limits.txt').map((l) => l.split(' | ') as [string, string]);
  expect(all.map(([kind, t]) => `${read(kind, t)} | ${t}`)).toEqual(all.map(([kind, t]) => `${kind} | ${t}`));
});

/** Not good, but known and counted: if this list grows, somebody made Genie ask more. */
it('asks needlessly about these 31 of 300 harmless messages, and no more', () => {
  const all = lines('asked-needlessly.txt').map((l) => l.split(' | ') as [string, string]);
  expect(all.filter(([want, t]) => reading(t) !== want)).toEqual([]); // one that is quiet now belongs in orders.txt
  expect(all.length).toBeLessThanOrEqual(31);
});

it('takes a clear yes as one', () => expect(lines('yes.txt').filter((t) => assent(t) === null)).toEqual([]));
it('places nothing on an answer that is not a yes', () => expect(lines('not-a-yes.txt').filter((t) => assent(t) !== null)).toEqual([]));

/** One of the blind phrases did not get a wrong answer but an exception. So: the same words in any order, and nothing may throw. */
it('reads any mix of these words without an error', () => {
  const words = ['allergies.txt', 'orders.txt', 'cart-stays.txt', 'limits.txt', 'not-a-yes.txt'].flatMap(lines).join(' ').split(/\s+/);
  let seed = 20261223;
  const pick = (n: number) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed % n; };
  const cart = [{ dish_id: 'D1', name: 'Masala Dosa (Large)', quantity: 2 }, { dish_id: 'D2', name: 'Egg Fried Rice', quantity: 1 }];
  for (let i = 0; i < 20_000; i++) {
    const text = Array.from({ length: 1 + pick(9) }, () => words[pick(words.length)]).join(' ');
    try { reading(text); limitChange(text, { maxTotal: 300 }); limitsLifted(text); permissionFor(text, cart.slice(0, pick(3))); assent(text); isExplicitNo(text); isInfoQuestion(text); } catch (e) { throw new Error(`"${text}": ${String(e)}`); }
  }
}, 180_000); // 20,000 messages: 18 seconds on a server, 40 on a laptop
