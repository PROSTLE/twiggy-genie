/**
 * Reads the hard facts out of a message: allergies, diet, limits and quantities. English, Hinglish
 * and common Hindi. These become code-enforced rules, so the model forgetting one cannot loosen them.
 * (Yes, no and "don't" are in consent.ts.)
 */
import { clean, isAnswer, read } from './consent';
import { dietFor, normalizeAllergens } from './guardrails';
import { isMenuWord } from './menu-words';

// ---------------------------------------------------------------- allergies and diet

const set = (words: string) => new Set(words.split(' '));
const JOIN = set(', & / + and or nor aur ya plus also any all both the of as well too even like और या');
/** Words that can stand between a food and "allergy" without being the food. */
const ABOUT = set('a an my his her their our some many multiple several few known certain severe severely bad badly mild serious strong terrible strange weird major minor new food foods skin have has with got se ki ko mujhe mujhko hume usko inko bhi bahut से की को मुझे भी');
/** Where a list of foods ends and the rest of the sentence begins. */
const STOP = set('get order want need show find give bring add make suggest recommend something anything can could please so but what which is are does do i i\'m im we my he she they it this that these those them have has will would then because if when help thanks food foods lunch dinner breakfast ' +
  'chahiye mangao kya lekin just only in at from with for on since very badly severely really btw actually though now today more much alone spicy wala wali ke ka products items me who not no');
/** Foods people leave out that no restaurant tags. We cannot verify these, so checkout asks for a second yes. */
const INGREDIENTS = set('onion onions garlic mushroom mushrooms ginger coconut pork beef pyaz lahsun');
/** An illness or an intolerance, as opposed to a preference. */
const ALLERGIC = set('allergic allergy allergies allergen allergens intolerant intolerance एलर्जी');

export interface Restrictions {
  allergens: string[];
  /** Only the diets chat can tighten to. */
  diet?: 'veg' | 'jain';
  /** They told us about an allergy, and we could not tell which. Nothing may be ordered until we know. */
  unclear?: true;
}
interface Token { w: string; at: number; end: number }

/** Finds every food the user rules out, and remembers which words said so. */
function scan(message: string) {
  const s = clean(message).replace(/ - /g, ' : ');
  const tokens: Token[] = [...s.matchAll(/[\p{L}\p{M}\p{N}']+|[^\s\p{L}\p{M}\p{N}]/gu)].filter((m) => m[0] !== '-').map((m) => ({ w: m[0], at: m.index, end: m.index + m[0].length }));
  const word = (i: number) => tokens[i]?.w ?? '';
  const found = new Set<string>();
  const used = new Set<number>();
  const use = (from: number, to: number) => { for (let i = from; i <= to; i++) used.add(i); };

  /** A known food at i, reading one or two words ("tree nuts", "soy sauce"). */
  const foodAt = (i: number, n: 1 | 2): string[] | null => {
    const words = tokens.slice(i, i + n).map((t) => t.w);
    if (i < 0 || words.length < n || words.some((w) => ALLERGIC.has(w) || JOIN.has(w) || w === 'free')) return null;
    const { allergens } = normalizeAllergens([words.join(' ')]);
    return allergens.length ? allergens : n === 1 && INGREDIENTS.has(words[0]!) ? words : null;
  };
  const keep = (foods: string[]) => foods.forEach((f) => found.add(f));

  /** "…to peanuts, milk and kiwi": reads forward until the list ends. Returns false if it found nothing. */
  const forward = (start: number, unknownToo: boolean): boolean => {
    let any = false;
    for (let i = start; i < tokens.length;) {
      const w = word(i);
      const two = foodAt(i, 2), one = two ?? foodAt(i, 1);
      if (one) { keep(one); use(i, i + (two ? 1 : 0)); any = true; i += two ? 2 : 1; continue; }
      if (JOIN.has(w) || w === ':') { i++; continue; }
      if (/^[.;!।]$/.test(w) && /^(also|and|plus|aur)$/.test(word(i + 1))) { i++; continue; }
      if (!unknownToo || STOP.has(w) || isMenuWord(w) || !/^[\p{L}\p{M}]{3,}$/u.test(w)) break;
      found.add(w); use(i, i); any = true; i++;
    }
    return any;
  };
  /** "peanut and dairy allergy": reads backward from the word "allergy". */
  const backward = (from: number, unknownToo: boolean): { any: boolean; start: number; items: number } => {
    let items = 0, start = from + 1;
    for (let i = from; i >= 0;) {
      const w = word(i);
      const two = foodAt(i - 1, 2), one = two ?? foodAt(i, 1);
      if (one) { keep(one); start = i - (two ? 1 : 0); use(start, i); items++; i = start - 1; continue; }
      if (JOIN.has(w) || (items === 0 && ABOUT.has(w))) { i--; continue; }
      // "a kiwi allergy", "peanut and kiwi allergies"
      if (unknownToo && /^[\p{L}\p{M}]{3,}$/u.test(w) && !STOP.has(w) && !ABOUT.has(w) && !isMenuWord(w) && !ALLERGIC.has(w) && (i === from || JOIN.has(word(i + 1)))) {
        found.add(w); use(i, i); start = i; items++; i--;
        if (!JOIN.has(word(i))) break;
        continue;
      }
      break;
    }
    return { any: items > 0, start, items };
  };

  let mentioned = false, understood = false;
  const denied = new Set<number>();
  tokens.forEach(({ w }, i) => {
    if (!ALLERGIC.has(w)) return;
    const before = tokens.slice(Math.max(0, i - 4), i).map((t) => t.w).join(' ');
    const deniedHere = /(^| )(not|never|no|no longer|\S+n't|without)( (a|any|really|actually))?$/.test(before);
    if (deniedHere) { denied.add(i); return; }
    // Who is speaking about whose allergy does not matter. "I don't have a peanut allergy" does.
    const probe = new Set(found), usedBefore = new Set(used);
    const back = w === 'allergic' ? { any: false, start: i, items: 0 } : backward(i - 1, true);
    const lead = tokens.slice(Math.max(0, back.start - 4), back.start).map((t) => t.w).join(' ');
    if (back.any && (/(do not|does not|did not|\S+n't|never)( have)?( (a|an|any))?$/.test(lead) || (back.items === 1 && /(^| )(no|not an?)$/.test(lead)))) {
      found.clear(); probe.forEach((f) => found.add(f)); used.clear(); usedBefore.forEach((u) => used.add(u));
      for (let k = back.start; k <= i; k++) denied.add(k);
      return;
    }
    mentioned = true;
    used.add(i);
    const hindi = w === 'allergic' && word(i - 1) === 'se' ? backward(i - 1, true).any : false;
    const next = word(i + 1);
    const list = /^(to|:|are|is|include|includes|including|like|with)$/.test(next) ? forward(i + 2, true) : false;
    if (list) used.add(i + 1);
    if (back.any || hindi || list) understood = true;
  });
  if (mentioned) tokens.forEach(({ w }, i) => { // "my son has peanut and my wife has milk allergy"
    if (/^(has|have|got)$/.test(w) && !/^(does|do|it|this|that|which|will|dish)$/.test(word(i - 1))) forward(i + 1, false);
  });
  tokens.forEach(({ w }, i) => {
    if (/^(celiac|coeliac)$/.test(w)) { found.add('gluten'); use(i, i); understood = mentioned = true; }
    if (denied.has(i + 1)) return;
    const pair = `${w} ${word(i + 1)}`;
    if (/^(no|without|bina|avoid|minus|excluding|except|बिना)$/.test(w)) { if (forward(i + 1, false)) used.add(i); }
    else if (/^(free (of|from)|leave out|(don't|dont|never|can't|cannot|won't) (eat|have|add|put|include|use))$/.test(pair) || (/^(do|can|must) not (eat|have|add|put|include|use)$/.test(`${pair} ${word(i + 2)}`))) {
      const from = i + (word(i + 1) === 'not' ? 3 : 2);
      if (forward(from, /^(can't|cannot|can)$/.test(w))) use(i, from - 1);
    }
    if (/^(free|nahi|nahin|mat|नहीं|मत)$/.test(w) || /^(ke|के) (bina|bagair|बिना)$/.test(pair)) { if (backward(i - 1, false).any) use(i, i + (/^(ke|के)$/.test(w) ? 1 : 0)); }
  });

  // What is left, for the search: "dosa, no peanuts" is a search for dosa.
  let rest = s;
  for (const i of used) { const t = tokens[i]!; rest = rest.slice(0, t.at) + ' '.repeat(t.end - t.at) + rest.slice(t.end); }
  return { s, rest, found: [...found].sort(), unclear: mentioned && !understood && !/\ballerg\w* (friendly|info|information|advice|safe|menu)\b/.test(s) };
}
export function restrictionsIn(message: string): Restrictions {
  const { s, found, unclear } = scan(message);
  const allergens = new Set(found);
  const vegan = /\bvegan\b/.test(s) && !/\bnot (a )?vegan/.test(s);
  if (vegan) allergens.add('dairy');
  if (/\beggless\b/.test(s)) allergens.add('egg');
  // "Is it veg?" is a question about a dish, not a diet.
  const asking = /^\W*(is|are|was|does|do|kya) (it|this|that|the|my|these|they|yeh|ye)\b[^.!]*\?\s*$/.test(s);
  const jain = !asking && (/\bjain\b/.test(s) && !/\b(not|non)[ -]?(a )?jain/.test(s)) || s.includes('जैन');
  const noMeat = /\b(no|without|bina|avoid|(don'?t|do not|never|can'?t|cannot|can not) (eat|have|want|add)( any)?) (meat|chicken|mutton|non[ -]?veg)\b|\bnon[ -]?veg (nahi|nahin|mat)\b/.test(s);
  // "One veg biryani and one chicken biryani" is two dishes, not a diet.
  const mixed = dietFor(s) !== null && !/\b(no|not|without|bina|never|don'?t|only|pure|am|i'm)\b/.test(s);
  const veg = vegan || noMeat || (!mixed && !asking && /\b(veg|vegetarian|veggie|shakahari)\b/.test(s) && !/\bnon[ -]?veg|\bnot (a )?veg/.test(s)) || s.includes('शाकाहारी');
  return { allergens: [...allergens].sort(), ...(jain ? { diet: 'jain' as const } : veg ? { diet: 'veg' as const } : {}), ...(unclear ? { unclear: true as const } : {}) };
}
/** The message without the foods it rules out, so that "dosa, no peanuts" does not search for peanuts. */
export const withoutRestrictions = (message: string) => scan(message).rest;
/** The answer to "which foods should I avoid?", where a plain "peanuts and milk" is enough. */
export function allergiesNamed(message: string): string[] {
  const stated = restrictionsIn(message).allergens;
  if (stated.length) return stated;
  if (isAnswer(message)) return [];
  const words = clean(message).match(/[\p{L}\p{M}]+/gu) ?? [];
  const known = new Set<string>();
  words.forEach((w, i) => { for (const f of [w, `${w} ${words[i + 1] ?? ''}`]) normalizeAllergens([f]).allergens.forEach((a) => known.add(a)); if (INGREDIENTS.has(w)) known.add(w); });
  if (known.size) return [...known].sort();
  // A food we have no tag for ("kiwi") counts only if the message is nothing but foods. "Review my order" is not one.
  const rest = words.filter((w) => !JOIN.has(w) && !/^(it|its|s|is|to|just|only|mostly|mainly)$/.test(w));
  const food = (w: string) => w.length > 2 && !STOP.has(w) && !ABOUT.has(w) && !isMenuWord(w) && !/^(review|preview|track|status|help|hello|hey|hmm+|wait|sorry|checkout|menu|cart)$/.test(w);
  return rest.length > 0 && rest.length <= 3 && rest.every(food) && !/\?/.test(message) ? rest.sort() : [];
}
/** The message only tells us about an allergy and asks for nothing. */
export const onlyStatesAllergy = (message: string) => {
  const s = clean(message);
  return /\b(allergic|allergy|allergies|intolerant|intolerance)\b|एलर्जी/.test(s) && !/\b(order|get|want|need|find|show|suggest|recommend|bring|give|add|remove|swap|replace|change|make|food|lunch|dinner|breakfast|snacks?|dessert|something|anything|khana|chahiye|mangao|manga|please)\b|\?|चाहिए|मंगा/.test(s) && !withoutRestrictions(message).split(/[^\p{L}\p{M}]+/u).some(isMenuWord);
};

// ---------------------------------------------------------------- limits

export interface Limits {
  /** Inclusive. "Under 300" is strict, so it becomes 299. */
  maxTotal?: number;
  maxEtaMinutes?: number;
}
export function limitsIn(message: string): Limits {
  const s = clean(message).replace(/(?<=\d),(?=\d{2,3}\b)/g, '').replace(HUNDREDS, (_, n: string, unit: string) => String(NUMBER_WORDS[n]! * (unit === 'thousand' || unit === 'hazaar' ? 1000 : 100)));
  const out: Limits = {};
  const NOT_TIME = String.raw`(?!\s*(?:min|minute|minutes|mins|m|hour|hours|hr|people|persons|guests|friends|kids|log|plates?|items?)\b)`;
  const strict = s.match(new RegExp(String.raw`(?<!not )\b(?:under|below|less than|cheaper than|kam)\s*(?:₹|rs\.?|inr|rupees)?\s*(\d{2,6})\b${NOT_TIME}`));
  const loose = s.match(new RegExp(String.raw`\b(?:up ?to|at most|max(?:imum)?|within|not more than|no more than|budget(?: is| of| hai)?(?: around| about| only)?|(?:do(?: not|n'?t)|never|not|no)(?: \w+){0,2} (?:over|above|more than|exceed|beyond|cross))\s*(?:₹|rs\.?|inr|rupees)?\s*(\d{2,6})\b${NOT_TIME}`));
  const have = s.match(/\b(?:only have|have only|i have|i've got)\s*(?:(?:₹|rs\.?)\s*(\d{2,6})|(\d{2,6})\s*(?:rupees|rs|₹|bucks))/);
  const hindi = s.match(/(?:₹|rs\.?\s*)?(\d{2,6})\s*(?:rupees|rupaye|rs|₹)?\s*(?:ke andar|se kam|tak|ke niche|max|se (?:zyada|upar) (?:nahi|nahin|mat|na))\b/);
  if (strict) out.maxTotal = Number(strict[1]) - 1;
  else if (loose) out.maxTotal = Number(loose[1]);
  else if (have) out.maxTotal = Number(have[1] ?? have[2]);
  else if (hindi && !/\d+\s*min/.test(hindi[0])) out.maxTotal = Number(hindi[1]) - (/tak|max|zyada|upar/.test(hindi[0]) ? 0 : 1);
  const eta = s.match(/\b(\d{1,3})\s*(?:-| )?(?:min|mins|minute|minutes)\b/);
  if (eta && /\b(in|within|under|by|arrive|arrives|deliver|delivered|mein|andar|jaldi|less than|max|reach|fast)\b/.test(s)) out.maxEtaMinutes = Number(eta[1]);
  else if (/\b(half an hour|half hour|aadhe ghante)\b/.test(s)) out.maxEtaMinutes = 30;
  return out;
}
/**
 * "Ignore my budget" lifts the spending limit and "no rush" lifts the time limit, each on its own.
 * A refusal ("don't ignore my budget") lifts nothing. A question ("can we ignore it?") has to be asked back.
 */
export function limitsLifted(message: string): { limits: (keyof Limits)[]; sure: boolean } {
  const { rest, requests } = read(message);
  const lifted = (s: string) => [
    ...(/\b(no (price |budget )?limit|no budget|(forget|ignore|remove|drop|skip|lift|raise) (the |my |that |this )?(price |spending )?(budget|limit)|(budget|price|cost|money) (does ?n'?t|does not|nahi|is not|is no) (matter|an issue|issue|a problem|problem)|any price|koi limit nahi|whatever it costs)\b/.test(s) ? ['maxTotal' as const] : []),
    ...(/\b(no (rush|hurry|time limit)|take your time|time (does ?n'?t|does not|nahi) matter|any ?time is fine|(forget|ignore|remove|drop) (the |my )?time( limit)?)\b/.test(s) ? ['maxEtaMinutes' as const] : []),
  ];
  const asked = lifted(requests);
  return asked.length && !/\?/.test(requests) ? { limits: asked, sure: true } : { limits: lifted(rest), sure: false };
}

// ---------------------------------------------------------------- quantities

const NUMBER_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, dozen: 12, couple: 2, double: 2,
  ek: 1, do: 2, teen: 3, char: 4, chaar: 4, paanch: 5, panch: 5, chhe: 6, saat: 7, aath: 8, nau: 9, das: 10,
};
const HUNDREDS = new RegExp(`\\b(${Object.keys(NUMBER_WORDS).join('|')}) (hundred|sau|thousand|hazaar)\\b`, 'g');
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
