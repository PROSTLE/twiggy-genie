/**
 * Which foods does this message rule out? English, Hinglish and common Hindi.
 *
 * People describe an allergy in more ways than anyone can list, so this file does not try to
 * recognise them all. It asks the question the other way round, for every food in the message that
 * is not part of a dish name ("egg fried rice"):
 *
 *   1. ruled out   the sentence is about an allergy, or says "no", "without", "can't have"...
 *   2. wanted      the sentence is a plain order, made of nothing but ordering words ("something with paneer")
 *   3. doubtful    anything else ("peanuts kill me", "I carry an EpiPen for peanuts"). Genie asks, and
 *                  nothing can be ordered until it has an answer.
 *
 * Being wrong costs one question. It never costs an allergic reaction.
 */
import { clean, isAnswer, isInfoQuestion } from './consent';
import { closestAllergen, dietFor, normalizeAllergens } from './guardrails';
import { inOneDish, isMenuWord } from './menu-words';

export const wordSet = (words: string) => new Set(words.split(' '));

// ---------------------------------------------------------------- vocabulary

export const JOIN = wordSet(', & / + and or nor aur ya plus also any all both the of as well too even like और या');
/** Words that can stand between a food and "allergy" without being the food. */
export const ABOUT = wordSet('a an my his her their our some many multiple several few known certain severe severely bad badly mild serious strong terrible strange weird major minor new food foods skin have has with got se ki ko mujhe mujhko hume usko inko bhi bahut से की को मुझे भी');
/** Words inside a list of foods that are not a food: "a severe peanut and a mild milk allergy", "dairy products and peanuts". */
const IN_LIST = wordSet('a an some few many several certain kind kinds type types sort sorts severe severely bad badly mild mildly slight slightly serious strong terrible little bit really very product products item items based thing things food foods stuff other others something else one ones ' +
  'life threatening deadly fatal extreme extremely dangerous acute chronic rare huge big real nasty unknown specific particular medical dietary childhood various another two three four multiple lots tons bunch loads crazy super highly different same usual new old known proper actual genuine everything whatever ingredient ingredients spicy outside whites white solids chunks oil powder');
/** Who has the allergy. From here to the end of the list, nothing in the sentence is a request. */
export const SUBJECT = wordSet("i i'm im i've ive we we're my our he he's she she's his her they they're their someone somebody everyone who son daughter wife husband kid kids child children baby mother father mom mum dad parents brother sister friend friends guest guests one has have had got is are am suffer suffers suffering from with");
/** A request. What follows it is wanted, unless something in front of it says no. */
const REQUEST = wordSet('get want wants need needs give find show bring add make suggest recommend order send please can could would remove swap replace change love craving chahiye mangao चाहिए मंगाओ मंगवाओ');
const CONTRAST = wordSet('but lekin magar however par');
const FULL_STOP = /^[.;!?।]$/;
/** After these, a denial is over: "not allergic to milk, only peanuts", "no allergies except peanuts". */
const EXCEPT = wordSet('only just except besides apart other than still');
/** Words in dish names that say nothing about the dish. */
const PLAIN = wordSet('special large small regular mini half full family combo');
/** Where a list of foods ends and the rest of the sentence begins. */
const STOP = wordSet('get order want need show find give bring add make suggest recommend something anything can could please so but what which is are does do i i\'m im we my he she they it this that these those them have has will would then because if when help thanks food foods lunch dinner breakfast ' +
  'chahiye mangao kya lekin just only in at from with for on since very badly severely really btw actually though now today more much alone spicy wala wali ke ka products items me who not no here there first except us half quite nahi hai to into assume yes gets check cause causes forget remember note consider');
/** Foods people leave out that no restaurant tags. We cannot verify these, so checkout asks for a second yes. */
const INGREDIENTS = wordSet('onion onions garlic mushroom mushrooms ginger coconut coconuts pork beef pyaz lahsun besan chana hing legume legumes');
/** Words from dish names that are also something a person can be allergic to. Read as a food only where a food was asked for. */
const ALSO_FOOD = wordSet('chicken mutton rice lemon aloo potato potatoes tomato tomatoes chocolate dal lentil lentils chole chickpea chickpeas masala spices spice corn banana mango chilli chillies chili');
/** "Allergic", "alergy", "anaphylaxis", "intolerant", "ऐलर्जी": an illness, as opposed to a preference, however it is spelled. */
const ILLNESS = /^(?:a+l+[aeiou]?r+[gj]\w*|allegr\w*|anaph\w+|epi-?pens?|intoll?[ea]r\w*|c(?:o)?eliac|[एऐअ]लर्?[जग][\p{L}\p{M}]*)$/u;
const isIllness = (w: string) => ILLNESS.test(w);
/** Says no to what comes after it. */
const NO = /^(?:no|not|never|without|w\/o|bina|avoid\w*|minus|excluding|except|besides|nothing|none|zero|hate\w*|dislike\w*|skip|hold|cannot|cant|dont|doesnt|isnt|mustnt|बिना|\p{L}+n't)$/u;
/** Says no to what comes just before it: "peanut mat dalna", "doodh mana hai", "peanuts not allowed". */
const NO_AFTER = /^(?:not|never|nahi|nahin|mat|na|mana|manaa|\p{L}+n't|नहीं|मत|मना)$/u;
/** What a food does to someone who should not have it. Clear enough to act on without asking. */
export const HARM = /^(?:problems?|issues?|trouble|react(?:s|ions?)?|sensitive|sick|ill|rash|hives|swell\w*|vomit\w*|die|dying|kills?|upsets?|hurts?|deadly|dangerous|poison\w*|parhez|dikkat|takleef|समस्या|परेशानी|तकलीफ|दिक्कत)$/u;
/** The only words a plain order may have besides dishes, foods and numbers. */
const ORDERING = wordSet("let's i i'd i'll i'm im we we'd we'll us me my you your he she they our want wants wanted need needs would like likes love loves craving crave feel feeling fancy get give bring send add order have has having take make show find search suggest recommend see try eat eating can could do does is are there it this that these those " +
  'what which where how much many some any a an the all both one two three four five six seven eight nine ten dozen plate plates bowl bowls piece pieces with plus extra more and or & + , : also too for to in on of from at please pls plz thanks thank you kindly just only really very so something anything dish dishes food foods item items meal lunch dinner breakfast brunch snack snacks ' +
  'dessert desserts sweet sweets spicy spice mild medium hot cold light heavy healthy cheap cheaper cheapest best top rated good great nice tasty yummy delicious fresh new popular favourite favorite usual same quick quickly fast fastest now today tonight under below less than within upto up max rs rupees inr ₹ minutes minute mins min veg vegetarian veggie nonveg non jain vegan ' +
  'chinese indian south north street seafood contain contains containing include includes based rich loaded kuch khana chahiye mangao mangwa manga do dedo lao bhejo dikhao mujhe hume ek aur bhi wala wali ka ki ke ko mein hi hello hey genie ok okay yes sure son daughter wife husband kid kids friend friends mom dad family guests people office party home then instead of swap replace change be let lets sounds maybe double single half do doing going go with along side ' +
  'naan roti rotis sandwich toast burger pizza pasta gravy kofta omelette omelet bread shake milkshake juice lassi tea coffee soup kebab kebabs wrap raita pickle papad ' +
  'एक दो तीन चाहिए मुझे हमें मंगाओ मंगवाओ मंगा दे दीजिए और भी कुछ वाला वाली का की के को');
/** "Not too spicy" is about the taste, so it rules out no food. */
const TASTE = /(?<![\p{L}])(?:not|n't|no|less|without|non)(?: \w+){0,3}? (?:spicy|spice|spices|teekha|tikha|oily|sweet|salty|sour|hot|cold|dry|heavy|expensive|costly|veg|jain)\b/gu;
const EMOJI: Record<string, string> = { '🥜': 'peanut', '🥚': 'egg', '🥛': 'milk', '🧀': 'cheese', '🦐': 'prawn', '🍤': 'prawn', '🦞': 'lobster', '🦀': 'crab', '🌰': 'nut' };

// ---------------------------------------------------------------- reading a message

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
  const s = clean(message).replace(/ - /g, ' : ').replace(/🥜|🥚|🥛|🧀|🦐|🍤|🦞|🦀|🌰/gu, (e) => ` ${EMOJI[e]} `);
  const tokens: Token[] = [...s.matchAll(/[\p{L}\p{M}\p{N}']+|[^\s\p{L}\p{M}\p{N}]/gu)].filter((m) => m[0] !== '-').map((m) => ({ w: isIllness(m[0]) ? (/ic\w?$/.test(m[0]) ? 'allergic' : 'allergy') : m[0], at: m.index, end: m.index + m[0].length }));
  tokens.forEach((t, i) => { if (t.w === 'but' && /^(?:any|every|no)thing$|^(?:food|all)$/.test(tokens[i - 1]?.w ?? '')) t.w = 'except'; }); // "anything but peanuts"
  const n = tokens.length;
  const word = (i: number) => tokens[i]?.w ?? '';
  const isAllergy = (i: number) => word(i) === 'allergy' || word(i) === 'allergic';
  const taste = new Set([...s.matchAll(TASTE)].flatMap((m) => tokens.flatMap((t, i) => (t.at >= m.index && t.end <= m.index + m[0].length ? [i] : []))));
  const saysNo = (i: number) => NO.test(word(i)) && !taste.has(i);
  const rulesOut = tokens.some((_, i) => isAllergy(i) || saysNo(i) || NO_AFTER.test(word(i)));

  const found = new Set<string>();
  const used = new Set<number>(); // words that say what is ruled out
  const denied = new Set<number>(); // "I'm not allergic to…"
  const use = (from: number, to: number) => { for (let i = from; i <= to; i++) used.add(i); };
  const keepOut = (foods: string[], from: number, to = from) => { foods.forEach((f) => found.add(f)); use(from, to); };

  /** The known food at i, one or two words long ("tree nuts", "shell fish"). Spelling is forgiven in a sentence that rules something out. */
  const foodAt = (i: number): { foods: string[]; len: number } | null => {
    for (const len of [2, 1]) {
      const words = tokens.slice(i, i + len).map((t) => t.w);
      if (i < 0 || words.length < len || words.some((w, k) => isAllergy(i + k) || JOIN.has(w) || w === 'free' || !/^[\p{L}\p{M}']+$/u.test(w))) continue;
      const { allergens } = normalizeAllergens([words.join(' ')]);
      if (allergens.length) return { foods: allergens, len };
      if (len === 2) continue;
      if (INGREDIENTS.has(words[0]!)) return { foods: words, len };
      const meant = rulesOut && !isMenuWord(words[0]!) ? closestAllergen(words[0]!) : null;
      if (meant) return { foods: normalizeAllergens([meant]).allergens, len };
    }
    return null;
  };
  /** "egg" in "egg fried rice", "butter" in "butter chicken": part of a dish, not something to avoid. */
  const inDish = (i: number, len = 1) => [[i, i - 1], [i + len - 1, i + len]].some(([food, next]) => isMenuWord(word(next!)) && !PLAIN.has(word(next!)) && !foodAt(next!) && inOneDish(word(food!), word(next!)));
  /** A word that may be the name of a food we do not know: "kiwi". */
  const maybeFood = (i: number) => /^[\p{L}\p{M}]{3,}$/u.test(word(i)) && !STOP.has(word(i)) && !ABOUT.has(word(i)) && !IN_LIST.has(word(i)) && !SUBJECT.has(word(i)) && !isMenuWord(word(i)) && !isAllergy(i) && !saysNo(i) && !denied.has(i);
  const strange = new Set<string>();

  /** "…to peanuts, milk and kiwi": reads forward until the list ends. */
  const forward = (start: number, allergy: boolean): boolean => {
    let any = false;
    for (let i = start; i < n && !denied.has(i);) {
      const food = foodAt(i);
      // "No peanuts, egg fried rice please": the list is over, and a dish begins.
      if (food && any && inDish(i, food.len) && (!allergy || word(i - 1) === ',')) break;
      if (food) { keepOut(food.foods, i, i + food.len - 1); any = true; i += food.len; continue; }
      if (JOIN.has(word(i)) || IN_LIST.has(word(i)) || word(i) === ':') { i++; continue; }
      if (allergy && ALSO_FOOD.has(word(i)) && !inDish(i)) { keepOut([word(i)], i); any = true; i++; continue; } // "allergic to chicken"
      if (FULL_STOP.test(word(i)) && /^(also|and|plus|aur)$/.test(word(i + 1))) { i++; continue; }
      if (!allergy || !maybeFood(i)) break;
      strange.add(word(i)); keepOut([word(i)], i); any = true; i++;
    }
    return any;
  };
  /** "peanut and dairy allergy": reads backward from the word "allergy". */
  const backward = (from: number, allergy: boolean): { any: boolean; start: number; items: number } => {
    let items = 0, start = from + 1;
    for (let i = from; i >= 0;) {
      const two = foodAt(i - 1), food = two?.len === 2 ? two : foodAt(i);
      if (food) { start = i - food.len + 1; keepOut(food.foods, start, i); items++; i = start - 1; continue; }
      if (JOIN.has(word(i)) || IN_LIST.has(word(i)) || (items === 0 && ABOUT.has(word(i)))) { i--; continue; }
      if (!allergy || !maybeFood(i) || !(i === from || /^(?:[,&/+]|and|or|nor|aur|ya|plus|और|या)$/.test(word(i + 1)))) break;
      strange.add(word(i)); keepOut([word(i)], i); start = i; items++; i--; // "a kiwi allergy", "peanut and kiwi allergies"
      if (!JOIN.has(word(i))) break;
    }
    return { any: items > 0, start, items };
  };

  // ---- 1. sentences about an allergy
  let mentioned = false, understood = false, unexplained = false;
  tokens.forEach((_, i) => {
    if (!isAllergy(i)) return;
    const before = tokens.slice(Math.max(0, i - 4), i).map((t) => t.w).join(' ');
    if (/(^| )(not|never|no|no longer|\S+n't|without)( (a|any|really|actually|known|other))?$/.test(before)) {
      denied.add(i); // "I'm not allergic to milk": up to the next person, "but", "only", or another no
      for (let k = i + 1; k < n && !FULL_STOP.test(word(k)) && !CONTRAST.has(word(k)) && !REQUEST.has(word(k)) && !SUBJECT.has(word(k)) && !EXCEPT.has(word(k)) && !saysNo(k); k++) denied.add(k);
      return;
    }
    const foundBefore = [...found], usedBefore = [...used], strangeBefore = [...strange];
    const back = word(i) === 'allergic' ? { any: false, start: i, items: 0 } : backward(i - 1, true);
    const lead = tokens.slice(Math.max(0, back.start - 4), back.start).map((t) => t.w).join(' ');
    if (back.any && (/(do not|does not|did not|\S+n't|never)( have)?( (a|an|any))?$/.test(lead) || (back.items === 1 && /(^| )(no|not an?)$/.test(lead) && !tokens.slice(back.start, i).some((t) => t.w === ',')))) { // "I don't have a peanut allergy"
      for (const [now, then] of [[found, foundBefore], [strange, strangeBefore]] as const) { now.clear(); then.forEach((f) => now.add(f)); }
      used.clear(); usedBefore.forEach((u) => used.add(u));
      for (let k = back.start; k <= i; k++) denied.add(k);
      return;
    }
    mentioned = true;
    used.add(i);
    const hindi = word(i) === 'allergic' && word(i - 1) === 'se' ? backward(i - 1, true).any : false;
    const list = /^(to|:|are|is|include|includes|including|like|with|from)$/.test(word(i + 1)) ? forward(i + 2, true) : false;
    if (list) used.add(i + 1);
    if (back.any || hindi || list) understood = true;
    if (/^co?eliac/.test(s.slice(tokens[i]!.at))) { found.add('gluten'); understood = true; }
  });
  if (/\b(?:can't|cant|cannot|can not|not allowed to|reacts? to|sensitive to) (?:eat |have )?(?:certain|some|a few|many|several|lots of|a lot of|these|those) (?:foods|things|ingredients|stuff|dishes)\b|\bfood sensitivit/.test(s)) mentioned = unexplained = true;

  // Lists follow grammar, and people do not. So every other food in a message about an allergy is ruled out
  // too, unless it is being ordered, and anything that stays unexplained makes us ask.
  const told = new Set<number>(); // the words of the disclosure itself, which can never be a request
  const doubtful = new Set<string>();
  const doubtfulWords = new Set<number>();
  const spoken = new Set<string>(); // the doubtful foods as the user wrote them
  const doubtOf = (i: number) => { foodAt(i)!.foods.forEach((f) => doubtful.add(f)); spoken.add(tokens.slice(i, i + foodAt(i)!.len).map((t) => t.w).join(' ')); };
  const aboutAllergy = tokens.some((_, i) => isAllergy(i));
  for (let lo = 0, hi = 0; aboutAllergy && lo < n; lo = hi + 1) {
    for (hi = lo; hi < n && !FULL_STOP.test(word(hi)) && !CONTRAST.has(word(hi));) hi++;
    const here = tokens.slice(lo, hi).map((_, k) => lo + k);
    const m = here.find((i) => isAllergy(i) && !denied.has(i));
    const causes = (i: number) => /^gives?$/.test(word(i)) && word(i + 1) === 'me'; // "peanuts give me an allergy"
    const asks = here.filter((i) => REQUEST.has(word(i)) && !causes(i) && !saysNo(i - 1));
    /** Is the food at i ordered? In the sentence with the allergy: after a request word. Elsewhere: anywhere near one. */
    const ordered = (i: number) => word(hi) === '?' || asks.some((k) => (m === undefined ? true : (k > m && i > k) || (k < m && k < i && !here.some((x) => x > k && x < i && SUBJECT.has(word(x))) && i < m && here.some((x) => x > i && x < m && SUBJECT.has(word(x))))));
    const fine = (i: number) => /^(?:is|are|'s)? ?(?:fine|ok|okay|allowed|safe|good)\b/.test(tokens.slice(i + 1, i + 3).map((t) => t.w).join(' '));
    const deniedHere = here.some((i) => denied.has(i)), exception = here.some((i) => EXCEPT.has(word(i)));
    for (const i of here) {
      const food = used.has(i) || denied.has(i) ? null : foodAt(i);
      if (!food || inDish(i, food.len) || ordered(i)) continue;
      if (/^(?:not|\p{L}+n't)$/u.test(word(i - 1)) || (word(i - 1) === 'to' && word(i - 2) === 'not') || fine(i)) { denied.add(i); continue; } // "it's peanuts, not milk", "eggs are fine"
      if (m === undefined && deniedHere && !exception) { doubtOf(i); doubtfulWords.add(i); used.add(i); continue; } // "no allergies, paneer"
      keepOut(food.foods, i, i + food.len - 1);
      understood = true;
      if (m === undefined) mentioned = true;
    }
    if (m === undefined) continue;
    let from = m, end = m;
    for (const i of here) if (i < m && SUBJECT.has(word(i))) from = i;
    for (let i = m - 1; i >= lo && used.has(i); i--) from = Math.min(from, i);
    for (const i of here) if (used.has(i) && i > end && !asks.some((k) => k > m && k < i)) end = i;
    // "I have a peanut chikki and milk allergy", "a masala allergy": a dish where a food should be.
    for (const i of here) if (i > from && i < end && !used.has(i) && !denied.has(i) && !ordered(i) && foodAt(i)) { found.add(foodAt(i)!.foods[0]!); unexplained = true; }
    if (here.some((i) => i > from && i < end && !used.has(i) && isMenuWord(word(i)) && !PLAIN.has(word(i)) && !IN_LIST.has(word(i)) && !ordered(i))) unexplained = true;
    if (end > m && !/s$/.test(word(end)) && isMenuWord(word(end + 1))) end++; // "allergic to egg rolls" is not an order for rolls
    while (from > lo && (SUBJECT.has(word(from - 1)) || IN_LIST.has(word(from - 1)))) from--;
    for (let i = from; i <= end; i++) told.add(i);
    const sentence = s.slice(tokens[lo]!.at, tokens[hi - 1]!.end), tail = s.slice(tokens[Math.min(end, m)]!.at, tokens[hi - 1]!.end);
    if (/(?:\band|\bor|\bplus|\baur|&|,) (?:(?:a|an|the|few|some|many|several|maybe|possibly|also|certain) )*(?:something|others?|other \w+|more|etc\w*|things?|stuff)(?: (?:else|things?|foods?|stuff))?\s*$/.test(tail) || /\b(?:something else|few (?:other )?things)\b/.test(tail) || /\bother (?:things|foods|stuff)\b/.test(sentence)) unexplained = true;
  }

  // ---- 2. "no", "without", "can't have"…, and what a plain order looks like
  tokens.forEach((_, i) => {
    if (saysNo(i) && !denied.has(i + 1) && !/^(?:only|just)$/.test(word(i + 1)) && !denied.has(i)) {
      // "No peanuts", "can't eat any peanuts", "do not add milk": a few small words may stand in between.
      let k = i + 1;
      while (k < n && k - i <= 5 && !foodAt(k) && !FULL_STOP.test(word(k)) && word(k) !== ',' && !CONTRAST.has(word(k)) && !/^(?:extra|more|sure|decide|mind|know|forget|only|just|between)$/.test(word(k))) k++;
      const first = foodAt(k);
      if (first && !inDish(k, first.len) && forward(k, false)) used.add(i);
    }
    if (word(i) === 'free' || (NO_AFTER.test(word(i)) && !taste.has(i)) || (/^(?:ke|के)$/.test(word(i)) && /^(?:bina|bagair|बिना)$/.test(word(i + 1)))) {
      let k = i - 1;
      while (k > 0 && i - k <= 2 && /^(?:is|are|se|ko|hai|ho|to|bhi|the|से|को)$/.test(word(k))) k--;
      const last = foodAt(k);
      if (last && !denied.has(k) && !inDish(k) && !(NO_AFTER.test(word(i)) && foodAt(i + 1)) && backward(k, false).any) use(i, i + (/^(?:ke|के)$/.test(word(i)) ? 1 : 0));
    }
  });
  // "No peanuts. Milk too.": a sentence of nothing but foods goes on with the one before it.
  for (let lo = 0, hi = 0; lo < n; lo = hi + 1) {
    for (hi = lo; hi < n && !FULL_STOP.test(word(hi));) hi++;
    const here = tokens.slice(lo, hi).map((_, k) => lo + k);
    const inDoubt = here.filter((i) => !used.has(i) && !denied.has(i) && foodAt(i) && !inDish(i, foodAt(i)!.len));
    if (lo > 0 && found.size && word(hi) !== '?' && here.every((i) => used.has(i) || inDoubt.includes(i) || JOIN.has(word(i)) || IN_LIST.has(word(i)))) { inDoubt.forEach((i) => keepOut(foodAt(i)!.foods, i)); continue; }
    // A food in a sentence that is not a plain order: "peanuts kill me", "doctor ne doodh mana kiya".
    for (const i of inDoubt) {
      let a = i, b = i;
      while (a > lo && word(a - 1) !== ',' && !CONTRAST.has(word(a - 1))) a--;
      while (b < hi - 1 && word(b + 1) !== ',' && !CONTRAST.has(word(b + 1))) b++;
      const place = tokens.findIndex((t, k) => k >= i && k <= b && t.w === 'from'); // "paneer from Spice Hub 3"
      const known = (k: number) => ORDERING.has(word(k)) || used.has(k) || taste.has(k) || foodAt(k) !== null || foodAt(k - 1)?.len === 2 || isMenuWord(word(k)) || /^[\d'"₹]+$/.test(word(k)) || (place >= 0 && k > place);
      const plain = tokens.slice(a, b + 1).every((_, k) => known(a + k)) || word(hi) === '?' || isInfoQuestion(s.slice(tokens[a]!.at, tokens[b]!.end));
      if (!plain && tokens.slice(a, b + 1).some((t) => HARM.test(t.w))) keepOut(foodAt(i)!.foods, i);
      else if (!plain) { doubtOf(i); for (let k = a; k <= b; k++) doubtfulWords.add(k); }
    }
  }
  // "Does it have peanuts? I can't have them."
  if (/(?<![\p{L}])(?:\p{L}+n't|cannot|cant|not|never|no|allergic|allergy) (?:\p{L}+ ){0,3}(?:them|those|that|it)\b/u.test(s)) tokens.forEach((_, i) => { if (!used.has(i) && !denied.has(i) && !inDish(i) && foodAt(i)) doubtOf(i); });
  told.forEach((i) => used.add(i));
  found.forEach((f) => doubtful.delete(f));
  const without = (gone: Set<number>) => [...gone].reduce((r, i) => { const t = tokens[i]!; return r.slice(0, t.at) + ' '.repeat(t.end - t.at) + r.slice(t.end); }, s);

  // What is left, for the search: "dosa, no peanuts" is a search for dosa.
  return {
    s, rest: without(used), found: [...found].sort(), doubtful: [...doubtful].sort(), spoken: [...spoken], plain: without(new Set([...used, ...doubtfulWords])), strange: [...strange].filter((w) => found.has(w)),
    unclear: mentioned && (!understood || unexplained) && !/\ballerg\w* (friendly|info|information|advice|safe|menu)\b/.test(s),
  };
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
/** Foods the message talks about in a way that is neither an order nor a clear no, and the message without those parts. */
export const doubtfulIn = (message: string) => { const { doubtful, spoken, plain } = scan(message); return { foods: doubtful, words: spoken, rest: plain.replace(/\s+/g, ' ').trim() }; };
/** Words taken as the name of a food, although no menu knows them: "kiwi", or a word we misread. */
export const strangeIn = (message: string) => scan(message).strange;
/** The message without the foods it rules out, so that "dosa, no peanuts" does not search for peanuts. */
export const withoutRestrictions = (message: string) => scan(message).rest;

// ---------------------------------------------------------------- the answer to "which foods?"

/** Words we know as a food people avoid. "Zorbo" may be one too, but we cannot be sure we heard it right. */
export const isKnownAllergen = (word: string) => normalizeAllergens([word]).allergens.length > 0 || INGREDIENTS.has(word) || ALSO_FOOD.has(word);
/** "Peanuts and something else": the answer names a food, but not all of them. */
export const namesMore = (message: string) => /\b(?:something|others?|other \w+|etc\w*|and more|few things|certain|stuff|not sure|don'?t know|no idea|maybe|i think|probably|not)\b/.test(clean(message));
const NOT_A_FOOD = /^(review|preview|track|status|help|hello|hey|hmm+|wait|sorry|checkout|menu|cart|first|second|third|last|next|option|other|another|usual|same|here|there|okay|fine|good|later|soon|maybe|never|nothing|everything|none|kuch|koi|keep|below|under|less|than|within|upto|max|stay|set|raise|lower|about|around)$/;
/** After "which foods should I keep out?", a plain "peanuts and milk" is enough. Every food in the answer counts. */
export function allergiesNamed(message: string): string[] {
  const words = clean(message).replace(/🥜|🥚|🥛|🧀|🦐|🍤|🦞|🦀|🌰/gu, (e) => ` ${EMOJI[e]} `).match(/[\p{L}\p{M}]+/gu) ?? [];
  const known = new Set(restrictionsIn(message).allergens);
  // "Peanut chikki" is an order, not an answer.
  const dish = words.map((w, i) => [i - 1, i + 1].some((k) => isMenuWord(w) && !PLAIN.has(w) && isMenuWord(words[k] ?? '') && !PLAIN.has(words[k]!) && inOneDish(w, words[k]!)));
  words.forEach((w, i) => {
    if (dish[i]) return;
    for (const f of [w, `${w} ${words[i + 1] ?? ''}`]) normalizeAllergens([f]).allergens.forEach((a) => known.add(a));
    const meant = isMenuWord(w) ? null : closestAllergen(w);
    if (meant) normalizeAllergens([meant]).allergens.forEach((a) => known.add(a));
    if (INGREDIENTS.has(w)) known.add(w);
  });
  if (known.size || isAnswer(message) || dish.some(Boolean)) return [...known].sort();
  // A food we have no tag for ("kiwi") counts only if the message is nothing but foods. "Review my order" is not one.
  const rest = words.filter((w) => !JOIN.has(w) && !/^(it|its|s|is|to|just|only|mostly|mainly)$/.test(w));
  const food = (w: string) => w.length > 2 && !STOP.has(w) && !ABOUT.has(w) && !IN_LIST.has(w) && (!isMenuWord(w) || ALSO_FOOD.has(w)) && !NOT_A_FOOD.test(w);
  return rest.length > 0 && rest.length <= 3 && rest.every(food) && !/[?\d]/.test(message) ? rest.sort() : [];
}
/** "And peanuts", "peanuts too": nothing but foods. Right after an allergy it may be more of the same. `more` is true if it says so itself. */
export function onlyFoods(message: string): { foods: string[]; more: boolean } | null {
  const words = clean(message).match(/[\p{L}\p{M}']+/gu) ?? [];
  const foods = allergiesNamed(message);
  if (!foods.length || message.includes('?')) return null;
  const isFood = (w: string, i: number) => isKnownAllergen(w) || normalizeAllergens([`${w} ${words[i + 1] ?? ''}`]).allergens.length > 0 || normalizeAllergens([`${words[i - 1] ?? ''} ${w}`]).allergens.length > 0 || closestAllergen(w) !== null;
  if (!words.every((w, i) => isFood(w, i) || JOIN.has(w) || IN_LIST.has(w) || /^(?:not|just|only|to|it's|its|is|i|meant|mean|sorry|oh|bhi|nuts?)$/.test(w))) return null;
  return { foods, more: words.some((w) => /^(?:and|also|too|plus|aur|bhi|as|not|meant)$/.test(w)) };
}

// ---------------------------------------------------------------- a rule and nothing else

export const SMALL_TALK = wordSet("please pls thanks for me us make it that this with without no not can could you we want do does did has have had get actually sorry today tonight oh wait hey hi genie just remember note know tell so but eat eats eating take keep be is there any order food anything everything dish dishes on at all time always bhai yaar kripya");
/** "No dairy", "my wife can't have egg", "make it without onions": nothing may be added because of it. */
export const onlyStatesRule = (message: string) => restrictionsIn(message).allergens.length > 0 && !/\b(?:something|anything)\b/.test(clean(message)) &&
  (withoutRestrictions(message).match(/[\p{L}\p{M}\p{N}']+/gu) ?? []).every((w) => SMALL_TALK.has(w) || SUBJECT.has(w) || JOIN.has(w) || IN_LIST.has(w) || ABOUT.has(w));
/** The message only tells us about an allergy and asks for nothing. */
export const onlyStatesAllergy = (message: string) => {
  const s = clean(message);
  return (s.match(/[\p{L}\p{M}'-]+/gu) ?? []).some(isIllness) && !/\b(order|get|want|need|find|show|suggest|recommend|bring|give|add|remove|swap|replace|change|make|food|lunch|dinner|breakfast|snacks?|dessert|something|anything|khana|chahiye|mangao|manga|please)\b|\?|चाहिए|मंगा/.test(s) && !withoutRestrictions(message).split(/[^\p{L}\p{M}]+/u).some(isMenuWord);
};
