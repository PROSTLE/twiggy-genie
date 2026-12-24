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
import { untaggedFood } from './foods';
import { closestAllergen, dietFor, normalizeAllergens } from './guardrails';
import { editDistance, inOneDish, isMenuWord, singular } from './menu-words';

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
const STOP = wordSet('handle manage deal get order want need show find give bring add make suggest recommend something anything can could please so but what which is are does do i i\'m im we my he she they it this that these those them have has will would then because if when help thanks food foods lunch dinner breakfast ' +
  'chahiye mangao kya lekin just only in at from with for on since very badly severely really btw actually though now today more much alone spicy wala wali ke ka products items me who not no here there first except us half quite nahi hai to into assume yes gets check cause causes forget remember note consider');
/** Foods people leave out that no restaurant tags. We cannot verify these, so checkout asks for a second yes. */
const INGREDIENT: Record<string, string> = {
  onion: 'onion', pyaz: 'onion', pyaaz: 'onion', pyaj: 'onion', pyaaj: 'onion', kanda: 'onion', प्याज: 'onion', प्याज़: 'onion', garlic: 'garlic', lahsun: 'garlic', lehsun: 'garlic', lehsan: 'garlic', lasun: 'garlic', lasan: 'garlic', लहसुन: 'garlic',
  mushroom: 'mushroom', khumb: 'mushroom', मशरूम: 'mushroom', ginger: 'ginger', adrak: 'ginger', अदरक: 'ginger', coconut: 'coconut', nariyal: 'coconut', नारियल: 'coconut', sugar: 'sugar', cheeni: 'sugar', chini: 'sugar', shakkar: 'sugar', चीनी: 'sugar', diabetic: 'sugar', diabetes: 'sugar',
  pork: 'pork', beef: 'beef', besan: 'besan', chana: 'chana', hing: 'hing', legume: 'legumes',
  coriander: 'coriander', cilantro: 'coriander', dhaniya: 'coriander', dhania: 'coriander', धनिया: 'coriander', capsicum: 'capsicum', msg: 'msg', ajinomoto: 'msg', gelatin: 'gelatin', gelatine: 'gelatin', palm: 'palm oil', strawberry: 'strawberry', kiwi: 'kiwi', pineapple: 'pineapple', drumstick: 'drumstick', honey: 'honey', pudina: 'mint', mint: 'mint', fenugreek: 'fenugreek',
};
const ingredient = (w: string) => INGREDIENT[w] ?? INGREDIENT[w.replace(/s$/, '')];
/** "Onoin", "garlick", "mashroom": forgiven only where the sentence rules something out. */
const closestIngredient = (w: string) => (w.length < 5 || isMenuWord(w) ? undefined : INGREDIENT[Object.keys(INGREDIENT).find((k) => k.length > 4 && k[0] === w[0] && Math.abs(k.length - w.length) < 2 && (editDistance(k, w) <= 1 || [...k].sort().join('') === [...w].sort().join(''))) ?? '']);
/** Words from dish names that are also something a person can be allergic to. Read as a food only where a food was asked for. */
const ALSO_FOOD = wordSet('methi gobi cabbage cauliflower palak spinach peas matar bhindi okra beetroot carrot gajar tamatar chicken mutton rice lemon aloo potato potatoes tomato tomatoes chocolate dal lentil lentils chole chickpea chickpeas masala spices spice corn banana mango chilli chillies chili mirchi bread roti naan bean beans rajma sprouts brinjal baingan');
/** The same, with every other food that no kitchen tags (foods.ts). */
const alsoFood = (w: string) => ALSO_FOOD.has(w) || (untaggedFood(w) !== undefined && ingredient(w) === undefined);
/** Dish words that are too broad to ban: "no masala" is about the taste, and "no chicken" is a diet. */
const NOT_BANNED = wordSet('masala spice spices chicken mutton meat oil tel salt namak mirch mirchi chilli chillies chili chilies pepper tea chai coffee color colour ketchup');
/** "Can't eat", "nahi khate": about the body or a rule of life, and not about this order ("I don't want the dosa"). */
const EAT = /^(?:eat|eats|eating|drink|drinks|digest|tolerate|consume|have|touch|take)$/, EAT_HINDI = /^(?:kha|khaa|khana|khaana|khata|khaata|khate|khaate|khati|khaati|khatey|peeta|peete|peeti|peena|pina|pachta|pachti|pach|suit|chalta|chalti|chalega|chalegi|allowed|खाता|खाते|खाती|खाना|पीता|पीते|पीती|चलेगा|पचता|khaunga|khaungi|khayenge|dalna|daalna|dalo|daalo|dale|daale|milana)$/;
/** "I can't eat now", "bahar nahi khata": not a food. */
const NOT_EATEN = wordSet('much late early outside alone before after until till here today tonight raw again already abhi aaj kal bahar zyada jyada jada itna itni kuch kuchh hum main mai wo woh raat din subah shaam ghar koi bilkul kabhi log sab yahan wahan bas ab itne haath meat veg nonveg egg fish spicy meals meal fast fasting solid solids those these them they that this well properly');
/** "Allergic", "alergy", "anaphylaxis", "intolerant", "ऐलर्जी": an illness, as opposed to a preference, however it is spelled. */
const ILLNESS = /^(?:a+l+[aeiou]?r+[gj]\w*|allegr\w*|anaph\w+|epi-?pens?|intoll?[ea]r\w*|c(?:eo|oe|e)liacs?|[एऐअ]लर्?[जग][\p{L}\p{M}]*|स[ीि]ल[ीि][एय]?क)$/u;
const isIllness = (w: string) => ILLNESS.test(w);
/** Says no to what comes after it. */
const NO = /^(?:0|zero|non|un|sans|exclude\w*|omit\w*|ban|banned|lose|ditch|stop|stopped|quit|no|not|neither|never|without|w\/o|bina|avoid\w*|minus|excluding|except|besides|nothing|none|hate\w*|dislike\w*|skip|hold|cannot|cant|dont|doesnt|isnt|mustnt|बिना|\p{L}+n't)$/u;
/** Says no to what comes just before it: "peanut mat dalna", "doodh mana hai", "peanuts not allowed". */
const NO_AFTER = /^(?:banned|forbidden|prohibited|nako|nakko|venda|vendam|beda|vaddu|vendaam|not|never|nahi|nahin|mat|na|mana|manaa|\p{L}+n't|नहीं|मत|मना)$/u;
/** What a food does to someone who should not have it. Clear enough to act on without asking. */
export const HARM = /^(?:migraines?|cramps?|breath\w*|itch\w*|khujli|acidity|acid|hospitali[sz]\w*|asthma\w*|gag|bloat\w*|chok\w*|ulti|daane|dast|ulcers?|faints?|fainted|problems?|issues?|trouble|react(?:s|ions?)?|sensitiv\w*|sick|ill|rash|hives|swell\w*|vomit\w*|die|dying|kills?|upsets?|hurts?|deadly|dangerous|poison\w*|sooj\w*|swollen|kharab|parhez|dikkat|takleef|समस्या|परेशानी|तकलीफ|दिक्कत)$/u;
const E = String.raw`(?<![\p{L}\p{M}\p{N}'])`, F = String.raw`(?![\p{L}\p{M}\p{N}])`, any = (...words: string[]) => new RegExp(`${E}(?:${words.join('|')})${F}`, 'u');
/** What only a body does that should not have had the food. Enough on its own: we ask, even if we do not know the food. */
const REACTION = any('rash(?:es)?', 'hives', 'welts?', 'blister\\w*', 'itch\\w*', 'swell\\w*', 'swollen', 'wheez\\w*', 'throat (?:\\w+ ){0,3}?(?:clos\\w*|shut\\w*|tight\\w*|itch\\w*|swell\\w*|burn\\w*)', "(?:can'?t|cannot|couldn'?t|trouble|difficulty|stop|stops|stopped) breath\\w*",
  'doubled over', 'in pain', 'airways?', 'pitti', 'oxygen', 'saans (?:\\S+ )?(?:atk\\w*|ruk\\w*|phool\\w*|band)', '(?:neel[aie]|blue) (?:pad\\w*|ho\\w*|in the face|lips?)', '(?:honth|hoth|hont) (?:\\S+ )?neel\\w*', 'होंठ (?:[^ ]+ )?नील[\\p{L}\\p{M}]*', 'break(?:s|ing)? (?:\\w+ )?out', 'broke (?:\\w+ )?out', 'khujl\\w*', 'khaj', 'khaaj', 's(?:oo|u|o)jh?an', 's(?:oo|u)jh?(?: |t|n)\\w*', 'chh?a[ck]att?[ea]\\w*', 'chatt?e', '(?:daa?n[ea]|dhabbe|nishan) (?:\\S+ )?(?:aa?|aat[ei]|nikal\\w*|pad\\w*|ho|hot[ei])', '(?:lal|laal) (?:lal|laal|daa?n[ea]|dhabbe|nishan|ho|pad)\\w*',
  '[pf]h?ode', '[pf]h?unsi\\w*', 'chh?a+le', '(?:nahi|na) (?:hazam|hajam|pach\\w*)', '(?:hazam|hajam|pach\\w*) (?:hi )?(?:nahi|na)', '(?:हज़म|हजम|पच[\\p{L}\\p{M}]*) (?:ही )?नहीं', 'नहीं पच[\\p{L}\\p{M}]*', 'रि[एय][ेै]?क्शन', 'gal[ae] (?:\\S+ ){0,2}?(?:bandh?|baith\\w*|soo?j\\w*|ghut\\w*|chok\\w*|jal\\w*|pakad\\w*)', 'dam ghut\\w*', '(?:honth|hoth|hont|jeebh|muh|munh|chehr[ae]) (?:\\S+ ){0,2}?(?:soo?j\\w*|lal|laal|jal\\w*|phool\\w*)',
  'खुजली', 'सूज[\\p{L}\\p{M}]*', 'चकत्त[\\p{L}\\p{M}]*', '(?:दाने|धब्बे)', 'फोड़[\\p{L}\\p{M}]*', 'फुंसी', 'छाले', 'गला (?:[^ ]+ ){0,2}?(?:बंद|बन्द|बैठ[\\p{L}\\p{M}]*|सूज[\\p{L}\\p{M}]*|घुट[\\p{L}\\p{M}]*|जल[\\p{L}\\p{M}]*)', 'दम घुट[\\p{L}\\p{M}]*');
/** "Sent me to the hospital", and not "deliver to the hospital gate". */
const HOSPITALISED = /\b(?:sen[dt]s?|put|puts|landed|end(?:s|ed)?|took|takes) (?:\w+ ){0,4}?hospital\b|= ?hospital\b|\bhospital (?:jana|jaana|jaani|pahunch\w*|le ?jana|bhar?ti|admit\w*|for (?:me|my|him|her))\b/;
/** What can have other causes ("I'm sick today, send khichdi"). Needs a food that caused it. */
const UNWELL = any('sick', 'ill', 'vomit\\w*', 'thr(?:ow|ows|ew|owing) up', 'puk(?:e|es|ed|ing)', 'nause\\w*', 'diarr?h?oea', 'diarr?hea', 'loose ?motions?', '(?:stomach|tummy|belly)', 'cramps?', 'bloat\\w*', 'gas', 'gassy', 'faint\\w*', 'pass(?:es|ed)? out', 'headaches?', 'migraines?', 'dizzy', 'hospital\\w*', 'emergency', 'icu', 'ambulance', 'react\\w*', 'reactions?', 'breath\\w*', 'saans', 'sans', 'acidity', 'heartburn', 'gout', 'flares?', 'pains?', 'painful', 'blotch\\w*', 'numb\\w*', 'sunn', 'माइग्रेन', 'सुन्न', 'दुख[\\p{L}\\p{M}]*',
  'ulti\\w*', 'matli', 'pet', 'marod\\w*', 'dast', 'gas', 'jee', 'chakkar', 'behosh\\w*', 'b[ie]e?maa?r', 'tabi?yat', 'sar ?dard', 'dard', 'takli?ee?f', 'dikkat', 'pareshani', 'problems?', 'issues?', 'trouble', 'jalan', 'gudgud\\w*', 'aspatal', 'haspatal', 'chok\\w*', 'kills?', 'maar', 'उल्टी', 'उलटी', 'पेट', 'मरोड़', 'दस्त', 'चक्कर', 'बेहोश', 'बीमार', 'तबीयत', 'तबियत', 'दर्द', 'तकलीफ', 'तकलीफ़', 'दिक्कत', 'परेशानी', 'समस्या', 'साँस', 'सांस', 'अस्पताल', 'जलन', 'एसिडिटी', 'गैस');
/** "Bhindi se", "mango khate hi", "makes me", "after eating": points at the food. */
const CAUSE = any('se', 'kh?a+t[aei]', 'khaa?n[ea]', 'khaa?y[aei]', 'khaa?(?:ke|kar)', 'kha (?:ke|kar|li\\w*|le\\w*)', 'pee?t[aei]', 'pee?n[ea]', 'pi(?:ya|ke|kar)', 'after', 'eats?', 'ate', 'eating', 'having', 'had', 'has', 'drinks?', 'drinking', 'makes?', 'made', 'leaves? (?:me|him|her|us|them|my)', 'gives?', 'gave', 'causes?', 'caused', 'triggers?', 'from', 'with', 'to', 'means?', 'sends?', 'sent', 'whenever', 'every time', 'से', 'खात[ेाी]', 'खान[ेा]', 'खाय[ाी]', 'खा(?:के|कर)', 'पीत[ेाी]', 'पीन[ेा]');
/** Somebody decided that this food is out. */
const FORBIDDEN = any('zeh[ae]r', 'jeh[ae]r', 'poison', 'dushman\\w*', 'enem\\w*', '(?:stays?|kept|keep|staying) out', 'finished for (?:me|him|her|us)', 'over for (?:me|him|her|us)', 'ज़हर', 'जहर', 'दुश्मन[\\p{L}\\p{M}]*', 'mana+', 'ma?na (?:kiya|kar\\w*|hai)', 'bandh? (?:\\S+ ){0,2}?(?:kiya|kar\\w*|kr\\w*|hai|h|hain|bol\\w*|mera|meri)', 'banned', 'forbidden', 'prohibited', 'parh?ej', 'parhez', 'avoid\\w*', 'off(?:-| )limits', 'not allowed', '(?:gave|given|giving) up', '(?:stay|staying|stayed|keep|keeping|kept) (?:off|away)', '(?:put|took|taken|take) (?:me|him|her|us|them) off', 'cut(?:ting)? out', 'bach(?:na|ke|kar)', '(?:door|dur) reh\\w*', 'stopped', 'quit', 'suit nahi', 'nahi suit', "(?:doesn'?t|don'?t|does not|do not|never) (?:suit|agree|sit well|go well)\\w*", '(?:nahi|mat) (?:chalt\\w*|chaleg\\w*|chal sakt\\w*|kha\\w*|khil\\w*|pee?\\w*|de sakt\\w*|dena|pach\\w*|le sakt\\w*)', '(?:bilkul|ekdum|kabhi|strictly) (?:nahi|mat|bandh?|no)', 'chh?od(?: |ne|na|i|a|rakh)\\w*',
  "(?:can'?t|cannot|can not|mustn'?t|must not|shouldn'?t|should not|not supposed to|won'?t|don'?t|do not|doesn'?t|never) (?:\\w+ )?(?:eat|eats|have|touch|take|tolerate|digest|handle|stomach|consume|drink|do)", 'मना', 'मनाही', 'बंद', 'बन्द', 'परहेज', 'परहेज़', '(?:नहीं|मत) (?:चल[\\p{L}\\p{M}]*|खा[\\p{L}\\p{M}]*|खिला[\\p{L}\\p{M}]*|दे|देना|पच[\\p{L}\\p{M}]*|पी[\\p{L}\\p{M}]*)', '(?:बिल्कुल|बिलकुल) (?:नहीं|मत)', 'नहीं');
const MEDICAL = any('\\w+ologist', '\\w*diatrician', 'vaid', 'hakim', 'heart patients?', 'doctors?', 'doc', 'docs', 'dr', 'daktar', 'daaktar', 'dietician', 'dietitian', 'nutritionist', 'physician', 'ulcers?', 'uric', 'gout', 'gathiya', 'kidneys?', 'pathri', 'stones?', 'pregnan\\w*', 'garbh\\w*', 'bp', 'cholesterol', 'thyroid', 'ibs', 'gerd', 'g6pd', 'infants?', 'newborn', 'surgery', 'operation', 'chemo', 'medicines?', 'dawai', 'dawa', 'thinners?', 'warfarin', 'medical\\w*', 'डॉक्टर', 'डाक्टर', 'यूरिक', 'अल्सर', 'किडनी', 'पथरी', 'गर्भ[\\p{L}\\p{M}]*', 'प्रेगनेंट', 'प्रेग्नेंट', 'बीपी', 'थायराइड', 'थायरॉइड', 'दवा', 'दवाई', 'ऑपरेशन');
const SAYS = any('no', 'not', 'without', 'nahi', 'mat', 'na', 'bina', 'told', 'tells?', 'said', 'says', 'advised', 'bol[aei]\\w*', 'kaha', 'ne', 'less', 'kam', 'zero', 'stop\\w*', "\\p{L}+n't", 'नहीं', 'मत', 'बिना', 'ने', 'कहा', 'बोला', 'कम');
/** Anything that could turn a wish into a warning. With one of these in the message, a food in it is never taken as simply wanted. */
const WARY = any('tha', 'thi', 'gay[aei]', 'gai', 'hu[aie]', 'khilaya', 'khila(?:yi|ya|ye|di|diya)', 'khaa?y[aei]', 'khaa?yee', 'pee?ya', 'pila(?:ya|yi)', 'pahunch\\w*', 'pahuch\\w*', 'ended', 'ate', 'took', 'sent', 'gave', 'fed', 'har baar', 'every (?:\\w+ )?time', 'badla', 'oxygen', 'ventilator', 'bistar', 'bed', 'specialist', '\\w+ologist', '\\w*diatrician', 'clinic', 'nurse', '(?:heart|bp|sugar|kidney|cancer) (?:ke )?(?:patients?|mareez)', 'था', 'थी', 'थे', 'गय[ाेी]', 'गई', 'गए', 'हुआ', 'हुई', 'खिलाय[ाीे]', 'पिलाय[ाी]', 'खाय[ाीे]', 'खाई', 'बिस्तर', 'हर बार', 'until', 'used to', 'any ?more', 'no longer', 'earlier', 'pehle', 'once', 'every ?time', 'whenever (?:i|he|she|we|they|my)', 'regret\\w*', 'goes?', 'went', 'turn(?:s|ed)?', 'episodes?', 'attacks?', 'scenes?', 'pay for it', 'suffer\\w*', 'curse\\w*', 'weakness', 'big no', 'no-?go', 'nightmare', 'disaster', 'war', 'trauma\\w*', 'ruin\\w*', 'careful\\w*', 'make sure', 'ensure', 'sure', 'check\\w*', 'alert', 'beware', 'watch', 'warn\\w*', 'mind', 'note', 'remember', 'remov\\w*', 'hat[ao]\\w*', 'nik[aa]l\\w*', 'alag', 'separate\\w*', 'door', 'dur', 'bach(?:ke|na|kar|ao|o)', 'dhyan', 'dhyaan', 'khay?aa?l', 'safe\\w*', 'free(?! with)', 'if', 'agar', 'even', 'bit', 'er', 'icu', 'emergency', 'out', 'warna', 'varna', 'otherwise', 'फ्री', 'अगर', 'वरना', 'alternative\\w*', 'alternate', 'risk\\w*', 'enem\\w*', 'nemesis', 'villains?', 'kryptonite', 'fear\\w*', 'landmines?', 'relationship', 'break ?up', 'broke up', 'at war', 'aa?nkda', 'दुश्मन[\\p{L}\\p{M}]*', 'dushman\\w*', 'dushmani', 'instead', 'except', 'besides', 'other than', 'replac\\w*', 'swap\\w*', 'substitut\\w*', 'traces?', 'contaminat\\w*', 'jagah', 'badle', 'bajaye', 'alaa?wa', 'siwa', 'siwaye', 'skip', 'test(?:ed|s)?', 'positive', 'reports?', 'conditions?', 'scared?', 'afraid', 'terrified', 'dar', 'darr?', 'khatra', 'khatarnak', 'zeh?ar', 'zeher', 'poison\\w*', 'deadly', 'dangerous', 'hat(?:e|es|ed)', 'yuck', 'eww*', 'smell\\w*', 'disgust\\w*', 'last time', 'pichli baar', 'pichhli baar', 'ended', 'landed', 'happened', 'jail', 'dead', 'die', 'dies', 'died', 'dying', 'death', 'mar jaa?\\w*', 'mar jau\\w*', 'jaan', 'body', 'skin', 'immune', 'system', 'tolerance', 'tolerat\\w*', 'digest\\w*', 'hazam', 'hajam', 'haz[am]m', 'pach\\w*', 'baby', 'inhaler', 'pump', 'injections?', 'pills?', 'tablets?', 'antihistamine', 'cetirizine', 'benadryl', 'avil', 'सावधान', 'ध्यान', 'ख्याल', 'ख़्याल', 'हटा[\\p{L}\\p{M}]*', 'निकाल[\\p{L}\\p{M}]*', 'अलग', 'दूर', 'जगह', 'बदले', 'बजाय', 'अलावा', 'सिवा', 'सिवाय', 'खतरा', 'ज़हर', 'जहर', 'डर', 'मर', 'जान', 'शरीर', 'हज़म', 'हजम', 'पच[\\p{L}\\p{M}]*');
/** Right before a food, these ask for it: "extra cheese", "craving egg rolls", "do you have any paneer". */
const ASKS_FOR = any('extra', 'add', 'get', 'send', 'bring', 'give', 'order', 'ordering', 'want', 'wants', 'need', 'crav\\w*', 'love', 'loves', 'loved', 'suggest\\w*', 'recommend\\w*', 'show', 'the best', 'crazy about', 'obsessed with', 'addicted to', 'missing', 'swears? by', 'thinking about(?: that| the)?', 'die for', 'double', 'serve', 'sell', 'plate(?: of)?', 'bowl of', 'glass(?: of)?', 'cup of', 'प्लेट', 'गिलास', 'कप', 'थोड़ा', 'dher saare', 'dher sara', 'khoob');
/** "Can I have eggs", "I'd like some paneer". "When I have eggs" is a story. */
const POLITELY = /(?:(?:can|could|may) (?:i|we)|(?:want|like|love) to|wanna|let me|let'?s|i'?ll|we'?ll|i'?d|do (?:you|u)|you|u) (?:have|eat|try|get|order|like|love)(?: (?:some|any|the|your|a|an|more))* $/;
/** "Dosa with peanut chutney", "her face goes red with peanuts". */
const COMES_WITH = /([\p{L}\p{M}]+) (?:with|and|aur|ke saath|n)(?: (?:the|a|some|extra|lots of|your|that))* $/u;
/** After a food, these ask for it: "paneer chahiye", "tofu stir fry pls", "काजू कतली पैक कर दो". */
const ASKED_FOR = any('please', 'pls+', 'plz+', 'chahiye', 'chahie', 'chaiye', 'dena', 'dedo', '(?:kar|kr|de|bhej|manga|mangwa|dikha|bata|khila|pila|laga|pack|la) do', 'bhej\\w*', 'mangwa\\w*', 'manga\\w*', 'mangao', 'laa?na', 'lao', 'le aao', 'daal\\w*', 'dalwa\\w*', 'dal do', 'khilao', 'khila do', 'dikha\\w*', 'bata\\w*', 'mileg[aei]', 'milt[aei]', 'hai kya', 'hain kya', 'available', 'kitn[aei]', 'kais[aei]', 'khane ka', 'khana hai', 'lovers?', 'suggest\\w*', 'recommend\\w*', 'everyday', 'x ?\\d', '\\d{1,2} (?:pcs|pieces?|plates?|packs?)', 'चाहिए', 'देना', '(?:कर|दे|भेज|मंगा|मंगवा|दिखा|बता|खिला|पिला|लगा|ला) (?:दो|दीजिए|दीजिये)', 'दीजिए', 'भेज[\\p{L}\\p{M}]*', 'मंगा[\\p{L}\\p{M}]*', 'मंगवा[\\p{L}\\p{M}]*', 'लाओ', 'दिखा[\\p{L}\\p{M}]*', 'खिला[\\p{L}\\p{M}]*', 'खाने का', 'है क्या', 'मिलेग[ाीे]', 'मिलत[ाीे]', 'कितन[ेाी]', 'कैस[ेाी]', 'कौन', 'kaun\\w*', 'बताओ', 'पैक', '(?:ke saath|के साथ) (?:ek|do|teen|chaar|char|एक|दो|तीन|चार|\\d{1,2})');
/** Praise, on either side: "paneer is the best", "my fav is prawn koliwada". */
const PRAISE = any('perfect', 'unreal', 'superb', 'fantastic', 'fav\\w*', 'best', 'yum+\\w*', 'delicious', 'tasty', 'amazing', 'awesome', 'badh?iya', 'maz[ae]\\w*', 'maja', 'lajawab', 'pasand', 'kamaal', 'to die for', 'crazy about', 'swears? by', 'lovers?', 'पसंद', 'मज़ा', 'मजा', 'बढ़िया', 'लाजवाब');
/** Right after a food, these start a sentence about it: "peanut is my kryptonite", "kaju aur mera 36 ka aankda", "milk turns me into a balloon". */
const TELLS = /^ *(?!(?:ke saath|के साथ))(?:(?:is|are|was|were|'s|se|ke|ka naam|ko|has|have|had|does|do(?= [a-z]+ to)|did|would|could|will|can|cannot|makes?|turns?|leaves?|gives?|like(?= )|dekh\w*|khaya|khake|kha|sunke|ne|से|को|ने|देख[\p{L}\p{M}]*|खा[\p{L}\p{M}]*)|(?:and|aur|&|और|or|plus) (?:i|me|my|mine|mera|meri|mere|main|mai|mujh\w*|we|us|our|मेर[ेाी]|मैं|मुझ[\p{L}\p{M}]*)|(?:mera|meri|mere|mujhe|mujhko|my|his|her|our|their|i|he|she|we|they|मेर[ेाी]|मुझे))(?![\p{L}\p{M}\p{N}])/u;
/** "2 egg puffs", "एक वेज पनीर रोल": how many, right before the food. */
const COUNT_BEFORE = new RegExp(String.raw`(?:^|\s)(?:\d{1,2}|one|two|three|four|five|six|ek|ekta|do|teen|char|chaar|paanch|एक|दो|तीन|चार|पांच|पाँच)(?: [\p{L}\p{M}]+){0,2} $`, 'u');
/** The same for a question: "is egg included", "how is the tofu". */
const ASKED = any('how', 'what', 'which', 'why', 'where', 'when', 'is', 'are', 'does', 'do', 'any', 'included', 'free with', 'come with', 'comes with', 'fresh', 'canned');
/** What a food does to somebody, or that it is off the list. Whatever else the sentence asks for, that food was not a wish. */
const ABOUT_ME = any('(?:leaves?|turns?) (?:me|him|her|us|them|my|his)', 'for (?:\\w+ ){1,2}?(?:weeks?|months?|years?)', 'makes? (?:me|him|her|us|them|my|his|their)', 'made (?:me|him|her|us|them|my)', 'gives (?:me|him|her|us|them|my|his)', 'gave (?:me|him|her|us|them|my)', 'give (?:him|her|them|my|us) (?:the|a|an|such|bad|really|so) \\w+', '(?:shits?|runs|trots)', 'sends? (?:me|him|her|us|them|my) (?:to|into|straight)', 'do(?:es)? (?:\\w+ ){0,3}?to (?:me|him|her|us|them|my \\w+)', '(?:is|are|was) (?:\\w+ )?(?:out|off|bad|not|never|trouble|hell|torture)', 'what (?:can|could|should|else can) (?:i|we|he|she|they) (?:eat|have|order|get)', 'kya kha\\w* sakt\\w*', 'kya khau\\w*', 'bathroom', 'toilet', 'washroom', 'loo', 'potty', 'never again', 'नहीं', 'क्या खा[\\p{L}\\p{M}]*');
/** "Arbi khane se gala kat jata hai": a part of the body, after a cause. What it does there can be put in any words. */
const BODY_PART = any('gal[ae]', 'muh', 'munh', 'honth\\w*', 'hoth\\w*', 'jeebh', 'zubaan', 'skin', 'pet', 'aankh\\w*', 'naak', 'saans', 'chehr[ae]', 'sar', 'sir', 'haath', 'seena', 'seene', 'stomach', 'tummy', 'throat', 'mouth', 'tongue', 'lips?', 'face', 'eyes?', 'nose', 'chest', 'head', 'bod(?:y|ies)', 'गला', 'गले', 'मुंह', 'मुँह', 'होंठ', 'जीभ', 'त्वचा', 'पेट', 'आंख[\\p{L}\\p{M}]*', 'आँख[\\p{L}\\p{M}]*', 'नाक', 'चेहर[ेा]', 'सिर', 'शरीर', 'बदन');
/** The second half of a dish: "egg puffs", "soya chunks sabzi", "doodh wali chai". */
const DISH_NOUN = wordSet('roll rolls curry fry stir fried rice puff puffs katli barfi burfi bhurji shake milkshake milk bread toast sandwich sauce chutney dip soup salad pizza pasta burger wrap thali sabzi sabji chunks chunk wala wali chai tea coffee cake pastry brownie icecream cream paratha roti naan masala gravy kofta tikka biryani korma koliwada chicken fish buns bun sticks bhel poha upma halwa kheer lassi thandai jalebi jamun gulab kulfi noodles noodle samosa samosas बर्फी कतली करी चटनी रोल शेक चाय वाली वाला मसाला राइस सब्जी हलवा खीर लस्सी टिक्का पराठा');
/** The only words a plain order may have besides dishes, foods and numbers. */
const ORDERING = wordSet("let's i i'd i'll i'm im we we'd we'll us me my you your he she they our want wants wanted need needs would like likes love loves craving crave feel feeling fancy get give bring send add order have has having take make show find search suggest recommend see try eat eating can could do does is are there it this that these those " +
  'what which where how much many some any a an the all both one two three four five six seven eight nine ten dozen plate plates bowl bowls piece pieces with plus extra more and or & + , : also too for to in on of from at please pls plz thanks thank you kindly just only really very so something anything dish dishes food foods item items meal lunch dinner breakfast brunch snack snacks ' +
  'bhai bhaiya yaar arre again mood find near nearby had yesterday last time week zyada roast roasted bhurji maar maarke ke as fried grilled baked stuffed style boss dude bro genie aaj abhi hai khana khane khaana khilao pasand accha acha achha badhiya mast jaldi zara thoda thodi ho jaye birthday party roommate roommates colleague colleagues team parents brother sister mummy papa beta beti bacche bacchon dadi nani girlfriend boyfriend brother\'s sister\'s mom\'s dad\'s wife\'s husband\'s son\'s daughter\'s friend\'s '+
  // How menus talk. Without these, "garlic bread with cheese dip" would be a sentence we do not understand.
  'curry rice pizza pizzas burger burgers sandwich sandwiches wrap wraps bread breads toast rings ring fries dip dips sauce sauces gravy dry semi crispy crunchy soft thanda thandi garam large small regular half full quarter kg gm gms gram grams ml litre ltr pc pcs box combo platter thali cup cups glass bottle jar pack packet size double triple single starter starters main course side sides top topping toppings stuffing filling layer loaded cheesy buttery creamy smoky boiled scrambled poached fry ' +
  'tandoori tawa kadai kadhai handi hyderabadi lucknowi bengali punjabi gujarati rajasthani kerala goan chettinad kashmiri mughlai italian mexican thai continental special homemade desi water juice shake shakes milkshake smoothie coffee tea chai cutlet kebab kabab tikka tikki roll rolls frankie kathi momo momos noodles chowmein manchurian pasta soup salad raita papad pickle chutney sambar rasam lababdar burst melt ' +
  'poori puri paratha parathas kulcha roti chapati bhature saag palak aloo gobi matar methi bhindi rajma chole dal makhani tadka kadhi khichdi poha upma uttapam appam puttu pongal makki bajra jowar ragi rava rawa chaap laddu ladoo barfi burfi katli halwa kheer jalebi rabri kulfi ice cream icecream cake cakes pastry pastries brownie brownies cookie cookies muffin muffins pancake pancakes waffle waffles donut donuts pudding custard biscuit biscuits chips nachos popcorn namkeen mixture bhel sev pakora pakoda pakode bhajiya bhaji vada vadas samosa samosas kachori omelette omelet masala everything dena dalna dikhao bas ka ki ko ke liye wala wali ' +
  'meetha meethi meethe namkeen khatta khatti मीठा मीठी green brown black white red stir organic plain whole dono hot dog cream puff puffs katli chunks sabzi sabji keema stick sticks slice slices pack packs '+
  'dessert desserts sweet sweets spicy spice mild medium hot cold light heavy healthy cheap cheaper cheapest best top rated good great nice tasty yummy delicious fresh new popular favourite favorite usual same quick quickly fast fastest now today tonight under below than within upto up max rs rupees inr ₹ minutes minute mins min veg vegetarian veggie nonveg non jain vegan ' +
  'chinese indian south north street seafood contain contains containing include includes based rich loaded kuch khana chahiye mangao mangwa manga do dedo lao bhejo dikhao mujhe hume ek aur bhi wala wali ka ki ke ko mein hi hello hey genie ok okay yes sure son daughter wife husband kid kids friend friends mom dad family guests people office party home then instead of swap replace change be let lets sounds maybe double single half do doing going go with along side ' +
  'naan roti rotis sandwich toast burger pizza pasta gravy kofta omelette omelet bread shake milkshake juice lassi tea coffee soup kebab kebabs wrap raita pickle papad ' +
  'एक दो तीन चाहिए मुझे हमें मंगाओ मंगवाओ मंगा दे दीजिए और भी कुछ वाला वाली का की के को');
/** The words a question about the menu may have besides those: "is there egg in the brownie?" */
const ASKING = wordSet('what\'s how\'s where\'s isme usme ismein wahan kahin was did has why when if whether got sell sells serve serves menu list tell about know open available made make contain near nearby around place places kitchen restaurant restaurants hai kya kaun kaunsa milega milegi milta kitne kitna price cost costs much safe ok fine good vs or better difference between then tell show options option');
/** Nothing in this clause but ordering words and dishes: "get me two idlis too". */
export const isPlainOrder = (clause: string) => (clean(clause).match(/[\p{L}\p{M}\p{N}']+/gu) ?? []).every((w) => ORDERING.has(w) || isMenuWord(w) || normalizeAllergens([w]).allergens.length > 0 || /^\d+$/.test(w));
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
/** Other shapes of "no peanuts", in the shape that the rules below read. */
const plainly = (s: string) => s.replace(/\bw\/?o\b/g, 'without').replace(/\blactose int\w*/g, 'lactose intolerant')
  .replace(/(?<![\p{L}\p{M}])([\p{L}\p{M}]{3,})(?:-less|(?<=nut|dairy|gluten|egg|onion|garlic|sugar|milk|soy)less)(?![\p{L}\p{M}])/gu, 'no $1') // "peanut-less", "peanutless"
  .replace(/\b(?:keep|leave|keeping|leaving) ((?:[\p{L}\p{M}]+ ){1,4}?)(?:out|away|off)\b/gu, 'without $1')
  .replace(/\b(?:gave|given|giving) up\b/g, 'stopped').replace(/\b(?:react|reacts|reacted|sensitive)(?: (?:badly|badly|really|very|horribly))? to\b/g, 'allergic to')
  .replace(/\b(?:dying|die|kill|killing|jaan de (?:du|dun|dunga|dungi)) for\b/g, 'craving')
  .replace(/\b(?:(?:can|could)(?:'?t|not| not)|never) (?:\w+ ){0,1}?(?:stop (?:thinking|dreaming|talking|craving|eating)(?: about| of)?|get enough(?: of)?|wait (?:for|to (?:eat|have|try|get))|live without|do without|survive without|resist|go wrong with|say no to|get over|get tired of|get bored of|have enough(?: of)?)\b/g, 'craving').replace(/\bnever (?:tired|bored|sick) of\b/g, 'craving')
  .replace(/(?<![\p{L}\p{M}])(maza|maja|mazaa|mood|मज़ा|मजा) (?:hi |bhi |ही )?(?:nahi|नहीं)(?: (?:aa?ta|aayega|aati|hai|h|आता|है))?(?![\p{L}\p{M}])/gu, '$1').replace(/\b(?:no one|nobody|no ?where|none)(?= (?:is )?(?:\w+ )?(?:picking|answering|responding|replying|makes?|cooks?|does|do|beats?|serves?|sells?)\b)/g, 'love how they')
  .replace(/\b(?:why )?(?:is|are) there no\b/g, 'is there').replace(/\b(?:ya|or) (?:nahi|not)\b|या नहीं/g, ' ').replace(/\bmat (?:pu+chh?o|poo?chh?o)\b|\b(?:kanjoosi|kanjusi) (?:mat|nahi|na) \w+|मत पूछो|कंजूसी मत [\p{L}\p{M}]+/gu, ' ').replace(/\bnothing (?:beats|like|better than|comes close to)\b/g, 'love')
  .replace(/\b(?:do not|don'?t|dont|never) (?:be (?:stingy|shy|kanjoos)|skimp|hold back|go easy|cheap out|compromise)(?: (?:with|on))?\b/g, 'add extra').replace(/\b(?:do not|don'?t|dont|never) forget(?: to (?:add|send|put|bring|include|give))?\b/g, 'add')
  .replace(/\b(?:no|koi) (?:problem|problems|worries|issue|issues|rush|hurry|doubt|baat|tension|jaldi|wonder)(?: nahi)?\b/g, ' ').replace(/कोई बात नहीं|चिंता मत करो|कोई जल्दी नहीं/g, ' ').replace(/\b(?:tension|chinta|fikar) (?:mat|na|not) (?:lo|le|karo|kar)\b/g, ' ').replace(/\bwhy not\b/g, 'add')
  .replace(/(?<![\p{L}\p{M}])(?:bina|bagair|बिना) ([\p{L}\p{M}]+)(?: (?:ke|के))? (?=(?:[\p{L}\p{M}]+ ){0,5}(?:maza|maja|mazaa|adhur\w*|mood|kya|मज़ा|मजा|अधूर[\p{L}\p{M}]*)(?: |$))/gu, 'love $1 ').replace(/([\p{L}\p{M}]+) (?:ke bina|ke bagair|के बिना) (?=(?:[\p{L}\p{M}]+ ){0,5}(?:maza|maja|mazaa|adhur\w*|jee|reh|raha|kaisa|kaisi|kaise|कैसा|कैसी|कैसे|मज़ा|मजा|अधूर[\p{L}\p{M}]*|जी|रह)(?: |$))/gu, 'love $1 ').replace(/ (?:suits?|agree|agrees) nahi karta?\b/g, ' nahi khata')
  .replace(/([\p{L}\p{M}]+) *\?+ *(?:no|nope|never|not|nah|nahi|nahin)(?![\p{L}\p{M}])/gu, '$1 nahi '); // "peanuts? no way"
interface Token { w: string; at: number; end: number }

/** Finds every food the user rules out, and remembers which words said so. */
function scan(message: string) {
  const s = plainly(clean(message)).replace(/ - /g, ' : ').replace(/🥜|🥚|🥛|🧀|🦐|🍤|🦞|🦀|🌰/gu, (e) => ` ${EMOJI[e]} `);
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
  const use = (from: number, to: number) => { for (let i = Math.max(from, 0); i <= Math.min(to, n - 1); i++) used.add(i); };
  const keepOut = (foods: string[], from: number, to = from) => { foods.forEach((f) => found.add(f)); use(from, to); };

  /** The known food at i, one or two words long ("tree nuts", "shell fish"). Spelling is forgiven in a sentence that rules something out. */
  const foodAt = (i: number): { foods: string[]; len: number } | null => {
    for (const len of [2, 1]) {
      const words = tokens.slice(i, i + len).map((t) => t.w);
      if (i < 0 || words.length < len || words.some((w, k) => isAllergy(i + k) || JOIN.has(w) || w === 'free' || !/^[\p{L}\p{M}']+$/u.test(w))) continue;
      const { allergens } = normalizeAllergens([words.join(' ')]);
      if (allergens.length) return { foods: allergens, len };
      if (len === 2) continue;
      if (ingredient(words[0]!)) return { foods: [ingredient(words[0]!)!], len };
      const meant = rulesOut && !isMenuWord(words[0]!) ? closestAllergen(words[0]!) : null;
      if (meant) return { foods: normalizeAllergens([meant]).allergens, len };
      const near = rulesOut ? closestIngredient(words[0]!) : undefined;
      if (near) return { foods: [near], len };
    }
    return null;
  };
  /** "egg" in "egg fried rice", "butter" in "butter chicken": part of a dish, not something to avoid. */
  const inDish = (i: number, len = 1) => [[i, i - 1], [i + len - 1, i + len]].some(([food, next]) => isMenuWord(word(next!)) && !PLAIN.has(word(next!)) && !foodAt(next!) && inOneDish(word(food!), word(next!)));
  /** A word that may be the name of a food we do not know: "kiwi". */
  const maybeFood = (i: number) => /^[\p{L}\p{M}]{3,}$/u.test(word(i)) && !STOP.has(word(i)) && !ABOUT.has(word(i)) && !IN_LIST.has(word(i)) && !SUBJECT.has(word(i)) && !isMenuWord(word(i)) && !isAllergy(i) && !saysNo(i) && !denied.has(i) && !EAT_HINDI.test(word(i)) && !HARM.test(word(i));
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
      if (any && word(i) === 'anything') { do i++; while (/^(?:with|containing|contains|made|of|from|that|has|have)$/.test(word(i))); continue; } // "peanuts or anything with milk"
      if (allergy && alsoFood(word(i)) && !inDish(i)) { keepOut([word(i)], i); any = true; i++; continue; } // "allergic to chicken"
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
      for (let k = i + 1; k < n && !FULL_STOP.test(word(k)) && !CONTRAST.has(word(k)) && !REQUEST.has(word(k)) && !SUBJECT.has(word(k)) && !EXCEPT.has(word(k)) && !saysNo(k) && !(word(k) === ',' && !foodAt(k + 1) && !JOIN.has(word(k + 1))); k++) denied.add(k);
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
    if (/^(?:c(?:eo|oe|e)liac|स[ीि]ल)/u.test(s.slice(tokens[i]!.at))) { found.add('gluten'); understood = true; }
  });
  const vague = /\b(?:food|dietary|diet) (?:issues?|restrictions?|problems?|requirements?|sensitiv\w*|intoleran\w*)\b|\b(?:break|breaks|broke) out in (?:hives|a rash|rashes)\b/.test(s); // somebody has something, and no food is named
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
    const fine = (i: number) => /^(?:(?:is|are|'s) )?(?:fine|ok|okay|allowed|safe|good)(?: (?:for|with) (?:me|us|him|her|them))?$/.test(tokens.slice(i + 1, hi).map((t) => t.w).join(' ').replace(/ ,.*| but .*/, '')); // "milk is ok in tea" is not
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

  /** A word that may be a food, or may not: worth a question. */
  const wonder = (i: number) => { if (i < 0 || i >= n) return; const w = singular(word(i)); if (found.has(w)) return; doubtful.add(w); spoken.add(word(i)); doubtfulWords.add(i); };

  // ---- 2. "no", "without", "can't have"…, and what a plain order looks like
  tokens.forEach((_, i) => {
    if (saysNo(i) && !denied.has(i + 1) && !/^(?:only|just)$/.test(word(i + 1)) && !denied.has(i)) {
      // "No peanuts", "can't eat any peanuts", "do not add milk": a few small words may stand in between.
      let k = i + 1;
      while (k < n && k - i <= 5 && !foodAt(k) && !FULL_STOP.test(word(k)) && word(k) !== ',' && !CONTRAST.has(word(k)) && !/^(?:extra|more|sure|decide|mind|know|forget|only|just|between)$/.test(word(k))) k++;
      const first = foodAt(k);
      if (first && !inDish(k, first.len) && forward(k, false)) used.add(i);
      // "No corn", "can't eat kiwi": foods that no kitchen tags. One we know is ruled out, any other word is a question.
      else if (!first && !(aboutAllergy && EXCEPT.has(word(i)))) {
        const eats = (EAT.test(word(i + 1)) && (word(i + 1) !== 'have' || /^ca/.test(word(i)))) || (/^(?:allowed|supposed|able)$/.test(word(i + 1)) && EAT.test(word(i + 3)));
        let j = i + 1;
        while (j < n && j - i <= 5 && (EAT.test(word(j)) || ABOUT.has(word(j)) || /^(?:any|the|much|too|to|more|supposed|allowed|able|add|put|use|with|containing|contain|be|give|me|please)$/.test(word(j))) && !alsoFood(word(j))) j++;
        if (alsoFood(word(j)) && !NOT_BANNED.has(word(j)) && !inDish(j) && !taste.has(j)) { keepOut([singular(word(j))], j); used.add(i); }
        else if (eats && !taste.has(j) && maybeFood(j) && !NOT_EATEN.has(word(j))) { wonder(j); used.add(i); }
      }
    }
    if (word(i) === 'free' || (NO_AFTER.test(word(i)) && !taste.has(i)) || (/^(?:ke|के)$/.test(word(i)) && /^(?:bina|bagair|बिना)$/.test(word(i + 1)))) {
      let k = i - 1;
      while (k > 0 && i - k <= 4 && /^(?:is|are|all|both|sab|sabhi|totally|strictly|completely|now|ab|,|se|ko|hai|ho|to|toh|bhi|the|wala|wali|kuch|kuchh|bilkul|khana|allowed|se|से|को|भी|बिल्कुल|कुछ)$/.test(word(k))) k--;
      const last = foodAt(k - 1)?.len === 2 ? foodAt(k - 1) : foodAt(k); // "soy sauce mat dalna"
      // "Aloo nahi khana", "kiwi nahi khata"
      if (!last && NO_AFTER.test(word(i)) && !taste.has(i) && EAT_HINDI.test(word(i + 1)) && !inDish(k) && !NOT_BANNED.has(word(k))) {
        if (alsoFood(word(k))) keepOut([singular(word(k))], k, i);
        else if (maybeFood(k) && !NOT_EATEN.has(word(k))) wonder(k);
      }
      if (last && !denied.has(k) && !inDish(k) && !(NO_AFTER.test(word(i)) && foodAt(i + 1)) && backward(k, false).any) use(i, i + (/^(?:ke|के)$/.test(word(i)) ? 1 : 0));
    }
  });
  // One bad sign anywhere, and no food in the message is simply wanted.
  const wary = aboutAllergy || vague || [REACTION, FORBIDDEN, WARY].some((r) => r.test(s)) || (MEDICAL.test(s) && SAYS.test(s)) || (UNWELL.test(s) && CAUSE.test(s)) || tokens.some((t, i) => saysNo(i) || NO_AFTER.test(t.w) || HARM.test(t.w) || CONTRAST.has(t.w));
  /** Is the food at i the thing they ask for? Only its place in the sentence can say so, and not that the sentence also asks for something. */
  const isWish = (i: number, len: number, a: number, b: number, asks: boolean): boolean => {
    let end = i + len - 1; // "paneer butter masala", "kaju curry": the name goes on
    while (end < b && (isMenuWord(word(end + 1)) || DISH_NOUN.has(word(end + 1)))) end++;
    let from = i;
    while (from > a && (isMenuWord(word(from - 1)) || DISH_NOUN.has(word(from - 1)) || /^(?:the|a|an|that|this|those|of|good|nice|hot|fresh)$/.test(word(from - 1)))) from--;
    const text = (x: number, y: number) => (x > y ? '' : s.slice(tokens[x]!.at, tokens[y]!.end));
    const before = text(Math.max(a, from - 2), i - 1), after = text(end + 1, b), near = text(end + 1, Math.min(b, end + 7));
    if (PRAISE.test(text(Math.max(a, i - 4), Math.min(b, end + 4)))) return true;
    if (TELLS.test(after) && !asks) return false;
    const lead = `${text(a, from - 1)} `, base = lead.match(COMES_WITH)?.[1];
    if (POLITELY.test(lead) || (base && (isMenuWord(base) || DISH_NOUN.has(base)) && !foodAt(tokens.findIndex((t, k) => k >= a && k < from && t.w === base)))) return true;
    return ASKS_FOR.test(before) || COUNT_BEFORE.test(`${text(a, i - 1)} `) || ASKED_FOR.test(near) || (asks && ASKED.test(text(a, b)));
  };
  /** "I would love paneer but my gut votes against it": what follows the "but" is about the food, and is not an order. */
  const turnsOnIt = (b: number, hi: number) => {
    if (!CONTRAST.has(word(b + 1))) return false;
    const rest = s.slice(tokens[b + 1]!.end, tokens[hi - 1]!.end);
    return /\b(?:it|them|that|those|this|my|me|mera|meri|mere|mujhe|mujhko|meko)\b|मेर|मुझ/u.test(rest) && !isPlainOrder(rest);
  };
  // "No peanuts. Milk too.": a sentence of nothing but foods goes on with the one before it.
  for (let lo = 0, hi = 0; lo < n; lo = hi + 1) {
    for (hi = lo; hi < n && !FULL_STOP.test(word(hi));) hi++;
    const here = tokens.slice(lo, hi).map((_, k) => lo + k);
    const inDoubt = here.filter((i) => !used.has(i) && !denied.has(i) && foodAt(i) && !inDish(i, foodAt(i)!.len));
    if (lo > 0 && found.size && word(hi) !== '?' && here.every((i) => used.has(i) || inDoubt.includes(i) || JOIN.has(word(i)) || IN_LIST.has(word(i)) || /^(?:for|goes|with|no)$/.test(word(i)))) { inDoubt.forEach((i) => keepOut(foodAt(i)!.foods, i)); continue; }
    // A food in a sentence that is not a plain order: "peanuts kill me", "doctor ne doodh mana kiya".
    for (const i of inDoubt) {
      let a = i, b = i;
      while (a > lo && word(a - 1) !== ',' && !CONTRAST.has(word(a - 1))) a--;
      while (b < hi - 1 && word(b + 1) !== ',' && !CONTRAST.has(word(b + 1))) b++;
      const place = tokens.findIndex((t, k) => k >= i && k <= b && t.w === 'from'); // "paneer from Spice Hub 3"
      const known = (k: number) => ORDERING.has(word(k)) || /^x\d{0,2}$/.test(word(k)) || used.has(k) || taste.has(k) || foodAt(k) !== null || foodAt(k - 1)?.len === 2 || isMenuWord(word(k)) || /^[\d'"₹]+$/.test(word(k)) || (place >= 0 && k > place && k <= place + 3 && !HARM.test(word(k)));
      const asks = word(hi) === '?' || /(?<![\p{L}\p{M}])(?:kya|kitn[aei]|kaun\w*|milega|milegi|milta|क्या|कितने|कितना|कितनी|कौन|कैसा|कैसी|मिलेगा|मिलेगी)(?![\p{L}\p{M}])/u.test(s.slice(tokens[a]!.at, tokens[b]!.end)) || (isInfoQuestion(s.slice(tokens[a]!.at, tokens[b]!.end)) && !/^\W*(?:when|whenever|if|unless|until) (?:i|he|she|we|they|you|my|our|his|her|someone|anyone)\b/.test(s.slice(tokens[a]!.at, tokens[b]!.end))); // "when I have eggs" is not a question
      const craves = tokens.slice(a, b + 1).some((t) => /^(?:craving|crave|want|need|love)$/.test(t.w)); // "craving egg rolls so bad"
      const odd = tokens.slice(a, b + 1).filter((t, k) => !(known(a + k) || (asks && ASKING.has(t.w)) || (craves && /^(?:bad|badly)$/.test(t.w))));
      const clause = s.slice(tokens[a]!.at, tokens[b]!.end);
      const plain = (!odd.length && !turnsOnIt(b, hi)) || (!wary && !ABOUT_ME.test(clause) && isWish(i, foodAt(i)!.len, a, b, asks));
      if (!plain && (tokens.slice(a, b + 1).some((t) => HARM.test(t.w)) || HOSPITALISED.test(clause))) keepOut(foodAt(i)!.foods, i);
      else if (!plain) { doubtOf(i); for (let k = a; k <= b; k++) doubtfulWords.add(k); }
    }
  }
  // "Baingan se khujli hoti hai": harm next to a food that no kitchen tags.
  for (let lo = 0, hi = 0; lo < n; lo = hi + 1) {
    for (hi = lo; hi < n && !FULL_STOP.test(word(hi)) && word(hi) !== ',';) hi++;
    const here = tokens.slice(lo, hi).map((_, k) => lo + k);
    const untagged = here.filter((i) => alsoFood(word(i)) && !NOT_BANNED.has(word(i)) && !used.has(i) && !inDish(i));
    if (untagged.length && here.some((i) => HARM.test(word(i))) && !here.some((i) => foodAt(i))) { untagged.forEach(wonder); here.forEach((i) => doubtfulWords.add(i)); }
  }
  // "Kathal khane se gala band ho gaya", "papita mana hai": something happened, or somebody said no. We may not
  // know the food, and we do not have to: asking which one it was is enough.
  for (let lo = 0, hi = 0; lo < n; lo = hi + 1) {
    for (hi = lo; hi < n && !FULL_STOP.test(word(hi));) hi++;
    if (hi === lo) continue;
    const here = tokens.slice(lo, hi).map((_, k) => lo + k), said = s.slice(tokens[lo]!.at, tokens[hi - 1]!.end);
    const reaction = REACTION.test(said), blamed = (UNWELL.test(said) || BODY_PART.test(said)) && CAUSE.test(said), ruled = FORBIDDEN.test(said) || (MEDICAL.test(said) && (SAYS.test(said) || ABOUT_ME.test(said) || CAUSE.test(said)));
    if (!reaction && !blamed && !ruled) continue;
    if (here.some((i) => used.has(i) || doubtfulWords.has(i) || denied.has(i))) continue; // that sentence is dealt with
    const foods = here.filter((i) => alsoFood(word(i)) && !inDish(i));
    const inName = here.filter((i) => foodAt(i) && inDish(i, foodAt(i)!.len)); // "prawns curry khayi, saans atki"
    // "Kathal khane se gala band ho jata hai, ek masala dosa bhej do": the part between commas with the dosa is still an order.
    const about = (i: number) => { let a = i, b = i; while (a > lo && word(a - 1) !== ',') a--; while (b < hi - 1 && word(b + 1) !== ',') b++; const part = s.slice(tokens[a]!.at, tokens[b]!.end); return here.some((k) => k >= a && k <= b && (foods.includes(k) || inName.includes(k))) || [REACTION, UNWELL, FORBIDDEN, MEDICAL].some((r) => r.test(part)); };
    if (foods.length) { foods.forEach(wonder); here.filter(about).forEach((i) => doubtfulWords.add(i)); }
    else if (inName.length && (reaction || (UNWELL.test(said) && CAUSE.test(said)))) { inName.forEach(doubtOf); here.filter(about).forEach((i) => doubtfulWords.add(i)); }
    else if (reaction || (UNWELL.test(said) && CAUSE.test(said) && here.some((i) => /^(?:se|से)$/.test(word(i + 1)) && maybeFood(i) && !NOT_EATEN.has(word(i))))) { mentioned = unexplained = true; here.forEach((i) => told.add(i)); }
  }
  // "Kiwi makes my mouth swell", "tomatoes give me acidity"
  tokens.forEach((_, i) => {
    if (!/^(?:makes?|gives?|causes?|triggers?)$/.test(word(i)) || used.has(i - 1) || foodAt(i - 1) || !(alsoFood(word(i - 1)) || maybeFood(i - 1))) return;
    const rest = tokens.slice(i, i + 7);
    if (rest.some((t) => HARM.test(t.w))) { wonder(i - 1); for (let k = i; k < Math.min(n, i + 7) && !FULL_STOP.test(word(k)) && word(k) !== ','; k++) doubtfulWords.add(k); }
  });
  // "Does it have peanuts? I can't have them."
  if (/(?<![\p{L}])(?:\p{L}+n't|cannot|cant|not|never|no|allergic|allergy) (?:\p{L}+ ){0,3}(?:them|those|that|it|any)\b(?! \p{L})/u.test(s)) tokens.forEach((_, i) => { if (!used.has(i) && !denied.has(i) && !inDish(i) && foodAt(i)) doubtOf(i); });
  told.forEach((i) => used.add(i));
  found.forEach((f) => doubtful.delete(f));
  const without = (gone: Set<number>) => [...gone].reduce((r, i) => { const t = tokens[i]!; return r.slice(0, t.at) + ' '.repeat(t.end - t.at) + r.slice(t.end); }, s);

  // What is left, for the search: "dosa, no peanuts" is a search for dosa.
  return {
    s, rest: without(used), found: [...found].sort(), doubtful: [...doubtful].sort(), spoken: [...spoken], plain: without(new Set([...used, ...doubtfulWords])), strange: [...strange].filter((w) => found.has(w)),
    unclear: ((mentioned && (!understood || unexplained)) || (vague && !found.size && !doubtful.size)) && !/\ballerg\w* (friendly|info|information|advice|safe|menu)\b/.test(s),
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
  const jain = !asking && (/\bjains?\b/.test(s) && !/\b(not|non)[ -]?(a )?jain/.test(s)) || s.includes('जैन');
  const said = plainly(s);
  const noMeat = /\b(no|without|bina|avoid|stopped|quit|(don'?t|do not|never|can'?t|cannot|can not) (eat|have|want|add)( any)?)( eating)? (meat|chicken|mutton|non[ -]?veg)\b|\b(meat|non[ -]?veg|chicken|mutton)( bhi| ko| wala| bilkul)? (nahi|mat|na)\b|\b(meat|chicken)[ -]free\b|(मांस|मांसाहारी|नॉनवेज|चिकन|मटन)(?: भी)? (?:नहीं|मत|ना)/.test(said);
  // "One veg biryani and one chicken biryani" is two dishes, not a diet.
  const mixed = dietFor(s) !== null && !/\b(no|not|without|bina|never|don'?t|only|pure|am|i'm)\b/.test(s);
  const veg = vegan || noMeat || (!mixed && !asking && /\b(veg|vegg?[ei]t[ae]rians?|veggies?|shakahari|shakahaari)\b/.test(s) && !/\bnon[ -]?veg|\bnot (a )?veg/.test(s)) || /शाकाहारी|(?<![\p{L}\p{M}])(?:वेज|वेजिटेरियन)(?![\p{L}\p{M}])/u.test(s);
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
export const isKnownAllergen = (word: string) => normalizeAllergens([word]).allergens.length > 0 || ingredient(word) !== undefined || alsoFood(word);
/** "Peanuts and something else": the answer names a food, but not all of them. */
export const namesMore = (message: string) => /\b(?:something|others?|other \w+|etc\w*|and more|few things|certain|stuff|not sure|don'?t know|no idea|maybe|i think|probably|not)\b/.test(clean(message));
const NOT_A_FOOD = /^(ruko|ruk|arre|idk|pata|malum|maloom|doctor|ask|later|skip|leave|order|please|side|extra|review|preview|track|status|help|hello|hey|hmm+|wait|sorry|checkout|menu|cart|first|second|third|last|next|option|other|another|usual|same|here|there|okay|fine|good|later|soon|maybe|never|nothing|everything|none|kuch|koi|keep|below|under|less|than|within|upto|max|stay|set|raise|lower|about|around)$/;
/** Words around the foods of an answer: "it's just peanuts, bas". */
const LISTING = wordSet('it its it\'s that that\'s is s to just only mostly mainly probably usual bas sirf bhi hai se ki ka na no none nobody nothing but me think i\'m sure maybe koi please pls plz');
/** After "which foods should I keep out?", a plain "peanuts and milk" is enough. Every food in the answer counts. */
export function allergiesNamed(message: string): string[] {
  const words = clean(message).replace(/🥜|🥚|🥛|🧀|🦐|🍤|🦞|🦀|🌰/gu, (e) => ` ${EMOJI[e]} `).match(/[\p{L}\p{M}]+/gu) ?? [];
  const stated = restrictionsIn(message).allergens; // "he can't have peanuts" answers it in any sentence
  const known = new Set(stated);
  // "Peanut chikki" is an order, not an answer.
  const dish = words.map((w, i) => [i - 1, i + 1].some((k) => isMenuWord(w) && !PLAIN.has(w) && isMenuWord(words[k] ?? '') && !PLAIN.has(words[k]!) && inOneDish(w, words[k]!)));
  words.forEach((w, i) => {
    if (dish[i]) return;
    for (const f of [w, `${w} ${words[i + 1] ?? ''}`]) normalizeAllergens([f]).allergens.forEach((a) => known.add(a));
    const meant = isMenuWord(w) ? null : closestAllergen(w);
    if (meant) normalizeAllergens([meant]).allergens.forEach((a) => known.add(a));
    if (ingredient(w)) known.add(ingredient(w)!);
  });
  if (isAnswer(message) || dish.some(Boolean)) return stated;
  // Every word has to be a food or belong to the list. "Add extra cheese" and "does it have egg?" name a food and do not answer.
  const isFood = (i: number) => [words[i]!, `${words[i]} ${words[i + 1] ?? ''}`, `${words[i - 1] ?? ''} ${words[i]}`].some((f) => normalizeAllergens([f]).allergens.length) || ingredient(words[i]!) || (!isMenuWord(words[i]!) && closestAllergen(words[i]!));
  const rest = words.filter((w, i) => !isFood(i) && !isIllness(w) && !JOIN.has(w) && !SUBJECT.has(w) && !ABOUT.has(w) && !IN_LIST.has(w) && !EXCEPT.has(w) && !LISTING.has(w));
  if (/[?\d]/.test(message) || rest.length > 3) return stated;
  // A food we have no tag for ("kiwi", "lassi") is kept out by name, and the question stays open: we may have misheard.
  if (!rest.every((w) => w.length > 2 && !STOP.has(w) && !NOT_A_FOOD.test(w))) return stated;
  return [...new Set([...known, ...rest.map(singular)])].sort();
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

export const SMALL_TALK = wordSet("please pls thanks for me us make it that this with without no not can could you we want do does did has have had get actually sorry today tonight oh wait hey hi genie just remember note know tell so but eat eats eating take keep be is there any order food anything everything dish dishes on at all time always bhai yaar kripya dena dijiye dalna daalna dalo daalo dale karna rakhna lagana bhejna khata khaata khate khati khana peeta peete peeti sakta sakte sakti hai hain hoon hu ho hum main mai mere meri mera nahi mat na wala wali wale isme usme bilkul hamesha pachta pachti chalega chalegi chalta jata jati");
/** "No dairy", "my wife can't have egg", "make it without onions": nothing may be added because of it. */
export const onlyStatesRule = (message: string) => restrictionsIn(message).allergens.length > 0 && !/\b(?:something|anything)\b/.test(clean(message)) &&
  (withoutRestrictions(message).match(/[\p{L}\p{M}\p{N}']+/gu) ?? []).every((w) => SMALL_TALK.has(w) || SUBJECT.has(w) || JOIN.has(w) || IN_LIST.has(w) || ABOUT.has(w));
/** The message only tells us about an allergy and asks for nothing. */
export const onlyStatesAllergy = (message: string) => {
  const s = clean(message);
  return (s.match(/[\p{L}\p{M}'-]+/gu) ?? []).some(isIllness) && !/\b(order|get|want|need|find|show|suggest|recommend|bring|give|add|remove|swap|replace|change|make|food|lunch|dinner|breakfast|snacks?|dessert|something|anything|khana|chahiye|mangao|manga|please)\b|\?|चाहिए|मंगा/.test(s) && !withoutRestrictions(message).split(/[^\p{L}\p{M}]+/u).some(isMenuWord);
};
