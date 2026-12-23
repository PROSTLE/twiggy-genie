/**
 * What may this message do to the cart?
 *
 * The answer is a list of permissions, and everything that is not on the list is not allowed. It is
 * checked where the cart tool runs (agent.ts), for the model and for the rules engine alike, so a
 * model that calls add_to_cart(quantity 0) after "what is in my cart?" changes nothing.
 *
 * Taking food away needs a command this file can read to the last word: "remove the dosa, please"
 * is one, "will it change if I remove the dosa" and "remove the chutney from my dosa" are not. When
 * a message mentions a change but is not such a command, Genie asks before it does anything.
 */
import { asksToReplaceCart, assent, isAnswer, isYesToSomething, read } from './consent';
import { numbersIn, onlyStatesLimit, onlyStatesRule, quantityIn, withoutRestrictions } from './language';
import { isMenuWord, nameTokens, RESPELL, singular } from './menu-words';

export interface Line { dish_id: string; name: string; quantity: number }
export interface Permission {
  /** Food may be added. */
  add: boolean;
  /** These dishes may be taken out. */
  remove: Set<string>;
  /** These dishes may be exchanged for another one, in a single step. */
  swap: Set<string>;
  /** These dishes may be set to exactly this quantity. */
  quantity: Map<string, number>;
  /** The whole cart may be replaced with food from another restaurant. */
  empty: boolean;
  /** The message talks about a change, but is not a clear command to make one. */
  unclear: boolean;
}

const set = (words: string) => new Set(words.split(' '));
const wordsOf = (s: string) => s.match(/[\p{L}\p{M}\p{N}']+/gu) ?? [];
/** Politeness and connecting words that may come before a command. */
const LEAD = /^(?:(?:please|pls|plz|ok|okay|yes|yeah|haan|nope|hey|hi|genie|and|also|then|now|just|actually|so|oh|sorry|wait|but|kindly|bhai|yaar|hmm|let's|lets|great|thanks|first|instead|alright|no(?= (?:make|remove|delete|drop|take|change|swap|replace|add|get|give|only|just|i|can|please)\b)) )+/;
const ASK = /^(?:(?:can|could|will|would) you (?:(?:please|just|also|kindly) )*|(?:i|we) (?:want|need|wanna|would like)(?: you)? to |i'd like (?:you )?to |go ahead and )(?:please )?/;
/** Words that turn a sentence into a condition, a report, a wish or a refusal. A command has none of them. */
const NOT_A_COMMAND = /(?<![\p{L}\p{N}])(?:if|whether|unless|would|should|might|may|could|wonder\w*|suppose|imagine|when|after|before|until|except|did|was|were|had|has|is|are|will|am|does|not|don't|dont|never|nobody|\p{L}+n't|why|how|who|which|think|prefer|rather|wish|hope|nahi|nahin|mat|नहीं|मत)(?![\p{L}\p{N}])/u;
const CONDITION = /\b(?:if|unless|until|in case|whether|provided|depending|agar)\b/;
/** Words that can surround the name of a dish without changing what is meant. */
const FILLER = set('the a an my that this those these it them all both of from in cart order basket everything please now too also thanks thank you dish dishes item items then again completely entirely bhai yaar ko se isko usko ise use wala wali इसे इसको यह वो उसे को');
const EVERYTHING = /\b(?:everything|all|both|cart|basket|order)\b/;
const EDIT_WORD = /(?<![\p{L}\p{N}])(?:remov\w*|delet\w*|drop\w*|take (?:\w+ ){0,3}(?:out|off|away)|get rid of|scrap|hata\w*|nikal\w*|swap\w*|replac\w*|chang\w*|switch\w*|exchang\w*|badal\w*|clear|empty|instead|make it|double|reduce|decrease|increase|less|fewer|more|only|just|don't want|हटा\S*|बदल\S*|निकाल\S*)(?![\p{L}\p{N}])/u;

/** A clause with one of these is about food that is already in the cart, so it can never add a second portion by mistake. */
const TAKES_AWAY = /(?<![\p{L}\p{N}])(?:remov\w*|delet\w*|drop\w*|take (?:\w+ ){0,3}(?:out|off|away)|get rid of|scrap|hata\w*|nikal\w*|no more|हटा\S*|निकाल\S*)(?![\p{L}\p{N}])/u;
const ABOUT_CART = /(?<![\p{L}\p{N}])(?:swap\w*|replac\w*|chang\w*|switch\w*|exchang\w*|badal\w*|make (?:it|that|them)|double|reduce|decrease|less|fewer|बदल\S*)(?![\p{L}\p{N}])/u;

const token = (w: string) => RESPELL[w] ?? singular(w);
/** Which lines of the cart a phrase means. null: a word we do not know, or more than one dish fits. */
function linesNamed(phrase: string, cart: Line[], mustName = false): Line[] | null {
  const found = new Set<Line>();
  for (const part of phrase.split(/ (?:and|aur|or) /)) {
    const names: string[] = [];
    for (const w of wordsOf(part)) {
      if (cart.some((l) => nameTokens(l.name).has(token(w)))) names.push(token(w));
      else if (isMenuWord(w)) return null; // a dish that is not in the cart
      else if (!FILLER.has(w) && w !== 'one') return null;
    }
    if (names.length) {
      const fits = cart.filter((l) => names.every((n) => nameTokens(l.name).has(n)));
      if (fits.length !== 1) return null;
      found.add(fits[0]!);
    } else if (mustName) return null;
    else if (EVERYTHING.test(part)) cart.forEach((l) => found.add(l));
    else if (cart.length === 1) found.add(cart[0]!);
    else return null;
  }
  return found.size ? [...found] : null;
}

const REMOVE = [
  /^(?:remove|delete|drop|take (?:out|off|away)|get rid of|scrap|hatao|nikalo)(?<what>(?: .+)?)$/, /^take(?<what> .+) (?:out|off|away|back)$/, /^(?<what>.+ )?(?:hata|nikal) (?:do|de|dijiye|dena)$/, /^(?<what>.+ )(?:hatao|nikalo)$/,
  /^(?<what>.+ )?(?:हटा दो|हटाओ|हटा दीजिए|निकाल दो)$/u, /^(?:clear|empty)(?<what>(?: out)?(?: (?:the|my))? (?:cart|basket|order|everything))$/,
];
const UNWANTED = /^(?:i|we) (?:don't|dont|do not|no longer) (?:want|need)(?<what> .+?)(?: any ?more| now)*$/;
const EXCHANGE = /^(?:swap|replace|change|switch|exchange)(?<what>(?: .+?)?)(?: (?:for|with|to|by|into) (?<other>.+))?$/;
const EXCHANGE_HINDI = /^(?<what>.+ )?(?:badal|change|replace) (?:do|de|dijiye|kar do|karo)$/;
/** The only words a sentence about spice may have: "make it less spicy", "I said not spicy". */
const SPICE = set('make it that this them the my a an bit little much less more not non too very so i we said want wanted need please milder mild spicier spicy spice hot hotter teekha tikha teekhi oily kam zyada karo kar do one dish');
const SPICY = /\b(?:spicy|spicier|spice|mild|milder|hot|hotter|teekha|tikha|teekhi|oily)\b/;
/** The only words a sentence about quantity may have, besides the name of a dish in the cart and a number. */
const QUANTITY = set('make set double increase reduce decrease change it that this them those these the my a to by for of more another extra only just less fewer half plate plates portion portions piece pieces x times quantity want need i we get give me us please add too also total in cart one aur ek kar do karo bhi de then ok okay bhai yaar');
const COUNTS = /\b(?:make|set|double|increase|reduce|decrease|change|more|another|extra|only|just|less|fewer|half|of (?:it|them|these|those)|kar|aur)\b/;

function newQuantity(said: string, now: number): number | null {
  const n = quantityIn(said);
  const to = /\bto\b/.test(said);
  const next = /\b(?:more|another|extra|aur|add)\b/.test(said) ? now + (/\banother\b/.test(said) ? 1 : n ?? 1)
    : /\bdouble\b/.test(said) ? now * 2
      : /\bhalf\b/.test(said) ? now / 2
        : /\b(?:less|fewer)\b/.test(said) || (/\b(?:reduce|decrease)\b/.test(said) && !to) ? now - (n ?? 1)
          : n;
  return next !== undefined && Number.isInteger(next) && next >= 1 ? next : null;
}

/** Reads one clause as a command. Returns true if the whole clause was that command. */
function readCommand(raw: string, cart: Line[], p: Permission): boolean {
  let said = wordsOf(raw).join(' ');
  for (let before = ''; before !== said;) { before = said; said = said.replace(LEAD, ''); }
  const asked = ASK.test(said);
  if (raw.includes('?') && !asked) return false;
  said = said.replace(ASK, '').replace(/ (?:because|coz|cause|since|for now)(?: .*)?$/, '').replace(/(?: (?:please|pls|plz|thanks|thank you|now|instead))+$/, (m) => (m.includes('instead') ? ' instead' : ''));
  const what = (m: RegExpMatchArray) => (m.groups!.what ?? '').trim();

  const unwanted = said.match(UNWANTED);
  if (unwanted) {
    const lines = linesNamed(what(unwanted), cart, true);
    lines?.forEach((l) => p.remove.add(l.dish_id));
    return lines !== null;
  }
  // "Make it less spicy" says "less", and "not spicy" says "not", so spice is read before anything else.
  const inCart = (w: string) => cart.some((l) => nameTokens(l.name).has(token(w)));
  if (SPICY.test(said) && wordsOf(said).every((w) => SPICE.has(w) || inCart(w))) {
    const lines = linesNamed(wordsOf(said).filter((w) => inCart(w) && !SPICE.has(w)).join(' ') || 'it', cart);
    lines?.forEach((l) => p.swap.add(l.dish_id));
    return lines !== null;
  }
  const counted = said.replace(/ not (?:a )?\w+$/, ''); // "make it 3 not 2"
  if (NOT_A_COMMAND.test(counted)) return false;

  if (COUNTS.test(counted) && wordsOf(counted).every((w) => QUANTITY.has(w) || inCart(w) || numbersIn(w).size > 0)) {
    const lines = linesNamed(wordsOf(counted).filter(inCart).join(' ') || 'it', cart);
    const next = lines?.length === 1 ? newQuantity(counted, lines[0]!.quantity) : null;
    if (next !== null) { p.quantity.set(lines![0]!.dish_id, next); return true; }
  }
  for (const shape of REMOVE) {
    const m = said.match(shape);
    if (!m) continue;
    const some = what(m).match(/^(?:(\d+|one|two|three|four|five|ek|do|teen)\b(?! of)|(\w+) of (?:the|them|those|these))/); // "remove one dosa" from two
    const lines = linesNamed(what(m).replace(/^(?:\d+|one|two|three|four|five|ek|do|teen) /, ''), cart);
    if (!lines) return false;
    const n = some && lines.length === 1 ? quantityIn(some[1] ?? some[2]!) : undefined;
    if (n !== undefined && n < lines[0]!.quantity) p.quantity.set(lines[0]!.dish_id, lines[0]!.quantity - n);
    else lines.forEach((l) => p.remove.add(l.dish_id));
    return true;
  }
  const swap = said.match(EXCHANGE) ?? said.match(EXCHANGE_HINDI);
  if (swap) {
    const lines = linesNamed(what(swap) || 'it', cart);
    if (lines?.length === 1) p.swap.add(lines[0]!.dish_id);
    return false; // the other half of the sentence asks for food
  }
  if (/\binstead\b/.test(said) && !/^(?:keep|leave)\b/.test(said)) {
    const lines = linesNamed(said.match(/instead of (.+)$/)?.[1] ?? 'it', cart);
    if (lines?.length === 1) p.swap.add(lines[0]!.dish_id);
  }
  return false;
}

const VERB_NEXT = /(?: and| then|,)+ (?=(?:(?:please|also|then|just) )*(?:remove|delete|drop|take|get rid|swap|replace|change|switch|make|add|double|reduce|increase|clear|empty|get|give|order|bring|keep|leave)\b)/;
export function permissionFor(message: string, cart: Line[]): Permission {
  const { rest, clauses, refused } = read(message);
  const nothing = assent(message) !== null || isYesToSomething(message); // an answer is not a request
  const p: Permission = { add: false, remove: new Set(), swap: new Set(), quantity: new Map(), empty: !nothing && asksToReplaceCart(message), unclear: false };
  for (const clause of nothing ? [] : clauses.flatMap((c) => c.split(VERB_NEXT))) {
    if (assent(clause) || isAnswer(clause)) continue; // "yes, place order", "my place": no food in it
    const swaps = p.swap.size;
    if (readCommand(clause, cart, p)) continue;
    if ((TAKES_AWAY.test(clause) || (cart.length && ABOUT_CART.test(clause))) && p.swap.size === swaps && !p.empty) continue;
    // Not a command about what is already there, so it may be a wish for food. A clause that only states a rule is not.
    if (/\p{L}/u.test(withoutRestrictions(clause)) && !onlyStatesLimit(clause) && !/^\W*(?:keep|leave)\b/.test(clause)) p.add = true;
  }
  if (onlyStatesRule(message)) p.add = false; // "peanut allergy. also a dairy one"
  // "Don't remove it" beats anything else the message seems to say about removing. And "if it is late, remove it" is not ours to judge.
  if (refused.has('edit') || CONDITION.test(rest)) { p.remove.clear(); p.swap.clear(); p.empty = false; }
  if (CONDITION.test(rest)) p.quantity.clear();
  p.unclear = !nothing && EDIT_WORD.test(rest);
  return p;
}

// ---------------------------------------------------------------- the check itself

/** "Dinner for my parents": a small number may be guessed, because the card shows it before anything is ordered. */
const MAX_GUESS = 4;
export interface CartCall { dish_id: string; quantity?: number; mode?: string; replace_dish_id?: string }
export type Verdict = { ok: true } | { ok: false; /** Worth asking the user about. */ ask: boolean; why: string };
/** Compares one add_to_cart call with the permission. `cart` is the cart as it was when the message arrived. */
export function check(call: CartCall, p: Permission, cart: Line[], message: string): Verdict {
  const line = cart.find((l) => l.dish_id === call.dish_id);
  const outgoing = call.replace_dish_id && call.replace_dish_id !== call.dish_id ? cart.find((l) => l.dish_id === call.replace_dish_id) : undefined;
  const quantity = Number(call.quantity ?? 1);
  const no = (why: string, ask = p.unclear): Verdict => ({ ok: false, ask, why });

  if (outgoing) {
    if (!p.swap.has(outgoing.dish_id)) return no(`The user did not ask to replace ${outgoing.name}.`);
    if (!line && quantity === outgoing.quantity) return { ok: true };
  }
  if (call.mode === 'set' && quantity === 0) {
    if (!line) return { ok: true }; // nothing to take away
    return p.remove.has(line.dish_id) ? { ok: true } : no(`The user did not ask to remove ${line.name}.`);
  }
  if (line) {
    const next = call.mode === 'set' ? quantity : line.quantity + quantity;
    if (next === line.quantity || p.quantity.get(line.dish_id) === next) return { ok: true };
    // "Masala dosa" again: one more of what was named. Never fewer.
    const named = Boolean(outgoing) || [...nameTokens(message)].some((w) => nameTokens(line.name).has(w));
    if (p.add && named && next > line.quantity && (quantity === 1 || numbersIn(message).has(quantity))) return { ok: true };
    return no(`The user did not ask for ${next} x ${line.name}.`);
  }
  if (!p.add && !outgoing) return no('The user did not ask for food in this message.', false);
  const numbers = numbersIn(message);
  if (quantity > 1 && (numbers.size ? !numbers.has(quantity) : quantity > MAX_GUESS)) return no(`The user did not ask for ${quantity}. Use quantity 1, or the number they said.`, false);
  return { ok: true };
}
