/**
 * What did the user agree to, refuse or ask for? This file decides who may spend money, so it is
 * deliberately strict and has no clever patterns:
 *
 *   - An answer ("yes", "no, keep it") is a message made ONLY of words from the lists below, with at
 *     least one that really means yes or no. "...", "thanks" and "ha ha" are neither.
 *   - A longer message is cut into clauses. "Don't remove it, make it two" refuses one thing and
 *     asks for another. Only what is left after the refusals may change anything.
 */
export const clean = (s: string) => ` ${s.toLowerCase().normalize('NFKC').replace(/[’‘]/g, "'").replace(/\s+/g, ' ')} `;

// ---------------------------------------------------------------- short answers

type Meaning = 'yes' | 'no' | 'keep' | 'place' | 'order' | 'thing' | 'topic' | 'polite';
const LISTS: Record<Meaning, string> = {
  yes: 'yes|yess|yesss|yep|yeah|yup|y|ya|haan|han|haa|ha|ji|sure|ok|okay|confirm|confirmed|go ahead|go for it|do it|please do|proceed|of course|absolutely|definitely|sounds good|theek hai|thik hai|chalega|bilkul|pakka|' +
    'kar do|kardo|kar de|kar dijiye|हाँ|हां|जी|ठीक है|कर दो|कर दीजिए|👍|✅',
  no: "no|nope|nah|nahi|nahin|na|don't|dont|do not|stop|not now|not yet|never mind|nevermind|forget it|mat karo|rehne do|chhodo|cancel|नहीं|मत करो|रहने दो|कैंसिल|कैंसल|👎|❌",
  keep: 'keep|leave',
  place: 'place|place kar do',
  order: 'order|book|buy|order kar do|order kardo|mangwa do|manga do|ऑर्डर|ऑर्डर कर दो|मंगा दो|मंगवा दो',
  thing: 'it|this|that|them|the|my|cart|original|current|existing|old|same|as|is',
  topic: 'veg|jain|only|limit|budget',
  polite: 'please|pls|plz|just|now|then|thanks|thank you|bhai|yaar|great|perfect|done|🙏|धन्यवाद|शुक्रिया',
};
const PHRASES = new Map<string, Meaning>();
for (const [meaning, words] of Object.entries(LISTS)) for (const w of words.split('|')) PHRASES.set(w, meaning as Meaning);

/** The message as a list of meanings, or null if any word is not in the lists. A question is not an answer. */
function answer(message: string, extra: Record<string, Meaning> = {}): Meaning[] | null {
  const s = clean(message).replace(/[\u{1F3FB}-\u{1F3FF}\uFE0F]/gu, '');
  if (s.length > 80 || s.includes('?')) return null;
  if (/\bha\W+ha\b/.test(s)) return null; // laughing, although one "ha" is a yes in Hindi
  const words = s.match(/[\p{L}\p{M}\p{N}']+|\p{Extended_Pictographic}/gu) ?? [];
  const out: Meaning[] = [];
  for (let i = 0; i < words.length;) {
    let used = 0;
    for (let n = 3; n >= 1 && !used; n--) {
      const phrase = words.slice(i, i + n).join(' ');
      const meaning = extra[phrase] ?? PHRASES.get(phrase);
      if (meaning && i + n <= words.length) { out.push(meaning); used = n; }
    }
    if (!used) return null;
    i += used;
  }
  return out;
}
/**
 * bare:  "yes", "ok", "confirm", "haan". Agrees to whatever was just asked, and to nothing else.
 * order: "order it", "yes order", "confirm the order". Names an order, but not which one.
 * place: "yes, place order". What the button on the preview card says.
 */
export function assent(message: string): 'bare' | 'order' | 'place' | null {
  const said = answer(message);
  if (!said || said.some((m) => m === 'no' || m === 'keep' || m === 'topic')) return null;
  if (said.includes('place')) return 'place';
  const yes = said.includes('yes');
  // "Order it" and "yes, order" are instructions. "My order" and a lone "order" are not.
  const verb = said.findIndex((m, i) => m === 'order' && said[i + 1] === 'thing' && said[i - 1] !== 'thing') >= 0 || /mangwa do|manga do|order kar|मंगा दो|मंगवा दो|ऑर्डर कर/.test(clean(message));
  if (said.includes('order')) return yes || verb ? 'order' : null;
  return yes ? 'bare' : null;
}
/** "No", "no, keep my original cart", "cancel it". Not "no peanuts", and not "cancel my order", which is a request. */
export const isExplicitNo = (message: string) => { const said = answer(message); return Boolean(said?.includes('no')) && !said!.includes('yes') && !/\bcancel\b.*\border\b/.test(clean(message)); };
/** "Keep it" is a no, but only as an answer to "should I change it?". */
export const isKeep = (message: string) => { const said = answer(message); return Boolean(said?.includes('keep')) && !said!.includes('yes'); };
/** Made only of answer words, so it cannot also name a food. */
export const isAnswer = (message: string) => answer(message) !== null;
/** "...", "thanks", "🙏": nothing to act on. */
export const isNeutral = (message: string) => { const said = answer(message); return said !== null && said.every((m) => m === 'polite'); };

const VERBS = { replace: 'replace|switch|swap|change', cancel: 'cancel', remove: 'remove|delete|drop', include: 'include|add', lift: 'drop|ignore|raise|lift|forget' };
export type AskedVerb = keyof typeof VERBS;
/** "Yes, replace it": a yes, or the verb of the question itself. Any other verb is not an answer to it. */
export function agreesTo(message: string, verb: AskedVerb): boolean {
  const extra = Object.fromEntries([...VERBS[verb].split('|').map((v) => [v, 'yes' as const]), ...['order', 'non', 'egg', 'non-veg', 'nonveg'].map((w) => [w, 'thing' as const])]);
  const said = answer(message, extra);
  return Boolean(said?.includes('yes')) && !said!.some((m) => m === 'no' || m === 'keep' || m === 'place' || m === 'order');
}

// ---------------------------------------------------------------- longer messages

export type Action = 'place' | 'cancel' | 'edit' | 'limit';
const ACTIONS: [Action, string][] = [
  ['cancel', String.raw`cancel\w*|radd|कैंसिल|कैंसल|रद्द`],
  ['limit', 'ignore|forget|exceed|cross|raise|lift'],
  ['edit', String.raw`remov\w*|delet\w*|drop\w*|hata\w*|nikal\w*|replac\w*|swap\w*|switch\w*|chang\w*|badal\w*|add|adding|includ\w*|put|putting|make|making|double|increase|decrease|reduce|clear|empty|touch|modify|update|edit|हटा\S*|बदल\S*`],
  ['place', String.raw`plac(?:e|ing)|order|ordering|book|booking|confirm|buy|buying|purchase|check ?out|mangwa\w*|ऑर्डर`],
];
const VERB = ACTIONS.map(([, words]) => words).join('|');
const actionOf = (word: string) => ACTIONS.find(([, words]) => new RegExp(`^(?:${words})$`, 'u').test(word))?.[0];
// \b does not work next to Devanagari, so word edges are spelled out.
const EDGE = String.raw`(?<![\p{L}\p{M}\p{N}'])`, END = String.raw`(?![\p{L}\p{M}\p{N}])`;
const ANY_VERB = new RegExp(`${EDGE}(${VERB})${END}`, 'u');
/** Each finds one refused verb. Not "I don't know what to order", and not "you did not add it". */
const REFUSALS = [
  String.raw`${EDGE}(?:do not|don't|dont|never|should not|shouldn't|must not|mustn't|stop|no need to|mat|मत)(?! (?:know|care|mind|have|remember|understand|see))(?: \S+){0,4}? (${VERB})${END}`,
  String.raw`(?<!(?:did|has|have|was|is|are|does|do|should|must|am|i'm) )${EDGE}not(?: \S+){0,2}? (${VERB})${END}`,
  String.raw`${EDGE}(?:no|without|nahi|nahin|नहीं) (${VERB})${END}`,
  // Hindi puts the "not" beside the verb: "cancel mat karo", "hatao mat". But "order nahi aaya" is a complaint.
  String.raw`${EDGE}(${VERB})(?: (?:ko|ise|isko|bhi))? (?:mat|nahi|nahin|na|मत|नहीं)${END}(?! (?:aay|aai|mila|hua|hai|pahuncha))`,
].map((r) => new RegExp(r, 'u'));
const JOINED = new RegExp(`${EDGE}(?:or|and|nor|aur|ya) (${VERB})${END}`, 'gu');
/** "Don't make it spicy" describes the food. It does not refuse an edit. */
const QUALITY = /\b(make|add|put)\b.*\b(spicy|spice|teekha|tikha|hot|oily|sweet)\b/;
/** "I don't want it" turns down whatever is on the table. "I don't want the dosa" is about one dish. */
const NOT_WANTED = /\b(?:don't|dont|do not) want(?: (?:it|this|that|them|these|any|anything|any ?more|to eat|food))?(?! ?\p{L})/u;
/** "Why don't you add…", "can't you remove…", "don't forget to add…" are requests in disguise. */
const POLITE_NOT = /\b((don't|dont|do not) you (have|sell|serve)|why (don't|dont|not)( you| we)?|(can|could|won|would)(n't|'t) you|(don't|dont|do not) forget( to)?)\b/g;
const INFO_QUESTION = /^\W*(?:(?:and|so|but|ok|okay|hey|genie|then|wait)\W+)*(?:should|shall|did|does|do you|is|are|was|were|has|have you|what|why|how|when|which|who|where|if|kya|kab|kaise|(?:can|could|may|might) (?:i|we)(?! (?:please )?(?:have|get|order|see|try|eat)))\b/;

export interface Reading {
  /** What the user told us not to do. */
  refused: Set<Action>;
  /** The message without its refusals: this is what a request or a question is read from. */
  rest: string;
  /** The rest without questions such as "should I remove it?". Only this may change a cart. */
  requests: string;
}
export function read(message: string): Reading {
  const refused = new Set<Action>();
  const rest: string[] = [];
  const requests: string[] = [];
  let wasRefusal = false;
  // Clauses end at punctuation (not the comma in 1,000) or before "but".
  for (const raw of clean(message).split(/(?<=(?:(?<!\d)[,.]|[,.](?!\d)|[;!?।]))|(?= (?:but|lekin|magar|par) )/)) {
    const clause = raw.replace(POLITE_NOT, ' ');
    if (!clause.trim()) continue;
    const no = QUALITY.test(clause) ? undefined : REFUSALS.map((r) => clause.match(r)?.[1]).find(Boolean);
    // "Don't remove, change or replace anything": the list goes on past the comma.
    const goesOn = wasRefusal && /\b(or|nor|anything|any|either)\b/.test(clause) ? clause.match(ANY_VERB)?.[1] : undefined;
    if (!no && NOT_WANTED.test(clause)) { refused.add('place'); wasRefusal = true; continue; }
    const first = no ?? goesOn;
    if (first) {
      for (const w of [first, ...[...clause.matchAll(JOINED)].map((m) => m[1]!)]) { const what = actionOf(w); if (what) refused.add(what); }
      wasRefusal = true;
      continue;
    }
    wasRefusal = false;
    rest.push(clause);
    // "Remove the idli, not the dosa" / "remove the idli not the dosa": the tail names what to leave alone.
    if (!INFO_QUESTION.test(clause)) requests.push(clause.replace(/^ ?(?:and |but )?not (?:the|my) .*$/, ' ').replace(/(\b(?:remove|delete|drop|replace|swap|change)\b.*?) not (?:the|my) .*$/, '$1 '));
  }
  // A leading "no," or "yes," only answers something. It is not part of the request. ("No limit" is.)
  const onlyAnswers = (x: string) => { const said = answer(x); return said !== null && !said.includes('topic') && !said.includes('order') && !said.includes('place'); };
  const text = (xs: string[]) => { const kept = xs.filter((x) => !onlyAnswers(x)); return kept.join('').replace(/\s+/g, ' ').trim(); };
  return { refused, rest: text(rest), requests: text(requests) };
}

// ---------------------------------------------------------------- cancelling and replacing

const OBJ = String.raw`(?:it|this|that|my|the|mera|meri|mere|last|latest|recent|current|order|ko|tw-[0-9a-f]{12})`;
/** The whole message must be the request. Anything else that mentions cancelling gets a question back. */
const CANCEL_REQUEST = new RegExp(String.raw`^(?:(?:please|pls|plz|ok|okay|hey|hi|genie|sorry|oh|oops|actually|wait|yes|yeah|haan|no|just|now)[ ,.!]*)*` +
  String.raw`(?:(?:can|could|would|will) you (?:please |pls |plz |just )?|(?:i|we) (?:want|need|wanna|would like)(?: to)? |i'd like to |go ahead and |let's )?(?:please )?` +
  String.raw`(?:${OBJ} )*(?:cancel|radd)(?: ${OBJ})*(?: (?:kar do|kardo|kar de|karo|kar dijiye|karna hai|karwa do))?(?:[ ,.]*(?:please|pls|plz|now|asap|immediately|thanks|thank you|bhai|yaar))*[ .!]*$`);
const CANCEL_HINDI = /^(?:मेरा |मेरी )?(?:ऑर्डर |इसे )?(?:कैंसिल|कैंसल|रद्द)(?: कर(?:ो| दो| दीजिए))?[ .!।]*$/;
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
  return CANCEL_REQUEST.test(asksUs ? s.replace(/\?+$/, '') : s) || CANCEL_HINDI.test(s) ? 'request' : 'question';
}
/** Emptying a cart needs a plain request in the same message. A refusal or a question is not one. */
export const asksToReplaceCart = (message: string) => {
  const { refused, requests } = read(message);
  return !refused.has('edit') && /\b(replace|empty|clear|start (over|fresh)|new cart|switch|instead|badal)\b/.test(requests) && !/\b(no|not|never|keep|without)\b|\?/.test(requests);
};

// ---------------------------------------------------------------- what a reply asked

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
