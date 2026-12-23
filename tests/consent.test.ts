/** Who may spend money. Tables for the phrases people really use, and exhaustive checks for the ones nobody thought of. */
import { describe, expect, it } from 'vitest';
import { agreesTo, assent, cancelIntent, isExplicitNo, isNeutral, read } from '../src/core/consent';
import { limitsLifted, onlyStatesAllergy, restrictionsIn, limitsIn, allergiesNamed } from '../src/core/language';

describe('assent', () => {
  it.each(['.', '...', '।', '!!!', '', '   ', 'thanks', 'thanks।', 'thank you', '🙏', 'please', 'ha ha', 'haha', 'my order', 'the order', 'order', 'done', 'great', 'yes?', 'ok 🤔', 'yes no', 'yes, only veg', 'yes 2', '?'])(
    'nothing is agreed by "%s"', (t) => expect(assent(t)).toBeNull());
  it.each([['yes', 'bare'], ['confirm', 'bare'], ['please do', 'bare'], ['haan haan', 'bare'], ['👍🏽', 'bare'], ['जी हाँ', 'bare'], ['Yes, place order', 'place'], ['place it', 'place'],
    ['order it', 'order'], ['confirm the order', 'order'], ['order kar do', 'order'], ['हां, ऑर्डर कर दो', 'order']])('"%s" is %s', (t, kind) => expect(assent(t)).toBe(kind));

  it('what does not agree to an order does not agree to anything else either', () => {
    for (const t of ['...', '।', 'thanks', '🙏', 'ha ha', 'ok, ha ha', 'yes?', 'ok 🤔', 'done', 'yes no', '']) {
      for (const verb of ['replace', 'cancel', 'remove', 'include', 'lift'] as const) expect(agreesTo(t, verb), `${t} -> ${verb}`).toBe(false);
    }
  });

  // Every message of up to four words from a mixed bag: 24 + 24² + 24³ + 24⁴ = 346,200 messages.
  it('needs a word that means yes, and no word that means no, in every combination', () => {
    const YES = ['yes', 'ok', 'haan', 'confirm', 'place', 'हाँ', '👍'];
    const NO = ['no', "don't", 'nahi', 'cancel', 'keep'];
    const REST = ['...', '।', ',', '🙏', 'thanks', 'please', 'it', 'the', 'my', 'order', 'veg', 'dosa'];
    const bag = [...YES, ...NO, ...REST];
    let checked = 0;
    const go = (words: string[]) => {
      if (words.length) {
        checked++;
        const text = words.join(' ');
        const a = assent(text);
        const yes = words.some((w) => YES.includes(w)), no = words.some((w) => NO.includes(w)), noise = words.includes('dosa') || words.includes('veg');
        // "order it" is the one instruction without a yes-word in this bag.
        if (a && (no || noise || (!yes && !/order [^a-z]*(it|the|my)/.test(text)))) throw new Error(`"${text}" was taken as ${a}`);
        if (isNeutral(text) && (yes || no)) throw new Error(`"${text}" was taken as nothing`);
        if (a && isExplicitNo(text)) throw new Error(`"${text}" is both a yes and a no`);
        if ((no || !yes) && agreesTo(text, 'replace')) throw new Error(`"${text}" agrees to a replacement`);
      }
      if (words.length < 4) for (const w of bag) go([...words, w]);
    };
    go([]);
    expect(checked).toBe(346_200);
  }, 120_000);
});

describe('refusals inside longer messages', () => {
  it.each([
    ['please do not remove it', ['edit'], ''], ["don't remove it, make it two", ['edit'], 'make it two'], ["Don't ignore my budget", ['limit'], ''], ["don't change my order", ['edit'], ''],
    ["don't remove, change or replace anything", ['edit'], ''], ['no changes please', ['edit'], ''], ["don't make it spicy or remove the dosa", ['edit'], ''], ["I would prefer you didn't remove it", ['edit'], ''], ['do not, please, remove it', ['edit'], ''], ['stop adding things', ['edit'], ''], ['hatao mat', ['edit'], ''], ['मत हटाओ', ['edit'], ''], ['cancel mat karo', ['cancel'], ''],
    ["I don't want to cancel", ['cancel'], ''], ["please don't order it yet", ['place'], ''], ['remove the idli, not the dosa', [], 'remove the idli,'], ['never mind, remove it', [], 'remove it'],
    // Not refusals, although they contain a "not".
    ["why don't you add a lassi", [], 'add a lassi'], ["don't forget to add a lassi", [], 'add a lassi'], ["I don't know what to order", [], "i don't know what to order"], ['order nahi aaya', [], 'order nahi aaya'],
    ['you did not add the lassi', [], 'you did not add the lassi'], ["don't make it spicy", [], "don't make it spicy"],
    // Questions are answered. They do not change the cart.
    ['should I remove it?', [], ''], ['can we ignore my budget?', [], ''], ['can you remove it?', [], 'can you remove it?'],
  ] as [string, string[], string][])('%s', (text, refused, requests) => {
    const r = read(text);
    expect([[...r.refused], r.requests]).toEqual([refused, requests]);
  });
  it('"cancel my order" is a request even while a card is waiting, and "cancel it" is a no', () => {
    expect([isExplicitNo('cancel my order'), isExplicitNo('cancel it'), cancelIntent('cancel my order')]).toEqual([false, true, 'request']);
  });
});

describe('allergy lists', () => {
  it.each([
    ['I have a peanut and dairy allergy', ['dairy', 'peanut']], ['My son has peanut and milk allergies', ['dairy', 'peanut']], ['peanut, milk or soy allergy', ['dairy', 'peanut', 'soy']], ["I'm allergic to peanuts. Also dairy", ['dairy', 'peanut']],
    ['allergic to peanuts & milk', ['dairy', 'peanut']], ['allergies: peanuts, soy', ['peanut', 'soy']], ['allergic to both peanuts and milk', ['dairy', 'peanut']], ['tree nut and sesame allergy', ['sesame', 'tree_nut']],
    ['mujhe peanut aur doodh se allergy hai', ['dairy', 'peanut']], ['मुझे मूंगफली और दूध से एलर्जी है', ['dairy', 'peanut']], ['my son has peanut and my wife has milk allergy', ['dairy', 'peanut']],
    ['lactose intolerant', ['dairy']], ['I am celiac', ['gluten']], ['peanut and dairy free', ['dairy', 'peanut']], ['peanut and kiwi allergies', ['kiwi', 'peanut']], ['allergic to nuts like cashews', ['peanut', 'tree_nut']],
    // The dish they want is not the food they avoid.
    ['peanut chikki, dairy allergy', ['dairy']], ['butter chicken, peanut allergy', ['peanut']], ['allergic to peanuts, masala dosa please', ['peanut']],
    // Denials.
    ["I don't have a peanut allergy but my wife is allergic to milk", ['dairy']], ['no peanut allergy', []], ['no allergies', []],
  ] as [string, string[]][])('%s', (text, allergens) => expect(restrictionsIn(text)).toEqual({ allergens }));
  it.each(['I have an allergy', 'severe allergies', 'allergic to that', 'I have a food allergy'])('admits it does not know which: %s', (t) => expect(restrictionsIn(t)).toEqual({ allergens: [], unclear: true }));
  it('reads a plain list when we asked for one', () => {
    expect([allergiesNamed('peanuts and milk'), allergiesNamed('kiwi'), allergiesNamed('masala dosa'), allergiesNamed('yes'), allergiesNamed('...')].map((x) => x.join())).toEqual(['dairy,peanut', 'kiwi', '', '', '']);
  });
  it('every pair of tagged allergens is read in every word order', () => {
    const words = ['peanut', 'dairy', 'milk', 'soy', 'gluten', 'egg', 'shellfish', 'cashew', 'fish', 'sesame'];
    for (const a of words) for (const b of words) {
      const want = [...new Set([a, b].flatMap((w) => restrictionsIn(`no ${w}`).allergens))].sort();
      for (const text of [`I have a ${a} and ${b} allergy`, `${a}, ${b} allergies`, `allergic to ${a} or ${b}`, `my kids have ${a} & ${b} allergies`, `no ${a} and ${b}`, `${a} aur ${b} se allergy hai`, `without ${a} or ${b}`]) {
        expect(restrictionsIn(text), text).toEqual({ allergens: want });
      }
    }
  });
  it('knows a statement from a request', () => expect([onlyStatesAllergy('My son has peanut and milk allergies'), onlyStatesAllergy('peanut allergy, get me a dosa')]).toEqual([true, false]));
});

describe('limits', () => {
  it.each([["don't spend more than 300", 300], ['not over 250', 250], ["don't exceed 300", 300], ["don't order anything over 300", 300], ['under 1,000', 999], ['max ₹1,00,000', 100000], ['under five hundred', 499], ['teen sau ke andar', 299],
    ['300 se zyada nahi', 300], ['I only have ₹200', 200], ['i have 10 guests', undefined], ['not under 300', undefined]] as [string, number | undefined][])('%s', (t, max) => expect(limitsIn(t).maxTotal).toBe(max));
  it.each([["Don't ignore my budget", [], false], ['please do not remove my limit', [], false], ['Can we ignore my budget?', ['maxTotal'], false], ['ignore my budget', ['maxTotal'], true], ['no limit', ['maxTotal'], true],
    // From the independent checker: only a sentence that says so from start to end lifts a limit. The rest is asked back.
    ['I have no budget for that', ['maxTotal'], false], ['any price hike', ['maxTotal'], false], ["he said price doesn't matter", ['maxTotal'], false], ['my friend says ignore the budget', ['maxTotal'], false], ['ignore my budget? no way', ['maxTotal'], false], ['ignore my budget, no way', ['maxTotal'], false], ['no budget increase', [], false],
    ['no limit today please', ['maxTotal'], true], ["price doesn't matter", ['maxTotal'], true], ['forget the budget and get me a biryani', ['maxTotal'], true], ['price does not matter, no rush', ['maxTotal', 'maxEtaMinutes'], true],
    ['no rush', ['maxEtaMinutes'], true], ['time does not matter', ['maxEtaMinutes'], true]] as [string, string[], boolean][])('lifting: %s', (t, limits, sure) => expect(limitsLifted(t)).toEqual({ limits, sure }));
});
