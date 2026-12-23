/** What a message may do to the cart, and to its limits. Everything these tables do not allow has to stay as it is. */
import { describe, expect, it } from 'vitest';
import { check, permissionFor, type Line } from '../src/core/commands';
import { assent, isYesToSomething, saysNone } from '../src/core/consent';
import { allergiesNamed, limitChange, namesMore, onlyStatesLimit, onlyStatesRule, restrictionsIn, withoutRestrictions } from '../src/core/language';
import { offersIn } from '../src/core/offer';

const dosa: Line = { dish_id: 'D1', name: 'Masala Dosa (Large)', quantity: 2 }, idli: Line = { dish_id: 'D2', name: 'Idli Sambar', quantity: 1 };
const may = (text: string, cart: Line[], current = true) => {
  const p = permissionFor(text, cart, current);
  return [p.add && 'add', ...[...p.remove].map((d) => `-${d}`), ...[...p.swap].map((d) => `~${d}`), ...[...p.quantity].map(([d, n]) => `${d}=${n}`), p.empty && 'empty'].filter(Boolean).join(' ');
};

describe('permission to change the cart', () => {
  it.each([
    ['remove the dosa', '-D1'], ['remove it', '-D1'], ['please remove the dosa', '-D1'], ['can you remove it?', '-D1'], ['remove the dosa because I am full', '-D1'], ['take the dosa out', '-D1'], ["I don't want the dosa", '-D1'], ['dosa hata do', '-D1'], ['इसे हटा दो', '-D1'],
    ['remove one dosa', 'D1=1'], ['make it 3', 'D1=3'], ['make it 3 not 2', 'D1=3'], ['one more', 'D1=3'], ['double it', 'D1=4'], ['make it one less', 'D1=1'], ['ok make it 4 then', 'D1=4'], ['make it less spicy', '~D1'], ['I said not spicy!', '~D1'],
    ['swap the dosa for an idli', 'add ~D1'], ['masala dosa', 'add'], ['add a vada too', 'add'], ['actually something else instead', 'add ~D1 empty'], ['clear the cart', '-D1 empty'],
  ])('one dish in the cart: "%s" allows %s', (text, allowed) => expect(may(text, [dosa])).toBe(allowed));
  it.each([
    ['remove the idli', '-D2'], ['remove the dosa and the idli', '-D1 -D2'], ['remove everything', '-D1 -D2'], ['add one more dosa', 'D1=3'], ['swap the idli for a vada', 'add ~D2'],
    // It could be either dish, so neither may be touched.
    ['remove it', ''], ['make it two', ''], ['make it less spicy', ''], ['double it', ''],
    ['remove everything but the idli', '-D1'], ['remove everything except the dosa', '-D2'], ['only the idli', ''], ['cancel the idli', '-D2'], ['remove 1 dosa and the idli', '-D2 D1=1'], ['drop the idli and make the dosa 3', '-D2 D1=3'], ['add a vada and remove the idli', 'add -D2'],
    ['increase the dosa by one', 'D1=3'], ['increase the dosa to 5', 'D1=5'], ['half a dozen dosas', 'D1=6'], ['make the dosa half', 'D1=1'], ['less dosa', 'D1=1'], ['add 3 more idli', 'D2=4'], ['make the idli 2 and the dosa 1', ''],
  ])('two dishes: "%s" allows "%s"', (text, allowed) => expect(may(text, [dosa, idli])).toBe(allowed));

  // Questions, conditions, wishes, reports and refusals. No model and no rule can change anything after one of these.
  it.each([
    'What is in my cart?', 'what is in my cart', 'Please do not remove the dosa. What is in my cart?', 'Will my order change if I remove the dosa?', 'will my order change if I remove the dosa', 'would removing the dosa help', "I would prefer you didn't remove the dosa",
    "I'd rather you never changed it", "Please don't remove the dosa or make it spicy", "don't add anything or remove the dosa", "don't make it spicy or remove the dosa", "don't order it or remove the dosa", 'will it be spicy', 'will there be chutney', 'should I remove it', 'why did you remove the dosa', 'I think you should remove the dosa', 'I am thinking of removing the dosa',
    'remove the dosa if it is late', 'unless it is spicy, remove it', 'if the total is over 500, remove the dosa', 'do not, under any circumstances, remove the dosa', 'remove the chutney from the dosa', 'is the dosa removable', 'no more dosa', 'did you double it', 'how do I make it two', 'keep the dosa', 'leave it', 'is it spicy', 'yes', 'Yes, replace it', 'yes, place order',
    // From the independent checker.
    'when it is late, remove the dosa', 'he said, remove the dosa', 'remove the dosa. Wait, no', 'remove the dosa, no wait', 'remove the masala from the dosa', 'remove the butter', 'remove the chicken', 'remove nothing', 'I already removed the dosa', 'no dosa', 'no more idli', 'make it a surprise',
    'speak hindi instead', 'peanuts make me sick', 'my throat closes up when I eat peanuts', 'last time I ordered dosa', 'my stomach feels empty', 'cancel the vada', 'the dosa is cold', 'the dosa place is under 600', 'my dosa came late', 'the idli looks good',
    'no', 'thanks', 'confirmed', 'my place', 'is it confirmed', 'raise my budget to 400', 'I need it under 200', 'I have a peanut and a milk allergy', 'peanut allergy. also a dairy one', '???',
  ])('nothing: "%s"', (text) => { expect(may(text, [dosa])).toBe(''); expect(may(text, [dosa, idli])).toBe(''); });

  it('"it" means nothing on a screen that shows an older cart, and a name still does', () => {
    expect(['remove it', 'make it two', 'double it', 'make it less spicy', 'clear it'].map((t) => may(t, [dosa], false))).toEqual(['', '', '', '', '']);
    expect(may('make it two', [], false)).toBe('');
    expect(may('remove the dosa', [dosa], false)).toBe('-D1');
  });

  const verdict = (text: string, call: Parameters<typeof check>[0], cart: Line[] = [dosa]) => check(call, permissionFor(text, cart), cart, text).ok;
  it('compares the dish, the action and the quantity of a call with the message', () => {
    expect(verdict('remove the dosa', { dish_id: 'D1', mode: 'set', quantity: 0 })).toBe(true);
    expect(verdict('remove the idli', { dish_id: 'D1', mode: 'set', quantity: 0 }, [dosa, idli])).toBe(false);
    expect([1, 2, 3, 4, 5].map((quantity) => verdict('make it 4', { dish_id: 'D1', mode: 'set', quantity }))).toEqual([false, true, false, true, false]); // 2 is what it was
    expect(verdict('make it 4', { dish_id: 'D1', mode: 'set', quantity: 0 })).toBe(false);
    expect([1, 2, 7].map((quantity) => verdict('two gulab jamuns', { dish_id: 'D9', quantity }))).toEqual([true, true, false]);
    expect([1, 4, 5, 50].map((quantity) => verdict('dinner for my parents', { dish_id: 'D9', quantity }))).toEqual([true, true, false, false]);
    expect(verdict('swap the dosa for a vada', { dish_id: 'D9', replace_dish_id: 'D1', quantity: 2 })).toBe(true);
    expect(verdict('swap the dosa for a vada', { dish_id: 'D9', replace_dish_id: 'D2' }, [dosa, idli])).toBe(false);
    expect(verdict('swap the dosa for a vada', { dish_id: 'D1', mode: 'set', quantity: 0 })).toBe(false); // half a swap is a removal
    expect(verdict('swap the idli for a dosa', { dish_id: 'D1', mode: 'set', quantity: 1, replace_dish_id: 'D2' }, [dosa, idli])).toBe(false); // nor can a swap hide a reduction
  });
  it('knows which refusals are worth a question', () => {
    const asks = (text: string) => { const v = check({ dish_id: 'D1', mode: 'set', quantity: 0 }, permissionFor(text, [dosa]), [dosa], text); return !v.ok && v.ask; };
    expect(['will it change if I remove the dosa', 'maybe remove the dosa', 'I would remove the dosa'].map(asks)).toEqual([true, true, true]);
    expect(['what is in my cart?', "please don't remove the dosa", 'thanks', 'masala dosa'].map(asks)).toEqual([false, false, false, false]);
  });
});

describe('yes, only as a whole sentence', () => {
  it.each(['is my order confirmed', 'is it confirmed', 'it is confirmed', 'order confirmed', 'confirmed', 'my place', 'place', 'order', 'my order', 'is this my order', 'is it ok', 'ok is it confirmed', 'yes is it placed', 'did you confirm', 'yes the dosa', 'sure thing is it done', 'can i confirm', 'the order', 'as is', 'keep it as is', 'order order', 'place the', 'this order'])(
    'not a yes: "%s"', (t) => expect(assent(t)).toBeNull());
  it.each([['yes, go ahead and place it', 'place'], ['ok place my order now please', 'place'], ['yes order', 'order'], ['please confirm the order', 'order'], ["yes that's right", 'bare'], ['haan bhai kar do', 'bare']])('a yes: "%s"', (t, kind) => expect(assent(t)).toBe(kind));
  it('a button text without its question is not a command', () => expect(['Yes, replace it', 'yes, cancel it', 'Yes, remove it', 'yes', 'replace it', 'Yes, place order'].map(isYesToSomething)).toEqual([true, true, true, false, false, false]));
});

describe('a sentence about an allergy leaves nothing out', () => {
  it.each([
    ['I have a peanut and a milk allergy', 'dairy peanut'], ['I have a severe peanut and mild milk allergy', 'dairy peanut'], ['I am allergic to dairy products and peanuts', 'dairy peanut'], ['peanut allergy. also a dairy one', 'dairy peanut'], ['No peanuts. Milk too.', 'dairy peanut'],
    ['my daughter is allergic to peanuts, my son to milk', 'dairy peanut'], ['we have allergies: a peanut one and a dairy one', 'dairy peanut'], ['allergic to peanuts since birth, also milk', 'dairy peanut'], ['both a peanut and an egg allergy in the family', 'egg peanut'], ['milk and peanuts cause me an allergic reaction', 'dairy peanut'],
    ['I am allergic to peanut as well as milk based food', 'dairy peanut'], ["I can't eat peanuts or a milk product", 'dairy peanut'], ['my friend has a problem with nuts', 'peanut tree_nut'], ["my wife can't have egg", 'egg'], ['he avoids shellfish', 'shellfish'], ['I am allergic to chicken and rice', 'chicken rice'],
    ['I am not allergic to milk and I cannot eat peanuts', 'peanut'],
  ])('%s', (text, avoid) => expect(restrictionsIn(text)).toEqual({ allergens: avoid.split(' ') }));
  it.each([['I am allergic to peanuts and something else', 'peanut'], ['allergic to peanuts and a few other things', 'peanut'], ['I have a masala allergy', ''], ['I have a peanut chikki and milk allergy', 'dairy peanut'], ['peanuts, milk and other stuff give me allergies', 'dairy peanut']])(
    'keeps what it knows and still asks: %s', (text, avoid) => expect(restrictionsIn(text)).toEqual({ allergens: avoid.split(' ').filter(Boolean), unclear: true }));
  it.each([['chicken biryani for my son who has a mild peanut allergy', 'chicken biryani for'], ['get me egg fried rice im allergic to soy', 'get me egg fried rice'], ['I am allergic to soy, egg fried rice please', ', egg fried rice please'], ['allergic to egg rolls', ''], ['I have a severe peanut and mild milk allergy', '']])(
    'the request without the allergy: %s', (text, rest) => expect(withoutRestrictions(text).replace(/\s+/g, ' ').trim()).toBe(rest));
  it('every pair of allergens, in clumsy sentences too', () => {
    const words = ['peanut', 'dairy', 'milk', 'soy', 'gluten', 'egg', 'shellfish', 'cashew', 'fish', 'sesame'];
    for (const a of words) for (const b of words) {
      const want = [...new Set([a, b].flatMap((w) => restrictionsIn(`no ${w}`).allergens))].sort();
      for (const text of [`I have a ${a} and a ${b} allergy`, `a severe ${a} and a mild ${b} allergy`, `allergic to ${a} products and ${b}`, `allergic to any ${a} and also some ${b} items`, `my son has a ${a} allergy and I have a ${b} one`, `${a} allergy. Also ${b}.`, `allergic to ${a}, really badly, and ${b}`, `an allergy to ${a}, plus one to ${b}`]) {
        expect(restrictionsIn(text).allergens, text).toEqual(want);
        expect(withoutRestrictions(text), text).not.toMatch(new RegExp(`\\b(${a}|${b})\\b`)); // never left over as something to order
      }
    }
  });
  it('only "none" means none', () => {
    expect(['none', 'None.', 'no allergies', 'nobody', 'there are none', 'nothing', 'no, none', 'koi nahi'].map(saysNone)).toEqual(Array(8).fill(true));
    expect(['no', "don't order", 'cancel', 'stop', 'never mind', 'none of your business', 'nothing with peanuts', 'yes', '...', "I don't know"].map(saysNone)).toEqual(Array(10).fill(false));
  });
  it('a dish is not an answer to "which foods"', () => expect(['peanut chikki', 'butter chicken', 'the second one', 'review my order', 'stop'].map(allergiesNamed)).toEqual([[], [], [], [], []]));
  it('hears that an answer is not complete', () => expect(['peanuts', 'peanuts and something else', 'peanuts maybe', 'peanuts, not sure'].map(namesMore)).toEqual([false, true, true, true]));
  it('a rule alone is not an order', () => {
    expect(['no dairy please', "my wife can't have egg", 'make it without onions'].map(onlyStatesRule)).toEqual([true, true, true]);
    expect(['something without gluten', 'dosa, no peanuts'].map(onlyStatesRule)).toEqual([false, false]);
    expect(['raise my budget to 400', 'I need it under 200', 'my budget is 550', 'dosa under 200', 'something under 200'].map(onlyStatesLimit)).toEqual([true, true, true, false, false]);
  });
});

describe('limits change only when told to', () => {
  const now = { maxTotal: 299, maxEtaMinutes: 30 };
  it.each(['Is my budget 600?', 'is my budget 600', 'Is it under 600?', 'is it under 600', 'was it under 600', 'would 600 be under my budget', 'can my budget be 600', 'so my budget is 600?', 'my budget is 600 right', 'what can I get under 600?', 'will it arrive in 60 minutes', 'is 60 minutes ok'])(
    'a question changes nothing: "%s"', (t) => expect(limitChange(t, now)).toEqual({ set: {} }));
  it.each([['raise my budget to 400', 400], ['raise my budget by 100', 399], ['drop my limit by 100', 199], ['increase the limit to five hundred', 500], ['my budget is 500', 500], ['under 500 is fine', 499], ['find me a dosa under 600', 599], ['drop my budget to 200', 200], ['I need it under 100', 99], ['do you have something under 200?', 199],
    ['do not go over 500', 500], ['250 only', 250], ['only 250', 250], ['keep it to 250', 250], ['₹250 max', 250], ['no more than 250', 250], ['we can go up to 600', 600], ['up to 600 is okay', 600]] as [string, number][])(
    '"%s" sets %i', (t, maxTotal) => expect(limitChange(t, now)).toEqual({ set: { maxTotal } }));
  it.each(["don't raise my budget to 600", "I didn't say 600", 'my budget was 600 yesterday', 'my budget is not 600', 'I wish I had 600', 'if I had a budget of 600', '600 is too much', 'spend 600 if needed', 'maybe 600', 'at least 600', "don't ignore the budget"])(
    'a no, a maybe or the past changes nothing: "%s"', (t) => expect(limitChange(t, now)).toEqual({ set: {} }));
  it('a price nobody explained is a maximum, and can only tighten', () => {
    expect(limitChange('masala dosa for 250', {})).toEqual({ set: { maxTotal: 250 } });
    expect(limitChange('masala dosa for 250', now)).toEqual({ set: { maxTotal: 250 } });
    expect(limitChange('masala dosa for 600', now)).toEqual({ set: {} });
  });
  it('asks before it loosens anything it is not sure about', () => {
    expect(limitChange('the dosa place is under 600', now)).toEqual({ set: {}, ask: { limit: 'maxTotal', to: 599 } });
    expect(limitChange("my friend's budget is 600", now)).toEqual({ set: {}, ask: { limit: 'maxTotal', to: 600 } });
    for (const t of ['last time I ordered something under 600', 'she wanted food under 600', 'I might get a dosa under 600']) expect(limitChange(t, now), t).toEqual({ set: {}, ask: { limit: 'maxTotal', to: 599 } });
    expect(limitChange('last time I spent under 600', now)).toEqual({ set: {}, ask: { limit: 'maxTotal', to: 599 } });
    expect(limitChange('the other place has it under 600', now)).toEqual({ set: {}, ask: { limit: 'maxTotal', to: 599 } });
    expect(limitChange('it takes 60 minutes to deliver', now)).toEqual({ set: {}, ask: { limit: 'maxEtaMinutes', to: 60 } });
    expect(limitChange('raise my budget', now)).toEqual({ set: {}, ask: { limit: 'maxTotal' } });
  });
});

it('cards, reply and "the second one" share one list', () => {
  const r = (name: string, ...dishes: string[]) => ({ name, matching_dishes: dishes.map((d) => ({ name: d })) });
  const names = (out: object) => offersIn(out).map((o) => `${o.dish.name}@${o.restaurant.name}`);
  expect(names({ restaurants: [r('A', 'x', 'y'), r('B', 'x')], alternatives: [] })).toEqual(['x@A', 'x@B']); // the same dish in two places is two offers
  expect(names({ restaurants: [r('A', 'x', 'y', 'z', 'w')] })).toEqual(['x@A', 'y@A', 'z@A']);
  expect(names({ restaurants: [], alternatives: [r('A', 'x', 'y'), r('B', 'x'), r('C', 'z')] })).toEqual(['x@A', 'z@C']); // the same alternative twice is one
});
