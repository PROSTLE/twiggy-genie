/**
 * What did the user agree to, refuse or ask for? This file decides who may spend money, so
 * everything it does not fully understand counts as "not a yes":
 *
 *   - A yes is a WHOLE message with one fixed shape: "yes", "ok, place it", "confirm the order".
 *     It is not enough that the words are familiar: "is it confirmed" and "my place" are not a yes.
 *   - A no is looser, because stopping never costs anything.
 *   - A longer message is cut into clauses. "Don't remove it, make it two" refuses one thing and
 *     asks for another. Refusals and questions are taken out before anything may act (commands.ts).
 */
export const clean = (s: string) => ` ${s.toLowerCase().normalize('NFKC').replace(/[’‘]/g, "'").replace(/\b(?:nhi|nai|nahii|nhin|nahin)\b/g, 'nahi').replace(/\s+/g, ' ')} `;

// ---------------------------------------------------------------- short answers

type Meaning = 'yes' | 'no' | 'keep' | 'thing' | 'topic' | 'polite';
const LISTS: Record<Meaning, string> = {
  yes: 'yes|yess|yesss|hnji|hn ji|thik h|theek h|krdo|kar deo|kr deo|laga do|laga de|confirm hai|pakka hai|kindly proceed|kindly confirm|लगा दो|कन्फर्म|कन्फर्म करो|कन्फर्म कर दो|कंफर्म|कंफर्म करो|yessir|yes sir|yas|yass|ofc|ofcourse|haanji|haan ji|han ji|haji|ha ji|hanji|haa ji|ji haan|ji ha|sahi hai|sahi h|that works|works for me|fine by me|perfect go ahead|done deal|kar dijiye|kar do bhai|kr dijiye|kar dena|हाँजी|हांजी|हाँ जी|हां जी|जी हाँ|जी हां|सही है|बिल्कुल|बिलकुल|यस|ओके|ओक|पक्का|करो|कर दीजिये|okie|okey|hn|hmm ok|sure thing|all good|looks perfect|go on|let\'s go|lets go|laga do|fine|okk|okkk|k|kk|ok done|let\'s do it|lets do it|that\'s correct|that is correct|that\'s right|that is right|correct|yep|yeah|yup|y|ya|haan|han|haa|ha|ji|sure|ok|okay|confirm|go ahead|go for it|do it|please do|proceed|of course|absolutely|definitely|alright|all right|yea|oh yes|i confirm|sounds good|looks good|theek hai|thik hai|chalega|bilkul|pakka|' +
    'kar do|kardo|kar de|kr do|kr de|karo|kar dijiye|हाँ|हां|जी|ठीक है|कर दो|कर दीजिए|👍|✅',
  no: "no|nope|nah|nahi|nahin|na|don't|dont|do not|stop|not now|not yet|never mind|nevermind|forget it|mat karo|rehne do|chhodo|cancel|नहीं|मत करो|रहने दो|कैंसिल|कैंसल|👎|❌",
  keep: 'keep|leave',
  thing: 'it|this|that|them|the|my|cart|original|current|existing|old|same|as|is|place|order|book|buy|confirmed|placed|ordered|booked|ऑर्डर',
  topic: 'veg|jain|only|limit|budget',
  polite: 'asap|kindly|paaji|paji|भाई|भैया|यार|quickly|quick|fast|jaldi|jaldi se|chalo|chal|ab|ab to|final|bhaiya|bro|dude|man|dost|zara|abhi|for me|sir|madam|boss|dear|please|pls|plz|just|now|then|thanks|thank you|bhai|yaar|great|perfect|done|🙏|धन्यवाद|शुक्रिया',
};
const PHRASES = new Map<string, Meaning>();
for (const [meaning, words] of Object.entries(LISTS)) for (const w of words.split('|')) PHRASES.set(w, meaning as Meaning);

const wordsOf = (s: string) => s.replace(/[\u{1F3FB}-\u{1F3FF}\uFE0F]/gu, '').match(/[\p{L}\p{M}\p{N}']+|\p{Extended_Pictographic}/gu) ?? [];
/** Too long, a question, or laughing (although one "ha" is a yes in Hindi): never an answer. */
const cannotAnswer = (s: string) => s.length > 80 || s.includes('?') || /\bha\W+ha\b/.test(s);

/** The message as a list of meanings, or null if any word is not in the lists. Good enough for a no, never for a yes. */
function answer(message: string): Meaning[] | null {
  const s = clean(message);
  if (cannotAnswer(s)) return null;
  const words = wordsOf(s);
  const out: Meaning[] = [];
  for (let i = 0; i < words.length;) {
    let used = 0;
    for (let n = 3; n >= 1 && !used; n--) {
      const meaning = PHRASES.get(words.slice(i, i + n).join(' '));
      if (meaning && i + n <= words.length) { out.push(meaning); used = n; }
    }
    if (!used) return null;
    i += used;
  }
  return out;
}

// A yes has one fixed shape: [yes-words and politeness] [one instruction] [yes-words and politeness].
const YES = `(?:${LISTS.yes})`, SOFT = `(?:${LISTS.polite.replace('|done', '')})`;
const THE_ORDER = '(?:it|this|that|(?:the|my|this|that) (?:order|cart))';
const PLACE_IT = `(?:place (?:${THE_ORDER}|order)|place (?:kar do|kardo|kr do|kar de|karo|kar dijiye))`;
const ORDER_IT = `(?:(?:confirm|order|book|buy) ${THE_ORDER}|confirm order|(?:order|confirm|book) (?:kar do|kardo|kr do|kr de|kar de|karo|kar dijiye)|mangwa do|manga do|mangwa lo|order laga do|(?:kar do|kardo|kr do|karo|laga do) order|order (?:laga do|de do|kar dena)|deliver it|send it|get it|i want it|i'll take it|bhej do|bhejo|bhej dijiye|bhej de|bhijwa do|ऑर्डर (?:कर दो|करो|कर दीजिए|कर दीजिये)|(?:भेज|भिजवा) (?:दो|दीजिए|दीजिये)|मंगा दो|मंगवा दो)`;
const EITHER = `(?:${YES}|${SOFT})`;
const ONLY_YES = new RegExp(`^${EITHER}(?: ${EITHER})*(?: (?:i'm|im|i am)(?: so| very| really)? (?:starving|hungry))?$`, 'u'), HAS_YES = new RegExp(`(?:^| )${YES}(?: |$)`, 'u');
const withInstruction = (words: string) => new RegExp(`^(?:(?:(?:${EITHER}|done|that(?:'s|s| is) fine) )+(?:and )?)?${words}(?: ${EITHER})*$`, 'u');
const SHAPES: ['place' | 'order', RegExp][] = [
  ['place', withInstruction(PLACE_IT)], ['order', withInstruction(ORDER_IT)],
  ['place', withInstruction(`${YES}(?: ${SOFT})* place`)], ['order', withInstruction(`${YES}(?: ${SOFT})* (?:order|book|buy)`)],
];
/** The words of a message that could be an answer, or null. */
const answerWords = (message: string) => { const s = clean(message); return cannotAnswer(s) ? null : wordsOf(s).join(' ') || null; };
const isPlainYes = (said: string) => ONLY_YES.test(said) && HAS_YES.test(said);
/**
 * bare:  "yes", "ok", "confirm", "haan". Agrees to whatever was just asked, and to nothing else.
 * order: "order it", "confirm the order". Names an order, but not which one.
 * place: "yes, place order". What the button on the preview card says.
 */
export function assent(message: string): 'bare' | 'order' | 'place' | null {
  const said = answerWords(message);
  if (!said) return null;
  return isPlainYes(said) ? 'bare' : SHAPES.find(([, shape]) => shape.test(said))?.[0] ?? null;
}
/** "No", "no, keep my original cart", "cancel it". Not "no peanuts", and not "cancel my order", which is a request. */
export const isExplicitNo = (message: string) => { const said = answer(message); return Boolean(said?.includes('no')) && !said!.includes('yes') && !/\bcancel\b.*\border\b/.test(clean(message)); };
/** The only answers that mean "nobody has an allergy". "No", "cancel" and "stop" do not say that. */
export const saysNone = (message: string) => /^(?:(?:no|nope|nahi|sorry|oh|actually|ok|okay|there (?:are|is)|we have|i have|it's|its)[ ,.]+)*(?:none|nothing|nil|nobody|no one|no (?:food )?allerg(?:y|ies)|koi (?:allergy )?nahi|kuch nahi|कोई नहीं|कुछ नहीं)(?: (?:at all|really|has (?:an|any) allerg(?:y|ies)|hai|है))*(?:[ ,.]+(?:thanks|thank you|please))*[ .!।]*$/.test(clean(message).trim());
/** "Keep it" is a no, but only as an answer to "should I change it?". */
export const isKeep = (message: string) => { const said = answer(message); return Boolean(said?.includes('keep')) && !said!.includes('yes'); };
/** Made only of answer words, so it cannot also name a food. */
export const isAnswer = (message: string) => answer(message) !== null;
/** "...", "thanks", "🙏": nothing to act on. */
export const isNeutral = (message: string) => { const said = answer(message); return said !== null && said.every((m) => m === 'polite'); };

export type AskedVerb = 'keep_out' | 'replace' | 'cancel' | 'remove' | 'include' | 'lift' | 'edit';
const VERBS: Record<AskedVerb, string> = {
  replace: '(?:replace|switch|swap|change)(?: (?:it|them|this|that|(?:the|my) (?:cart|order)))?',
  cancel: '(?:cancel)(?: (?:it|this|that|(?:the|my) order|order))?',
  remove: '(?:remove|delete|drop)(?: (?:it|them|this|that|(?:the|that) (?:dish|item)|both|all))?',
  include: '(?:include|add|drop)(?: (?:it|that|egg|eggs|non veg|nonveg|meat))?',
  lift: '(?:(?:drop|ignore|raise|lift|forget|change|increase)(?: (?:it|that|(?:the|my) (?:limit|budget)))?|anyway)',
  keep_out: '(?:keep|leave) (?:it|them|that) out',
  edit: '(?:remove|delete|drop|change|swap|replace|update)(?: (?:it|them|this|that))?',
};
const AGREES = Object.fromEntries(Object.entries(VERBS).map(([verb, words]) => [verb, withInstruction(words)])) as Record<AskedVerb, RegExp>;
/** "Yes, replace it": a yes, or the verb of the question itself. Any other verb is not an answer to it. */
export function agreesTo(message: string, verb: AskedVerb): boolean {
  const said = answerWords(message);
  return said !== null && (isPlainYes(said) || AGREES[verb].test(said));
}

/** "Yes, replace it": what a button under a question says. With that question gone it is an answer to nothing, not a command. */
export const isYesToSomething = (message: string): boolean => {
  const said = answerWords(message);
  return said !== null && HAS_YES.test(said) && !isPlainYes(said) && Object.values(AGREES).some((shape) => shape.test(said));
};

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
  String.raw`${EDGE}(?:do not|don't|dont|never|should not|shouldn't|must not|mustn't|would not|wouldn't|stop|no need to|mat|मत)(?! (?:know|care|mind|have|remember|understand|see))(?: \S+){0,4}? (${VERB})${END}`,
  String.raw`(?<!(?:did|has|have|was|is|are|does|do|should|must|am|i'm) )${EDGE}not(?: \S+){0,2}? (${VERB})${END}`,
  String.raw`${EDGE}(?:no|without|nahi|nahin|नहीं) (${VERB})${END}`,
  // "I would prefer you didn't remove it", "I'd rather you never changed it".
  String.raw`${EDGE}(?:prefer|rather|wish|hope|hoping|want|like it if)${END}.*?(?:n't|${EDGE}not|${EDGE}never|${EDGE}nobody)(?: \S+){0,4}? (${VERB})${END}`,
  // Hindi puts the "not" beside the verb: "cancel mat karo", "hatao mat". But "order nahi aaya" is a complaint.
  String.raw`${EDGE}(${VERB})(?: (?:ko|ise|isko|bhi))? (?:mat|nahi|nahin|na|मत|नहीं)${END}(?! (?:aay|aai|mila|hua|hai|pahuncha))`,
].map((r) => new RegExp(r, 'u'));
const JOINED = new RegExp(`${EDGE}(?:or|and|nor|aur|ya)(?: to)? (${VERB})${END}`, 'gu');
/** "Don't make it spicy" describes the food, so that one verb refuses nothing. */
const QUALITY = /^(?:make|making|add|adding|put|putting)\b(?:(?! (?:or|and|nor|aur|ya) ).)*\b(?:spicy|spice|teekha|tikha|hot|oily|sweet)\b/;
/** "I don't want it" turns down whatever is on the table. "I don't want the dosa" is about one dish. */
const NOT_WANTED = /\b(?:don't|dont|do not) want(?: (?:it|this|that|them|these|any|anything|any ?more|to eat|food))?(?! ?\p{L})/u;
/** "Why don't you add…", "can't you remove…", "don't forget to add…" are requests in disguise. */
const POLITE_NOT = /\b((don't|dont|do not) you (have|sell|serve)|why (don't|dont|not)( you| we)?|(can|could|won|would)(n't|'t) you|(don't|dont|do not) forget( to)?)\b/g;
const OPENING = String.raw`^\W*(?:(?:and|so|but|ok|okay|hey|genie|then|wait|yes|no|hmm|oh|sorry|also)\W+)*`;
/**
 * A question by its word order, so it does not need the "?" that speech recognition leaves out.
 * "Can I get a dosa", "could you remove it" and "would like a dosa" are requests.
 */
const INFO_QUESTION = new RegExp(OPENING + String.raw`(?:should|shall|did|does|do (?:you|i|we|they)|is|isn't|are|aren't|was|were|am|has|have (?:you|i|we)|had|will(?! you)|would(?! (?:you|like|love))|may|might|what|what's|whats|why|how|how's|when|which|who|where|where's|whether|if|unless|until|provided|in case|suppose|kya|kab|kaise|kaun|kitna|kitne|` +
  String.raw`(?:can|could) (?:i|we)(?! (?:please )?(?:have|get|order|see|try|eat))|(?:can|could)(?! (?:you|i|we)))(?![\p{L}\p{N}])`, 'u');
export const isInfoQuestion = (clause: string) => { const s = clean(clause); return INFO_QUESTION.test(s) || /\b(?:right|correct|isn't it|hai na|or not)\W*$/.test(s); };
/** Clauses end at punctuation (not the comma in 1,000) or before "but". */
export const clausesOf = (message: string) => clean(message).split(/(?<=(?:(?<!\d)[,.]|[,.](?!\d)|[;!?।]))|(?<!thing|all|food)(?= (?:but|lekin|magar|par) )/);

export interface Reading {
  /** What the user told us not to do. */
  refused: Set<Action>;
  /** The message without its refusals: this is what a request or a question is read from. */
  rest: string;
  /** The rest without questions such as "should I remove it?". Only this may change a cart. */
  requests: string;
  /** The same, clause by clause. */
  clauses: string[];
}
/** Every verb a clause refuses: the first one, and those joined to it ("don't remove or replace it"). */
function refusedIn(clause: string): string[] {
  const first = REFUSALS.map((r) => clause.match(r)).find(Boolean);
  if (!first) return [];
  const from = first.index! + first[0].lastIndexOf(first[1]!);
  const verbs = [{ verb: first[1]!, at: from }, ...[...clause.matchAll(JOINED)].filter((m) => m.index > from).map((m) => ({ verb: m[1]!, at: m.index + m[0].length - m[1]!.length }))];
  return verbs.filter(({ at }) => !QUALITY.test(clause.slice(at))).map(({ verb }) => verb);
}
export function read(message: string): Reading {
  const refused = new Set<Action>();
  const rest: string[] = [];
  const requests: string[] = [];
  let wasRefusal = false;
  let dangling = false; // "do not, under any circumstances, remove it"
  for (const raw of clausesOf(message)) {
    const clause = raw.replace(POLITE_NOT, ' ');
    if (!clause.trim()) continue;
    if (/^[^\p{L}]*(?:(?:please|no|oh|and|but|just|genie|kindly)[^\p{L}]+)*(?:do not|don't|dont|never|mat|मत)[^\p{L}\p{M}]*$/u.test(clause)) { dangling = true; continue; }
    const verbs = refusedIn(clause);
    if (dangling && ANY_VERB.test(clause)) { if (!verbs.length) verbs.push(clause.match(ANY_VERB)![1]!); dangling = false; }
    if (dangling) continue;
    // "Don't remove, change or replace anything": the list goes on past the comma.
    if (!verbs.length && wasRefusal && /\b(or|nor|anything|any|either)\b/.test(clause)) { const more = clause.match(ANY_VERB)?.[1]; if (more) verbs.push(more, ...[...clause.matchAll(JOINED)].map((m) => m[1]!)); }
    if (!verbs.length && NOT_WANTED.test(clause)) { refused.add('place'); wasRefusal = true; continue; }
    if (verbs.length) {
      for (const w of verbs) { const what = actionOf(w); if (what) refused.add(what); }
      wasRefusal = true;
      continue;
    }
    wasRefusal = false;
    rest.push(clause);
    // "Remove the idli, not the dosa" / "remove the idli not the dosa": the tail names what to leave alone.
    if (!isInfoQuestion(clause)) requests.push(clause.replace(/^ ?(?:and |but )?not (?:the|my) .*$/, ' ').replace(/(\b(?:remove|delete|drop|replace|swap|change)\b.*?) not (?:the|my) .*$/, '$1 '));
  }
  // A leading "no," or "yes," only answers something. It is not part of the request. ("No limit" is.)
  const onlyAnswers = (x: string) => { const said = answer(x); return said !== null && !said.includes('topic') && !/\b(?:order|place|book|buy)\b|ऑर्डर/.test(x); };
  const kept = (xs: string[]) => xs.filter((x) => x.trim() && !onlyAnswers(x));
  const text = (xs: string[]) => kept(xs).join('').replace(/\s+/g, ' ').trim();
  return { refused, rest: text(rest), requests: text(requests), clauses: kept(requests).map((x) => x.trim()) };
}

// ---------------------------------------------------------------- cancelling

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
// ---------------------------------------------------------------- what a reply asked

/**
 * What a reply asked the user. A "yes" may place an order only if the reply asked nothing else.
 * Every question in it has to be the order question; one "add a lassi?" makes it "other".
 * It also has to come last. Otherwise the answer is "none", and code asks it again at the end.
 */
const PLACE_QUESTION = /^(?:(?:so|ok|okay|great|now|perfect)[, ]+)*(?:(?:shall|should|can|may) i (?:go ahead and )?(?:place|confirm)|(?:do|would) you (?:want|like) me to (?:place|confirm)|ready (?:for me )?to (?:place|confirm)|(?:kya main |main )?(?:ise |yeh |ye )?(?:order|place|confirm) kar (?:doon|dun|du|dein))(?: (?:it|this|the order|your order|this order))?(?: (?:now|for you))*$/i;
/** "Hungry for biryani?", as the first words of a reply: how a model greets a request, not a question. "Craving a lassi with that?" is one. */
const GREETING = /^\s*(?:(?:ah|oh|ooh|hey|hi)[, ]+)?(?:hungry|craving|in the mood) (?:for )?(?!.*\b(?:add|adding|extra|more|another|also|too|with|swap|change|instead|or|and|as well|else|drink|dessert|side)\b)[^.!?,;\n]{0,40}\?(?=\s*\S)/i;
export function questionIn(reply: string): 'none' | 'place' | 'other' {
  const questions = (reply.replace(GREETING, '').match(/[^.!?।\n]*\?/g) ?? []).map((q) => q.replace(/\?$/, '').trim()).filter(Boolean);
  if (!questions.length) return 'none';
  if (!questions.every((q) => PLACE_QUESTION.test(q))) return 'other';
  return /\?\s*$/.test(reply) ? 'place' : 'none';
}
