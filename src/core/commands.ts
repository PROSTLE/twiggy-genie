/**
 * What may this message do to the cart?
 *
 * The answer is a list of permissions, and everything that is not on the list is not allowed. It is
 * checked where the cart tool runs (agent.ts), for the model and for the rules engine alike, so a
 * model that calls add_to_cart(quantity 0) after "what is in my cart?" changes nothing.
 *
 * Taking food away needs a command this file can read to the last word: "remove the dosa, please"
 * is one, "will it change if I remove the dosa" and "remove the chutney from my dosa" are not. The
 * rest of the message must not cast doubt on it either ("he said, remove the dosa"). When a message
 * mentions a change but is not such a command, Genie asks before it does anything.
 */
import { assent, clausesOf, isAnswer, isInfoQuestion, isNeutral, isYesToSomething, read } from './consent';
import { normalizeAllergens } from './guardrails';
import { doubtfulIn, HARM, isPlainOrder, numbersIn, onlyStatesAllergy, onlyStatesLimit, onlyStatesRule, quantityIn, restrictionsIn, SMALL_TALK } from './language';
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

// ---------------------------------------------------------------- vocabulary

const set = (words: string) => new Set(words.split(' '));
const wordsOf = (s: string) => s.match(/[\p{L}\p{M}\p{N}']+/gu) ?? [];
const NUMBER = '(?:\\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|ek|do|teen|char)';
/** Politeness and connecting words that may come before a command. */
const LEAD = new RegExp(`^(?:(?:please|pls|plz|ok|okay|yes|yeah|haan|nope|hey|hi|genie|and|also|then|now|(?:just|only)(?! ${NUMBER}\\b)|actually|so|oh|sorry|wait|but|kindly|bhai|yaar|hmm|let's|lets|great|thanks|first|instead|alright|` +
  "no(?= (?:make|remove|delete|drop|take|change|swap|replace|add|get|give|only|just|i|can|please)\\b)) )+");
const ASK = /^(?:(?:can|could|will|would) you (?:(?:please|just|also|kindly) )*|(?:i|we) (?:want|need|wanna|would like)(?: you)? to |i'd like (?:you )?to |go ahead and )(?:please )?/;
/** Words that turn a sentence into a condition, a report, a wish or a refusal. A command has none of them. */
const NOT_A_COMMAND = /(?<![\p{L}\p{N}])(?:if|whether|unless|would|should|might|may|could|wonder\w*|suppose|imagine|when|once|after|before|until|did|was|were|had|has|is|are|will|am|does|not|don't|dont|never|nobody|\p{L}+n't|why|how|who|which|think|prefer|rather|wish|hope|nahi|nahin|mat|kya|agar|tha|thi|aaya|aayi|aaye|mila|mile|last time|नहीं|मत|क्या|अगर)(?![\p{L}\p{N}])/u;
/** "I'm full", "too expensive", "I don't want it any more", "sorry, my bad": why they want it, and nothing that takes it back. */
const REASONS = set("i i'm im we we're he she it it's its that that's is am are was too very so really much many food full hungry not don't dont do no longer want need like this them any more anymore enough already expensive costly mehnga mehenga mehnga spicy heavy oily unhealthy my bad sorry changed mind by a the hai bahut zyada bhook nahi pet bhar gaya for me us again ordered wrong mistake because coz cause since as oops") ;
const GIVES_REASON = /\b(?:full|hungry|much|many|enough|already|expensive|costly|mehn?e?n?ga|spicy|heavy|oily|unhealthy|mind|bad|sorry|mistake|wrong|bhook|bhar|(?:don't|dont|do not|no longer) (?:want|need|like) (?:it|this|that|them))\b/;
const isReason = (c: string) => GIVES_REASON.test(c) && wordsOf(c).every((w) => REASONS.has(w));
/** Before a command, these mean nothing: "wait, remove the dosa". After one they take it back. */
const OPENER = /^\W*(?:(?:wait|sorry|oh|oops|hey|hi|hello|genie|actually|hmm+|so|and|also|ok|okay|yes|yeah|no|nope|please|bhai|yaar)\W*)+$/;
/** Words that can surround the name of a dish without changing what is meant. */
const FILLER = set('the a an my that this those these it them all both of cart order basket everything please now too also thanks thank you dish dishes item items then again completely entirely one bhai yaar ko isko usko ise use wala wali इसे इसको यह वो उसे को');
const EVERYTHING = /\b(?:everything|all|both|cart|basket|order)\b/;
/** Part of a dish, not the dish: "remove the butter" is not about removing the butter chicken. */
const PART = set('masala sambar butter lemon jeera egg fruit pav');
const EDIT_WORD = /(?<![\p{L}\p{N}])(?:remov\w*|delet\w*|drop\w*|take (?:\w+ ){0,3}(?:out|off|away)|get rid of|scrap|minus|hata\w*|nikal\w*|rehne do|swap\w*|replac\w*|chang\w*|switch\w*|exchang\w*|badal\w*|clear|empty|instead|make (?:it|the|my|that|them)|cancel|double|reduce|decrease|increase|less|fewer|more|only|just|sirf|don't want|हटा\S*|बदल\S*|निकाल\S*)(?![\p{L}\p{N}])/u;
/** A clause with one of these is about food that is already in the cart, so it can never add a second portion by mistake. */
const TAKES_AWAY = /(?<![\p{L}\p{N}])(?:remov\w*|delet\w*|drop\w*|take (?:\w+ ){0,3}(?:out|off|away)|get rid of|scrap|minus|hata\w*|nikal\w*|no more(?! than)|rehne do|cancel\w*|(?:clear|empty) (?:it|out|the|my|all|everything)|हटा\S*|निकाल\S*)(?![\p{L}\p{N}])/u;
const ABOUT_CART = /(?<![\p{L}\p{N}])(?:swap\w*|replac\w*|chang\w*|switch\w*|exchang\w*|badal\w*|make (?:it|that|them|the|my)|double|reduce|decrease|less|fewer|बदल\S*)(?![\p{L}\p{N}])/u;
const FOOD = /\b(?:something|anything|food|meal|dish|dessert|sweet|chinese|indian|seafood|snack|lunch|dinner|breakfast)\b|\b(?:get|give|bring) (?:me|us) (?:a|an|some|the)? ?\w+/;

/** A wish for food says so somehow. "Speak Hindi instead" and "my stomach feels empty" do not, so they add nothing. */
const WISH = /\b(?:want|wants|get|give|bring|order|add|need|like|love|craving|have|try|pick|choose|suggest|recommend|surprise|please|send|make|feed|hungry|starving|usual|same|one|ones|whatever|any|sure|chalega|something|anything|food|meal|dish|dessert|desserts|sweet|chinese|indian|seafood|healthy|street|snacks?|lunch|dinner|breakfast|brunch|spicy|mild|light|cheap\w*|fast\w*|best|popular|kuch|khana|nashta|bhook|bhookh|chahiye|mangao|manga|mangwa\w*|lao|bhejo|dedo|ek|aur|bhi)\b|[^\x00-\x7f’‘₹]/;
const PAST = /\b(?:last (?:time|week|month|order)|yesterday'?s?|ago|ordered|was|were|had)\b/;
/** "The dosa is cold" says something about food and asks for none. */
const STATEMENT = /(?<!\b(?:what|which|there|it) )\b(?:is|are|isn't|aren't|looks?|tastes?|seems?|came|arrived|costs?|stays?)\b(?! there\b)/, REQUEST = /\b(?:want|get|give|bring|order|add|need|like|love|craving|have|pick|choose|please|send|find|show|suggest|recommend|hungry|starving|chahiye)\b/;
/** "Dosa nahi chahiye", "no dosa". */
const DECLINES = /^\W*no (?!problem|worries|issue)|(?<![\p{L}\p{M}])(?:nahi|mat|नहीं|मत)(?![\p{L}\p{M}])/u;
/** "Pad thai" may be a dish we do not know. "I'm full" is not, and neither is the "tomorrow" of a longer message. */
const NOT_A_DISH = set("i i'm im you he she we they it it's this that me my is are am was be not no yes ok full done thanks sorry wait stop go come here there now later why how who what when where please hello hi hey good bad nice great cool lol haha hmm undo psych jk ruko hold on acha achha accha sec second minute min cart bill total dikhao refund");
/** `clause` is what is left of it once the foods they avoid are taken out. */
function wishesForFood(clause: string, cart: Line[], short = false): boolean {
  const words = wordsOf(clause);
  if (!words.length || PAST.test(clause) || DECLINES.test(clause) || words.some((w) => HARM.test(w)) || (STATEMENT.test(clause) && !REQUEST.test(clause))) return false; // "peanuts make me sick"
  const named = words.filter((w) => isMenuWord(w));
  // A dish that is in the cart already is a wish for more of it only in plain words. "The dosa stays" and "dosa rehne do" are not.
  if (named.length && named.every((w) => cart.some((l) => nameOf(l).has(token(w))))) return isPlainOrder(clause.replace(/ from .*$/, '')) && !/\b(?:only|just|love|loves|like|likes|same|wahi|vahi|already|still|sirf)\b/.test(clause) && !/\d{3}/.test(clause);
  if (!named.length && words.every((w) => NOT_A_DISH.has(w) || w === 'one')) return false; // "one sec", "cart dikhao"
  return named.length > 0 || WISH.test(clause) || (short && words.length <= 2 && !words.some((w) => NOT_A_DISH.has(w) || SMALL_TALK.has(w))); // "pad thai"
}

const token = (w: string) => RESPELL[w] ?? singular(w);
/** "Masala Dosa (Large)" is called masala dosa. Nobody means it by "a large one". */
const nameOf = (l: Line) => nameTokens(l.name.replace(/\(.*?\)/g, ' '));

// ---------------------------------------------------------------- which dishes are meant

interface Cart {
  lines: Line[];
  /** False if the screen this message came from shows an older cart: then "it" may be something else. */
  current: boolean;
}
type Meant = { line: Line; count?: number };
/** The lines of the cart that a phrase means. null: a word we do not know, or more than one dish fits. */
function meant(phrase: string, cart: Cart, mustName = false): Meant[] | null {
  const rest = phrase.match(/^(?:everything|all)(?: of it)?(?: else)? (?:but|except(?: for)?|besides|other than|apart from) (.+)$/)?.[1];
  if (rest) { // "everything but the idli"
    const kept = meant(rest, cart, true);
    return kept && cart.lines.filter((l) => !kept.some((k) => k.line === l)).map((line) => ({ line }));
  }
  const [what, place] = phrase.split(/ (?:from|off|in|on|out of) (.+)$/);
  if (place && !wordsOf(place).every((w) => FILLER.has(w))) return null; // "the masala from my dosa"
  if (/\bor\b/.test(phrase)) return null;
  const found = new Map<Line, number | undefined>();
  for (const part of what!.split(/ (?:and|aur) |, /)) {
    const m = part.match(new RegExp(`^(?:the )?(${NUMBER})(?: of)? (?=.)|^(${NUMBER})$`)), named = m ? part.slice(m[0].length) || 'it' : part;
    const names: string[] = [];
    for (const w of wordsOf(named)) {
      if (cart.lines.some((l) => nameOf(l).has(token(w)))) names.push(token(w));
      else if (isMenuWord(w) || !FILLER.has(w)) return null;
    }
    const count = m ? quantityIn(m[0].trim()) : undefined;
    if (names.length) {
      const fits = cart.lines.filter((l) => names.every((n) => nameOf(l).has(n)));
      if (fits.length !== 1 || (names.every((n) => PART.has(n)) && [...nameOf(fits[0]!)].some((n) => !PART.has(n)))) return null;
      found.set(fits[0]!, count);
    } else if (mustName || !cart.current) return null;
    else if (EVERYTHING.test(part)) cart.lines.forEach((l) => found.set(l, undefined));
    else if (cart.lines.length === 1) found.set(cart.lines[0]!, count);
    else return null;
  }
  return found.size ? [...found].map(([line, count]) => ({ line, count })) : null;
}

// ---------------------------------------------------------------- reading one command

const REMOVE = [
  /^(?:remove|delete|drop|take (?:out|off|away)|get rid of|scrap|hatao|nikalo)(?<what>(?: .+)?)$/, /^take(?<what> .+) (?:out|off|away)$/, /^(?<what>.+ )?(?:hata|nikal) (?:do|de|dijiye|dena)$/, /^(?<what>.+ )(?:hatao|nikalo)$/,
  /^(?<what>.+ )?(?:हटा दो|हटाओ|हटा दीजिए|निकाल दो)$/u,
  /^(?:get|take)(?<what> .+) out of (?:my|the) (?:cart|order|basket)$/, /^(?:lose|ditch)(?<what> .+)$/,
];
/** These must name the dish. "Cancel it" is about the order, and "I don't want it" about the card. */
const REMOVE_NAMED = [/^take(?<what> .+) back$/, /^(?:(?:i|we) )?(?:don't|dont|do not|no longer) (?:want|need)(?<what> .+?)(?: any ?more| now)*$/, /^cancel(?<what> .+)$/, /^(?<what>.+) (?:nahi|नहीं) (?:chahiye|chaiye|चाहिए)(?: ab)?$/u, /^(?<what>.+) cancel (?:kar do|karo|kr do|kardo)$/];
const CLEAR = /^(?:clear|empty)(?: out)?(?: (?:the|my))? (?:cart|basket|order|everything)$|^(?:start (?:over|fresh|again)|(?:a )?new cart)$/;
const EXCHANGE = /^(?:swap|replace|change|switch|exchange)(?<what>(?: .+?)?)(?: (?:for|with|to|by|into) (?<other>.+))?$/;
/** "Dosa ki jagah vada". */
const IN_PLACE_OF = /^(?<what>.+?) (?:ki jagah|ke jagah|ke badle|ke bajaye|की जगह|के बदले) (?<other>.+)$/;
const EXCHANGE_HINDI = /^(?<what>.+ )?(?:badal|change|replace) (?:do|de|dijiye|kar do|karo)$/;
/** The only words a sentence about spice may have: "make it less spicy", "I said not spicy". */
const SPICE = set('make it that this them the my a an bit little much less more not non too very so i we said want wanted need please milder mild spicier spicy spice hot hotter teekha tikha teekhi oily kam zyada karo kar do one dish');
const SPICY = /\b(?:spicy|spicier|spice|mild|milder|hot|hotter|teekha|tikha|teekhi|oily)\b/;
/** The only words a sentence about quantity may have, besides the name of a dish in the cart and a number. */
const QUANTITY = set('make set double increase reduce decrease change it that this them those these the my a to by for of more another extra only just less fewer minus half plate plates portion portions piece pieces x times quantity want need i we get give me us please add too also total in cart one aur ek kar do karo kam bhi de then ok okay bhai yaar dozen sirf bas rakho rakh rakhna kardo kr hi chahiye');
const COUNTS = /\b(?:make|set|double|increase|reduce|decrease|change|more|another|extra|only|just|less|fewer|minus|half|of (?:it|them|these|those)|kar|karo|kardo|kam|aur|sirf|bas|rakho)\b/;

function newQuantity(said: string, now: number): number | null {
  const n = quantityIn(said);
  const next = /\b(?:more|another|extra|aur|add)\b/.test(said) || (/\bincrease\b/.test(said) && !/\bto\b/.test(said)) ? now + (n ?? 1)
    : /\bdouble\b/.test(said) ? now * 2
      : /\bhalf\b(?! a dozen)/.test(said) ? now / 2
        : /\b(?:less|fewer|minus|kam)\b/.test(said) || (/\b(?:reduce|decrease)\b/.test(said) && !/\bto\b/.test(said)) ? now - (n ?? 1)
          : n;
  return next !== undefined && Number.isInteger(next) && next >= 1 ? next : null;
}

/** Reads one clause as a command. Returns true if the whole clause was that command. */
function readCommand(raw: string, cart: Cart, p: Permission): boolean {
  let said = wordsOf(raw).join(' ');
  for (let before = ''; before !== said;) { before = said; said = said.replace(LEAD, ''); }
  const asked = ASK.test(said);
  if (raw.includes('?') && !asked) return false;
  said = said.replace(ASK, '').replace(/ (?:because|coz|cause|since|for now)(?: .*)?$/, '').replace(/(?: (?:please|pls|plz|thanks|thank you|now|instead))+$/, (m) => (m.includes('instead') ? ' instead' : ''));
  const what = (m: RegExpMatchArray) => (m.groups!.what ?? '').trim() || 'it';
  const takeOut = (found: Meant[]) => found.forEach(({ line, count }) => {
    if (count !== undefined && count < line.quantity) p.quantity.set(line.dish_id, line.quantity - count); // "remove one dosa" from two
    else p.remove.add(line.dish_id);
  });

  for (const shape of REMOVE_NAMED) {
    const m = said.match(shape), found = m && meant(what(m), cart, true);
    if (found) takeOut(found);
    if (m) return Boolean(found);
  }
  // "Make it less spicy" says "less", and "not spicy" says "not", so spice is read before anything else.
  const inCart = (w: string) => cart.lines.some((l) => nameOf(l).has(token(w)));
  if (SPICY.test(said) && wordsOf(said).every((w) => SPICE.has(w) || inCart(w))) {
    const found = meant(wordsOf(said).filter((w) => inCart(w) && !SPICE.has(w)).join(' ') || 'it', cart);
    found?.forEach(({ line }) => p.swap.add(line.dish_id));
    return found !== null;
  }
  // "make it 3 not 2", "3 dosas instead of 2"
  const counted = said.replace(/ not (?:a )?\w+$/, '').replace(new RegExp(`^(.*\\b${NUMBER}\\b.*) instead of ${NUMBER}$`), 'make $1');
  if (NOT_A_COMMAND.test(counted)) return false;

  if (CLEAR.test(said)) {
    if (!cart.current && cart.lines.length) return false; // this screen shows another cart
    cart.lines.forEach((l) => p.remove.add(l.dish_id));
    p.empty = true;
    return true;
  }
  if (COUNTS.test(counted) && wordsOf(counted).every((w) => QUANTITY.has(w) || inCart(w) || numbersIn(w).size > 0)) {
    const found = meant(wordsOf(counted).filter(inCart).join(' ') || 'it', cart);
    const next = found?.length === 1 ? newQuantity(counted, found[0]!.line.quantity) : null;
    if (next !== null) { p.quantity.set(found![0]!.line.dish_id, next); return true; }
  }
  for (const shape of REMOVE) {
    const m = said.match(shape);
    if (!m) continue;
    const found = meant(what(m), cart);
    if (found) takeOut(found);
    return found !== null;
  }
  const swap = said.match(EXCHANGE) ?? said.match(EXCHANGE_HINDI) ?? said.match(IN_PLACE_OF);
  if (swap) {
    const found = meant(what(swap), cart);
    if (found?.length === 1) p.swap.add(found[0]!.line.dish_id);
    // "Replace my cart with idli", "change it to idli": that may need food from another kitchen.
    if (/\b(?:cart|basket|order)\b/.test(what(swap)) || (what(swap) === 'it' && found && swap.groups!.other)) p.empty = true;
    return false; // the other half of the sentence asks for food
  }
  if (/\binstead\b/.test(said) && !/^(?:keep|leave)\b/.test(said) && (FOOD.test(said) || wordsOf(said).some(isMenuWord))) {
    const of = said.match(/instead of (.+)$/)?.[1];
    if (of && new RegExp(`^${NUMBER}$`).test(of)) return false; // "for 3 people instead of 2"
    const found = meant(of ?? 'it', cart);
    if (found?.length === 1) p.swap.add(found[0]!.line.dish_id);
    if (!of || found?.length === cart.lines.length) p.empty = true;
  }
  return false;
}

// ---------------------------------------------------------------- the whole message

const VERB_NEXT = /(?: and| then|,)+ (?=(?:(?:please|also|then|just) )*(?:remove|delete|drop|take|get rid|swap|replace|change|switch|make|add|double|reduce|increase|clear|empty|get|give|order|bring|keep|leave)\b)/;
export function permissionFor(message: string, lines: Line[], current = true): Permission {
  const cart: Cart = { lines, current };
  const { rest, clauses, refused } = read(message);
  const p: Permission = { add: false, remove: new Set(), swap: new Set(), quantity: new Map(), empty: false, unclear: false };
  if (assent(message) !== null || isYesToSomething(message)) return p; // an answer is not a request
  // "Peanuts? No way.": the first half names a food that the second half rules out.
  const ruledOut = restrictionsIn(message).allergens;
  const wished = (clause: string) => doubtfulIn(clause).rest.replace(/[\p{L}\p{M}]+/gu, (w) => (normalizeAllergens([w]).allergens.some((a) => ruledOut.includes(a)) ? '' : w));
  for (const clause of clauses.flatMap((c) => c.split(VERB_NEXT))) {
    if (assent(clause) || isAnswer(clause) || isReason(clause)) continue; // "yes, place order", "my place", "too much food": no wish in it
    const swaps = p.swap.size, empties = p.empty;
    if (readCommand(clause, cart, p)) continue;
    const exchanged = p.swap.size !== swaps || p.empty !== empties;
    if ((TAKES_AWAY.test(clause) || ((lines.length || !current) && ABOUT_CART.test(clause))) && !exchanged) continue;
    if (lines.length > 1 && /^\W*(?:only|just)\b/.test(clause) && meant(wordsOf(clause).filter((w) => !/^(?:only|just)$/.test(w)).join(' '), cart, true)) continue; // "only the idli" takes the others away
    // Not a command about what is already there, so it may be a wish for food. A clause that only states a rule is not.
    if (wishesForFood(wished(clause), lines, wordsOf(message).length <= 3) && !onlyStatesLimit(clause) && !/^\W*(?:keep|leave)\b/.test(clause)) p.add = true;
  }
  // "Ok, order it, the same 1 fried rice": the one that is there, not a second one.
  if (/\b(?:same|wahi|vahi|already)\b/.test(rest) && !/\b(?:more|another|extra|aur|again|phir|also|too)\b/.test(rest) && wordsOf(rest).some((w) => isMenuWord(w) && lines.some((l) => nameOf(l).has(token(w))))) p.add = false;
  if (onlyStatesRule(message)) p.add = false; // "peanut allergy. also a dairy one"

  // A command counts only if this file understands everything around it: "when it is late, remove it",
  // "remove it, jk" and "tomorrow, remove it" are questions, although nobody wrote a rule about tomorrow.
  const parts = clausesOf(message).flatMap((c) => c.split(VERB_NEXT)).flatMap((c) => c.split(/ (?=(?:because|coz|since) )/)).filter((c) => /[\p{L}\p{N}?]/u.test(c));
  const isCommand = (c: string) => { const q: Permission = { add: false, remove: new Set(), swap: new Set(), quantity: new Map(), empty: false, unclear: false }; readCommand(c, cart, q); return q.empty || q.remove.size + q.swap.size + q.quantity.size > 0; };
  const understood = (c: string, i: number) => isCommand(c) || (i === 0 && OPENER.test(c)) || assent(c) !== null || isNeutral(c) || isReason(c) ||
    onlyStatesRule(c) || onlyStatesAllergy(c) || onlyStatesLimit(c) || (isPlainOrder(c) && (FOOD.test(c) || wordsOf(c).some(isMenuWord)) && wishesForFood(c, lines) && !c.includes('?') && !isInfoQuestion(c));
  const doubt = refused.has('edit') || parts.some((c, i) => !understood(c, i));
  if (doubt) {
    if (lines.length && parts.some((c) => TAKES_AWAY.test(c))) p.add = false;
    p.remove.clear(); p.swap.clear(); p.empty = false;
    for (const [id, n] of p.quantity) if (n < (lines.find((l) => l.dish_id === id)?.quantity ?? 0) || !refused.has('edit')) p.quantity.delete(id);
  }
  const aboutCart = clausesOf(rest).filter((c) => !/\b(?:budget|limit|price|cost)\b/.test(c)).join(' '); // "drop my limit" is not about a dish
  p.unclear = EDIT_WORD.test(aboutCart) || (/^\W*no\b/.test(rest) && meant(wordsOf(rest).slice(1).join(' '), cart, true) !== null);
  return p;
}
/** Emptying a cart needs a plain request in the same message. */
export const asksToReplaceCart = (message: string) => permissionFor(message, []).empty;

// ---------------------------------------------------------------- the check itself

/** "Dinner for my parents": a small number may be guessed, because the card shows it before anything is ordered. */
const MAX_GUESS = 4;
export interface CartCall { dish_id: string; quantity?: number; mode?: string; replace_dish_id?: string }
export type Verdict = { ok: true } | { ok: false; /** Worth asking the user about. */ ask: boolean; why: string };
/**
 * Compares one add_to_cart call with the permission. `cart` is the cart as it was when the message arrived, and
 * `now` as the earlier calls of this turn left it: "one more" is one more in total, not one more per call.
 */
export function check(call: CartCall, p: Permission, cart: Line[], message: string, now: Line[] = cart): Verdict {
  const line = cart.find((l) => l.dish_id === call.dish_id);
  const outgoing = call.replace_dish_id && call.replace_dish_id !== call.dish_id ? cart.find((l) => l.dish_id === call.replace_dish_id) : undefined;
  const quantity = Number(call.quantity ?? 1);
  const no = (why: string, ask = p.unclear): Verdict => ({ ok: false, ask, why });

  if (outgoing) {
    if (!p.swap.has(outgoing.dish_id)) return no(`The user did not ask to replace ${outgoing.name}.`);
    if (quantity < 1) return no('A swap needs the dish that comes in.', false);
    if (!line && quantity === outgoing.quantity) return { ok: true };
  }
  if (call.mode === 'set' && quantity === 0) {
    if (!line) return { ok: true }; // nothing to take away
    return p.remove.has(line.dish_id) ? { ok: true } : no(`The user did not ask to remove ${line.name}.`);
  }
  const numbers = numbersIn(message);
  const next = call.mode === 'set' ? quantity : (now.find((l) => l.dish_id === call.dish_id)?.quantity ?? 0) + quantity;
  if (line) {
    if (next === line.quantity || p.quantity.get(line.dish_id) === next) return { ok: true };
    // "Masala dosa" again: one more of what was named. Never fewer.
    const named = Boolean(outgoing) || [...nameTokens(message)].some((w) => nameTokens(line.name).has(w));
    const more = next - line.quantity;
    if (p.add && named && more > 0 && (more === 1 || numbers.has(more))) return { ok: true };
    return no(`The user did not ask for ${next} x ${line.name}.`);
  }
  if (!p.add && !outgoing) return no('The user did not ask for food in this message.', false);
  if (next > 1 && (numbers.size ? !numbers.has(next) : next > MAX_GUESS)) return no(`The user did not ask for ${next}. Use quantity 1, or the number they said.`, false);
  return { ok: true };
}
