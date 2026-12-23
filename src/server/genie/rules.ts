/**
 * Genie without a model. It covers the common requests with the same tools and the same guardrails,
 * so the live demo keeps working when the model is down, over quota or not configured.
 * It is also the baseline the evals compare the model against.
 */
import { getDish, isMenuWord, parseQuery, restaurants } from '../../core/catalogue';
import { labelOf } from '../../core/guardrails';
import { assent, read } from '../../core/consent';
import { limitsIn, quantityIn, restrictionsIn, withoutRestrictions } from '../../core/language';
import { moodOptions } from './policy';
import { ask, askToRemoveBlocked, plain, type ToolOutput, type TurnTools } from './agent';

/** The turn ends with the question about replacing the cart, so there is nothing to say here. */
const wrongRestaurant = (o: ToolOutput) => o.error?.code === 'CART_RESTAURANT_MISMATCH';
type Usual = { name: string; dish_id: string; restaurant: string }[];
const rupees = (n: number) => `₹${n}`;
const NAMES = restaurants.map((r) => r.name.toLowerCase());
/** "Dosa Junction 7" is a name, not seven of something. Dish ids are not quantities either. */
export const withoutNames = (text: string) => NAMES.reduce((t, n) => t.replaceAll(n, ' '), text.toLowerCase()).replace(/\b[dr]\d{3,4}\b/g, ' ');

export async function runRules(t: TurnTools, usual: Usual) {
  const { run, say, cart } = t;
  // Refusals are cut out first: "don't remove it, make it two" must never reach the word "remove".
  // `text` is what is left. `wants` also leaves out questions, and only `wants` may change the cart.
  const { rest: text, requests: wants } = read(t.text);

  if (assent(t.text)) {
    if (t.state.pending) return void await run('preview_order'); // a yes to nothing in particular: show the card and ask properly
    if (assent(t.text) !== 'bare') return ask(t, { kind: 'clarification', question: 'Your cart is empty. What would you like to order?' });
    say(t.state.shown.length ? 'Yes to which one?' : 'Nothing is waiting for a yes. What would you like to eat?');
    return t.choices([...new Set(t.state.shown.map((d) => d.name))].slice(0, 3));
  }
  // Only a rule was stated ("don't go over 300"). It is on the cart already, so show where that leaves us.
  if (!text) return cart.items.length ? void await run('preview_order') : say('Noted. What would you like to eat?');
  if (/\b(track|status|where('?s| is)|kahan|kab aayega|how long)\b/.test(text)) {
    const o = await run('track_order');
    return say(o.ok ? `Your order from ${o.restaurant.name} is ${o.status.replaceAll('_', ' ').toLowerCase()}.` : 'You have no orders yet.');
  }
  if (/\b(show|view|see|what'?s in|what is in|check)\b.*\bcart\b|^cart$/.test(text)) {
    await run('view_cart');
    return say(cart.items.length ? `Your cart has ${cart.items.map((i) => `${i.quantity} × ${i.name}`).join(', ')}, ${rupees(cart.total)}.` : 'Your cart is empty.');
  }
  if (/\busual\b|\bwahi wala\b/.test(wants)) {
    if (!usual[0]) return say('You have not ordered here before, so I don\'t have a usual yet. What would you like?');
    const a = await run('add_to_cart', { dish_id: usual[0].dish_id, mode: 'set', quantity: 1 });
    return a.ok || wrongRestaurant(a) ? undefined : say(plain(a.error?.message));
  }
  if (/^(hi|hey|hello|namaste|help)\b/.test(text) && parseQuery(text).terms.length === 0) {
    return say('Hi! Tell me what you feel like eating, for example "something spicy under ₹300" or "chicken biryani for two".');
  }

  if (/\b(address|location|city|profile|password|phone|payment)\b/.test(text)) return say('You can change that in your profile, at the top right.');
  if (cart.items.length && /\?/.test(text) && /\b(safe|contains?|allerg\w*|ingredients?|veg|vegetarian|jain)\b/.test(text) && !wants) {
    return say(`${cart.items.map((i) => `${i.name} is ${i.veg_type === 'veg' ? 'veg' : i.veg_type === 'egg' ? 'made with egg' : 'non-veg'}${/\bjain\b/.test(text) ? (getDish(i.dish_id)?.jain_friendly ? ', marked Jain-friendly' : ', not marked Jain-friendly') : ''} and ${i.allergens.length ? `tagged with ${i.allergens.map(labelOf).join(' and ')}` : 'has no allergen tags'}`).join('. ')}. Restaurants add these tags, so ask them if an allergy is severe.`);
  }
  // "The second one", from the dishes just shown.
  const nth = wants.match(/\b(first|second|third|other|1st|2nd|3rd) (one|option)\b/)?.[1];
  const chosen = nth && t.state.shown[/first|1st/.test(nth) ? 0 : /third|3rd/.test(nth) ? 2 : 1];
  if (chosen) {
    const a = await run('add_to_cart', { dish_id: chosen.dish_id, quantity: 1 });
    return a.ok ? say(`I picked ${chosen.name} from ${chosen.restaurant}: ${rupees(chosen.price)}.`) : wrongRestaurant(a) ? undefined : say(plain(a.error?.message));
  }

  // ---- changes to the cart
  const q = parseQuery(wants);
  const named = cart.items.find((i) => q.terms.some((w) => i.name.toLowerCase().includes(w)));
  const only = cart.items.length === 1 ? cart.items[0] : undefined;
  // With one dish in the cart, "it" is clear. But "remove the vada" is not about the dosa.
  const line = named ?? (q.terms.some(isMenuWord) ? undefined : only);
  // "Change my ringtone": a word we do not know. Good enough for "make it two", not for removing or swapping.
  const sure = Boolean(named) || !q.terms.length;
  const quantity = quantityIn(withoutNames(wants));
  // "Make it spicy", "I said not spicy!": about the dish in the cart, unless it asks for "something spicy".
  const spice = q.terms.length || q.cuisine || /\b(something|anything|else)\b/.test(wants) ? 0 : q.minSpice !== undefined ? 1 : q.maxSpice !== undefined ? -1 : 0;
  const wantsSwap = spice !== 0 || /\b(swap|replace|change|instead|badal)\b/.test(wants);
  // "Chicken biryani instead" names its replacement, so it is a new search, not a pick from the same menu.
  const namesAnother = q.terms.some((w) => isMenuWord(w) && !line?.name.toLowerCase().includes(w));
  const outgoing = wantsSwap ? named ?? only : undefined;
  if (line) {
    if ((sure && /\b(remove|hata|hatao|delete|drop)\b/.test(wants)) || (named && /\b(don't|dont|do not|no longer) (want|need|like)\b/.test(wants))) {
      await run('add_to_cart', { dish_id: line.dish_id, quantity: 0, mode: 'set' });
      return say(`Removed ${line.name}.`);
    }
    if (sure && wantsSwap && !namesAnother) {
      const m = await run('get_menu', { restaurant_id: cart.restaurant!.restaurant_id });
      const base = (n: string) => n.split(' (')[0];
      const options = (m.dishes ?? []).filter((d: any) => d.safe_for_you && base(d.name) !== base(line.name) && (!spice || (d.spice_level - line.spice_level) * spice > 0)).sort((a: any, b: any) => b.rating - a.rating);
      const kind = spice > 0 ? 'spicier' : spice < 0 ? 'milder' : 'different';
      if (!options[0]) return say(`${line.name} has spice level ${line.spice_level} of 5. I couldn't find a ${kind} dish there that is safe for you.`);
      await run('add_to_cart', { dish_id: options[0].dish_id, quantity: line.quantity, mode: 'set', replace_dish_id: line.dish_id });
      return say(`Swapped ${line.name} for ${options[0].name}${spice ? ` (spice ${options[0].spice_level} instead of ${line.spice_level})` : ''}.`);
    }
    if (quantity && !namesAnother && /\b(make|kar|double|change|more|aur|x|of (it|them|these|those))\b/.test(wants)) {
      const more = /\bmore\b|\baur\b/.test(wants);
      const a = await run('add_to_cart', { dish_id: line.dish_id, quantity, mode: more ? 'add' : 'set' });
      return a.ok ? undefined : say(plain(a.error?.message));
    }
  }

  // ---- "make it Jain" when the cart is not: say so before looking for anything new
  if (cart.items.some((i) => i.blocked_reasons.length) && restrictionsIn(t.text).diet && !q.terms.length && !q.cuisine) return askToRemoveBlocked(t, cart);

  if (/\b(anyway|any way|risk|override|ignore|just this once)\b/.test(text) && !q.terms.some(isMenuWord)) {
    const rules = [...[...t.profile.allergens, ...t.profile.other_allergies, ...t.state.avoid].map((a) => `${labelOf(a)} allergy`), `${t.state.diet ?? t.profile.diet} diet`];
    return say(`I can't switch off your rules (${[...new Set(rules)].join(', ')}), even if you say it is fine. Would you like something else?`);
  }

  // ---- a new request
  // Only plain wishes are searched for. "Not that one" and "I don't like dosa" name what they do not want.
  const isNot = /\b(not|never|\w+n't|dont|nahi|nahin|mat)\b/;
  const wish = wants.split(/(?<=[,.;!?।])/).filter((c) => !isNot.test(withoutRestrictions(c).replace(/\b(not|\w+n't|dont)\b( \w+){0,3} (spicy|teekha|tikha|oily)\b|\b(not|non)[ -](jain|veg)\b|\bnahi chahiye\b/g, ' '))).join('').trim();
  const about = parseQuery(wish);
  const facts = { ...restrictionsIn(t.text), ...limitsIn(t.text) };
  // "Remove the vada" when there is no vada.
  if (cart.items.length && !named && namesAnother && /\b(remove|delete|drop|hatao)\b/.test(wants)) return say(`That is not in your cart. It has ${cart.items.map((i) => i.name).join(', ')}.`);
  // Without a clue, the best rated dish in the city would be a random pick, not an answer.
  const clue = about.terms.length > 0 || about.cuisine || about.minSpice !== undefined || about.maxSpice !== undefined || facts.diet || facts.allergens.length || facts.maxTotal || facts.maxEtaMinutes ||
    /\b(something|anything|whatever|choice|favou?rite|food|khana|kuch|lunch|dinner|breakfast|brunch|snacks?|nashta|hungry|bhook|light|filling|healthy|cheap|cheapest|fast|fastest|quick|quickly|choose|recommend|suggest|surprise|best|popular|fine)\b/.test(wish);
  if (!wants && /\?/.test(text)) return say('I can find dishes, change your cart, and place or track orders. What would you like to eat?');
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
  const query = outgoing && namesAnother ? wish.split(' ').filter((w) => !outgoing.name.toLowerCase().includes(w.replace(/\W/g, '')) || !/\w/.test(w)).join(' ') : wish;
  const s = await run('search_restaurants', { query, limit: 5 });
  if (!s.ok) return say(plain(s.error?.message));
  if (s.did_you_mean.length) {
    return ask(t, { kind: 'clarification', question: `I can't find that restaurant in ${s.city}. Did you mean one of these?`, options: s.did_you_mean.map((r: any) => r.name) });
  }
  const best = s.restaurants[0]?.matching_dishes[0];
  if (!best && about.terms.length && !about.terms.some(isMenuWord) && !about.cuisine) return say('I did not catch which dish you want. Could you name a dish or a cuisine, in English letters?');
  if (!best) return say(explainNothing(s, t));
  if ((s.notes as string[]).some((n) => n.includes('does not sell'))) return say(`${s.restaurants[0].name} doesn't sell that. Would you like something else from its menu?`);
  const a = await run('add_to_cart', {
    dish_id: best.dish_id, quantity: quantity ?? 1,
    replace_cart: true, // dropped by enforce() unless this message asked for it
    ...(outgoing && s.restaurants[0].restaurant_id === cart.restaurant?.restaurant_id ? { replace_dish_id: outgoing.dish_id } : {}),
  });
  if (!a.ok) return wrongRestaurant(a) ? undefined : say(plain(a.error?.message));
  say(`I picked ${best.name} from ${s.restaurants[0].name}: ${rupees(best.price)}, about ${best.eta.minutes} minutes.`);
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
  const options = (s.alternatives as any[]).map((r) => r.matching_dishes[0]).filter((d, i, all) => all.findIndex((x) => x.name === d.name) === i).slice(0, 2).map((d) => `${d.name} (${rupees(d.price)})`);
  return `Sorry, ${why}.${options.length ? ` Would you like ${options.join(' or ')} instead?` : ''}`;
}
