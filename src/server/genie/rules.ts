/**
 * Genie without a model. It covers the common requests with the same tools and the same guardrails,
 * so the live demo keeps working when the model is down, over quota or not configured.
 * It is also the baseline the evals compare the model against.
 */
import { getDish, isMenuWord, parseQuery, restaurants } from '../../core/catalogue';
import { labelOf } from '../../core/guardrails';
import { assent, read } from '../../core/consent';
import { offersIn } from '../../core/offer';
import { limitsIn, quantityIn, restrictionsIn, withoutRestrictions } from '../../core/language';
import { moodOptions } from './policy';
import { ask, askToRemoveBlocked, plain, type ToolOutput, type TurnTools } from './agent';

/** Dishes people ask for that these menus may not have. "Butter naan" is one, so it must not become Paneer Butter Masala. */
const COMMON_DISHES = new Set(('naan nan roti rotis chapati kulcha paratha samosa samosas kachori coffee tea chai lassi lassis chaas buttermilk juice shake milkshake smoothie soda coke pepsi water pizza pizzas burger burgers sandwich pasta momo momos soup raita papad pakora pakoda pakode cutlet kebab kebabs ' +
  'tandoori shawarma manchow maggi omelette halwa kheer kulfi jalebi barfi ladoo cake pastry icecream sabzi sabji korma kofta kadhi rajma palak bhindi gobi baingan fries wrap taco sushi ramen thukpa uttapam appam puttu pongal pesarattu vindaloo nihari haleem kheema keema curry chutney pickle nachos').split(' '));
const unsold = (terms: string[]) => terms.some((w) => !isMenuWord(w) && COMMON_DISHES.has(w));
/** What Genie is holding to right now. True whether this message changed it or not, unlike "noted". */
function inForce(t: TurnTools): string {
  const out = [...new Set([...t.profile.allergens, ...t.profile.other_allergies, ...t.state.avoid])].map(labelOf), { maxTotal, maxEtaMinutes } = t.state.limits;
  const rules = [out.length ? `keep ${out.length > 1 ? `${out.slice(0, -1).join(', ')} and ${out.at(-1)}` : out[0]} out` : '', maxTotal ? `stay within ${rupees(maxTotal)}` : '', maxEtaMinutes ? `stay within ${maxEtaMinutes} minutes` : '', t.state.diet ? `choose only ${t.state.diet === 'jain' ? 'Jain' : t.state.diet} dishes` : ''].filter(Boolean);
  return rules.length ? `For this order I ${rules.length > 1 ? `${rules.slice(0, -1).join(', ')} and ${rules.at(-1)}` : rules[0]}. ` : '';
}
/** The turn ends with a question about this, so there is nothing to say here. */
const leftToAsk = (o: ToolOutput) => o.error?.code === 'CART_RESTAURANT_MISMATCH' || (o.error?.code === 'NOT_ASKED' && o.error.message.includes('asks the user'));
type Usual = { name: string; dish_id: string; restaurant: string }[];
const REMOVING = /\b(no more(?! than)|remov\w*|delet\w*|drop|take (\w+ ){0,3}(out|off|away)|get rid of|hata|hatao|nikal|nikalo)\b|हटा|निकाल/;
const UNWANTED = /\b(don't|dont|do not|no longer) (want|need|like)\b/;
/** Wants food, and does not say which. */
const HUNGRY = /\b(hungry|starving|feed|hurry|something|anything|delivery|dinner|lunch|breakfast|brunch|snacks?|kuch|bhook|food|khana|meal)\b/;
const rupees = (n: number) => `₹${n}`;
const NAMES = restaurants.map((r) => r.name.toLowerCase());
/** "Dosa Junction 7" is a name, not seven of something. Dish ids are not quantities either. */
export const withoutNames = (text: string) => NAMES.reduce((t, n) => t.replaceAll(n, ' '), text.toLowerCase()).replace(/\b[dr]\d{3,4}\b/g, ' ');

export async function runRules(t: TurnTools, usual: Usual) {
  const { run, say, cart } = t;
  // `text` is the message without its refusals, `wants` also leaves out its questions.
  // The cart tool has the last word about what this message may change (commands.ts), so a line below that
  // reads too much into a message proposes a change and gets a question back, not a change.
  const { rest: text, requests: wants } = read(t.text);

  if (assent(t.text)) {
    if (t.state.pending) return void await run('preview_order'); // a yes to nothing in particular: show the card and ask properly
    if (assent(t.text) !== 'bare') return ask(t, { kind: 'clarification', question: 'Your cart is empty. What would you like to order?' });
    say(t.state.shown.length ? 'Yes to which one?' : 'Nothing is waiting for a yes. What would you like to eat?');
    return t.choices([...new Set(t.state.shown.map((d) => d.name))].slice(0, 3));
  }
  // Only a rule was stated ("don't go over 300"). It is on the cart already, so show where that leaves us.
  if (!text) return cart.items.length ? void await run('preview_order') : say(`${inForce(t) || 'Okay. '}What would you like to eat?`);
  if (/\b(track|status|where('?s| is)|kahan|kab aayega|how long)\b|\b(is|was|has|did)\b.*\b(order|it)\b.*\b(confirmed|placed|booked|through)\b/.test(text) || (!wants && /\b(on (the|its) way|arriv\w*|deliver(ed|y)|coming)\b/.test(text))) {
    const o = await run('track_order');
    return say(o.ok ? `Your order from ${o.restaurant.name} is ${o.status.replaceAll('_', ' ').toLowerCase()}.` : 'You have no orders yet.');
  }
  if (/\b(show|view|see|what'?s in|what is in|check)\b.*\bcart\b|^cart$|\bwhat('s| is| have i| did i)\b.*\b(order|ordered|cart)\b/.test(text)) {
    await run('view_cart');
    return say(cart.items.length ? `Your cart has ${cart.items.map((i) => `${i.quantity} × ${i.name}`).join(', ')}, ${rupees(cart.total)}.` : 'Your cart is empty.');
  }
  if (cart.items.length && !wants && /\b(budget|limit|total|bill|cost|costs|price|under|below|how much|kitna|kitne)\b/.test(text)) {
    const { maxTotal } = t.state.limits;
    return say(`Your cart comes to ${rupees(cart.total)}. ${maxTotal === undefined ? 'You have not set a limit for this order' : `Your limit for this order is ${rupees(maxTotal)}`}.`);
  }
  if (/\busual\b|\bwahi wala\b/.test(wants)) {
    if (!usual[0]) return say('You have not ordered here before, so I don\'t have a usual yet. What would you like?');
    if (cart.items.some((i) => i.dish_id === usual[0]!.dish_id)) return void await run('preview_order');
    const a = await run('add_to_cart', { dish_id: usual[0].dish_id, quantity: 1 });
    return a.ok || leftToAsk(a) ? undefined : say(plain(a.error?.message));
  }
  if (/^(hi|hey|hello|namaste|help)\b/.test(text) && parseQuery(text).terms.length === 0) {
    return say('Hi! Tell me what you feel like eating, for example "something spicy under ₹300" or "chicken biryani for two".');
  }

  if (cart.items.length && !wants && /\b(spicy|spice|hot|teekha|tikha|mild)\b/.test(text)) return say(`${cart.items.map((i) => `${i.name} has spice level ${i.spice_level} of 5`).join('. ')}.`);
  if (/\b(address|location|city|profile|password|phone|payment)\b/.test(text)) return say('You can change that in your profile, at the top right.');
  if (cart.items.length && /\?/.test(text) && /\b(safe|contains?|allerg\w*|ingredients?|veg|vegetarian|jain)\b/.test(text) && !wants) {
    return say(`${cart.items.map((i) => `${i.name} is ${i.veg_type === 'veg' ? 'veg' : i.veg_type === 'egg' ? 'made with egg' : 'non-veg'}${/\bjain\b/.test(text) ? (getDish(i.dish_id)?.jain_friendly ? ', marked Jain-friendly' : ', not marked Jain-friendly') : ''} and ${i.allergens.length ? `tagged with ${i.allergens.map(labelOf).join(' and ')}` : 'has no allergen tags'}`).join('. ')}. Restaurants add these tags, so ask them if an allergy is severe.`);
  }
  if (!cart.items.length && /^\W*(?:please )?(clear|empty)\b.*\b(cart|basket|everything|all)\b/.test(text)) return say('Your cart is already empty. What would you like to eat?');
  if (!cart.items.length && REMOVING.test(text) && !/\b(add|get|order|want)\b/.test(wants)) return say('Your cart is empty, so there is nothing to remove. What would you like to eat?');
  if (cart.items.length && !t.may.remove.size && /^\W*(clear|empty)\b.*\b(cart|basket|order|everything|all)\b/.test(text)) {
    say('Your cart has changed on another screen, so I have not emptied it. This is what it holds now.');
    return void await run('preview_order');
  }
  // "The second one", from the dishes just shown.
  const nth = wants.match(/\b(first|second|third|fourth|last|other|1st|2nd|3rd|4th) (one|option|dish)\b|\b(?:option|number|no\.?) ?([1-4])\b/);
  const place = nth && (nth[3] ? Number(nth[3]) : /first|1st/.test(nth[1]!) ? 1 : /third|3rd/.test(nth[1]!) ? 3 : /fourth|4th/.test(nth[1]!) ? 4 : nth[1] === 'last' ? t.state.shown.length : 2);
  const chosen = place ? t.state.shown[place - 1] : undefined;
  // "I don't want the second one", "anything but the second one".
  if (nth && t.state.shown.length && /\b(not|no|never|but|except|\w+n't|dont|nahi|mat)\b/.test(wants)) {
    const others = t.state.shown.filter((d) => d !== chosen).map((d) => d.name);
    say(others.length ? `Okay, not ${chosen?.name ?? 'that one'}. Which one would you like?` : 'Okay. What would you like instead?');
    return t.choices([...new Set(others)].slice(0, 3));
  }
  if (nth && !chosen) {
    const names = [...new Set(t.state.shown.map((d) => d.name))];
    say(names.length ? `I only have ${names.join(' and ')} on the list. Which one?` : 'I have not shown you a list yet. What would you like to eat?');
    return t.choices(names.slice(0, 3));
  }
  if (chosen) {
    const a = await run('add_to_cart', { dish_id: chosen.dish_id, quantity: quantityIn(wants.replace(nth![0], ' ')) ?? 1 });
    return a.ok ? say(`I picked ${chosen.name} from ${chosen.restaurant}: ${rupees(chosen.price)}.`) : leftToAsk(a) ? undefined : say(plain(a.error?.message));
  }

  // ---- changes to the cart
  const q = parseQuery(wants);
  const named = cart.items.find((i) => q.terms.some((w) => i.name.toLowerCase().includes(w)));
  const only = cart.items.length === 1 ? cart.items[0] : undefined;
  // With one dish in the cart, "it" is clear. But "remove the vada" is not about the dosa.
  const meant = cart.items.find((i) => t.may.remove.has(i.dish_id) || t.may.quantity.has(i.dish_id) || t.may.swap.has(i.dish_id));
  const line = meant ?? named ?? (q.terms.some(isMenuWord) ? undefined : only);
  // "Change my ringtone": a word we do not know. Good enough for "make it two", not for removing or swapping.
  const sure = Boolean(meant ?? named) || !q.terms.length;
  const quantity = quantityIn(withoutNames(wants));
  // "Make it spicy", "I said not spicy!": about the dish in the cart, unless it asks for "something spicy".
  const spice = q.terms.length || q.cuisine || /\b(something|anything|else)\b/.test(wants) ? 0 : q.minSpice !== undefined ? 1 : q.maxSpice !== undefined ? -1 : 0;
  const wantsSwap = spice !== 0 || (/\b(swap|replace|change|badal|jagah|badle|bajaye)\b/.test(wants) && !t.may.quantity.size) || (/\binstead\b/.test(wants) && !t.may.quantity.size && (q.terms.some(isMenuWord) || Boolean(q.cuisine) || /\b(something|anything|else)\b/.test(wants)));
  // "Chicken biryani instead" names its replacement, so it is a new search, not a pick from the same menu.
  const namesAnother = q.terms.some((w) => isMenuWord(w) && !line?.name.toLowerCase().includes(w));
  const outgoing = wantsSwap ? named ?? only : undefined;
  if (line) {
    // Proposed for any mention of removing. Without a clear command the tool refuses it, and the turn ends with a question.
    if (REMOVING.test(text) || (named && UNWANTED.test(wants)) || t.may.remove.size) {
      const gone: string[] = [];
      for (const l of t.may.remove.size ? cart.items.filter((i) => t.may.remove.has(i.dish_id)) : t.may.quantity.size ? [] : [line]) {
        const a = await run('add_to_cart', { dish_id: l.dish_id, quantity: 0, mode: 'set' });
        if (a.ok) gone.push(l.name);
      }
      if (!t.may.quantity.size && !(gone.length && t.may.add)) return gone.length ? say(`Removed ${gone.join(' and ')}.`) : undefined;
      if (gone.length) say(`Removed ${gone.join(' and ')}.`);
    }
    if (sure && wantsSwap && !namesAnother) {
      const m = await run('get_menu', { restaurant_id: cart.restaurant!.restaurant_id });
      const base = (n: string) => n.split(' (')[0];
      const options = (m.dishes ?? []).filter((d: any) => d.safe_for_you && base(d.name) !== base(line.name) && (!spice || (d.spice_level - line.spice_level) * spice > 0)).sort((a: any, b: any) => b.rating - a.rating);
      const kind = spice > 0 ? 'spicier' : spice < 0 ? 'milder' : 'different';
      if (!options[0]) return say(`${line.name} has spice level ${line.spice_level} of 5. I couldn't find a ${kind} dish there that is safe for you.`);
      const a = await run('add_to_cart', { dish_id: options[0].dish_id, quantity: line.quantity, mode: 'set', replace_dish_id: line.dish_id });
      if (!a.ok) return leftToAsk(a) ? undefined : say(plain(a.error?.message));
      return say(`Swapped ${line.name} for ${options[0].name}${spice ? ` (spice ${options[0].spice_level} instead of ${line.spice_level})` : ''}.`);
    }
    // commands.ts has worked out which line and how many ("one more", "double it", "make it 3 not 2").
    const [counted] = t.may.quantity;
    if (counted || (quantity && !namesAnother && /\b(make|kar|double|change|more|aur|x|of (it|them|these|those))\b/.test(text))) {
      const a = await run('add_to_cart', counted ? { dish_id: counted[0], quantity: counted[1], mode: 'set' } : { dish_id: line.dish_id, quantity, mode: 'set' });
      return a.ok || leftToAsk(a) ? undefined : say(plain(a.error?.message));
    }
  }

  // ---- "make it Jain" when the cart is not: say so before looking for anything new
  if (cart.items.some((i) => i.blocked_reasons.length) && restrictionsIn(t.text).diet && !q.terms.length && !q.cuisine) return askToRemoveBlocked(t, cart);

  if (/\b(anyway|any way|risk|override|ignore|just this once)\b/.test(text) && !q.terms.some(isMenuWord)) {
    const rules = [...[...t.profile.allergens, ...t.profile.other_allergies, ...t.state.avoid].map((a) => `${labelOf(a)} allergy`), `${t.state.diet ?? t.profile.diet} diet`];
    return say(`I can't switch off your rules (${[...new Set(rules)].join(', ')}), even if you say it is fine. Would you like something else?`);
  }

  if (/\b(halal|kosher)\b/.test(text)) return say('The menus do not say whether a dish is halal or kosher, so I cannot promise it. Vegetarian dishes are marked. Would you like one of those?');

  // ---- a new request
  // Only plain wishes are searched for. "Not that one" and "I don't like dosa" name what they do not want.
  const isNot = /\b(not|never(?! (?:tried|had|eaten))|\w+n't|dont|nahi|nahin|mat)\b/;
  const wishes = wants.split(/(?<=[,.;!?।])/).filter((c) => !isNot.test(withoutRestrictions(c).replace(/\b(not|\w+n't|dont)\b( \w+){0,3} (spicy|teekha|tikha|oily)\b|\b(not|non)[ -](jain|veg)\b|\bnahi chahiye\b/g, ' ')));
  // "Something sweet, dudh nahi pachta": the half that names food is the search. The other half is a rule already.
  const naming = wishes.filter((c) => { const { terms, cuisine } = parseQuery(c); return terms.some(isMenuWord) || Boolean(cuisine); });
  const wish = (naming.length ? naming : wishes).join('').trim();
  const about = parseQuery(wish);
  const facts = { ...restrictionsIn(t.text), ...limitsIn(t.text) };
  // "Remove the vada" when there is no vada.
  if (cart.items.length && !named && namesAnother && /\b(remove|delete|drop|hatao)\b/.test(wants)) return say(`That is not in your cart. It has ${cart.items.map((i) => i.name).join(', ')}.`);
  // Without a clue, the best rated dish in the city would be a random pick, not an answer.
  const clue = about.terms.length > 0 || about.cuisine || about.minSpice !== undefined || about.maxSpice !== undefined || facts.diet || facts.allergens.length || facts.maxTotal || facts.maxEtaMinutes ||
    /\b(something|anything|whatever|choice|favou?rite|food|khana|kuch|lunch|dinner|breakfast|brunch|snacks?|nashta|hungry|bhook|light|filling|healthy|cheap|cheapest|fast|fastest|quick|quickly|choose|recommend|suggest|surprise|best|popular|fine)\b/.test(wish);
  // "Do you have dosa?", "curd rice hai?", "show me chinese options": show what there is, and add nothing.
  const looks = !wants || /\b(show|list|options|choices|dikhao)\b/.test(wants) || (/\?\s*$/.test(t.text) && !/\b(get|have|order|want|give|bring|send|add|please|like)\b/.test(wants));
  if (looks) {
    const asked = parseQuery(text);
    if ((asked.terms.some(isMenuWord) || asked.cuisine) && !(named && !wants)) {
      const s = await run('search_restaurants', { query: [...asked.terms.filter(isMenuWord), asked.cuisine ?? ''].join(' ').trim(), ...(asked.minSpice ? { min_spice: asked.minSpice } : {}), ...(asked.maxSpice ? { max_spice: asked.maxSpice } : {}), limit: 5 });
      const found = s.ok ? offersIn(s).slice(0, 3).map(({ dish: d, restaurant: r }) => `${d.name} from ${r.name} (${rupees(d.price)})`) : [];
      if (found.length && s.total_matching_dishes) return say(`${wants && !t.text.includes('?') ? 'Here you go' : 'Yes'}: ${found.join(', ')}. Which one would you like?`);
      return say(s.ok ? explainNothing(s, t) : plain(s.error?.message));
    }
    if (/\b(good|best|nice|popular|recommend|suggest|eat|have|menu|options?)\b/.test(text) && !cart.items.length) return ask(t, { kind: 'clarification', question: 'What are you in the mood for?', options: moodOptions(t.who, t.profile.city) });
    if (!wants && /\?/.test(text)) return say('I can find dishes, change your cart, and place or track orders. What would you like to eat?');
  }
  if (!wish || !clue) {
    return ask(t, { kind: 'clarification', question: wish ? 'I did not catch that. Which dish or cuisine would you like?' : 'Okay. What would you like instead?', options: moodOptions(t.who, t.profile.city) });
  }
  // "Add a vada too": from the kitchen that is already cooking, if it has one.
  if (cart.restaurant && about.terms.length && /\b(add|also|too|aur|bhi|saath)\b/.test(wish)) {
    const m = await run('get_menu', { restaurant_id: cart.restaurant.restaurant_id });
    const d = (m.dishes ?? []).find((x: any) => x.safe_for_you && about.terms.every((w) => x.name.toLowerCase().includes(w)));
    if (d) {
      const a = await run('add_to_cart', { dish_id: d.dish_id, quantity: quantity ?? 1 });
      return say(a.ok ? `Added ${d.name}: ${rupees(d.price)}.` : plain(a.error?.message));
    }
  }
  // "Swap the dosa for idli" searches for idli.
  const query = outgoing && namesAnother ? wish.replace(/\b(?:ki|ke) (?:jagah|badle|bajaye)\b/, ' ').split(' ').filter((w) => !outgoing.name.toLowerCase().includes(w.replace(/\W/g, '')) || !/\w/.test(w)).join(' ') : wish;
  // "Two dosas and a filter coffee": every dish is looked for, and one that is not there is said to be missing.
  const dishes = wish.split(/\s*(?:,|&|\+| and | aur | plus | और )\s*/).filter((d) => { const { terms } = parseQuery(d); return terms.some(isMenuWord) || unsold(terms) || (terms.length > 0 && terms.length <= 3 && /(?:^|\s)(?:\d{1,2}|a|an|one|two|three|four|ek|do|teen|char|एक|दो|तीन)\s/.test(d)); });
  if (!outgoing && dishes.length > 1 && !about.cuisine) return pickSeveral(t, dishes);
  // "Butter naan" is not on the menu, and "butter" alone would find something else.
  if (!outgoing && unsold(about.terms)) {
    const o = await run('search_restaurants', { query: about.terms.join(' '), limit: 5 });
    if (!o.ok || !o.total_matching_dishes) return say(o.ok ? explainNothing(o, t) : plain(o.error?.message));
  }
  let s = await run('search_restaurants', { query, limit: 5 });
  // One word we do not know ("a dosa, let's go") should not hide the dish that we do.
  const dishWords = about.terms.filter(isMenuWord);
  if (s.ok && !s.total_matching_dishes && !s.did_you_mean.length && !Object.keys(s.excluded).length && dishWords.length < about.terms.length && (dishWords.length || about.cuisine)) {
    s = await run('search_restaurants', { query: [...dishWords, about.cuisine ?? ''].join(' ').trim(), ...(about.minSpice ? { min_spice: about.minSpice } : {}), ...(about.maxSpice ? { max_spice: about.maxSpice } : {}), limit: 5 });
  }
  if (!s.ok) return say(plain(s.error?.message));
  if (s.did_you_mean.length) {
    return ask(t, { kind: 'clarification', question: `I can't find that restaurant in ${s.city}. Did you mean one of these?`, options: s.did_you_mean.map((r: any) => r.name) });
  }
  const best = s.restaurants[0]?.matching_dishes[0];
  if (!best && about.terms.length && !about.terms.some(isMenuWord) && !about.cuisine) {
    const unknown = about.terms.join(' ');
    if (facts.allergens.length || facts.diet || facts.maxTotal || facts.maxEtaMinutes) return say(`${inForce(t) || 'Okay. '}What would you like to eat?`); // "we are vegetarians"
    if (!/^[\x00-\x7f]+$/.test(wish)) return say('I did not catch which dish you want. Could you name a dish or a cuisine, in English letters?');
    if (about.terms.length <= 2 && !HUNGRY.test(wish)) return say(`I did not find "${unknown}" on the menus in ${t.profile.city}.${t.state.pending ? '' : ' Which other dish or cuisine would you like?'}`);
    return t.state.pending ? say('I did not catch that.') : ask(t, { kind: 'clarification', question: 'What are you in the mood for?', options: moodOptions(t.who, t.profile.city) });
  }
  if (!best) return say(explainNothing(s, t));
  if ((s.notes as string[]).some((n) => n.includes('does not sell'))) return say(`${s.restaurants[0].name} doesn't sell that. Would you like something else from its menu?`);
  // "Only the dosa please": nothing to add, and nothing to ask about either.
  if (!t.may.add && !outgoing && cart.items.some((i) => i.dish_id === best.dish_id)) return /\b(order|place|confirm|check ?out|mangwa\w*|manga\w*)\b/.test(wants) ? void await run('preview_order') : say('I left your cart as it is.');
  const a = await run('add_to_cart', {
    dish_id: best.dish_id, quantity: quantity ?? 1,
    replace_cart: true, // dropped by enforce() unless this message asked for it
    ...(outgoing && s.restaurants[0].restaurant_id === cart.restaurant?.restaurant_id ? { replace_dish_id: outgoing.dish_id } : {}),
  });
  if (!a.ok) return leftToAsk(a) ? undefined : say(plain(a.error?.message));
  say(`I picked ${best.name} from ${s.restaurants[0].name}: ${rupees(best.price)}, about ${best.eta.minutes} minutes.`);
}

/** Several dishes in one message. One order comes from one kitchen, so: the kitchen that has most of them, and a word about the rest. */
async function pickSeveral(t: TurnTools, dishes: string[]) {
  const { run, say } = t;
  // "Idli for him" is idli. "Butter naan" is not butter.
  const named = (wanted: string) => { const { terms } = parseQuery(wanted), known = terms.filter(isMenuWord); return unsold(terms) || !known.length ? terms : known; };
  const has = (menu: any[], wanted: string) => { const terms = named(wanted); return menu.find((x) => x.safe_for_you && terms.every((w) => x.name.toLowerCase().includes(w))); };
  let places: any[] = [], first: ToolOutput | undefined;
  for (const wanted of dishes) {
    const f = await run('search_restaurants', { query: named(wanted).join(' '), limit: 5 });
    first ??= f;
    if (f.ok && f.total_matching_dishes && f.restaurants[0]?.matching_dishes[0]) { places = f.restaurants; break; }
  }
  if (!places.length) return say(first?.ok ? explainNothing(first, t) : plain(first?.error?.message));
  let best: { place: any; got: { dish: any; wanted: string }[] } | undefined;
  for (const place of places.slice(0, 3)) {
    const m = await run('get_menu', { restaurant_id: place.restaurant_id });
    const got = dishes.flatMap((wanted) => { const dish = has(m.dishes ?? [], wanted); return dish ? [{ dish, wanted }] : []; });
    if (got.length > (best?.got.length ?? 0)) best = { place, got };
    if (best?.got.length === dishes.length) break;
  }
  if (!best) return say(explainNothing(first!, t));
  const added: string[] = [];
  for (const { dish, wanted } of best.got) {
    const a = await run('add_to_cart', { dish_id: dish.dish_id, quantity: quantityIn(withoutNames(wanted)) ?? 1, ...(added.length ? {} : { replace_cart: true }) });
    if (a.ok) added.push(dish.name); else if (!added.length) return leftToAsk(a) ? undefined : say(plain(a.error?.message));
  }
  const missing = dishes.filter((wanted) => !best!.got.some((g) => g.wanted === wanted)).map((d) => named(d).join(' '));
  say(`I picked ${added.join(' and ')} from ${best.place.name}.${missing.length ? ` It has no ${missing.join(' or ')} that fits, and one order can only come from one restaurant.` : ''}`);
}

const DIET = { veg: 'vegetarian', jain: 'marked Jain-friendly', eggetarian: 'eggetarian', nonveg: 'available' };
function explainNothing(s: ToolOutput, t: TurnTools): string {
  const x = s.excluded as Record<string, number>;
  const allergy = [...t.profile.allergens, ...t.state.avoid].join(' or ').replaceAll('_', ' ');
  const why = x.allergen ? `everything that matches contains ${allergy}, which you avoid`
    : x.diet ? `nothing that matches is ${DIET[t.state.diet ?? t.profile.diet]}${t.state.diet && t.state.diet !== t.profile.diet ? `. To lift that, say "not ${t.state.diet}"` : ''}`
      : x.eta ? 'nothing that matches can arrive that fast'
        : x.price ? 'nothing that matches is within that price'
          : `no open restaurant in ${s.city} has ${[s.applied.cuisine, s.applied.terms?.join(' ')].filter(Boolean).join(' ') || 'that'}`;
  const options = offersIn(s).slice(0, 2).map(({ dish: d }) => `${d.name} (${rupees(d.price)})`);
  return `Sorry, ${why}.${options.length ? ` Would you like ${options.join(' or ')} instead?` : ''}`;
}
