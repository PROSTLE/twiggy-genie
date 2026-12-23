/**
 * Numbers in words, as people in India say prices and times: "three fifty", "twelve hundred", "dedh sau",
 * "saadhe teen sau", "paune do ghante", "पैंतीस मिनट". Hindi has its own word for every number up to 99, so
 * the lists below are complete, not samples. Words that also mean something else ("do" is two and "give")
 * become a number only next to a unit, a multiplier or a limit.
 */
const ENGLISH: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
  twenty: 20, thirty: 30, forty: 40, fourty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90, dozen: 12,
};
/** 1 to 99. Spelling variants differ mostly in doubled letters and a silent h, which `fold` removes. */
const HINDI = `ek|do|teen tin|char chaar|paanch panch|chhe che chhah chah chhai|saat|aath|nau|das dus|gyarah igyarah gyaarah|barah|terah|chaudah choudah chodah|pandrah pandhrah pundrah|solah|satrah satarah|atharah|unnis|bees|ikkis|bais bayis baees|teis teyis tayis|chaubis chobis|pachis|chhabbis|sattais satais|atthais|untis unatis unattis|tees|iktis ikatis ikattis|battis|taintis tetis tentis|chautis chauntis|paintis paitis|chhattis|saintis saitis|adtis artis arhtis|untalis unchalis|chalis|iktalis ikatalis|bayalis byalis biyalis|tetalis taintalis tirtalis|chavalis chauvalis|paintalis paitalis|chhiyalis|saintalis saitalis|adtalis artalis arhtalis|unchas unanchas|` +
  `pachas|ikyavan ikavan|bavan|tirpan tirepan trepan|chauvan chavan|pachpan pachapan|chhappan|sattavan|atthavan|unsath|saath|iksath|basath|tirsath tiresath|chausath|painsath paisath|chhiyasath|sadsath sarsath|adsath arsath|unhattar|sattar|ikhattar ikahattar|bahattar|tihattar|chauhattar|pachhattar pachahattar pichhattar pichahattar|chhihattar|satattar sathattar satahattar|athhattar athahattar|unasi|assi|ikyasi|bayasi|tirasi|chaurasi|pachasi pichasi|chhiyasi|satasi|athasi|navasi|nabbe navve nabbay|` +
  `ikyanve ikyanave|banve banave|tiranve tiranave|chauranve chauranave|pachanve panchanve pichanve pachanave|chhiyanve chhiyanave|sattanve sattanave|atthanve atthanave|ninyanve ninyanave ninanve`;
const DEVANAGARI = 'एक|दो|तीन|चार|पांच पाच|छह छः छ छे|सात|आठ|नौ|दस|ग्यारह|बारह|तेरह|चौदह|पंद्रह पन्द्रह पंदरह|सोलह|सत्रह|अठारह अट्ठारह|उन्नीस|बीस|इक्कीस|बाईस बाइस|तेईस तेइस|चौबीस|पच्चीस पचीस|छब्बीस|सत्ताईस सत्ताइस|अट्ठाईस अट्ठाइस अठाईस|उनतीस उन्तीस|तीस|इकतीस इकत्तीस|बत्तीस|तैंतीस तेंतीस|चौंतीस चौतीस|पैंतीस|छत्तीस|सैंतीस|अड़तीस|उनतालीस|चालीस|इकतालीस|बयालीस|तैंतालीस|चौवालीस चवालीस|पैंतालीस|छियालीस|सैंतालीस|अड़तालीस|उनचास|' +
  'पचास|इक्यावन|बावन|तिरपन|चौवन|पचपन|छप्पन|सत्तावन|अट्ठावन अठावन|उनसठ|साठ|इकसठ|बासठ|तिरसठ|चौंसठ चौसठ|पैंसठ|छियासठ|सड़सठ|अड़सठ|उनहत्तर|सत्तर|इकहत्तर|बहत्तर|तिहत्तर|चौहत्तर|पचहत्तर पिचहत्तर|छिहत्तर|सतहत्तर|अठहत्तर|उनासी|अस्सी|इक्यासी|बयासी|तिरासी|चौरासी|पचासी पिचासी|छियासी|सत्तासी|अट्ठासी अठासी|नवासी|नब्बे|इक्यानवे|बानवे|तिरानवे|चौरानवे|पचानवे पंचानवे|छियानवे|सत्तानवे|अट्ठानवे अठानवे|निन्यानवे';
const foldHindi = (w: string) => w.normalize('NFD').replace(/\u093c/g, '').replace(/\u0901/g, '\u0902').normalize('NFC');
export const fold = (w: string) => (/[\u0900-\u097f]/.test(w) ? foldHindi(w) : w.replace(/w/g, 'v').replace(/chh/g, 'ch').replace(/aa/g, 'a').replace(/ee|ii/g, 'i').replace(/([a-z])\1/g, '$1').replace(/(?<=[aeiou])h$/, ''));
const table = (list: string) => list.split('|').flatMap((names, i) => names.split(' ').map((n) => [fold(n), i + 1] as [string, number]));
export const HINDI_NUMBERS = new Map([...table(HINDI), ...table(DEVANAGARI)]);

/** "Sava" adds a quarter, "saadhe" a half, "paune" takes a quarter off. "Dedh" is one and a half, "dhai" two and a half. */
const FRACTION: Record<string, 'sava' | 'dedh' | 'dhai' | 'sadhe' | 'paune' | 'half'> = {
  sava: 'sava', dedh: 'dedh', derh: 'dedh', ded: 'dedh', dedhh: 'dedh', der: 'dedh', dhai: 'dhai', adhai: 'dhai', dhaai: 'dhai', dai: 'dhai', sadhe: 'sadhe', sade: 'sadhe', sarhe: 'sadhe', paune: 'paune', pone: 'paune', paun: 'paune', pona: 'paune', pauna: 'paune', adha: 'half', adhe: 'half', ada: 'half', ade: 'half', half: 'half',
  'सवा': 'sava', 'डेढ': 'dedh', 'ढाई': 'dhai', 'अढाई': 'dhai', 'साढे': 'sadhe', 'पौने': 'paune', 'पौन': 'paune', 'आधा': 'half', 'आधे': 'half',
};
const TIMES: Record<string, number> = { hundred: 100, hundreds: 100, sau: 100, soo: 100, thousand: 1000, hazar: 1000, hajar: 1000, k: 1000, lakh: 100_000, lac: 100_000, 'सौ': 100, 'हजार': 1000, 'लाख': 100_000 };
const MONEY = /^(?:₹|rs|rs\.|rupees?|rupe|rupa?iye|rupiye|rupa?y[ea]s?|rupai|rupay|rupiya|rupaiya|rupya|rupye|inr|bucks?|रुपय[ेा]|रुपए|रुपये)$/, MINUTE = /^(?:min|mins|minutes?|minat|mint|mints|मिनट|मिनिट)$/, HOUR = /^(?:hours?|hrs?|ghant[aeo]|ghante|ghnt[ae]|घंट[ेाो]|घण्ट[ेा])$/;
/** What may follow a bare number so that it can only be a limit. */
const LIMITER = /^(?:ke|k|se|tak|max|maximum|only|hi|ya|ka|ki|के|से|तक|का|की|ही|या)$/;
const BEFORE_PRICE = /^(?:under|below|budget|limit|max|maximum|within|upto|to|over|than|only|most|of|is|for|cap|spend|around|about|at|hai|sirf|just)$/;

const plain = (w: string) => (w in ENGLISH ? ENGLISH[w] : HINDI_NUMBERS.get(fold(w)));
const fractionOf = (w: string) => FRACTION[fold(w)] ?? FRACTION[w];
const timesOf = (w: string) => TIMES[fold(w)] ?? TIMES[w];

interface Num { value: number; len: number; strong: boolean }
/** The number that starts at i, in as many words as it has. `strong`: nothing else could be meant. */
function numberAt(w: string[], i: number): Num | null {
  let value: number | undefined, at = i, strong = false;
  const first = w[at] ?? '', fraction = fractionOf(first);
  if (/^\d+(?:\.\d+)?$/.test(first)) { value = Number(first); at++; if (w[at] === 'and' && w[at + 1] === 'a' && w[at + 2] === 'half') { value += 0.5; at += 3; strong = true; } }
  else if (fraction) {
    at++;
    const next = plain(w[at] ?? '') ?? (/^\d{1,2}$/.test(w[at] ?? '') ? Number(w[at]) : undefined);
    if (fraction === 'dedh') value = 1.5;
    else if (fraction === 'dhai') value = 2.5;
    else if (fraction === 'half') value = 0.5;
    else if (next !== undefined && next < 100) { value = next + { sava: 0.25, sadhe: 0.5, paune: -0.25 }[fraction]; at++; }
    else if (fraction === 'sava') value = 1.25;
    else if (fraction === 'paune') value = 0.75;
    else return null;
    if (/^(?:a|an|of)$/.test(w[at] ?? '') && fraction === 'half') at += w[at] === 'of' && /^an?$/.test(w[at + 1] ?? '') ? 2 : 1;
  } else {
    value = plain(first);
    if (value !== undefined) {
      at++;
      const ones = ENGLISH[w[at] ?? ''];
      if (first in ENGLISH && value >= 20 && value % 10 === 0 && ones !== undefined && ones < 10) { value += ones; at++; }
      if (w[at] === 'and' && w[at + 1] === 'a' && w[at + 2] === 'half') { value += 0.5; at += 3; strong = true; }
    } else if (/^an?$/.test(first) && timesOf(w[i + 1] ?? '')) { value = 1; at++; }
    else if (timesOf(first) && first !== 'k') value = 1;
    else return null;
  }
  // "Teen so rupe": "so" is a hundred only between a Hindi number and a price word.
  const isSo = w[at] === 'so' && HINDI_NUMBERS.has(fold(first)) && (MONEY.test(w[at + 1] ?? '') || LIMITER.test(w[at + 1] ?? ''));
  const times = isSo ? 100 : timesOf(w[at] ?? '');
  if (times && !(w[at] === 'k' && !/^\d/.test(first))) {
    if (w[at] === 'k' && /^(?:andar|under|ander|niche|neeche|liye|bhitar)$/.test(w[at + 1] ?? '')) return { value, len: at - i, strong }; // "300 k andar"
    value *= times; at++; strong = true;
    const skip = /^(?:and|aur|और)$/.test(w[at] ?? '') ? 1 : 0, rest = numberAt(w, at + skip);
    const after = rest ? w[at + skip + rest.len] : undefined;
    // "Two hundred one dosa" is 200 and one dosa. "Two hundred fifty" is 250.
    if (rest && rest.value < times && Number.isInteger(rest.value) && !/^\d/.test(w[at + skip]!) && (rest.value > 10 || after === undefined || !/^[\p{L}\p{M}]/u.test(after) || MONEY.test(after) || (LIMITER.test(after) && !/^(?:do|दो)$/.test(w[at + skip]!)))) { value += rest.value; at += skip + rest.len; }
  }
  return { value, len: at - i, strong };
}

/** The message with every price and time in words turned into digits, and every hour into minutes. */
export function numbersToDigits(message: string): string {
  const s = message.replace(/(\d)(?=(?:k|rs|min|mins|minutes?|hrs?|hours?)\b)/g, '$1 ').replace(/\b1\/2 (?=(?:an )?(?:hour|hr|ghant))/g, 'half ')
    .replace(/\b(?:three|3) quarters? of an hour\b/g, '45 minutes').replace(/\b(?:a |one )?quarter (?:of an )?hour\b/g, '15 minutes')
    .replace(/\b(an|one|\d+|two|three)? ?hours? and a (half|quarter)\b/g, (_, n: string | undefined, part: string) => `${60 * (n && n !== 'an' ? ENGLISH[n] ?? Number(n) : 1) + (part === 'half' ? 30 : 15)} minutes`)
    .replace(/\bhalf an? (?=hour|hr)/g, 'half ');
  const parts = s.match(/₹|\d+(?:\.\d+)?|[\p{L}\p{M}']+\.?|[^\s\p{L}\p{M}\d]|\s+/gu) ?? [], words = parts.map((p, k) => [p.replace(/\.$/, ''), k] as const).filter(([p]) => p.trim());
  const w = words.map(([p]) => p), out = [...parts];
  for (let i = 0; i < w.length; i++) {
    const n = numberAt(w, i) ?? (/^an?$/.test(w[i]!) && HOUR.test(w[i + 1] ?? '') ? { value: 1, len: 1, strong: false } : null);
    if (!n) continue;
    const next = w[i + n.len] ?? '', afterGive = /^(?:kar|kr|de|bhej|laga|manga|mangwa|dikha|bata|कर|दे|भेज|मंगा|दिखा)$/.test(w[i - 1] ?? '') && /^(?:do|दो)$/.test(w[i]!);
    if (afterGive && !n.strong) continue;
    if (fold(w[i]!) === 'sath' && w[i - 1] === 'ke') continue; // "ke saath" is "with"
    let text: string | undefined, len = n.len;
    if (HOUR.test(next)) { text = `${Math.round(n.value * 60)} minutes`; len++; }
    else if (!Number.isInteger(n.value)) continue;
    else if (/^\d/.test(w[i]!) && !n.strong) continue;
    else if (n.strong || MINUTE.test(next) || MONEY.test(next) || (n.value > 10 && LIMITER.test(next))) text = String(n.value);
    // "Three fifty", "two ninety nine": only as a price.
    else if (n.value < 20 && w[i]! in ENGLISH) {
      const tens = numberAt(w, i + n.len), then: string = tens ? w[i + n.len + tens.len] ?? '' : '';
      if (tens && w[i + n.len]! in ENGLISH && tens.value >= 10 && tens.value < 100 && !tens.strong && (BEFORE_PRICE.test(w[i - 1] ?? '') || i === 0 || /^(?:is|max|maximum|only|or|tops|limit|tak|ke|se)$/.test(then) || MONEY.test(then))) { text = String(n.value * 100 + tens.value); len += tens.len; }
    }
    if (text === undefined) continue;
    const from = words[i]![1], to = words[i + len - 1]![1];
    out[from] = text;
    for (let k = from + 1; k <= to; k++) out[k] = '';
    i += len - 1;
  }
  // "1 hour 15 minutes"
  return out.join('').replace(/\b(\d+) minutes(?:,? (?:and |aur )?)(\d{1,2}) ?(?:minutes?|mins?|मिनट)(?![\p{L}])/gu, (all, a: string, b: string) => (Number(a) >= 60 && Number(b) < 60 ? `${Number(a) + Number(b)} minutes` : all));
}
