import { describe, expect, it } from 'vitest';
import { cityCentre, search } from '../src/core/catalogue';
import { asksToReplaceCart } from '../src/core/commands';
import { withoutNames } from '../src/server/genie/rules';
import { agreesTo as isYesTo, assent, cancelIntent, isExplicitNo, questionIn, read } from '../src/core/consent';
import { limitsIn, limitsLifted, onlyStatesAllergy, quantityIn, restrictionsIn } from '../src/core/language';

const isExplicitYes = (t: string) => assent(t) !== null;
const dropsLimit = (t: string) => { const l = limitsLifted(t); return l.sure && l.limits.length > 0; };

describe('restrictions stated in a message', () => {
  it.each([
    ['order something spicy, no peanuts, I am vegetarian', ['peanut'], 'veg'],
    ['chinese food, I am allergic to soy', ['soy']],
    ['I am allergic to prawns and eggs', ['egg', 'shellfish']],
    ['a vegetarian dinner without dairy under 350', ['dairy'], 'veg'],
    ['jain food, gluten free', ['gluten'], 'jain'],
    ['get me a light jain lunch', [], 'jain'],
    ['vegan lunch please', ['dairy'], 'veg'],
    ['bina peanut wala kuch spicy', ['peanut']],
    ['mujhe peanut se allergy hai', ['peanut']],
    ['मुझे मूंगफली से एलर्जी है', ['peanut']],
    ['बिना दूध के कुछ', ['dairy']],
    ['जैन खाना चाहिए', [], 'jain'],
    ['allergic to jackfruit', ['jackfruit']],
    ['dal without onion and garlic', ['garlic', 'onion']],
    ['I am not allergic to peanuts', []],
    ['no problem, chicken biryani', []],
    ['non-veg please', []],
    ['one veg biryani and one chicken biryani', []],
    ['I am vegetarian, does it have chicken?', [], 'veg'],
    ['no nuts please', ['peanut', 'tree_nut']],
  ] as [string, string[], string?][])('%s', (text, allergens, diet) => expect(restrictionsIn(text)).toEqual({ allergens, ...(diet ? { diet } : {}) }));
  it('tells a statement from a request', () => {
    expect(['I am allergic to peanuts', 'oh wait, my son has a nut allergy', 'मुझे मूंगफली से एलर्जी है'].map(onlyStatesAllergy)).toEqual([true, true, true]);
    expect(['chinese food, I am allergic to soy', 'I am allergic to soy, get me a dosa', 'is this ok for a nut allergy?', 'no peanuts'].map(onlyStatesAllergy)).toEqual([false, false, false, false]);
  });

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
    // A price or a time that is missed costs money, so an unexplained price is a maximum. All of these once set nothing, and two of them ordered 2 and 10 plates.
    ['masala dosa, nothing over 250', { maxTotal: 250 }], ['masala dosa under two fifty', { maxTotal: 249 }], ['dosa under two hundred and fifty', { maxTotal: 249 }], ['masala dosa 250 ke neeche', { maxTotal: 249 }], ['masala dosa, ₹250 से कम', { maxTotal: 249 }], ['masala dosa for 250', { maxTotal: 250 }], ['masala dosa in 250 rupees', { maxTotal: 250 }],
    ['masala dosa, max budget is like 250', { maxTotal: 250 }], ['my limit is strictly 250', { maxTotal: 250 }], ['no more than Rs.250', { maxTotal: 250 }], ['150/- only', { maxTotal: 150 }], ['masala dosa within ten minutes', { maxEtaMinutes: 10 }], ['dosa in a quarter hour', { maxEtaMinutes: 15 }], ['dosa das minute mein', { maxEtaMinutes: 10 }], ['twenty five minutes', { maxEtaMinutes: 25 }],
    ['at least 300', {}], ['deliver to flat 302', {}], ['100 masala dosas', {}], ['I ordered 20 minutes ago', {}], ['Add Masala Dosa (D0001) from Chaat Hub 1', {}], ['2 gulab jamun from Dosa Junction 7', {}],
    ['order 10 paneer biryanis for the office', {}],
    ['chicken biryani for two', {}],
  ])('%s', (text, expected) => expect(limitsIn(text)).toEqual(expected));
  it('knows when a limit is lifted', () => expect(['forget the budget', 'price does not matter', 'under 300'].map(dropsLimit)).toEqual([true, true, false]));
});

describe('yes and no', () => {
  it.each(['yes', 'Yes!', 'yes please', 'y', 'haan', 'haan ji', 'haan, order kar do', 'ok place it', 'place the order', 'confirm', 'go ahead', 'Yes, place order', 'kar do', 'sure, go ahead', 'theek hai', 'ok', 'yes, place the order now', '👍', 'हाँ', 'जी हाँ', 'हां, ऑर्डर कर दो', 'ठीक है'])(
    'yes: %s', (t) => expect(isExplicitYes(t)).toBe(true));
  it.each(['yes but make it two', 'maybe', 'no', 'ok what about dessert', 'yes and add a coke', 'is it spicy?', 'order biryani', 'make it two', 'do kar do', 'order', 'yes if it is under 200', '', 'not yes', 'yesterday', 'change it', 'please', 'great, thanks', 'नहीं', 'हाँ लेकिन दो कर दो'])(
    'not a yes: %s', (t) => expect(isExplicitYes(t)).toBe(false));
  it.each(['no', 'nope', 'no thanks', 'nahi', 'rehne do', 'cancel', "don't place it", 'No, keep my original cart', 'No, keep it veg', 'No, keep it', 'नहीं', 'रहने दो'])('no: %s', (t) => expect(isExplicitNo(t)).toBe(true));
  it.each(['no, get me a dosa instead', 'no peanuts', 'no, keep it and add a lassi', 'no veg today, chicken'])('not just a no: %s', (t) => expect(isExplicitNo(t)).toBe(false));
  it('a yes can repeat the verb it was asked about, and no other', () => {
    expect(['yes', 'Yes, replace it', 'ok replace my cart', 'haan'].map((t) => isYesTo(t, 'replace'))).toEqual([true, true, true, true]);
    expect(['Yes, place order', 'No, keep my cart', 'yes but keep the dosa', "don't replace it", 'yes, cancel it'].map((t) => isYesTo(t, 'replace'))).toEqual([false, false, false, false, false]);
    expect(isYesTo('Yes, include non-veg', 'include')).toBe(true);
  });
});

describe('cancelling', () => {
  it.each(['cancel my order', 'cancel it', 'Please cancel the order', 'order cancel kar do', 'mera order cancel karo', 'can you cancel it?', 'could you please cancel my order?', 'I want to cancel my order', 'cancel order TW-1A2B3C4D5E6F', 'actually, cancel it please', 'ऑर्डर कैंसल कर दो'])(
    'a request: %s', (t) => expect(cancelIntent(t)).toBe('request'));
  it.each(["don't cancel my order", 'do not cancel', 'please dont cancel it', 'cancel mat karo', 'cancel nahi karna', 'I never said cancel', 'ऑर्डर कैंसल मत करो'])(
    'a refusal: %s', (t) => expect(cancelIntent(t)).toBe('refusal'));
  it.each(['Can I cancel my order?', 'how do I cancel', 'what if I cancel now?', 'is it too late to cancel?', 'cancel both orders', 'was my order cancelled?', 'cancel the dosa and add an idli', 'cancel my order?', 'if I cancel, do I get a refund'])(
    'only a question: %s', (t) => expect(cancelIntent(t)).toBe('question'));
  it('ignores everything else', () => expect(['no', 'masala dosa', 'where is my order'].map(cancelIntent)).toEqual([null, null, null]));
});

describe('what a reply asked', () => {
  it.each([
    ['I picked Masala Dosa.', 'none'], ['', 'none'], ['Shall I place it?', 'place'], ['Great pick. Should I place the order for you?', 'place'], ['Order kar doon?', 'place'], ['Shall I place it? Here you go.', 'none'],
    ['Would you like to add a lassi?', 'other'], ['Shall I place it? Or would you like a lassi?', 'other'], ['Should I order a lassi too?', 'other'], ['Should I place it with extra chutney?', 'other'], ['Kya aur kuch chahiye?', 'other'],
  ])('%s -> %s', (text, kind) => expect(questionIn(text)).toBe(kind));
});

describe('replacing a cart', () => {
  it('takes a plain request', () => {
    expect(['replace my cart', 'actually get me a burger instead', 'clear the cart and get idli'].map(asksToReplaceCart)).toEqual([true, true, true]);
    expect(['No, keep my original cart', "don't replace it", 'can I replace it?', 'ok', 'yes', 'mysore dosa from Chaat Hub 1'].map(asksToReplaceCart)).toEqual([false, false, false, false, false, false]);
  });
});

describe('quantities', () => {
  it.each([['chicken biryani for two', 2], ['order 10 paneer biryanis for the office', 10], ['make it two', 2], ['make it 3', 3], ['do kar do', 2], ['ek masala dosa', 1], ['a dessert under 150', undefined], ['dosa under two fifty', undefined], ['dosa within ten minutes', undefined], ['two dosas for 250', 2], ['half a dozen dosas', 6],
    ['something spicy under 300 that arrives in 30 minutes', undefined], ['Dosa Junction 7', undefined], ['2 gulab jamun from Dosa Junction 7', 2], ['haan, order kar do', undefined], ['Add Masala Dosa (D0001) from Chaat Hub 1', undefined]])(
    '%s -> %s', (text, n) => expect(quantityIn(withoutNames(text))).toBe(n));
});
