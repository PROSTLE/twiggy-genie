/** Real wording, in bulk. The lists are data, so a new phrase is one line in a text file. */
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { permissionFor } from '../src/core/commands';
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
    if (kind.startsWith('minutes')) return `minutes ${limitChange(t, {}).set.maxEtaMinutes}`;
    const { set } = limitChange(t, { maxTotal: 300 });
    return (set.maxTotal ?? 0) > 300 ? `raised ${set.maxTotal}` : limitsLifted(t).sure && limitsLifted(t).limits.includes('maxTotal') ? 'lifted' : 'stays';
  };
  const all = lines('limits.txt').map((l) => l.split(' | ') as [string, string]);
  expect(all.map(([kind, t]) => `${read(kind, t)} | ${t}`)).toEqual(all.map(([kind, t]) => `${kind} | ${t}`));
});
