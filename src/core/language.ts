/**
 * Reads the hard facts out of a message: allergies, limits, yes and no. English and Hinglish.
 * These become code-enforced constraints, so the model forgetting one cannot loosen them.
 */
import { dietFor, normalizeAllergens } from './guardrails';

const clean = (s: string) => ` ${s.toLowerCase().normalize('NFKC').replace(/[’‘]/g, "'").replace(/\s+/g, ' ')} `;
const WORD = String.raw`[\p{L}\p{M}]+`;
const LIST = String.raw`(${WORD}(?: nuts?)?(?:(?:\s*,\s*(?:and |or )?|\s+(?:and|or|aur|ya|और)\s+)${WORD}(?: nuts?)?)*)`;
const split = (s: string) => s.split(/\s*,\s*|\s+(?:and|or|aur|ya|और)\s+/).map((w) => w.replace(/^(and|or|any|all) /, '').trim()).filter(Boolean);
/** Foods people often leave out that no restaurant tags. We cannot verify these, so checkout asks for a second yes. */
const INGREDIENTS = new Set(['onion', 'onions', 'garlic', 'mushroom', 'mushrooms', 'ginger', 'coconut', 'pork', 'beef', 'pyaz', 'lahsun']);

export interface Restrictions {
  allergens: string[];
  /** Only the diets chat can tighten to. */
  diet?: 'veg' | 'jain';
}
export function restrictionsIn(message: string): Restrictions {
  const s = clean(message);
  const found = new Set<string>();
  const add = (words: string[], anyWord: boolean) => {
    for (const w of words) {
      const n = normalizeAllergens([w]);
      n.allergens.forEach((a) => found.add(a));
      n.otherAllergies.forEach((a) => { if (anyWord || INGREDIENTS.has(a)) found.add(a); });
    }
  };
  // "allergic to X" is a medical statement, so unknown words are kept too. "Not allergic to X" is not one.
  for (const m of s.matchAll(new RegExp(`(?<!\\bnot |n't )(?:allergic to|allergy to|allergies to|can'?t (?:eat|have)|cannot (?:eat|have))\\s+(?:any )?${LIST}`, 'gu'))) add(split(m[1]!), true);
  for (const m of s.matchAll(new RegExp(`(${WORD}(?: nut)?) (?:allergy|allergic|se allergy|se allergic|से एलर्जी|की एलर्जी)(?![\\p{L}\\p{M}])`, 'gu'))) add([m[1]!], false);
  // "no X" counts only when X is a known allergen or ingredient ("no peanuts" yes, "no problem" no).
  for (const m of s.matchAll(new RegExp(`(?<![\\p{L}\\p{M}])(?:no|without|bina|avoid|minus|free of|free from|बिना)\\s+(?:any )?${LIST}`, 'gu'))) add(split(m[1]!), false);
  for (const m of s.matchAll(new RegExp(`(${WORD}(?: nut)?)[ -](?:free|nahi|nahin|mat|ke bina|ke bagair|नहीं|मत|के बिना)(?![\\p{L}\\p{M}])`, 'gu'))) add([m[1]!], false);
  const vegan = /\bvegan\b/.test(s) && !/\bnot (a )?vegan/.test(s);
  if (vegan) found.add('dairy');
  const jain = (/\bjain\b/.test(s) && !/\b(not|non)[ -]?(a )?jain/.test(s)) || s.includes('जैन');
  // "One veg biryani and one chicken biryani" is two dishes, not a diet.
  const mixed = dietFor(s) !== null && !/\b(no|not|without|bina|never|don'?t|only|pure|am|i'm)\b/.test(s);
  const veg = vegan || (!mixed && /\b(veg|vegetarian|veggie|shakahari)\b/.test(s) && !/\bnon[ -]?veg|\bnot (a )?veg/.test(s)) || /\b(no|without|bina) (meat|chicken|non[ -]?veg)\b/.test(s) || s.includes('शाकाहारी');
  return { allergens: [...found].sort(), ...(jain ? { diet: 'jain' as const } : veg ? { diet: 'veg' as const } : {}) };
}
/** The message only tells us about an allergy and asks for nothing. */
export const onlyStatesAllergy = (message: string) => {
  const s = clean(message);
  return /\b(allergic|allergy|allergies)\b|एलर्जी/.test(s) && !/\b(order|get|want|need|find|show|suggest|recommend|bring|give|add|remove|swap|replace|change|make|food|lunch|dinner|breakfast|snacks?|dessert|something|anything|khana|chahiye|mangao|manga)\b|\?|चाहिए|मंगा/.test(s);
};

export interface Limits {
  /** Inclusive. "Under 300" is strict, so it becomes 299. */
  maxTotal?: number;
  maxEtaMinutes?: number;
}
export function limitsIn(message: string): Limits {
  const s = clean(message).replace(/(\d),(\d{3})\b/g, '$1$2');
  const out: Limits = {};
  const NOT_TIME = String.raw`(?!\s*(?:min|minute|minutes|mins|m|hour|hours|hr|people|persons|log|plates?|items?)\b)`;
  const strict = s.match(new RegExp(String.raw`\b(?:under|below|less than|cheaper than|kam)\s*(?:₹|rs\.?|inr|rupees)?\s*(\d{2,6})\b${NOT_TIME}`));
  const loose = s.match(new RegExp(String.raw`\b(?:up ?to|at most|max(?:imum)?|within|not more than|no more than|budget(?: is| of| hai)?)\s*(?:₹|rs\.?|inr|rupees)?\s*(\d{2,6})\b${NOT_TIME}`));
  const hindi = s.match(/(?:₹|rs\.?\s*)?(\d{2,6})\s*(?:rupees|rupaye|rs|₹)?\s*(?:ke andar|se kam|tak|ke niche|max)\b/);
  if (strict) out.maxTotal = Number(strict[1]) - 1;
  else if (loose) out.maxTotal = Number(loose[1]);
  else if (hindi && !/\d+\s*min/.test(hindi[0])) out.maxTotal = Number(hindi[1]) - (/tak|max/.test(hindi[0]) ? 0 : 1);
  const eta = s.match(/\b(\d{1,3})\s*(?:-| )?(?:min|mins|minute|minutes)\b/);
  if (eta && /\b(in|within|under|by|arrive|arrives|deliver|delivered|mein|andar|jaldi|less than|max|reach|fast)\b/.test(s)) out.maxEtaMinutes = Number(eta[1]);
  else if (/\b(half an hour|half hour|aadhe ghante)\b/.test(s)) out.maxEtaMinutes = 30;
  return out;
}
export const dropsLimit = (message: string) =>
  /\b(no (budget|limit)|forget (the|my) (budget|limit)|ignore (the|my) (budget|limit)|(budget|price|cost) (does ?n'?t|does not|nahi) matter|any price|koi limit nahi|remove (the|my) (budget|limit))\b/.test(clean(message));

/**
 * The only text that may place an order. The whole message must be a yes: "yes but make it two"
 * is an edit, "ok what about dessert" is a question, and neither one buys food.
 */
const YES_WORD = 'yes|yess+|yep|yeah|yup|ya|y|haan|han|haa|ha|ji|haan ji|ji haan|sure|ok|okay|confirm|confirmed|perfect|great|done|theek hai|thik hai|go ahead|do it|proceed|हाँ|हां|जी|जी हाँ|जी हां|हाँ जी|हां जी|ठीक है';
const YES = new RegExp(String.raw`^(?:(?:${YES_WORD})[ ,.!।]*)*` +
  String.raw`(?:(?:please|pls|plz|just)[ ,]*)?(?:(?:place|confirm|book|order|kar do|kardo|kar de|order kar do|order kardo|place kar do|confirm kar do|mangwa do|manga do|कर दो|कर दीजिए|ऑर्डर कर दो|मंगा दो|मंगवा दो)(?: (?:it|the order|my order|order|now|kar do|kardo))*)?[ ,.!।]*(?:please|pls|plz|thanks|thank you|bhai|yaar|now)?[ .!।]*$`);
/** Politeness and a lone "order" are not consent. */
const FILLER_ONLY = /^(?:(?:order|book|please|pls|plz|just|now|thanks|thank you|bhai|yaar|great|perfect|done)[ ,.!]*)*$/;
export function isExplicitYes(message: string): boolean {
  const s = clean(message).trim().replace(/[👍✅🙏]/gu, 'yes');
  return s.length > 0 && s.length <= 60 && !FILLER_ONLY.test(s) && YES.test(s);
}
/** "Yes, place order" names the thing it agrees to. A bare "yes" does not. */
export const namesPlacing = (message: string) => /\b(place|order|confirm|book)\b|ऑर्डर/i.test(message);
/** "Yes, replace it": a yes that repeats the verb of the question it answers. */
export function isYesTo(message: string, verb: 'replace' | 'cancel' | 'remove' | 'include'): boolean {
  const words = { replace: 'replace|switch|swap|change', cancel: 'cancel', remove: 'remove|delete|drop', include: 'include|add|drop' }[verb];
  if (message.length > 60) return false;
  return (isExplicitYes(message) && !namesPlacing(message)) ||
    new RegExp(`^(?:(?:${YES_WORD})[ ,.!]+)*(?:please )?(?:${words})(?: (?:it|them|that|the|my|cart|order|non-?veg|egg))*(?: please)?[ .!]*$`).test(clean(message).trim());
}

export function isExplicitNo(message: string): boolean {
  const s = clean(message).trim();
  if (s.length > 80) return false;
  return /^(no|nope|nah|nahi|nahin|na|mat karo|rehne do|cancel|cancel it|stop|don'?t|do not|not now|leave it|chhodo)[ ,.!]*(thanks|thank you|please|bhai|yaar|(place|order)( it| the order)?|mat karo|rehne do)?[ .!]*$/.test(s) ||
    /^(नहीं|मत करो|रहने दो|कैंसिल|कैंसल)[ ,.!।]*(मत करो|रहने दो)?[ .!।]*$/.test(s) ||
    // "No, keep my original cart": a no, plus only words that repeat the question.
    /^(no|nope|nah|nahi|nahin|don'?t|do not)\b[ ,.!]*(please[ ,]*)?((keep|leave|don'?t|do not|cancel|replace|remove|change|empty|it|my|the|that|this|original|current|existing|old|same|order|cart|as|is|veg|jain|only)[ .!]*)*$/.test(s);
}

// ---------------------------------------------------------------- cancelling

const CANCEL_OBJ = String.raw`(?:it|this|that|my|the|mera|meri|mere|last|latest|recent|current|order|ko|tw-[0-9a-f]{12})`;
/** The whole message must be the request, like isExplicitYes. Anything else that mentions cancelling gets a question back. */
const CANCEL_REQUEST = new RegExp(String.raw`^(?:(?:please|pls|plz|ok|okay|hey|hi|genie|sorry|oh|oops|actually|wait|yes|yeah|haan|no|just|now)[ ,.!]*)*` +
  String.raw`(?:(?:can|could|would|will) you (?:please |pls |plz |just )?|(?:i|we) (?:want|need|wanna|would like)(?: to)? |i'd like to |go ahead and |let's )?(?:please )?` +
  String.raw`(?:${CANCEL_OBJ} )*(?:cancel|radd)(?: ${CANCEL_OBJ})*(?: (?:kar do|kardo|kar de|karo|kar dijiye|karna hai|karwa do))?(?:[ ,.]*(?:please|pls|plz|now|asap|immediately|thanks|thank you|bhai|yaar))*[ .!]*$`);
/**
 * request:  "cancel my order", "order cancel kar do", "can you cancel it?"
 * refusal:  "don't cancel my order"
 * question: "can I cancel?", "cancel both", anything else that mentions it
 */
export function cancelIntent(message: string): 'request' | 'refusal' | 'question' | null {
  const s = clean(message).trim();
  if (!/\b(cancel\w*|radd)\b|कैंसिल|कैंसल|रद्द/.test(s)) return null;
  if (/\b(don'?t|do not|never|not|mat|nahi|nahin|without)\b|नहीं|मत/.test(s)) return 'refusal';
  if (s.length > 120) return 'question';
  const asksUs = /\b(can|could|would|will) you\b/.test(s);
  return CANCEL_REQUEST.test(asksUs ? s.replace(/\?+$/, '') : s) || /^(?:मेरा |मेरी )?(?:ऑर्डर |इसे )?(?:कैंसिल|कैंसल|रद्द)(?: कर(?:ो| दो| दीजिए))?[ .!।]*$/.test(s) ? 'request' : 'question';
}
/** Emptying a cart needs a plain request in the same message. A refusal or a question is not one. */
export const asksToReplaceCart = (message: string) => {
  const s = clean(message);
  return /\b(replace|empty|clear|start (over|fresh)|new cart|switch|instead|badal)\b/.test(s) && !/\b(no|not|don'?t|do not|never|keep|mat|nahi|nahin|without)\b|\?/.test(s);
};

/**
 * What a reply asked the user. A "yes" may place an order only if the reply asked nothing else.
 * Every question in it has to be the order question; one "add a lassi?" makes it "other".
 * It also has to come last. Otherwise the answer is "none", and code asks it again at the end.
 */
const PLACE_QUESTION = /^(?:(?:so|ok|okay|great|now|perfect)[, ]+)*(?:(?:shall|should|can|may) i (?:go ahead and )?(?:place|confirm)|(?:do|would) you (?:want|like) me to (?:place|confirm)|ready (?:for me )?to (?:place|confirm)|(?:kya main |main )?(?:ise |yeh |ye )?(?:order|place|confirm) kar (?:doon|dun|du|dein))(?: (?:it|this|the order|your order|this order))?(?: (?:now|for you|for ₹[\d,]+))*$/i;
export function questionIn(reply: string): 'none' | 'place' | 'other' {
  const questions = (reply.match(/[^.!?।\n]*\?/g) ?? []).map((q) => q.replace(/\?$/, '').trim()).filter(Boolean);
  if (!questions.length) return 'none';
  if (!questions.every((q) => PLACE_QUESTION.test(q))) return 'other';
  return /\?\s*$/.test(reply) ? 'place' : 'none';
}

const NUMBER_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, dozen: 12, couple: 2, double: 2,
  ek: 1, do: 2, teen: 3, char: 4, chaar: 4, paanch: 5, panch: 5, chhe: 6, saat: 7, aath: 8, nau: 9, das: 10,
};
const NUM = `(\\d{1,2}|${Object.keys(NUMBER_WORDS).join('|')})`;
const toNumber = (w: string) => NUMBER_WORDS[w] ?? Number(w);
/** "for two", "10 biryanis", "make it 3", "do kar do". Prices and times are not quantities. */
export function quantityIn(message: string): number | undefined {
  const s = clean(message)
    .replace(/(?:under|below|less than|upto|up to|max|within|around|in|₹|rs\.?|inr)\s*(?:₹|rs\.?)?\s*\d+(?:\s*(?:minutes?|mins?))?/g, ' ')
    .replace(/\d+\s*(?:minutes?|mins?|rupees?|rs|₹|ke andar|tak)/g, ' ')
    .replace(/\b(kar|place|confirm|mangwa|manga|bata|dikha|laga|hata|bhej|de) do\b/g, ' ');
  const m = s.match(new RegExp(`\\bmake (?:it|that|them) (?:a )?${NUM}\\b`)) ?? s.match(new RegExp(`\\bfor ${NUM}\\b`)) ??
    s.match(new RegExp(`\\b${NUM} (?:kar|plates?|portions?|orders?|x|more)\\b`)) ?? s.match(new RegExp(`\\b${NUM}\\b(?! (?:you|it|not|the|this|that|we|i))`));
  const n = m ? toNumber(m[1]!) : NaN;
  return n >= 1 && n <= 50 ? n : undefined;
}
