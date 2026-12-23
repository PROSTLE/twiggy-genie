/**
 * Reads limits and quantities out of a message, in English, Hinglish and common Hindi. They become
 * code-enforced rules, so the model forgetting one cannot loosen them. (Allergies and diet are in
 * allergies.ts. Yes, no and "don't" are in consent.ts.)
 */
import { ABOUT, JOIN, SMALL_TALK, SUBJECT, wordSet, withoutRestrictions } from './allergies';
import { clausesOf, clean, isInfoQuestion, read } from './consent';
import { isMenuWord } from './menu-words';
import { numbersToDigits } from './numbers';
export * from './allergies';

// ---------------------------------------------------------------- limits

export interface Limits {
  /** Inclusive. "Under 300" is strict, so it becomes 299. */
  maxTotal?: number;
  maxEtaMinutes?: number;
}
const NOT_TIME = String.raw`(?!\s*(?:min|minute|minutes|mins|m|hour|hours|hr|people|persons|guests|friends|kids|log|plates?|items?)\b)`;
const MONEY = String.raw`(?:₹|rs\.?|inr|rupees)?\s*(\d{2,6})\b${NOT_TIME}`;
/** "250 only", "300 max". Two digits would be a quantity. */
const AFTER = /(?:₹|rs|inr)?\s*\b(\d{3,6})\s*(?:rupees|rs|₹)?\s*(?:only|max|maximum|or less|at most|tops|limit)\b/;
/** "Only 250", "keep it to 250". */
const BEFORE = new RegExp(String.raw`\b(?:only|just|(?:keep|stick)(?: it| this| that)? (?:to|at))\s*(?:₹|rs\.?|inr)?\s*(\d{3,6})\b${NOT_TIME}`);
const STRICT = new RegExp(String.raw`(?<!not )\b(?:under|below|less than|cheaper than|(?<!se )kam)\s*${MONEY}`);
const LOOSE = new RegExp(String.raw`\b(?:up ?to|at most|max(?:imum)?(?: is)?|within|not more than|no more than|(?:budget|limit|cap)(?: is| of| hai| now| to| at| =|:)*(?: around| about| only| strictly| like| just| roughly| max)*|(?:do(?: not|n'?t)|never|not|no|nothing|can(?:no|'?)t|must(?:n't| not)|should(?:n't| not)|won't|refuse)(?: \w+){0,7} (?:over|above|more than|exceed|beyond|cross))\s*${MONEY}`);
/** "Raise it to 400", "make the limit 400": a new number, said as an instruction. */
const NEW_VALUE = new RegExp(String.raw`\b(?:raise|increase|extend|bump|lower|reduce|decrease|drop|change|set|make|move|bring|update)\b(?: \w+){0,3}? (?:to|at|up to|limit|budget|max)\s*${MONEY}`);
const DATE = /\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)(?:uary|ruary|ch|il|e|y|ust|tember|ober|ember)? \d{1,2}\b|\b\d{1,2}(?:st|nd|rd|th)? (?:jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec)(?:uary|ruary|ch|il|e|y|ust|tember|ober|ember)?\b/g;
/** Prices and times in words become digits, hours become minutes, and the small words around them become Roman. */
const asDigits = (message: string) => HINDI.reduce((s, [from, to]) => s.replace(from, to), numbersToDigits(HINDI_DIGITS.reduce((s, [from, to]) => s.replace(from, to), clean(message))
  .replace(/ k (?=andar|ander|under|niche|neeche|liye|bhitar)/g, ' ke ').replace(DATE, ' ').replace(/(?<!\d)(?:\+?91[ -]?)?\d{5}[ -]?\d{5}(?!\d)/g, ' ').replace(/\brs\./g, 'rs').replace(/\/-/g, ' rs').replace(/(?<=\d),(?=\d{2,3}\b)/g, '')))
  .replace(/\brupe\b|\brupa?iye\b|\brupa?y[ea]s?\b|\brupai\b|\brupiya\b|\brupya\b/g, 'rs').replace(/\s+/g, ' ');

const OVER = '(?:zyada|zyda|jyada|jada|zada|jyda|upar|uper|oopar|aage|badh\\w*|meh?[ae]?ng\\w*)', NOT = '(?:nahi|nahin|na|mat)';
/** "300 tak", "300 ke andar", "300 se zyada ka bill nahi", "300 ya usse kam". The second part says which. */
const HINDI_CAP = new RegExp(String.raw`(?<![\w-])(?:₹|rs\.?\s*)?(\d{2,6})\s*(?:rupees|rs|₹)?\s*((?:ke|ki) (?:andar|ander|under|bhitar|n(?:ee|i)che)|se (?:kam|n(?:ee|i)che|sasta|saste|sasti)|tak|max|maximum|hi(?= (?:hai|hain|h|bache|bacha|pade|rakhe|rakhna)\b)|ya(?= (?:usse|isse|us se|is se) (?:kam|n(?:ee|i)che))|se (?:[^\s,.!?]+ ){0,3}?${OVER}(?: [^\s,.!?]+){0,5}? ${NOT})(?![\p{L}\p{M}])`, 'u');
/** Money that was, or that is not for this order: "450 ka order kiya tha", "will he have change for 2000?". */
const NOT_NOW = /\b(?:last time|yesterday|pichh?li baar|kal (?:maine|mene|humne)|(?:kiya|kiye|liya|liye|diya|diye|mila|mile|lage?|lagi|aaya|aaye|tha|thi) (?:tha|thi)|(?:lage|diye|liye|kiye) the|paid|refund\w*|got (?:a |my |the |back )|cost me|charged|note|change|chutt[ae]|cashback|coupon|voucher)\b/;
function limitsOf(s: string): Limits {
  const out: Limits = {};
  const strict = s.match(STRICT);
  const loose = s.match(LOOSE) ?? (/\b(?:budget|limit|cap|spending)\b/.test(s) ? s.match(NEW_VALUE) : null);
  const have = s.match(/\b(?:only have|have only|i have|i've got|(?:only|just) got|got only|got just)\s*(?:(?:₹|rs\.?)\s*(\d{2,6})|(\d{2,6})\s*(?:rupees|rs|₹|bucks))/);
  const hindi = /\bkam se kam\b/.test(s) ? null : s.match(HINDI_CAP);
  if (strict) out.maxTotal = Number(strict[1]) - 1;
  else if (loose) out.maxTotal = Number(loose[1]);
  else if (AFTER.test(s) || BEFORE.test(s)) out.maxTotal = Number((s.match(AFTER) ?? s.match(BEFORE))![1]);
  else if (have) out.maxTotal = Number(have[1] ?? have[2]);
  else if (hindi && !/\d+\s*min/.test(hindi[0])) out.maxTotal = Number(hindi[1]) - (/^(?:tak|max|maximum|hi|ya|se .*(?:nahi|na|mat))$/.test(hindi[2]!) ? 0 : 1);
  const eta = s.match(/\b(\d{1,3})\s*(?:-| )?(?:min|mins|minute|minutes)\b/);
  if (eta && !/\b(?:ago|late|took|been|already|walk|drive|away|at least|kam se kam|said|came|arrived|waited|waiting|laga tha|lage the|lagi thi|lag ga\w+|aaya|aaye|aayi|ho gaye|ho gaya|(?<!(?:not|no) )more)\b/.test(s)) out.maxEtaMinutes = Number(eta[1]);
  return out;
}
/**
 * "Masala dosa for 250", "in 250 rupees": a price that no phrase above explains is taken as the most they
 * want to pay. A limit too many costs one question. A limit we missed costs money. It never loosens one.
 */
const PRICE = /(?<![\w-])(?:(?:₹|rs\.?|inr)\s*(\d{2,5})(?!\d)|(\d{2,5})\s*(?:rupees|rupaye|rupay|rs|inr|bucks|₹)(?![\p{L}\p{M}])|(\d{3,5})(?![\d.%]|\s*(?:people|persons|guests|kids|friends|gms?|grams?|g|ml|kg|kcal|cal\w*|km|am|pm|st|nd|rd|th|plates?|pieces?|pcs|items?|orders?|min\w*|hours?)(?![\p{L}\p{M}])))/u;
/** "I don't want to spend more than 300", "300 se upar mat jana": a no that sets a limit. */
const CAPS = /(?<![\p{L}\p{M}])(?:over|above|more|exceed|beyond|cross|upar|zyada|jyada|jada|aage)(?![\p{L}\p{M}])/u;
const NOT_A_PRICE_LIMIT = /(?:\b(?:at least|kam se kam|min|minimum|above|over|more than|from|starting|exceed|flat|room|house|no|number|table|sector|block|floor|gate|street|road|tower|building|office|order|save|saved|saving|off|pin|pincode|cafe|hotel|dhaba|restaurant|corner|junction|house|kitchen|hub|point|express|wing|plot|gali|extension|ext|otp|code|id|batch|route|bus|train)|फ्लैट|नंबर|नम्बर|मकान|कमरा|रूम|सेक्टर|#)\s*(?:is |:|the |number |no |hai )*$/;
function guessedPrice(s: string): number | undefined {
  if (NOT_NOW.test(s)) return undefined;
  const m = s.match(PRICE), next = m && s.slice(m.index! + m[0].length).match(/^\s*([\p{L}\p{M}]+)/u)?.[1];
  if (next && (isMenuWord(next) || /^(?:wala|wali|wale|note)$/.test(next))) return undefined; // "100 masala dosas", "the 200 wala combo"
  return m && (!REFUSES.test(s) || CAPS.test(s)) && !NOT_A_PRICE_LIMIT.test(s.slice(0, m.index)) ? Number(m[1] ?? m[2] ?? m[3]) : undefined;
}
/** "Is it under 600?", "so my budget is 600?": asks about a limit and sets none. */
const ASKS_ABOUT_IT = /^\W*(?:(?:and|so|but|ok|okay|hey|genie|then|wait|yes|no)\W+)*(?:is|isn't|are|was|were|am|does|did|do(?! not)|will|would|has|had|could it|can it|should (?:i|we|it|my|the)|shall|may|might|why|kya)\b(?! (?:there|you have|you sell|you like|like))/;
const asksAbout = (clause: string) => ASKS_ABOUT_IT.test(clause) || /\b(?:right|correct|isn't it|hai na|or not)\W*$/.test(clause) || (clause.includes('?') && /\b(?:budget|limit|cap)\b/.test(clause) && !/\b(?:find|show|get|have|anything|something|what)\b/.test(clause));
/** The limits a message states. "What can I get under 300?" states one, "is it under 300" does not. */
export function limitsIn(message: string): Limits {
  const clauses = clausesOf(asDigits(message)).filter((c) => !asksAbout(c)), said = Object.assign({}, ...clauses.map(limitsOf)) as Limits;
  const price = said.maxTotal === undefined ? clauses.map(guessedPrice).find((n) => n !== undefined) : undefined;
  return price === undefined ? said : { ...said, maxTotal: price };
}
/**
 * "Ignore my budget" lifts the spending limit and "no rush" lifts the time limit, each on its own.
 * That takes a sentence which says so from its first word to its last. A refusal ("don't ignore my
 * budget") lifts nothing, and everything else that sounds like it ("can we ignore it?", "I have no
 * budget for that", "he said price doesn't matter") is asked back.
 * "Raise my budget to 400" is a new limit, not the end of one.
 */
const LIFT_LEAD = String.raw`^(?:(?:please|pls|plz|ok|okay|yes|yeah|haan|actually|and|also|so|just|genie|hey|then|now|well|there's|there is|i have|you can|go ahead and|let's|lets)\W+)*`;
const LIFT_TAIL = String.raw`(?:\W+(?:please|pls|plz|today|tonight|now|this time|for (?:this|this one|this order|today|now|tonight|me|us)|at all|completely|then|thanks|thank you|bhai|yaar))*\W*$`;
const PLAINLY_LIFTS = {
  maxTotal: [String.raw`(?:forget|ignore|remove|drop|skip|lift|cancel) (?:the |my |that |this )?(?:price |spending )?(?:budget|limit|cap)(?: limit)?`, String.raw`(?:no|koi) (?:price |budget |spending )?limit(?: nahi)?(?: on (?:price|cost|money|the budget|budget))?`,
    String.raw`(?:the |my )?(?:budget|price|cost|money) (?:does ?n'?t matter|does not matter|is not (?:an issue|a problem)|isn't (?:an issue|a problem)|is no (?:issue|problem)|no issue|no problem|nahi)`, String.raw`any price(?: is| will)?(?: (?:fine|ok|okay|good|works|do))?`, 'whatever it costs'],
  maxEtaMinutes: [String.raw`(?:no (?:rush|hurry|time limit)|take your time)`, String.raw`time (?:does ?n'?t|does not|nahi) matters?`, String.raw`any ?time is (?:fine|ok|okay)`, String.raw`(?:forget|ignore|remove|drop|lift) (?:the |my )?time(?: limit)?`],
};
const liftsPlainly = (limit: keyof Limits, clause: string) => PLAINLY_LIFTS[limit].some((p) => new RegExp(LIFT_LEAD + p + LIFT_TAIL).test(clause.trim()));
export function limitsLifted(message: string): { limits: (keyof Limits)[]; sure: boolean } {
  const { rest, requests, clauses } = read(message);
  const lifted = (s: string) => [
    ...(/\b(no (?:price |budget |spending )?(?:limit|budget)(?=\W*$|\W+(?:today|tonight|now|please|at all|for|on)\b)|(forget|ignore|remove|drop|skip|lift) (the |my |that |this )?(price |spending )?(budget|limit)|(budget|price|cost|money) (does ?n'?t|does not|nahi|is not|is no) (matter|an issue|issue|a problem|problem)|any price|koi limit nahi|whatever it costs)\b(?! (?:to|by|at|under|below) )/.test(s) ? ['maxTotal' as const] : []),
    ...(/\b(no (rush|hurry|time limit)|take your time|time (does ?n'?t|does not|nahi) matter|any ?time is fine|(forget|ignore|remove|drop) (the |my )?time( limit)?)\b/.test(s) ? ['maxEtaMinutes' as const] : []),
  ];
  const parts = clauses.flatMap((c) => c.split(/ and (?=(?:get|give|order|find|show|bring|add|make|just|surprise)\b)/));
  const asked = lifted(requests), plain = asked.filter((limit) => parts.some((c) => liftsPlainly(limit, c)));
  const doubt = message.includes('?') || /\b(?:said|says|told|if|unless|not|no way|wait|kidding|joking)\b/.test(parts.filter((c) => !plain.some((limit) => liftsPlainly(limit, c))).join(' '));
  const stated = limitsIn(message); // "no rush, but keep the 30 minutes"
  return plain.length && !doubt && !plain.some((l) => stated[l] !== undefined) ? { limits: plain, sure: true } : { limits: lifted(rest), sure: false };
}

export interface LimitChange {
  /** Save these. */
  set: Limits;
  /** This would loosen a limit, and the message is not a plain instruction to do so. Ask first. No `to`: ask for a number. */
  ask?: { limit: keyof Limits; to?: number };
}
/**
 * Plain instructions to change a limit: "my budget is 500", "under 500 is fine", "raise it to 500", "a dosa under 500".
 * Only the words below may be around them. "If there is nothing, my budget is 500", "500 is a lot" and "raise it to 500, jk"
 * have others, so they are not instructions, whatever those other words may mean.
 */
const SAYS_NEW_LIMIT = [
  /^\W*(?:(?:and|so|but|ok|okay|fine|yes|no|actually|then|now|alright|sorry|please|hey|genie|well|just)\W+)*(?:(?:my|the|our|a|new) )*(?:budget|limit|cap|max(?:imum)?|under|below|up ?to|at most|within|less than|not more than|no more than|only)\b/,
  /\b(?:raise|increase|extend|bump|change|set|make|move|update|keep|go)\b/, /\b(?:i have|i've got|only have|have only|i need|i want|(?:i|we|you) can (?:spend|pay|do|wait|go|stretch))\b/,
  /\b(?:something|anything|find|show|get|give|order|suggest|recommend|chahiye|mangao|kuch|food|lunch|dinner|breakfast|dessert|snack)\b/, /\d+ (?:ke andar|se kam|tak|ke niche)\b/, /\d+ (?:only|max|or less)\b/,
];
const INSTRUCTION = wordSet('budget limit cap max maximum raise increase extend bump lower reduce decrease drop cut set change move update keep make under below less than up upto at most within only more go stretch spend pay do wait cost price rs inr rupees minutes minute mins min new now is hai ke andar se kam tak niche or by it this that the a an my our i i\'ve i\'d we you us me can have got need want find show get give order bring suggest recommend send ' +
  'something anything some any food lunch dinner breakfast dessert desserts snack snacks meal sweet spicy veg vegetarian jain light healthy chinese indian south north kuch khana chahiye mangao bhej do please pls plz ok okay yes yeah haan fine sure alright actually so and then just well hey genie bhai yaar good to for with of in total arrive arrives deliver delivered today tonight instead as well also thanks thank let\'s lets do does not don\'t dont never no over above exceed beyond than kar karo kr badha badhao ab sirf bas ka ki ko');
const isInstructionOnly = (message: string) => clausesOf(message).every((c) => /^\W*(?:no|nope|nahi|sorry|wait|oh)?\W*$/.test(c) || (c.match(/[\p{L}\p{M}']+/gu) ?? []).every((w) => INSTRUCTION.has(w) || w in NUMBER_WORDS || isMenuWord(w)));
/** After "that is over your limit, should I go ahead?": "500", "make it 500", "ok 500 is fine". */
const JUST_A_NUMBER = new RegExp(String.raw`^\W*(?:(?:ok|okay|yes|yeah|haan|no|fine|sure|then|please|so|well|actually|just)\W+)*(?:(?:raise|make|set|increase|change|keep|move|bump)(?: (?:it|that|the limit|my limit|the budget|my budget))?(?: (?:to|at|up to))? |up ?to |go (?:up )?to |(?:i|we) can (?:do|go to|go up to|spend|pay) )?(?:(?:₹|rs) ?)?(\d{2,6})(?: ?(?:rs|rupees|minutes))?(?: is (?:fine|ok|okay|good))?(?:\W+(?:then|please|max|now|only|is fine|fine|ok))*\W*$`);
/** "Actually make that 400": a change to something, and the last number was a limit. */
const CHANGES_IT = /\b(?:actually|instead|now|make (?:it|that)|change (?:it|that)|kar do|karo|chalega|ab)\b/;
/** "Don't go over 500" is a limit of 500. Any other no ("don't raise it to 600"), a maybe, or the past sets nothing. */
const REFUSES = /\b(?:do not|don'?t|dont|never|not|no|nothing|cannot|can'?t|won'?t|shouldn'?t|mat|nahi|refuse)\b/;
const UNSURE = /\b(?:maybe|perhaps|might|may|could|would|thinking|last (?:time|week|month|order)|yesterday|ordered|was|were|had|used to|usually|he|she|they)\b/;
/**
 * What a message does to the limits that are already there. A tighter limit is always taken. A looser one
 * needs a plain instruction: a question keeps the old limit, and anything in between is asked back.
 * `asked`: the last question was about a limit, so a number alone is clear.
 */
export function limitChange(message: string, now: Limits, asked = false): LimitChange {
  const out: LimitChange = { set: {} };
  const s = asDigits(message), plain = isInstructionOnly(s);
  const only = asked ? s.match(JUST_A_NUMBER) : null;
  if (only) return { set: { [/minutes/.test(s) ? 'maxEtaMinutes' : 'maxTotal']: Number(only[1]) } };
  let guess: number | undefined;
  for (const clause of clausesOf(s).filter((c) => !asksAbout(c))) {
    const by = clause.match(new RegExp(String.raw`\b(raise|increase|extend|bump|lower|reduce|decrease|drop|cut)\b.*\b(?:budget|limit|cap)\b.*\bby\s*${MONEY}`));
    const said: Limits = by && now.maxTotal !== undefined ? { maxTotal: Math.max(1, now.maxTotal + (/^(?:raise|increase|extend|bump)$/.test(by[1]!) ? 1 : -1) * Number(by[2])) } : limitsOf(clause);
    if (said.maxTotal === undefined && (!clause.includes('?') || clause.split(/[^\p{L}\p{M}]+/u).some(isMenuWord))) guess ??= guessedPrice(clause);
    const refuses = REFUSES.test(clause) && !CAPS.test(clause) && !/\b(?:later|longer)\b/.test(clause);
    const isInstruction = plain && !refuses && !UNSURE.test(clause) && !clause.includes('?') && !isInfoQuestion(clause) && (SAYS_NEW_LIMIT.some((r) => r.test(clause)) || (clause.split(/[^\p{L}\p{M}]+/u).some(isMenuWord) && !/\bis\b/.test(clause)));
    for (const limit of ['maxTotal', 'maxEtaMinutes'] as const) {
      const to = said[limit], old = now[limit];
      if (to === undefined) continue;
      if ((old === undefined && !refuses) || (old !== undefined && to <= old) || isInstruction) out.set[limit] = to;
      else if (refuses) continue;
      else if (!isInfoQuestion(clause) && !clause.includes('?')) out.ask = { limit, to };
    }
    if (said.maxTotal === undefined && now.maxTotal !== undefined && !refuses && /\b(?:raise|increase|extend|bump)\b(?: \w+){0,3} (?:budget|limit|cap)\b/.test(clause)) out.ask = { limit: 'maxTotal' };
  }
  if (guess !== undefined && out.set.maxTotal === undefined && !out.ask) {
    if (now.maxTotal === undefined || guess < now.maxTotal) out.set.maxTotal = guess;
    else if (plain && guess > now.maxTotal && /\b(?:i|we) can (?:do|go|stretch|spend|pay)\b/.test(s)) out.set.maxTotal = guess; // "I can stretch to 500"
    else if (guess > now.maxTotal && CHANGES_IT.test(s) && !s.includes('?') && !REFUSES.test(s)) out.ask = { limit: 'maxTotal', to: guess };
  }
  return out;
}

/** "No budget increase", "no limit change please". */
export const keepsLimit = (message: string) => /^\W*(?:(?:please|there's|there is|i want|we want|sorry)\W+)*no (?:\w+ )?(?:budget|limit|price|spending) (?:increase|change|raise|hike|extension)s?(?: (?:please|from me|today|now|at all))*\W*$/.test(clean(message));

const LIMIT_WORDS = wordSet('to a an the for of budget limit cap max maximum minimum raise increase extend bump lower reduce decrease drop cut set change move update under below less than cheaper up upto at most within only over above more exceed beyond cross go spend pay cost costs price rupees rs inr ₹ minutes minute mins min hour hours need needs i\'ve i\'d new now is hai ke andar se kam tak zyada nahi arrive arrives deliver delivered by not want wants don\'t dont do does spend pay cost sirf bas kharch karna karunga my mine me make all i\'ve upar jana mere paas hi tomorrow later longer mein me chahiye jaldi ghante ghanta me now');
/** "Raise my budget to 400", "I need it under 200": a limit and nothing else, so it is not a wish for food. */
export const onlyStatesLimit = (message: string) => Object.keys(limitsIn(message)).length > 0 &&
  (asDigits(withoutRestrictions(message)).match(/[\p{L}\p{M}']+/gu) ?? []).every((w) => LIMIT_WORDS.has(w) || SMALL_TALK.has(w) || SUBJECT.has(w) || JOIN.has(w) || ABOUT.has(w) || w in NUMBER_WORDS || /^(hundred|thousand|sau|hazaar)$/.test(w)) && !/\bfood\b/.test(clean(message));

// ---------------------------------------------------------------- quantities

const NUMBER_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, dozen: 12, couple: 2, double: 2,
  ek: 1, do: 2, teen: 3, char: 4, chaar: 4, paanch: 5, panch: 5, chhe: 6, saat: 7, aath: 8, nau: 9, das: 10,
};
const NUM = `(\\d{1,2}|${Object.keys(NUMBER_WORDS).join('|')})`;
const toNumber = (w: string) => NUMBER_WORDS[w] ?? Number(w);
const NUMBER_HINDI: Record<string, number> = { एक: 1, दो: 2, तीन: 3, चार: 4, पांच: 5, पाँच: 5, छह: 6, सात: 7, आठ: 8, नौ: 9, दस: 10 };
const HINDI_DIGITS = [...'०१२३४५६७८९'].map((d, i): [RegExp, string] => [new RegExp(d, 'g'), String(i)]);
const hindi = (words: string, to: string): [RegExp, string] => [new RegExp(`(?<![\\p{L}\\p{M}])(?:${words})(?![\\p{L}\\p{M}])`, 'gu'), to];
/** The Hindi-script words around a price or a time, so that one set of patterns reads both scripts. */
const HINDI: [RegExp, string][] = [
  hindi('रुपय[ेा]|रुपए|रूपये|रुपयों', 'rs'), hindi('मिनट|मिनिट|मिनटों', 'minutes'), hindi('घंटे|घंटा|घंटों', 'hour'), hindi('बजट', 'budget'), hindi('ज़्यादा|ज़्यादा|ज्यादा', 'zyada'), hindi('ऊपर', 'upar'), hindi('नहीं|मत|ना|न', 'nahi'),
  hindi('के', 'ke'), hindi('से', 'se'), hindi('तक', 'tak'), hindi('में', 'mein'), hindi('अंदर|अन्दर|भीतर', 'andar'), hindi('कम', 'kam'), hindi('नीचे', 'neeche'), hindi('ही', 'hi'), hindi('है|हैं', 'hai'), hindi('या', 'ya'), hindi('उससे|इससे', 'usse'), hindi('चाहिए', 'chahiye'), hindi('सिर्फ|सिर्फ़|बस', 'sirf'), hindi('का|की', 'ka'),
  hindi('था|थे|थी', 'tha'), hindi('लगे|लगा|लगी', 'liya'), hindi('पिछली बार', 'pichli baar'),
];
/** The message without prices, times and the "do" of "kar do", which is a verb. */
const countable = (message: string) => asDigits(message).replace(/\bhalf a dozen\b/g, "6").replace(/\b(\d{1,2})x\b/g, '$1 x').replace(/\bx(\d{1,2})\b/g, 'x $1').replace(/\b(?:a|one) dozen\b/g, "12")
  .replace(/(?:under|below|less than|upto|up to|max|within|around|in|by|at|₹|rs\.?|inr)\s*(?:₹|rs\.?)?\s*\d+(?:\s*(?:minutes?|mins?))?/g, ' ')
  .replace(/\d+\s*(?:minutes?|mins?|rupees?|rs|₹|ke andar|tak)/g, ' ')
  .replace(/\b(?:let'?s|we|i|you|can|could|will|please|to|don't|i'll|we'll) do\b|\bdo (?:you|i|we|not|it|that|this|the)\b/g, ' ')
  .replace(/\b(kar|place|confirm|mangwa|manga|bata|dikha|laga|rehne|hata|bhej|de|badal|nikal) do\b/g, ' ')
  .replace(/(कर|दे|मंगा|मंगवा|हटा|बदल|निकाल|भेज) दो/g, ' ')
  .replace(/(?<![\p{L}\p{M}])(\p{L}[\p{L}\p{M}]*)(?![\p{L}\p{M}])/gu, (w) => (NUMBER_HINDI[w] ? String(NUMBER_HINDI[w]) : w));
/** "for two", "10 biryanis", "make it 3", "do kar do". Prices and times are not quantities. */
export function quantityIn(message: string): number | undefined {
  const s = countable(message);
  const m = s.match(new RegExp(`\\bmake (?:it|that|them) (?:a )?${NUM}\\b`)) ?? s.match(new RegExp(`\\bfor ${NUM}\\b`)) ??
    s.match(new RegExp(`\\b${NUM} (?:kar|plates?|portions?|orders?|x|more)\\b`)) ?? s.match(new RegExp(`\\b${NUM}\\b(?! (?:you|it|not|the|this|that|we|i)\\b)`));
  const n = m ? toNumber(m[1]!) : NaN;
  return n >= 1 && n <= 50 ? n : undefined;
}
/** Every number in the message that could be a quantity: "two dosas and 3 lassis". */
export const numbersIn = (message: string) => new Set([...countable(message).matchAll(new RegExp(`\\b${NUM}\\b`, 'g'))].map((m) => toNumber(m[1]!)).filter((n) => n >= 1 && n <= 50));
