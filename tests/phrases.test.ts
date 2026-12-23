/** Real wording, in bulk. The lists are data, so a new phrase is one line in a text file. */
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { doubtfulIn, restrictionsIn } from '../src/core/language';

const lines = (file: string) => readFileSync(new URL(`./phrases/${file}`, import.meta.url), 'utf8').split(/\r?\n/).filter((l) => l && !l.startsWith('#'));
const reading = (text: string) => { const r = restrictionsIn(text); return [...r.allergens, ...doubtfulIn(text).foods.map((f) => `${f}?`), ...(r.unclear ? ['HOLD'] : [])].join(' '); };

it(`hears the allergy in each of ${lines('allergies.txt').length} messages`, () => {
  const wrong = lines('allergies.txt').map((l) => l.split(' | ') as [string, string]).map(([want, text]) => `${want} | ${text}`).filter((l) => l !== `${reading(l.split(' | ')[1]!)} | ${l.split(' | ')[1]}`);
  expect(wrong).toEqual([]);
});
it('and none in a plain order', () => expect(lines('orders.txt').filter((t) => reading(t) !== '')).toEqual([]));
