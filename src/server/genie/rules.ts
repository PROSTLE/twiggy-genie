/**
 * Genie without a model. It covers the common requests with the same tools and the same guardrails,
 * so the live demo keeps working when the model is down, over quota or not configured.
 * It is also the baseline the evals compare the model against.
 */
import { parseQuery, restaurants } from '../../core/catalogue';
import { quantityIn, wantsCancelOrder } from '../../core/language';
import { plain, type ToolOutput, type TurnTools } from './agent';

type Usual = { name: string; dish_id: string; restaurant: string }[];
const rupees = (n: number) => `₹${n}`;
const NAMES = restaurants.map((r) => r.name.toLowerCase());
/** "Dosa Junction 7" is a name, not seven of something. Dish ids are not quantities either. */
export const withoutNames = (text: string) => NAMES.reduce((t, n) => t.replaceAll(n, ' '), text.toLowerCase()).replace(/\b[dr]\d{3,4}\b/g, ' ');

export async function runRules(t: TurnTools, usual: Usual) {
  const text = t.text.toLowerCase();
  const { run, say, cart } = t;

  if (wantsCancelOrder(text)) {
    const o = await run('track_order');
    if (!o.ok) return say('You have no order to cancel.');
    const c = await run('cancel_order', { order_id: o.order_id });
    return say(c.ok ? `Order ${c.order_id} is cancelled.` : plain(c.error?.message));
  }
  if (/\b(track|status|where('?s| is)|kahan|kab aayega|how long)\b/.test(text)) {
    const o = await run('track_order');
    return say(o.ok ? `Your order from ${o.restaurant.name} is ${o.status.replaceAll('_', ' ').toLowerCase()}.` : 'You have no orders yet.');
  }
  if (/\b(show|view|see|what'?s in|check)\b.*\bcart\b|^cart$/.test(text)) {
    await run('view_cart');
    return say(cart.items.length ? `Your cart has ${cart.items.map((i) => `${i.quantity} × ${i.name}`).join(', ')}, ${rupees(cart.total)}.` : 'Your cart is empty.');
  }
  if (/\busual\b|\bwahi wala\b/.test(text)) {
    if (!usual[0]) return say('You have not ordered here before, so I don\'t have a usual yet. What would you like?');
    const a = await run('add_to_cart', { dish_id: usual[0].dish_id, mode: 'set', quantity: 1, replace_cart: true });
    return a.ok ? undefined : say(plain(a.error?.message));
  }
  if (/^(hi|hey|hello|namaste|help)\b/.test(text) && parseQuery(text).terms.length === 0) {
    return say('Hi! Tell me what you feel like eating, for example "something spicy under ₹300" or "chicken biryani for two".');
  }

  // ---- changes to the cart
  const q = parseQuery(text);
  const line = cart.items.find((i) => q.terms.some((w) => i.name.toLowerCase().includes(w))) ?? (cart.items.length === 1 ? cart.items[0] : undefined);
  const quantity = quantityIn(withoutNames(text));
  if (line) {
    if (/\b(remove|hata|delete|drop)\b/.test(text)) {
      await run('add_to_cart', { dish_id: line.dish_id, quantity: 0, mode: 'set' });
      return say(`Removed ${line.name}.`);
    }
    if (/\b(swap|replace|change|less spicy|more spicy|milder|instead|badal)\b/.test(text)) {
      const milder = /less spicy|milder|kam teekha/.test(text);
      const m = await run('get_menu', { restaurant_id: cart.restaurant!.restaurant_id });
      const base = (n: string) => n.split(' (')[0];
      const options = (m.dishes ?? []).filter((d: any) => d.safe_for_you && base(d.name) !== base(line.name) && (!milder || d.spice_level < line.spice_level)).sort((a: any, b: any) => b.rating - a.rating);
      if (!options[0]) return say(`I couldn't find a ${milder ? 'less spicy' : 'different'} dish there that is safe for you.`);
      await run('add_to_cart', { dish_id: options[0].dish_id, quantity: line.quantity, mode: 'set', replace_dish_id: line.dish_id });
      return say(`Swapped ${line.name} for ${options[0].name}${milder ? ` (spice ${options[0].spice_level} instead of ${line.spice_level})` : ''}.`);
    }
    if (quantity && /\b(make|kar|double|change|more|aur|x)\b/.test(text)) {
      const more = /\bmore\b|\baur\b/.test(text);
      const a = await run('add_to_cart', { dish_id: line.dish_id, quantity, mode: more ? 'add' : 'set' });
      return a.ok ? undefined : say(plain(a.error?.message));
    }
  }

  // ---- a new request
  const s = await run('search_restaurants', { query: t.text, limit: 5 });
  if (!s.ok) return say(plain(s.error?.message));
  if (s.did_you_mean.length) {
    say(`I can't find that restaurant in ${s.city}. Did you mean one of these?`);
    t.choices(s.did_you_mean.map((r: any) => r.name));
    t.state.awaiting = 'clarification';
    return;
  }
  const best = s.restaurants[0]?.matching_dishes[0];
  if (!best) return say(explainNothing(s, t));
  if ((s.notes as string[]).some((n) => n.includes('does not sell'))) return say(`${s.restaurants[0].name} doesn't sell that. Would you like something else from its menu?`);
  const a = await run('add_to_cart', { dish_id: best.dish_id, quantity: quantity ?? 1 });
  if (!a.ok) return say(a.error?.code === 'CART_RESTAURANT_MISMATCH' ? `Your cart has food from ${cart.restaurant?.name}. Should I replace it with ${best.name}?` : plain(a.error?.message));
  say(`I picked ${best.name} from ${s.restaurants[0].name}: ${rupees(best.price)}, about ${best.eta.minutes} minutes.`);
}

function explainNothing(s: ToolOutput, t: TurnTools): string {
  const x = s.excluded as Record<string, number>;
  const allergy = [...t.profile.allergens, ...t.state.avoid].join(' or ').replaceAll('_', ' ');
  const why = x.allergen ? `everything that matches contains ${allergy}, which you avoid`
    : x.diet ? `nothing that matches fits a ${t.profile.diet} diet`
      : x.eta ? 'nothing that matches can arrive that fast'
        : x.price ? 'nothing that matches is within that price'
          : `no open restaurant in ${s.city} has it`;
  const options = (s.alternatives as any[]).map((r) => r.matching_dishes[0]).slice(0, 2).map((d) => `${d.name} (${rupees(d.price)})`);
  return `Sorry, ${why}.${options.length ? ` Would you like ${options.join(' or ')} instead?` : ''}`;
}
