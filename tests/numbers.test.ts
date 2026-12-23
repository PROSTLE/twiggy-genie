/** Numbers in words. Every Hindi number up to 99, in both scripts, because people do say "unchas". */
import { expect, it } from 'vitest';
import { limitChange } from '../src/core/language';
import { fold, HINDI_NUMBERS, numbersToDigits } from '../src/core/numbers';

const ROMAN = 'ek do teen char paanch chhe saat aath nau das gyarah barah terah chaudah pandrah solah satrah atharah unnis bees ikkis bais teis chaubis pachees chhabbis sattais atthais untis tees iktis battis taintis chautis paintis chhattis saintis adtis untalis chalis iktalis bayalis tetalis chavalis paintalis chhiyalis saintalis adtalis unchas pachas ikyavan bawan tirpan chauvan pachpan chhappan sattavan atthavan unsath saath iksath basath tirsath chausath painsath chhiyasath sadsath adsath unhattar sattar ikhattar bahattar tihattar chauhattar pachhattar chhihattar satattar athhattar unasi assi ikyasi bayasi tirasi chaurasi pachasi chhiyasi satasi athasi navasi nabbe ikyanve banve tiranve chauranve pachanve chhiyanve sattanve atthanve ninyanve'.split(' ');
const SCRIPT = 'एक दो तीन चार पाँच छह सात आठ नौ दस ग्यारह बारह तेरह चौदह पंद्रह सोलह सत्रह अठारह उन्नीस बीस इक्कीस बाईस तेईस चौबीस पच्चीस छब्बीस सत्ताईस अट्ठाईस उनतीस तीस इकतीस बत्तीस तैंतीस चौंतीस पैंतीस छत्तीस सैंतीस अड़तीस उनतालीस चालीस इकतालीस बयालीस तैंतालीस चौवालीस पैंतालीस छियालीस सैंतालीस अड़तालीस उनचास पचास इक्यावन बावन तिरपन चौवन पचपन छप्पन सत्तावन अट्ठावन उनसठ साठ इकसठ बासठ तिरसठ चौंसठ पैंसठ छियासठ सड़सठ अड़सठ उनहत्तर सत्तर इकहत्तर बहत्तर तिहत्तर चौहत्तर पचहत्तर छिहत्तर सतहत्तर अठहत्तर उनासी अस्सी इक्यासी बयासी तिरासी चौरासी पचासी छियासी सत्तासी अट्ठासी नवासी नब्बे इक्यानवे बानवे तिरानवे चौरानवे पचानवे छियानवे सत्तानवे अट्ठानवे निन्यानवे'.split(' ');

it('knows every Hindi number from 1 to 99', () => {
  for (const list of [ROMAN, SCRIPT]) expect(list.map((w) => HINDI_NUMBERS.get(fold(w)))).toEqual(Array.from({ length: 99 }, (_, i) => i + 1));
});
it('reads each of them as a time and, with "sau", as a price', () => {
  for (const [i, w] of ROMAN.entries()) expect(limitChange(`${w} minute me chahiye`, {}).set, w).toEqual({ maxEtaMinutes: i + 1 });
  for (const [i, w] of SCRIPT.entries()) expect(limitChange(`एक सौ ${w} रुपये तक`, {}).set, w).toEqual({ maxTotal: 101 + i });
});
it.each([
  ['dedh sau ke andar', '150 ke andar'], ['dhai hazaar tak', '2500 tak'], ['saadhe teen sau max', '350 max'], ['sava sau se upar nahi', '125 se upar nahi'], ['paune do sau se zyada nahi', '175 se zyada nahi'], ['budget is twelve hundred', 'budget is 1200'],
  ['three fifty is the most', '350 is the most'], ['under two ninety nine', 'under 299'], ['do hazaar paanch sau', '2500'], ['two hundred and fifty', '250'], ['1.5k', '1500'],
  ['within an hour and a half', 'within 90 minutes'], ['three quarters of an hour', '45 minutes'], ['paune ghante me', '45 minutes me'], ['sava do ghante', '135 minutes'], ['ek ghanta bees minute', '80 minutes'], ['1 hr 15 min', '75 minutes'], ['aadha ghanta', '30 minutes'], ['डेढ़ घंटे', '90 minutes'], ['पौन घंटे', '45 minutes'],
])('%s is %s', (said, digits) => expect(numbersToDigits(said)).toBe(digits));
it.each(['do masala dosa bhej do', 'kar do, do dosa', 'dosa ke saath chutney', 'dosa bhej do rs 200 tak', 'idli chutney ke saath max 200', 'half plate biryani', 'dedh plate chawal', 'give me one of the best', 'ek dosa', 'teen idli'])('leaves "%s" alone', (said) => expect(numbersToDigits(said)).toBe(said));
it.each(['kam se kam do sau ka order', 'saat baje tak bhej dena', 'december 25 tak', 'kal maine 450 ka order kiya tha', 'mera flat number 1104 hai', '2000 ka note hai, change milega?', '200 wala combo', 'do se zyada mat bhejna'])('"%s" sets no limit', (said) => expect(limitChange(said, {}).set).toEqual({}));
it('asks before it raises a limit on a hint', () => expect(limitChange('actually make that 400', { maxTotal: 199 })).toEqual({ set: {}, ask: { limit: 'maxTotal', to: 400 } }));
