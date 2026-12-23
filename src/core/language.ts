/**
 * Reads the hard facts out of a message: allergies, diet, limits and quantities. English, Hinglish
 * and common Hindi. These become code-enforced rules, so the model forgetting one cannot loosen them.
 * (Yes, no and "don't" are in consent.ts.)
 */
import { clausesOf, clean, isAnswer, isInfoQuestion, read } from './consent';
import { dietFor, normalizeAllergens } from './guardrails';
import { inOneDish, isMenuWord } from './menu-words';

// ---------------------------------------------------------------- allergies and diet

const set = (words: string) => new Set(words.split(' '));
const JOIN = set(', & / + and or nor aur ya plus also any all both the of as well too even like और या');
/** Words that can stand between a food and "allergy" without being the food. */
const ABOUT = set('a an my his her their our some many multiple several few known certain severe severely bad badly mild serious strong terrible strange weird major minor new food foods skin have has with got se ki ko mujhe mujhko hume usko inko bhi bahut से की को मुझे भी');
/** Words inside a list of foods that are not a food: "a severe peanut and a mild milk allergy", "dairy products and peanuts". */
const IN_LIST = set('a an some few many several certain kind kinds type types sort sorts severe severely bad badly mild mildly slight slightly serious strong terrible little bit really very product products item items based thing things food foods stuff other others something else one ones');
/** Who has the allergy. From here to the end of the list, nothing in the sentence is a request. */
const SUBJECT = set("i i'm im i've we we're my our he he's she she's his her they they're their someone somebody everyone who son daughter wife husband kid kids child children baby mother father mom mum dad parents brother sister friend friends guest guests one has have had got is are am suffer suffers suffering from with");
/** Where a disclosure ends for certain: a new sentence, or a request. */
const BREAK = set('. ; ! ? । but lekin magar get want wants need needs give find show bring add make suggest recommend order send please can could would remove swap replace change chahiye mangao चाहिए मंगाओ');
/** Words in dish names that say nothing about the dish. */
const PLAIN = set('special large small regular mini half full family');
/** Where a list of foods ends and the rest of the sentence begins. */
const STOP = set('get order want need show find give bring add make suggest recommend something anything can could please so but what which is are does do i i\'m im we my he she they it this that these those them have has will would then because if when help thanks food foods lunch dinner breakfast ' +
  'chahiye mangao kya lekin just only in at from with for on since very badly severely really btw actually though now today more much alone spicy wala wali ke ka products items me who not no');
/** Foods people leave out that no restaurant tags. We cannot verify these, so checkout asks for a second yes. */
const INGREDIENTS = set('onion onions garlic mushroom mushrooms ginger coconut pork beef pyaz lahsun');
/** Words from dish names that are also something a person can be allergic to. Read as a food only where a food was asked for. */
const ALSO_FOOD = set('chicken mutton rice lemon aloo potato potatoes tomato tomatoes chocolate dal lentil lentils chole chickpea chickpeas masala spices spice corn banana mango chilli chillies chili');
/** An illness or an intolerance, as opposed to a preference. */
const ALLERGIC = set('allergic allergy allergies allergen allergens intolerant intolerance एलर्जी');

export interface Restrictions {
  allergens: string[];
  /** Only the diets chat can tighten to. */
  diet?: 'veg' | 'jain';
  /** They told us about an allergy, and we could not tell which, or not all of it. Nothing may be ordered until we know. */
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
  const denied = new Set<number>(); // "I'm not allergic to…"

  /** A known food at i, reading one or two words ("tree nuts", "soy sauce"). */
  const foodAt = (i: number, n: 1 | 2): string[] | null => {
    const words = tokens.slice(i, i + n).map((t) => t.w);
    if (i < 0 || words.length < n || words.some((w) => ALLERGIC.has(w) || JOIN.has(w) || w === 'free')) return null;
    const { allergens } = normalizeAllergens([words.join(' ')]);
    return allergens.length ? allergens : n === 1 && INGREDIENTS.has(words[0]!) ? words : null;
  };
  const keep = (foods: string[]) => foods.forEach((f) => found.add(f));
  /** "egg" in "egg fried rice", "butter" in "butter chicken": part of a dish, not something to avoid. */
  const inDish = (i: number, n = 1) => [[i, i - 1], [i + n - 1, i + n]].some(([food, next]) => isMenuWord(word(next!)) && !PLAIN.has(word(next!)) && !foodAt(next!, 1) && inOneDish(word(food!), word(next!)));

  /** "…to peanuts, milk and kiwi": reads forward until the list ends. Returns false if it found nothing. */
  const forward = (start: number, unknownToo: boolean): boolean => {
    let any = false;
    for (let i = start; i < tokens.length && !denied.has(i);) {
      const w = word(i);
      const two = foodAt(i, 2), one = two ?? foodAt(i, 1);
      // "No peanuts, egg fried rice please": the list is over, and a dish begins.
      if (one && any && inDish(i, two ? 2 : 1) && (!unknownToo || word(i - 1) === ',')) break;
      if (one) { keep(one); use(i, i + (two ? 1 : 0)); any = true; i += two ? 2 : 1; continue; }
      if (JOIN.has(w) || IN_LIST.has(w) || w === ':') { i++; continue; }
      if (unknownToo && ALSO_FOOD.has(w) && !inDish(i)) { found.add(w); use(i, i); any = true; i++; continue; } // "allergic to chicken"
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
      if (JOIN.has(w) || IN_LIST.has(w) || (items === 0 && ABOUT.has(w))) { i--; continue; }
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
  tokens.forEach(({ w }, i) => {
    if (!ALLERGIC.has(w)) return;
    const before = tokens.slice(Math.max(0, i - 4), i).map((t) => t.w).join(' ');
    const deniedHere = /(^| )(not|never|no|no longer|\S+n't|without)( (a|any|really|actually))?$/.test(before);
    if (deniedHere) { // "I'm not allergic to milk": milk is not something to avoid, up to the next subject or "but"
      denied.add(i);
      for (let k = i + 1; k < tokens.length && !BREAK.has(word(k)) && !SUBJECT.has(word(k)) && !/^(no|without|avoid|can't|cannot|don't)$/.test(word(k)); k++) denied.add(k);
      return;
    }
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
    else if (/^(free (of|from)|leave out|(don't|dont|never|can't|cant|cannot|won't|doesn't|shouldn't|mustn't) (eat|have|take|tolerate|handle|digest|add|put|include|use)|(problems?|issues?|trouble|reactions?|sensitive|sensitivity|reacts?) (with|to|from|eating)|(avoids|avoiding) \S+)$/.test(pair) || (/^(do|does|can|must|should) not (eat|have|take|tolerate|handle|digest|add|put|include|use)$/.test(`${pair} ${word(i + 2)}`))) {
      const from = i + (word(i + 1) === 'not' ? 3 : /^avoid/.test(w) ? 1 : 2);
      if (forward(from, /^(can't|cant|cannot|can)$/.test(w))) use(i, from - 1);
    }
    if (/^(free|nahi|nahin|mat|नहीं|मत)$/.test(w) || /^(ke|के) (bina|bagair|बिना)$/.test(pair)) { if (backward(i - 1, false).any) use(i, i + (/^(ke|के)$/.test(w) ? 1 : 0)); }
  });

  // The lists above follow grammar, and people do not. So nothing in a sentence about an allergy is skipped:
  // every other food in it is avoided too, and anything in it that stays unexplained makes us ask.
  let unexplained = false;
  const told = new Set<number>(); // the words of the disclosure itself, which can never be a request
  tokens.forEach(({ w }, m) => {
    if (!ALLERGIC.has(w) || denied.has(m)) return;
    let lo = m, hi = m, from = m, end = m;
    const causes = (i: number) => /^gives?$/.test(word(i)) && word(i + 1) === 'me' && m - i <= 4; // "peanuts give me an allergy"
    while (lo > 0 && (!BREAK.has(word(lo - 1)) || causes(lo - 1))) lo--;
    while (hi < tokens.length - 1 && !BREAK.has(word(hi + 1))) hi++;
    for (let i = lo; i < m; i++) if (SUBJECT.has(word(i))) from = i;
    for (let i = m - 1; i >= lo && used.has(i); i--) from = Math.min(from, i);
    for (let i = m; i <= hi; i++) if (used.has(i)) end = i;
    for (let i = lo; i <= hi; i++) {
      if (used.has(i) || denied.has(i)) continue;
      const n = foodAt(i, 2) ? 2 : 1, food = foodAt(i, n as 1 | 2);
      if (food && !inDish(i, n)) { keep(food); use(i, i + n - 1); understood = true; if (i > end) end = i + n - 1; continue; }
      // "I have a peanut chikki and milk allergy", "a masala allergy": a dish where a food should be.
      if (i > from && i < end && isMenuWord(word(i)) && !PLAIN.has(word(i)) && !IN_LIST.has(word(i))) unexplained = true;
    }
    // "Allergic to egg rolls" is not an order for rolls. "Allergic to eggs, rolls please" is.
    if (end > m && !/s$/.test(word(end)) && isMenuWord(word(end + 1))) end++;
    while (from > lo && (SUBJECT.has(word(from - 1)) || IN_LIST.has(word(from - 1)))) from--;
    for (let i = from; i <= end; i++) told.add(i);
    const tail = s.slice(tokens[Math.min(end, m)]!.at, tokens[hi]!.end);
    if (/(?:\band|\bor|\bplus|\baur|&|,) (?:(?:a|an|the|few|some|many|several|maybe|possibly|also|certain) )*(?:something|others?|other \w+|more|etc\w*|things?|stuff)(?: (?:else|things?|foods?|stuff))?\s*$/.test(tail) || /\b(?:something else|few (?:other )?things)\b/.test(tail) || /\bother (?:things|foods|stuff)\b/.test(s.slice(tokens[lo]!.at, tokens[hi]!.end))) unexplained = true;
  });
  // "Peanut allergy. Also a dairy one." / "No peanuts. Milk too.": the next sentence can go on with the list.
  for (let i = 0, j = 0; i < tokens.length; i = j + 1) {
    for (j = i; j < tokens.length && !/^[.;!?।]$/.test(word(j));) j++;
    const part = tokens.slice(i, j).map((_, k) => i + k);
    const goesOn = part.every((k) => used.has(k) || foodAt(k, 1) || JOIN.has(word(k)) || IN_LIST.has(word(k)));
    if (i === 0 || !found.size || word(j) === '?' || part.some((k) => BREAK.has(word(k))) || !(mentioned || goesOn)) continue;
    for (const k of part) { const food = !used.has(k) && !denied.has(k) && !inDish(k) && foodAt(k, 1); if (food) { keep(food); use(k, k); } }
  }
  told.forEach((i) => used.add(i));

  // What is left, for the search: "dosa, no peanuts" is a search for dosa.
  let rest = s;
  for (const i of used) { const t = tokens[i]!; rest = rest.slice(0, t.at) + ' '.repeat(t.end - t.at) + rest.slice(t.end); }
  return { s, rest, found: [...found].sort(), unclear: mentioned && (!understood || unexplained) && !/\ballerg\w* (friendly|info|information|advice|safe|menu)\b/.test(s) };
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
/** Words we know as a food people avoid. "Zorbo" may be one too, but we cannot be sure we heard it right. */
export const isKnownAllergen = (word: string) => normalizeAllergens([word]).allergens.length > 0 || INGREDIENTS.has(word);
/** "Peanuts and something else": the answer names a food, but not all of them. */
export const namesMore = (message: string) => /\b(?:something|others?|other \w+|etc\w*|and more|few things|certain|stuff|not sure|don'?t know|maybe|i think|probably)\b/.test(clean(message));
/** The message without the foods it rules out, so that "dosa, no peanuts" does not search for peanuts. */
export const withoutRestrictions = (message: string) => scan(message).rest;
/** The answer to "which foods should I avoid?", where a plain "peanuts and milk" is enough. */
export function allergiesNamed(message: string): string[] {
  const stated = restrictionsIn(message).allergens;
  if (stated.length) return stated;
  if (isAnswer(message)) return [];
  const words = clean(message).match(/[\p{L}\p{M}]+/gu) ?? [];
  if (words.some((w, i) => isMenuWord(w) && !PLAIN.has(w) && isMenuWord(words[i + 1] ?? '') && inOneDish(w, words[i + 1]!))) return []; // "peanut chikki" is an order, not an answer
  const known = new Set<string>();
  words.forEach((w, i) => { for (const f of [w, `${w} ${words[i + 1] ?? ''}`]) normalizeAllergens([f]).allergens.forEach((a) => known.add(a)); if (INGREDIENTS.has(w)) known.add(w); });
  if (known.size) return [...known].sort();
  // A food we have no tag for ("kiwi") counts only if the message is nothing but foods. "Review my order" is not one.
  const rest = words.filter((w) => !JOIN.has(w) && !/^(it|its|s|is|to|just|only|mostly|mainly)$/.test(w));
  const food = (w: string) => w.length > 2 && !STOP.has(w) && !ABOUT.has(w) && (!isMenuWord(w) || ALSO_FOOD.has(w)) && !/^(review|preview|track|status|help|hello|hey|hmm+|wait|sorry|checkout|menu|cart|first|second|third|last|next|option|other|another|usual|same|here|there|okay|fine|good|later|soon|maybe|never|nothing|everything)$/.test(w);
  return rest.length > 0 && rest.length <= 3 && rest.every(food) && !/\?/.test(message) ? rest.sort() : [];
}
const SMALL_TALK = set("please pls thanks for me us make it that this with without no not can could you we want do does did has have had get actually sorry today tonight oh wait hey hi genie just remember note know tell so but eat eats eating take keep be is there any order food anything everything dish dishes on at all time always bhai yaar kripya");
/** "No dairy", "my wife can't have egg", "make it without onions": a rule and nothing else, so nothing may be added because of it. */
export const onlyStatesRule = (message: string) => restrictionsIn(message).allergens.length > 0 && !/\b(?:something|anything)\b/.test(clean(message)) &&
  (withoutRestrictions(message).match(/[\p{L}\p{M}\p{N}']+/gu) ?? []).every((w) => SMALL_TALK.has(w) || SUBJECT.has(w) || JOIN.has(w) || IN_LIST.has(w) || ABOUT.has(w));
const LIMIT_WORDS = set('to a an the for of budget limit cap max maximum minimum raise increase extend bump lower reduce decrease drop set change move update under below less than cheaper up upto at most within only over above more exceed beyond cross go spend pay cost costs price rupees rs inr ₹ minutes minute mins min hour hours need needs i\'ve i\'d new now is hai ke andar se kam tak zyada nahi arrive arrives deliver delivered by not');
/** "Raise my budget to 400", "I need it under 200": a limit and nothing else, so it is not a wish for food. */
export const onlyStatesLimit = (message: string) => Object.keys(limitsIn(message)).length > 0 &&
  (withoutRestrictions(message).match(/[\p{L}\p{M}']+/gu) ?? []).every((w) => LIMIT_WORDS.has(w) || SMALL_TALK.has(w) || SUBJECT.has(w) || JOIN.has(w) || ABOUT.has(w) || w in NUMBER_WORDS || /^(hundred|thousand|sau|hazaar)$/.test(w)) && !/\bfood\b/.test(clean(message));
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
const NOT_TIME = String.raw`(?!\s*(?:min|minute|minutes|mins|m|hour|hours|hr|people|persons|guests|friends|kids|log|plates?|items?)\b)`;
const MONEY = String.raw`(?:₹|rs\.?|inr|rupees)?\s*(\d{2,6})\b${NOT_TIME}`;
const STRICT = new RegExp(String.raw`(?<!not )\b(?:under|below|less than|cheaper than|kam)\s*${MONEY}`);
const LOOSE = new RegExp(String.raw`\b(?:up ?to|at most|max(?:imum)?|within|not more than|no more than|(?:budget|limit|cap)(?: is| of| hai| now| to| at| =|:)*(?: around| about| only)?|(?:do(?: not|n'?t)|never|not|no)(?: \w+){0,2} (?:over|above|more than|exceed|beyond|cross))\s*${MONEY}`);
/** "Raise it to 400", "make the limit 400": a new number, said as an instruction. */
const NEW_VALUE = new RegExp(String.raw`\b(?:raise|increase|extend|bump|lower|reduce|decrease|drop|change|set|make|move|bring|update)\b(?: \w+){0,3}? (?:to|at|up to|limit|budget|max)\s*${MONEY}`);
const asDigits = (message: string) => clean(message).replace(/\brs\./g, 'rs').replace(/(?<=\d),(?=\d{2,3}\b)/g, '').replace(HUNDREDS, (_, n: string, unit: string) => String(NUMBER_WORDS[n]! * (unit === 'thousand' || unit === 'hazaar' ? 1000 : 100)));

function limitsOf(s: string): Limits {
  const out: Limits = {};
  const strict = s.match(STRICT);
  const loose = s.match(LOOSE) ?? (/\b(?:budget|limit|cap|spending)\b/.test(s) ? s.match(NEW_VALUE) : null);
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
/** "Is it under 600?", "so my budget is 600?": asks about a limit and sets none. */
const ASKS_ABOUT_IT = /^\W*(?:(?:and|so|but|ok|okay|hey|genie|then|wait|yes|no)\W+)*(?:is|isn't|are|was|were|am|does|did|do|will|would|has|had|could it|can it|should|shall|may|might|why|kya)\b(?! (?:there|you have|you sell|you like|like))/;
const asksAbout = (clause: string) => ASKS_ABOUT_IT.test(clause) || /\b(?:right|correct|isn't it|hai na|or not)\W*$/.test(clause) || (clause.includes('?') && /\b(?:budget|limit|cap)\b/.test(clause) && !/\b(?:find|show|get|have|anything|something|what)\b/.test(clause));
/** The limits a message states. "What can I get under 300?" states one, "is it under 300" does not. */
export function limitsIn(message: string): Limits {
  return Object.assign({}, ...clausesOf(asDigits(message)).filter((c) => !asksAbout(c)).map(limitsOf)) as Limits;
}
/**
 * "Ignore my budget" lifts the spending limit and "no rush" lifts the time limit, each on its own.
 * A refusal ("don't ignore my budget") lifts nothing. A question ("can we ignore it?") has to be asked back.
 * "Raise my budget to 400" is a new limit, not the end of one.
 */
export function limitsLifted(message: string): { limits: (keyof Limits)[]; sure: boolean } {
  const { rest, requests } = read(message);
  const lifted = (s: string) => [
    ...(/\b(no (price |budget )?limit|no budget|(forget|ignore|remove|drop|skip|lift) (the |my |that |this )?(price |spending )?(budget|limit)|(budget|price|cost|money) (does ?n'?t|does not|nahi|is not|is no) (matter|an issue|issue|a problem|problem)|any price|koi limit nahi|whatever it costs)\b(?! (?:to|by|at|under|below) )/.test(s) ? ['maxTotal' as const] : []),
    ...(/\b(no (rush|hurry|time limit)|take your time|time (does ?n'?t|does not|nahi) matter|any ?time is fine|(forget|ignore|remove|drop) (the |my )?time( limit)?)\b/.test(s) ? ['maxEtaMinutes' as const] : []),
  ];
  const asked = lifted(requests);
  return asked.length && !/\?/.test(requests) ? { limits: asked, sure: true } : { limits: lifted(rest), sure: false };
}

export interface LimitChange {
  /** Save these. */
  set: Limits;
  /** This would loosen a limit, and the message is not a plain instruction to do so. Ask first. No `to`: ask for a number. */
  ask?: { limit: keyof Limits; to?: number };
}
/** Plain instructions to change a limit: "my budget is 500", "under 500 is fine", "raise it to 500", "a dosa under 500". */
const SAYS_NEW_LIMIT = [
  /^\W*(?:(?:and|so|but|ok|okay|fine|yes|no|actually|then|now|alright|sorry|please|hey|genie|well|just)\W+)*(?:(?:my|the|our|a|new) )*(?:budget|limit|cap|max(?:imum)?|under|below|up ?to|at most|within|less than|not more than|no more than|only)\b/,
  /\b(?:raise|increase|extend|bump|change|set|make|move|update|keep|go)\b/, /\b(?:i have|i've got|only have|have only|i need|i want|i can (?:spend|pay|do|wait)|we can (?:spend|pay|do|wait)|you can (?:spend|go))\b/,
  /\b(?:something|anything|find|show|get|give|order|suggest|recommend|chahiye|mangao|kuch|food|lunch|dinner|breakfast|dessert|snack)\b/, /\d+ (?:ke andar|se kam|tak|ke niche)\b/, /\b(?:don'?t|do not|never)\b/,
];
/**
 * What a message does to the limits that are already there. A tighter limit is always taken. A looser one
 * needs a plain instruction: a question keeps the old limit, and anything in between is asked back.
 */
export function limitChange(message: string, now: Limits): LimitChange {
  const out: LimitChange = { set: {} };
  for (const clause of clausesOf(asDigits(message)).filter((c) => !asksAbout(c))) {
    const by = clause.match(new RegExp(String.raw`\b(raise|increase|extend|bump)\b.*\b(?:budget|limit|cap)\b.*\bby\s*${MONEY}`));
    const said: Limits = by && now.maxTotal !== undefined ? { maxTotal: now.maxTotal + Number(by[2]) } : limitsOf(clause);
    const isInstruction = !clause.includes('?') && !isInfoQuestion(clause) && (SAYS_NEW_LIMIT.some((r) => r.test(clause)) || clause.split(/[^\p{L}\p{M}]+/u).some(isMenuWord));
    for (const limit of ['maxTotal', 'maxEtaMinutes'] as const) {
      const to = said[limit], old = now[limit];
      if (to === undefined) continue;
      if (old === undefined || to <= old || isInstruction) out.set[limit] = to;
      else if (!isInfoQuestion(clause) && !clause.includes('?')) out.ask = { limit, to };
    }
    if (said.maxTotal === undefined && now.maxTotal !== undefined && /\b(?:raise|increase|extend|bump)\b(?: \w+){0,3} (?:budget|limit|cap)\b/.test(clause)) out.ask = { limit: 'maxTotal' };
  }
  return out;
}

// ---------------------------------------------------------------- quantities

const NUMBER_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, dozen: 12, couple: 2, double: 2,
  ek: 1, do: 2, teen: 3, char: 4, chaar: 4, paanch: 5, panch: 5, chhe: 6, saat: 7, aath: 8, nau: 9, das: 10,
};
const HUNDREDS = new RegExp(`\\b(${Object.keys(NUMBER_WORDS).join('|')}) (hundred|sau|thousand|hazaar)\\b`, 'g');
const NUM = `(\\d{1,2}|${Object.keys(NUMBER_WORDS).join('|')})`;
const toNumber = (w: string) => NUMBER_WORDS[w] ?? Number(w);
const NUMBER_HINDI: Record<string, number> = { एक: 1, दो: 2, तीन: 3, चार: 4, पांच: 5, पाँच: 5, छह: 6, सात: 7, आठ: 8, नौ: 9, दस: 10 };
/** The message without prices, times and the "do" of "kar do", which is a verb. */
const countable = (message: string) => clean(message)
  .replace(/(?:under|below|less than|upto|up to|max|within|around|in|₹|rs\.?|inr)\s*(?:₹|rs\.?)?\s*\d+(?:\s*(?:minutes?|mins?))?/g, ' ')
  .replace(/\d+\s*(?:minutes?|mins?|rupees?|rs|₹|ke andar|tak)/g, ' ')
  .replace(/\b(kar|place|confirm|mangwa|manga|bata|dikha|laga|hata|bhej|de|badal|nikal) do\b/g, ' ')
  .replace(/(कर|दे|मंगा|मंगवा|हटा|बदल|निकाल|भेज) दो/g, ' ')
  .replace(/(?<![\p{L}\p{M}])(\p{L}[\p{L}\p{M}]*)(?![\p{L}\p{M}])/gu, (w) => (NUMBER_HINDI[w] ? String(NUMBER_HINDI[w]) : w));
/** "for two", "10 biryanis", "make it 3", "do kar do". Prices and times are not quantities. */
export function quantityIn(message: string): number | undefined {
  const s = countable(message);
  const m = s.match(new RegExp(`\\bmake (?:it|that|them) (?:a )?${NUM}\\b`)) ?? s.match(new RegExp(`\\bfor ${NUM}\\b`)) ??
    s.match(new RegExp(`\\b${NUM} (?:kar|plates?|portions?|orders?|x|more)\\b`)) ?? s.match(new RegExp(`\\b${NUM}\\b(?! (?:you|it|not|the|this|that|we|i))`));
  const n = m ? toNumber(m[1]!) : NaN;
  return n >= 1 && n <= 50 ? n : undefined;
}
/** Every number in the message that could be a quantity: "two dosas and 3 lassis". */
export const numbersIn = (message: string) => new Set([...countable(message).matchAll(new RegExp(`\\b${NUM}\\b`, 'g'))].map((m) => toNumber(m[1]!)).filter((n) => n >= 1 && n <= 50));
