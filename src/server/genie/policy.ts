/**
 * When does Genie ask, act, or order? These decisions are made here, in code, before any model runs.
 *
 *   yes to a preview that is on screen  -> place the order (the model is not involved)
 *   "cancel my order"                   -> cancel it (the model is not involved); "can I cancel?" -> ask
 *   "make it two" with nothing in cart  -> ask one question
 *   "something nice"                    -> ask one question, with three real options
 *   anything with a food clue           -> act, using the profile for everything left unsaid
 *
 * At most one clarifying question per request: if we just asked, the next answer is acted on.
 */
import { CUISINES, getMenu, parseQuery, restaurants } from '../../core/catalogue';
import { checkDish, dietFor, stricter } from '../../core/guardrails';
import { cancelIntent, isExplicitNo, isExplicitYes, isYesTo, limitsIn, namesPlacing, onlyStatesAllergy, restrictionsIn } from '../../core/language';
import type { Diet, Eligibility } from '../../core/types';

export interface Pending {
  confirmationId: string;
  total: number;
  /** Set after the server demanded a second yes for this same preview. */
  acknowledgeToken?: string;
}
/**
 * The one question a bare "yes" may answer. Only code sets it, only for a question that code itself
 * put at the end of the reply, and it is cleared at the start of every turn. The model's own
 * questions never land here, so a "yes" to "add a lassi?" cannot buy, replace or cancel anything.
 */
export type Asked =
  | { kind: 'place' }
  | { kind: 'clarification' }
  | { kind: 'raise_limit'; limit: 'maxTotal' | 'maxEtaMinutes' }
  | { kind: 'replace_cart'; dishes: { dish_id: string; quantity: number }[] }
  | { kind: 'remove_blocked'; dish_ids: string[] }
  | { kind: 'cancel_order'; order_id: string }
  | { kind: 'drop_diet'; request: string };

export interface GenieState {
  pending?: Pending;
  asked?: Asked;
  limits: { maxTotal?: number; maxEtaMinutes?: number };
  avoid: string[];
  diet?: 'veg' | 'jain';
  /** Dishes from the latest search, so "the second one" has a meaning. */
  shown: { dish_id: string; name: string; price: number; spice_level: number; restaurant: string }[];
}
export const freshState = (): GenieState => ({ limits: {}, avoid: [], shown: [] });
/** Limits and "veg today" belong to one order. An allergy does not end when the order is placed. */
export function clearAfterOrder(s: GenieState) {
  s.pending = undefined;
  s.asked = undefined;
  s.limits = {};
  s.diet = undefined;
  s.shown = [];
}

export interface CartLineLite { dish_id: string; name: string; quantity: number }
export type Decision =
  | { kind: 'place' }
  | { kind: 'decline' }
  | { kind: 'preview' }
  | { kind: 'agree'; to: Asked }
  | { kind: 'add'; dish_id: string }
  | { kind: 'cancel'; sure: boolean; order_id?: string }
  | { kind: 'note_allergy' }
  | { kind: 'ask_drop_diet' }
  | { kind: 'ask'; question: string; options: string[] }
  | { kind: 'agent' };

const REFERS_BACK = /\b(make (it|that|them)|change (it|that)|double (it|that)|one more|another one|add one more|swap|replace (it|that|the)|remove (it|that)|less spicy|more spicy|instead of (it|that)|do kar do|ek aur|teen kar do|(isko|usko|ise|use) (hata|badal|kam|change)\w*)\b/i;
/** Words that tell us enough to act, even without a dish name. */
const CLUE = /\b(breakfast|lunch|dinner|brunch|snacks?|nashta|jain|veg|vegetarian|non[ -]?veg|vegan|healthy|light|filling|spicy|mild|teekha|tikha|sweet|usual|cheap|cheapest|fast(est)?|quick(ly)?|budget|cart|order|track|status|where|menu|restaurants?|hello|hi|hey|help|thanks?|thank you|who|what|how|why|can you|kya|kaun|kab|kahan)\b/i;
const VAGUE_ORDER = /\b(order|get|want|need|bring|send|mangao|manga|chahiye) (me )?(some |a )?(something|anything|food|khana|kuch)\b/i;

/** What the Add button on a dish sends. */
const ADD_BUTTON = /^add .+ \((D\d{4})\) from .+$/i;
const VERB = { replace_cart: 'replace', cancel_order: 'cancel', remove_blocked: 'remove', drop_diet: 'include' } as const;

export function decide(message: string, state: GenieState, cart: CartLineLite[], who: Eligibility, city: string): Decision {
  const text = message.trim();
  const { asked, pending } = state;

  // ---- answers. A bare yes answers the last question we asked; "yes, place order" says what it means.
  const yes = isExplicitYes(text);
  if (yes && (asked?.kind === 'place' || namesPlacing(text))) {
    if (pending) return { kind: 'place' };
    if (asked?.kind === 'raise_limit') return { kind: 'agree', to: asked };
    if (cart.length) return { kind: 'preview' };
  }
  if (asked && asked.kind in VERB && isYesTo(text, VERB[asked.kind as keyof typeof VERB])) return { kind: 'agree', to: asked };
  if (asked?.kind === 'raise_limit' && yes) return { kind: 'agree', to: asked };
  if (isExplicitNo(text) && (pending || (asked && asked.kind !== 'clarification'))) return { kind: 'decline' };

  // ---- requests that need no model
  if (cart.length > 0 && /^(review|preview|check ?out|place|confirm)( my| the)?( order| cart)?[.!]*$/i.test(text)) return { kind: 'preview' };
  const cancel = cancelIntent(text);
  if (cancel === 'request' || cancel === 'question') return { kind: 'cancel', sure: cancel === 'request', order_id: text.match(/\btw-[0-9a-f]{12}\b/i)?.[0].toUpperCase() };
  if (cancel === 'refusal') return { kind: 'agent' };
  const button = text.match(ADD_BUTTON);
  if (button) return { kind: 'add', dish_id: button[1]!.toUpperCase() };
  if (onlyStatesAllergy(text)) return { kind: 'note_allergy' };
  if (asked?.kind === 'clarification') return { kind: 'agent' };

  const q = parseQuery(text);
  const namesFood = q.terms.length > 0 || Boolean(q.cuisine);
  if (REFERS_BACK.test(text) && !state.shown.length) {
    if (cart.length === 0 && !namesFood) {
      return { kind: 'ask', question: 'Your cart is empty, so I\'m not sure what you mean. What would you like to order?', options: moodOptions(who, city) };
    }
  }
  if (/\b(make (it|that) (a )?(\d+|two|three|four|five|double)|double (it|that)|do kar do|teen kar do)\b/i.test(text) && cart.length > 1 && !namesFood) {
    return { kind: 'ask', question: 'Which one should I change?', options: cart.slice(0, 4).map((l) => l.name) };
  }
  const limits = limitsIn(text);
  const stated = restrictionsIn(text);
  const hasClue = namesFood || q.minSpice !== undefined || q.maxSpice !== undefined || limits.maxTotal !== undefined || limits.maxEtaMinutes !== undefined ||
    stated.allergens.length > 0 || stated.diet !== undefined || (CLUE.test(text) && !VAGUE_ORDER.test(text));
  if (!hasClue && cart.length === 0 && !state.shown.length) {
    return { kind: 'ask', question: 'Happy to. What are you in the mood for?', options: moodOptions(who, city) };
  }
  return { kind: 'agent' };
}

/**
 * They said "veg" or "Jain" earlier in this chat and now name meat or egg, or say "not Jain". Their
 * profile allows it, so this is not a refusal, but dropping something they told us takes their yes.
 */
export function wantsLooserDiet(text: string, state: GenieState, profileDiet: Diet): boolean {
  if (!state.diet || restrictionsIn(text).diet || stricter(profileDiet, state.diet) === profileDiet) return false;
  if (/\b(not|non|need not be|(doesn'?t|does not|don'?t) (have|need) to be)[ -](jain|veg|vegetarian)\b/i.test(text)) return true;
  const wanted = dietFor(text);
  return wanted !== null && stricter(wanted, profileDiet) === wanted && !/\b(no|not|without|bina|never|don'?t)\b|\?/i.test(text);
}

/** Three cuisines this person can really order right now, most choice first. */
export function moodOptions(who: Eligibility, city: string): string[] {
  const count = new Map<string, number>(CUISINES.map((c) => [c, 0]));
  for (const r of restaurants) {
    if (r.city !== city || !r.is_open) continue;
    count.set(r.cuisine, count.get(r.cuisine)! + getMenu(r.id).filter((d) => checkDish(d, who).ok).length);
  }
  return [...count].filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([c]) => c);
}
