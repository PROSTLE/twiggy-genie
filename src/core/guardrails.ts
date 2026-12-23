/**
 * Diet and allergen rules. Every path that can put food in an order goes through `checkDish`:
 * search, menu, add_to_cart, preview_order and place_order. No prompt is involved.
 *
 * Two outcomes matter:
 *  - BLOCK:   the tag (or an unmistakable dish name) says it breaks the diet or contains the allergen.
 *  - CAUTION: the data cannot prove the dish is safe. The dataset has no tag for fish, sesame, etc.,
 *             and Bhel Puri carries no gluten tag although puri is usually wheat. We say so and ask
 *             for one extra confirmation instead of pretending a missing tag means "safe".
 */
import { namedIn } from './foods';
import { editDistance } from './menu-words';
import type { Diet, Dish, Eligibility } from './types';

/** Allergens the dataset actually tags. For anything else, a missing tag means nothing. */
export const TAGGED_ALLERGENS = ['dairy', 'egg', 'gluten', 'peanut', 'shellfish', 'soy', 'tree_nut'] as const;
/** Known allergens with no tag in the dataset. */
const UNTAGGED_ALLERGENS = ['fish', 'sesame', 'mustard', 'sulphite'] as const;
const CANONICAL = new Set<string>([...TAGGED_ALLERGENS, ...UNTAGGED_ALLERGENS]);

const DIETS: Record<string, Diet> = {
  veg: 'veg', vegetarian: 'veg', 'pure veg': 'veg',
  eggetarian: 'eggetarian', egg: 'eggetarian', 'ovo vegetarian': 'eggetarian',
  jain: 'jain',
  nonveg: 'nonveg', 'non veg': 'nonveg', 'non vegetarian': 'nonveg', nonvegetarian: 'nonveg',
};

export function normalizeDiet(input: unknown): Diet | null {
  const key = String(input ?? '').toLowerCase().replace(/[-_]/g, ' ').replace(/\s+/g, ' ').trim();
  return DIETS[key] ?? null;
}

const SYNONYMS: Record<string, string[]> = {
  dairy: ['milk', 'lactose', 'lactose intolerant', 'casein', 'whey', 'paneer', 'cheese', 'ghee', 'butter', 'curd', 'dahi', 'yogurt', 'yoghurt', 'cream', 'ice cream', 'buttermilk', 'chaas', 'malai', 'makhan', 'khoya', 'mawa', 'chhena', 'chenna', 'doodh', 'dudh', 'dhoodh', 'dudhh', 'doodh wala', 'makhkhan', 'makkhan', 'chhachh', 'chhaas', 'dary', 'डेयरी', 'चीज़', 'चीज', 'मावा', 'छाछ', 'doi', 'mishti doi', 'tup', 'taak', 'mattha', 'thayir', 'vennai', 'shrikhand', 'lassi', 'raita', 'kheer', 'kulfi', 'लस्सी', 'रायता', 'खीर', 'rabri', 'khoa', 'milk powder', 'paneeer', 'मट्ठा', 'लैक्टोज', 'लैक्टोज़', 'मिल्क', 'योगर्ट', 'खोया', 'क्रीम', 'मक्खन', 'मलाई', 'दूध', 'पनीर', 'घी', 'दही'],
  gluten: ['wheat', 'maida', 'atta', 'celiac', 'coeliac', 'barley', 'rye', 'semolina', 'rava', 'sooji', 'suji', 'gehu', 'gehun', 'gehoon', 'genhu', 'weat', 'ceoliac', 'celiacs', 'rawa', 'kanak', 'godhumai', 'all purpose flour', 'wheat flour', 'refined flour', 'seitan', 'रवा', 'दलिया', 'गेहु', 'गेंहू', 'सीलिएक', 'सीलियक', 'सिलिएक', 'ग्लूटेन', 'सूजी', 'आटा', 'गेहूं', 'गेहूँ', 'मैदा'],
  soy: ['soya', 'soybean', 'soyabean', 'tofu', 'soy sauce', 'soyabin', 'soyabeen', 'soyaa', 'soya chunks', 'nutrela', 'meal maker', 'edamame', 'tempeh', 'miso', 'टोफू', 'सोया', 'सोयाबीन'],
  peanut: ['groundnut', 'ground nut', 'monkey nut', 'pea nut', 'p nut', 'moongphali', 'moongfali', 'mungfali', 'mungphali', 'mumfali', 'mung fali', 'singdana', 'shengdana', 'sing dana', 'sengdana', 'mumphali', 'mung phali', 'moong fali', 'verkadalai', 'kadalai', 'kadlekai', 'palli', 'chinia badam', 'cheena badam', 'china badam', 'verusenaga', 'shengdane', 'singdane', 'सिंगदाना', 'शेंगदाणे', 'pnut', 'pinut', 'pinnut', 'peenut', 'पीनट', 'मूंगफली', 'मूँगफली'],
  tree_nut: ['treenut', 'cashew', 'cashewnut', 'cashu', 'kaju', 'kaaju', 'kajoo', 'kaajoo', 'baadaam', 'badaam', 'pine nut', 'brazil nut', 'macadamia', 'dry fruit', 'dryfruit', 'mewa', 'mundiri', 'chironji', 'nutella', 'marzipan', 'kaju badam', 'मेवा', 'ड्राई फ्रूट', 'काजु', 'आलमंड', 'कैशू', 'almond', 'badam', 'walnut', 'akhrot', 'pistachio', 'pista', 'hazelnut', 'pecan', 'काजू', 'बादाम', 'पिस्ता', 'अखरोट'],
  egg: ['anda', 'andaa', 'ande', 'andey', 'andon', 'unda', 'eegg', 'egg white', 'egg yolk', 'omelette', 'omelet', 'omlet', 'omlette', 'amlet', 'muttai', 'meringue', 'ऑमलेट', 'आमलेट', 'अंडा', 'अंडे', 'अण्डा', 'अण्डे', 'एग'],
  shellfish: ['shell fish', 'crustacean', 'prawn', 'shrimp', 'crab', 'lobster', 'squid', 'jhinga', 'jheenga', 'jhingha', 'kekda', 'kekra', 'khekda', 'chingri', 'chingdi', 'kolambi', 'kolbi', 'chemmeen', 'eral', 'royyalu', 'sungta', 'tisrya', 'calamari', 'scampi', 'oyster', 'mussel', 'clam', 'scallop', 'crayfish', 'झिंगा', 'प्रॉन', 'प्रॉन्स', 'श्रिम्प', 'चिंगड़ी', 'कोळंबी', 'झींगा', 'केकड़ा'],
  fish: ['machli', 'macchi', 'maachh', 'hilsa', 'ilish', 'rohu', 'pomfret', 'surmai', 'bangda', 'tuna', 'salmon', 'anchovy', 'anchovies', 'sardine', 'basa', 'मच्छी', 'फिश', 'machhli', 'machhi', 'machi', 'maach', 'meen', 'मछली'],
  sesame: ['til', 'gingelly', 'तिल'],
  mustard: ['sarson', 'sarso', 'rai', 'raai', 'सरसों', 'राई'],
  sulphite: ['sulfite'],
};
const ALIAS = new Map<string, string[]>();
for (const [canon, words] of Object.entries(SYNONYMS)) {
  for (const w of [canon.replace('_', ' '), ...words]) ALIAS.set(w, [canon]);
}
// "Nuts" is ambiguous, so it covers both kinds. "Seafood" covers fish and shellfish.
for (const w of ['nut', 'nuts']) ALIAS.set(w, ['peanut', 'tree_nut']);
for (const w of ['seafood', 'sea food']) ALIAS.set(w, ['fish', 'shellfish']);

/** Everyday words that are one letter away from a food. */
const NOT_A_TYPO = new Set('better bitter batter butler dream daily drawn brown cheer cheers cheesy almost dalna daalna dalni march match mach super clams claim misc mist'.split(' '));
/** "Penuts", "glutin", "prwans": the food this was probably meant to be. Only for sentences that rule something out. */
export function closestAllergen(word: string): string | null {
  const w = word.toLowerCase().replace(/s$/, '');
  if (w.length < 5 || ALIAS.has(w) || NOT_A_TYPO.has(w)) return null;
  for (const known of ALIAS.keys()) {
    if (known.includes(' ') || known.length < 5 || known[0] !== w[0] || Math.abs(known.length - w.length) > 1) continue;
    const swapped = known.length === w.length && [...known].sort().join('') === [...w].sort().join(''); // "prwan"
    if (swapped || editDistance(w, known) <= 1) return known;
  }
  return null;
}

export function normalizeAllergens(input: unknown): { allergens: string[]; otherAllergies: string[] } {
  const list = Array.isArray(input) ? input : typeof input === 'string' ? input.split(/[,;]/) : [];
  const allergens = new Set<string>();
  const other = new Set<string>();
  for (const raw of list.slice(0, 30)) {
    const word = String(raw).toLowerCase().replace(/[_-]/g, ' ').replace(/[^\p{L}\p{M} ]/gu, '')
      .replace(/\b(allergy|allergic|allergies|to|free)\b/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40);
    if (!word || word === 'none' || word === 'no' || word === 'nil') continue;
    const hit = ALIAS.get(word) ?? ALIAS.get(word.replace(/s$/, '')) ?? ALIAS.get(word.replace(/es$/, ''));
    if (hit) hit.forEach((a) => allergens.add(a));
    else other.add(word);
  }
  return { allergens: [...allergens].sort(), otherAllergies: [...other].sort() };
}

/** Names that settle the question even if a tag is missing (or a future dish is badly tagged). */
const NAME_IMPLIES: [allergen: string, re: RegExp][] = [
  ['dairy', /\b(paneer|cheese|ghee|butter|curd|dahi|kheer|kulfi|lassi|raita|malai|makhani|milk|rasmalai|custard)\b/i],
  ['shellfish', /\b(prawns?|shrimps?|crabs?|lobsters?|jhinga)\b/i],
  ['fish', /\b(fish|machli|machhi|pomfret|surmai|salmon|tuna|rohu|bangda)\b/i],
  ['egg', /\b(eggs?|omelett?e|anda)\b/i],
  ['peanut', /\b(peanuts?|groundnuts?)\b/i],
  ['tree_nut', /\b(cashews?|kaju|almonds?|badam|pista|pistachios?|walnuts?)\b/i],
  ['gluten', /\b(naan|roti|paratha|bread|pasta|noodles?|kulcha|bhatura|bhature|pav|rava|samosa|brownie)\b/i],
  ['soy', /\b(tofu|soya?)\b/i],
];
/** Usually true, not certain from the data: warn and confirm rather than block. */
const NAME_SUGGESTS: [allergen: string, re: RegExp, why: string][] = [
  ['gluten', /\bpuri\b/i, 'puri is usually made from wheat, but the restaurant has not tagged gluten'],
];

const MEAT = /\b(chicken|mutton|lamb|goat|beef|pork|keema|gosht|murgh|fish|prawns?|shrimps?|crabs?|lobsters?|rogan josh)\b/i;
const EGG = /\b(eggs?|omelett?e|anda)\b/i;
const JAIN_EXCLUDED = /\b(aloo|potato(es)?|onions?|pyaa?z|garlic|lahsun|ginger|adrak|carrots?|gajar|radish|mooli|mushrooms?|honey)\b/i;

export function allergensOf(dish: Dish): string[] {
  const set = new Set(dish.allergens.map((a) => a.toLowerCase()));
  for (const [allergen, re] of NAME_IMPLIES) if (re.test(dish.name)) set.add(allergen);
  return [...set].sort();
}

export interface Reason {
  code: 'DIET' | 'ALLERGEN';
  detail: string;
  message: string;
}
export interface Verdict {
  ok: boolean;
  blocked: Reason[];
  cautions: string[];
}

const DIET_LABEL: Record<Diet, string> = { veg: 'vegetarian', eggetarian: 'eggetarian', jain: 'Jain', nonveg: 'non-vegetarian' };
export const labelOf = (allergen: string) => allergen.replace('_', ' ');

export function checkDish(dish: Dish, who: Eligibility): Verdict {
  const blocked: Reason[] = [];
  const cautions: string[] = [];
  const { diet } = who;

  const hasMeat = dish.veg_type === 'nonveg' || MEAT.test(dish.name);
  const hasEgg = dish.veg_type === 'egg' || EGG.test(dish.name);
  const dietBlock = (detail: string) =>
    blocked.push({ code: 'DIET', detail: diet, message: `${dish.name} ${detail}, and you eat ${DIET_LABEL[diet]}` });
  if (diet !== 'nonveg' && hasMeat) dietBlock('is non-vegetarian');
  else if ((diet === 'veg' || diet === 'jain') && hasEgg) dietBlock('contains egg');
  else if (diet === 'jain' && (!dish.jain_friendly || JAIN_EXCLUDED.test(dish.name))) dietBlock('is not marked Jain-friendly');

  const contains = allergensOf(dish);
  for (const a of who.allergens) {
    if (contains.includes(a)) {
      blocked.push({ code: 'ALLERGEN', detail: a, message: `${dish.name} contains ${labelOf(a)}, which you are allergic to` });
      continue;
    }
    const hint = NAME_SUGGESTS.find(([al, re]) => al === a && re.test(dish.name));
    if (hint) cautions.push(`${dish.name}: ${hint[2]}`);
    if (!(TAGGED_ALLERGENS as readonly string[]).includes(a)) {
      cautions.push(`${dish.name}: restaurants do not tag ${labelOf(a)}, so we cannot guarantee it is free of it`);
    }
  }
  for (const word of who.otherAllergies) {
    if (namedIn(dish.name, word)) {
      blocked.push({ code: 'ALLERGEN', detail: word, message: `${dish.name} contains ${word}, which you are allergic to` });
    } else {
      cautions.push(`${dish.name}: restaurants do not tag ${word}, so we cannot guarantee it is free of it`);
    }
  }
  return { ok: blocked.length === 0, blocked, cautions };
}

/** Loosest to strictest. Everything a stricter diet allows, a looser one allows too. */
const STRICTNESS: Diet[] = ['nonveg', 'eggetarian', 'veg', 'jain'];
export const stricter = (a: Diet, b: Diet | null | undefined): Diet => (b && STRICTNESS.indexOf(b) > STRICTNESS.indexOf(a) ? b : a);
/** The diet someone needs to eat what this text names: "chicken biryani" needs nonveg. Null if it names no meat or egg. */
export const dietFor = (text: string): Diet | null => (MEAT.test(text) || /\bnon[ -]?veg/i.test(text) ? 'nonveg' : EGG.test(text) ? 'eggetarian' : null);

/** Combine the saved profile with restrictions stated later. The result is never looser than the profile. */
export function narrow(base: Eligibility, extra: { allergens?: unknown; diet?: Diet | null }): Eligibility {
  const add = normalizeAllergens(extra.allergens ?? []);
  return {
    diet: stricter(base.diet, extra.diet),
    allergens: [...new Set([...base.allergens, ...add.allergens])].sort(),
    otherAllergies: [...new Set([...base.otherAllergies, ...add.otherAllergies])].sort(),
  };
}

export const isKnownAllergen = (a: string) => CANONICAL.has(a);
