/**
 * Foods that no restaurant tags: vegetables, fruit, spices, pulses, meat and additives, in English, Hinglish
 * and Hindi script. We cannot filter these, so knowing them only helps to ask by name. An allergy to a food that
 * is not in this list is still noticed, by what the message says about the body or the doctor (allergies.ts).
 */
const LIST = `potato: aloo aaloo alu potatoes आलू | tomato: tamatar tomatoes टमाटर | brinjal: baingan baigan eggplant aubergine vangi बैंगन | okra: bhindi bhendi ladyfinger vendakkai भिंडी | cauliflower: gobi gobhi phool-gobhi phoolgobhi phoolgobi गोभी | cabbage: pattagobhi pattagobi bandgobhi पत्तागोभी | spinach: palak पालक | peas: matar mutter mattar vatana मटर
| carrot: gajar carrots गाजर | radish: mooli muli mulli मूली | beetroot: chukandar beet चुकंदर | pumpkin: kaddu kadhu bhopla कद्दू | bottlegourd: lauki ghiya dudhi लौकी | bittergourd: karela करेला | ridgegourd: turai tori torai तोरी | pointedgourd: parwal परवल | jackfruit: kathal katahal कटहल | yam: suran jimikand जिमीकंद सूरन | taro: arbi arvi अरबी
| sweetpotato: shakarkandi shakarkand शकरकंद | turnip: shalgam शलगम | cucumber: kheera khira kakdi खीरा | capsicum: shimlamirch शिमला | corn: makka makki bhutta maize sweetcorn babycorn मक्का भुट्टा | beans: bean बीन्स | broccoli | zucchini | lettuce | celery | asparagus | leek: leeks | drumstick: sahjan सहजन | bamboo | olives: olive | jalapeno: jalapenos
| chilli: mirch mirchi chili chillies chilies hari-mirch chillis मिर्च मिर्ची | pepper: kalimirch peppercorn | turmeric: haldi हल्दी | cumin: jeera jira zeera जीरा | carom: ajwain अजवाइन अजवायन | fennel: saunf सौंफ | cardamom: elaichi ilaichi इलायची | clove: laung cloves लौंग | cinnamon: dalchini दालचीनी | saffron: kesar zafran केसर | nutmeg: jaifal जायफल | bayleaf: tejpatta तेजपत्ता | asafoetida: hing heeng हींग
| tamarind: imli chinch puli इमली | lemon: nimbu neembu limbu lime lemons नींबू निंबू | kokum | amchur: amchoor आमचूर | vinegar: sirka सिरका | salt: namak sodium नमक | jaggery: gud gur गुड़ | honey: shahad shehad शहद | curryleaf: kadipatta करीपत्ता | fenugreek: methi मेथी | poppyseed: khuskhus khaskhas posto खसखस | flaxseed: alsi flax अलसी | chia | sunflower
| mango: aam mangoes ambya आम | banana: kela kele bananas केला केले | apple: seb apples सेब | orange: santra santre oranges mosambi संतरा | grapes: angoor angur grape अंगूर | papaya: papita papite papeeta पपीता | watermelon: tarbooz tarbuj तरबूज | melon: kharbooja kharbuja muskmelon खरबूजा | pomegranate: anar anaar अनार | guava: amrud amrood अमरूद | chikoo: chiku sapota चीकू | litchi: lychee leechi लीची
| fig: anjeer figs अंजीर | dates: khajoor khajur खजूर | raisin: kishmish raisins किशमिश | pineapple: ananas pineapples अनानास | pear: nashpati नाशपाती | peach: aadu peaches आड़ू | cherry: cherries चेरी | plum: plums | berries: berry blueberry blueberries raspberry raspberries blackberry cranberry | strawberry: strawberries स्ट्रॉबेरी | avocado: avocados | kiwi: kiwis कीवी | custardapple: sitaphal shareefa सीताफल | amla: आंवला | citrus
| lentil: lentils dal daal masoor masur moong mung toor tur arhar urad udad दाल मसूर मूंग अरहर उड़द | chickpea: chickpeas chole chhole chana channa kabuli छोले चना | kidneybean: rajma राजमा | blackeyedpea: lobia chawli लोबिया | sprouts | legumes | rice: chawal चावल | oats: oat | millet: bajra jowar ragi nachni बाजरा ज्वार रागी | buckwheat: kuttu कुट्टू | sago: sabudana साबूदाना | bread: ब्रेड | roti: रोटी
| chicken: murga murgi चिकन मुर्गा | mutton: lamb goat gosht मटन | beef: buff steak | pork: bacon ham salami pepperoni sausage sausages | duck: batakh | turkey | liver: kaleji कलेजी | keema: कीमा | meat: मांस
| chocolate: choco cocoa cacao चॉकलेट | coffee: caffeine कॉफी कॉफ़ी | tea: चाय | vanilla | yeast: khameer khamir खमीर | alcohol: wine rum beer liquor शराब | colour: color coloring colouring colours colors dye dyes tartrazine रंग कलर | preservatives: preservative | sweetener: aspartame saccharin stevia | cornstarch: cornflour | mayonnaise: mayo | ketchup | oil: tel तेल | palmoil`;
export const UNTAGGED = new Map<string, string>();
const VARIANTS = new Map<string, string[]>();
const nukta = (w: string) => w.normalize('NFD').replace(/\u093c/g, '').normalize('NFC');
for (const entry of LIST.replace(/\n/g, ' ').split('|')) {
  const [name, words = ''] = entry.trim().split(':');
  const all = [name!.trim(), ...words.trim().split(/\s+/).filter(Boolean)];
  VARIANTS.set(all[0]!, all);
  for (const w of all) UNTAGGED.set(nukta(w), all[0]!);
}
/** "Bhindi", "आलू", "tomatoes": the English name of a food that no kitchen tags. */
export const untaggedFood = (w: string): string | undefined => UNTAGGED.get(nukta(w)) ?? UNTAGGED.get(nukta(w).replace(/e?s$/, ''));
/** Does this dish name say that the food is in it? "Aloo" is in Aloo Paratha for someone who avoids potatoes. */
export function namedIn(dish: string, food: string): boolean {
  const name = dish.toLowerCase(), group = untaggedFood(food.toLowerCase());
  return name.includes(food.toLowerCase()) || (group !== undefined && VARIANTS.get(group)!.some((w) => name.split(/[^\p{L}]+/u).includes(w)));
}
