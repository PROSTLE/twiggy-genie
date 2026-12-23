/**
 * Reads the hard facts out of a message: allergies, limits, yes and no. English and Hinglish.
 * These become code-enforced constraints, so the model forgetting one cannot loosen them.
 */
import { normalizeAllergens } from './guardrails';

const clean = (s: string) => ` ${s.toLowerCase().normalize('NFKC').replace(/[’‘]/g, "'").replace(/\s+/g, ' ')} `;
const LIST = String.raw`([\p{L}]+(?: nuts?)?(?:(?:\s*,\s*(?:and |or )?|\s+(?:and|or|aur|ya)\s+)[\p{L}]+(?: nuts?)?)*)`;
const split = (s: string) => s.split(/\s*,\s*|\s+(?:and|or|aur|ya)\s+/).map((w) => w.replace(/^(and|or|any|all) /, '').trim()).filter(Boolean);

export interface Restrictions {
  allergens: string[];
  vegOnly: boolean;
}
export function restrictionsIn(message: string): Restrictions {
  const s = clean(message);
  const found = new Set<string>();
  const add = (words: string[], anyWord: boolean) => {
    for (const w of words) {
      const n = normalizeAllergens([w]);
      n.allergens.forEach((a) => found.add(a));
      if (anyWord) n.otherAllergies.forEach((a) => found.add(a));
    }
  };
  // "allergic to X" is a medical statement, so unknown words are kept too.
  for (const m of s.matchAll(new RegExp(`(?:allergic to|allergy to|allergies to|can'?t (?:eat|have)|cannot (?:eat|have))\\s+${LIST}`, 'gu'))) add(split(m[1]!), true);
  for (const m of s.matchAll(/([\p{L}]+(?: nut)?) (?:allergy|allergic|se allergy|se allergic)\b/gu)) add([m[1]!], false);
  // "no X" counts only when X is a known allergen ("no peanuts" yes, "no problem" no).
  for (const m of s.matchAll(new RegExp(`\\b(?:no|without|bina|avoid|minus|free of|free from)\\s+(?:any )?${LIST}`, 'gu'))) add(split(m[1]!), false);
  for (const m of s.matchAll(/([\p{L}]+(?: nut)?)[ -](?:free|nahi|nahin|mat|ke bina|ke bagair)\b/gu)) add([m[1]!], false);
  const vegOnly = (/\b(veg|vegetarian|veggie|shakahari)\b/.test(s) && !/\bnon[ -]?veg|\bnot (a )?veg/.test(s)) || /\b(no|without|bina) (meat|chicken|non[ -]?veg)\b/.test(s);
  return { allergens: [...found].sort(), vegOnly };
}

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
const YES = new RegExp(String.raw`^(?:(?:yes|yess+|yep|yeah|yup|ya|y|haan|han|haa|ha|ji|haan ji|ji haan|sure|ok|okay|confirm|confirmed|perfect|great|done|theek hai|thik hai|go ahead|do it|proceed)[ ,.!]*)*` +
  String.raw`(?:(?:please|pls|plz|just)[ ,]*)?(?:(?:place|confirm|book|order|kar do|kardo|kar de|order kar do|order kardo|place kar do|confirm kar do|mangwa do|manga do)(?: (?:it|the order|my order|order|now|kar do|kardo))*)?[ ,.!]*(?:please|pls|plz|thanks|thank you|bhai|yaar|now)?[ .!]*$`);
/** Politeness and a lone "order" are not consent. */
const FILLER_ONLY = /^(?:(?:order|book|please|pls|plz|just|now|thanks|thank you|bhai|yaar|great|perfect|done)[ ,.!]*)*$/;
export function isExplicitYes(message: string): boolean {
  const s = clean(message).trim().replace(/[👍✅🙏]/gu, 'yes');
  return s.length > 0 && s.length <= 60 && !FILLER_ONLY.test(s) && YES.test(s);
}
export function isExplicitNo(message: string): boolean {
  return /^(no|nope|nah|nahi|nahin|na|mat karo|rehne do|cancel|cancel it|stop|don'?t|do not|not now|leave it|chhodo)[ ,.!]*(thanks|thank you|please|bhai|yaar|(place|order)( it| the order)?|mat karo|rehne do)?[ .!]*$/.test(clean(message).trim());
}
export const wantsCancelOrder = (message: string) => /\b(cancel|cancelled?|rehne do|radd)\b/.test(clean(message)) && !isExplicitNo(message);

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
