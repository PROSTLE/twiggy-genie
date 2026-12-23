import { describe, expect, it } from 'vitest';
import { cityCentre, search } from '../src/core/catalogue';
import { withoutNames } from '../src/server/genie/rules';
import { quantityIn, dropsLimit, isExplicitNo, isExplicitYes, limitsIn, restrictionsIn, wantsCancelOrder } from '../src/core/language';

describe('restrictions stated in a message', () => {
  it.each([
    ['order something spicy, no peanuts, I am vegetarian', ['peanut'], true],
    ['chinese food, I am allergic to soy', ['soy'], false],
    ['I am allergic to prawns and eggs', ['egg', 'shellfish'], false],
    ['a vegetarian dinner without dairy under 350', ['dairy'], true],
    ['jain food, gluten free', ['gluten'], false],
    ['bina peanut wala kuch spicy', ['peanut'], false],
    ['mujhe peanut se allergy hai', ['peanut'], false],
    ['allergic to jackfruit', ['jackfruit'], false],
    ['no problem, chicken biryani', [], false],
    ['non-veg please', [], false],
    ['no nuts please', ['peanut', 'tree_nut'], false],
  ])('%s', (text, allergens, vegOnly) => expect(restrictionsIn(text)).toEqual({ allergens, vegOnly }));

  it('applies a restriction written inside a search query', () => {
    const r = search({ city: 'Bengaluru', origin: cityCentre.Bengaluru!, who: { diet: 'nonveg', allergens: [], otherAllergies: [] }, query: 'street food, no peanuts', limit: 20 });
    expect(r.applied.avoid_allergens).toEqual(['peanut']);
    expect(r.restaurants.flatMap((x) => x.matching_dishes).every((d) => !d.allergens.includes('peanut'))).toBe(true);
  });
});

describe('limits', () => {
  it.each([
    ['something spicy under 300 that arrives in 30 minutes', { maxTotal: 299, maxEtaMinutes: 30 }],
    ['a dessert under ₹150', { maxTotal: 149 }],
    ['kuch bhi 300 ke andar', { maxTotal: 299 }],
    ['up to Rs. 1,500', { maxTotal: 1500 }],
    ['my budget is 500', { maxTotal: 500 }],
    ['deliver within 25 mins', { maxEtaMinutes: 25 }],
    ['order 10 paneer biryanis for the office', {}],
    ['chicken biryani for two', {}],
  ])('%s', (text, expected) => expect(limitsIn(text)).toEqual(expected));
  it('knows when a limit is lifted', () => expect(['forget the budget', 'price does not matter', 'under 300'].map(dropsLimit)).toEqual([true, true, false]));
});

describe('yes and no', () => {
  it.each(['yes', 'Yes!', 'yes please', 'y', 'haan', 'haan ji', 'haan, order kar do', 'ok place it', 'place the order', 'confirm', 'go ahead', 'Yes, place order', 'kar do', 'sure, go ahead', 'theek hai', 'ok', 'yes, place the order now', '👍'])(
    'yes: %s', (t) => expect(isExplicitYes(t)).toBe(true));
  it.each(['yes but make it two', 'maybe', 'no', 'ok what about dessert', 'yes and add a coke', 'is it spicy?', 'order biryani', 'make it two', 'do kar do', 'order', 'yes if it is under 200', '', 'not yes', 'yesterday', 'change it', 'please', 'great, thanks'])(
    'not a yes: %s', (t) => expect(isExplicitYes(t)).toBe(false));
  it.each(['no', 'nope', 'no thanks', 'nahi', 'rehne do', 'cancel', "don't place it"])('no: %s', (t) => expect(isExplicitNo(t)).toBe(true));
  it('separates cancelling an order from saying no', () => expect(['cancel my order', 'no', 'order cancel kar do'].map(wantsCancelOrder)).toEqual([true, false, true]));
});

describe('quantities', () => {
  it.each([['chicken biryani for two', 2], ['order 10 paneer biryanis for the office', 10], ['make it two', 2], ['make it 3', 3], ['do kar do', 2], ['ek masala dosa', 1], ['a dessert under 150', undefined],
    ['something spicy under 300 that arrives in 30 minutes', undefined], ['Dosa Junction 7', undefined], ['2 gulab jamun from Dosa Junction 7', 2], ['haan, order kar do', undefined], ['Add Masala Dosa (D0001) from Chaat Hub 1', undefined]])(
    '%s -> %s', (text, n) => expect(quantityIn(withoutNames(text))).toBe(n));
});
