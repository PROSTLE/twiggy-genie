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
import { CUISINES, getMenu, isMenuWord, parseQuery, restaurants } from '../../core/catalogue';
import { checkDish, dietFor, stricter } from '../../core/guardrails';
import { agreesTo, assent, cancelIntent, isExplicitNo, isKeep, isNeutral, read, type Action, type AskedVerb } from '../../core/consent';
import { limitsIn, limitsLifted, onlyStatesAllergy, restrictionsIn, type Limits } from '../../core/language';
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
export type Asked = { question: string; options?: string[] } & (
  | { kind: 'place' }
  | { kind: 'clarification' }
  | { kind: 'which_allergy'; request?: string }
  | { kind: 'raise_limit'; limit: keyof Limits }
  | { kind: 'replace_cart'; dishes: { dish_id: string; quantity: number }[] }
  | { kind: 'remove_blocked'; dish_ids: string[] }
  | { kind: 'cancel_order'; order_id: string }
  | { kind: 'drop_diet'; request: string });
/** Questions that ask to do something: the verb a yes may repeat, and what "don't" would refuse. */
const VERB: Partial<Record<Asked['kind'], [AskedVerb, Action]>> = {
  replace_cart: ['replace', 'edit'], remove_blocked: ['remove', 'edit'], cancel_order: ['cancel', 'cancel'], drop_diet: ['include', 'edit'], raise_limit: ['lift', 'limit'],
};

export interface GenieState {
  /** Counts saved turns, so that two messages sent at once cannot silently overwrite each other. */
  turn: number;
  pending?: Pending;
  asked?: Asked;
  limits: { maxTotal?: number; maxEtaMinutes?: number };
  avoid: string[];
  diet?: 'veg' | 'jain';
  /** Dishes from the latest search, so "the second one" has a meaning. */
  shown: { dish_id: string; name: string; price: number; spice_level: number; restaurant: string }[];
}
export const freshState = (): GenieState => ({ turn: 0, limits: {}, avoid: [], shown: [] });
/** Limits and "veg today" belong to one order. An allergy does not end when the order is placed. */
export function clearAfterOrder(s: GenieState) {
  s.pending = undefined;
  s.asked = undefined;
  s.limits = {};
  s.diet = undefined;
  s.shown = [];
}

/**
 * A second message can arrive while the first is still being answered. Whichever saves last keeps
 * everything the other one learned about safety, and gives up any order that was waiting for a yes.
 */
export function mergeStates(saved: GenieState, mine: GenieState): GenieState {
  const lower = (a?: number, b?: number) => (a === undefined ? b : b === undefined ? a : Math.min(a, b));
  return {
    ...mine,
    avoid: [...new Set([...saved.avoid, ...mine.avoid])],
    diet: saved.diet === 'jain' || mine.diet === 'jain' ? 'jain' : saved.diet ?? mine.diet,
    limits: { maxTotal: lower(saved.limits.maxTotal, mine.limits.maxTotal), maxEtaMinutes: lower(saved.limits.maxEtaMinutes, mine.limits.maxEtaMinutes) },
    pending: undefined,
    // An open question about an allergy stays open.
    asked: [saved.asked, mine.asked].find((a) => a?.kind === 'which_allergy'),
  };
}

export interface CartLineLite { dish_id: string; name: string; quantity: number }
export type Decision =
  | { kind: 'place' }
  | { kind: 'decline' }
  | { kind: 'preview' }
  | { kind: 'agree'; to: Asked }
  /** The answer fits no question, or the wrong one. Ask again instead of guessing. */
  | { kind: 'repeat' }
  /** "Thanks", "...": nothing to do, so no model gets a chance to do something. */
  | { kind: 'thanks' }
  /** "Don't remove it": change nothing. */
  | { kind: 'leave'; refused: Action[] }
  | { kind: 'add'; dish_id: string }
  | { kind: 'cancel'; sure: boolean; order_id?: string }
  | { kind: 'note_allergy' }
  | { kind: 'ask_which_allergy' }
  | { kind: 'lift_limits'; limits: (keyof Limits)[]; sure: boolean }
  | { kind: 'ask_drop_diet' }
  | { kind: 'ask'; question: string; options: string[] }
  | { kind: 'agent' };

const REFERS_BACK = /\b(make (it|that|them)|change (it|that)|double (it|that)|one more|another one|add one more|swap|replace (it|that|the)|remove (it|that)|less spicy|more spicy|instead of (it|that)|do kar do|ek aur|teen kar do|(isko|usko|ise|use) (hata|badal|kam|change)\w*)\b/i;
/** Words that tell us enough to act, even without a dish name. */
const CLUE = /\b(breakfast|lunch|dinner|brunch|snacks?|nashta|jain|veg|vegetarian|non[ -]?veg|vegan|healthy|light|filling|spicy|mild|teekha|tikha|sweet|usual|cheap|cheapest|fast(est)?|quick(ly)?|budget|cart|order|track|status|where|menu|restaurants?|hello|hi|hey|help|thanks?|thank you|who|what|how|why|can you|kya|kaun|kab|kahan)\b/i;
const VAGUE_ORDER = /\b(order|get|want|need|bring|send|mangao|manga|chahiye) (me )?(some |a )?(something|anything|food|khana|kuch)\b/i;

/** "Review my order", "can you place it?", "I want to order it": show the card and ask properly. */
const SHOW_CARD = /^((you can|can you|could you|will you|would you|can we|i want to|i'd like to|i would like to|let's|please|ok|now|just|go ahead and)[ ,]+)*(review|preview|check ?out|place|confirm|order|book)( (my|the|this|it|that))?( (order|cart))?( (now|please))*[ .!?]*$/i;
/** What the Add button on a dish sends. */
const ADD_BUTTON = /^add .+ \((D\d{4})\) from .+$/i;
export function decide(message: string, state: GenieState, cart: CartLineLite[], who: Eligibility, city: string): Decision {
  const text = message.trim();
  const { asked, pending } = state;

  const said = read(text);
  const [verb, action] = (asked && VERB[asked.kind]) ?? [];

  // ---- answers. A yes answers the question on the table, and no other.
  const yes = assent(text);
  if (yes && asked?.kind === 'place') return pending ? { kind: 'place' } : cart.length ? { kind: 'preview' } : { kind: 'agent' };
  if (yes && verb) {
    if (yes === 'bare' || asked!.kind === 'raise_limit') return { kind: 'agree', to: asked! };
    // "Place order" is what the button on the card says. "Order it" could mean the card or the question.
    return yes === 'place' && pending ? { kind: 'place' } : { kind: 'repeat' };
  }
  if (yes && yes !== 'bare') return pending ? { kind: 'place' } : cart.length ? { kind: 'preview' } : { kind: 'agent' };
  if (verb && agreesTo(text, verb)) return { kind: 'agree', to: asked! };

  const lifted = limitsLifted(text);
  const no = isExplicitNo(text) && !lifted.limits.length; // "no limit" is a request
  if (verb && (no || isKeep(text) || (said.refused.has(action!) && !said.rest))) return { kind: 'decline' };
  if (pending && said.refused.size === 0 && no) return { kind: 'decline' };
  if (pending && said.refused.has('place') && !said.rest) return { kind: 'decline' };
  if (isNeutral(text)) return asked ? { kind: 'repeat' } : { kind: 'thanks' };

  // ---- requests that need no model
  if (cart.length > 0 && SHOW_CARD.test(text)) return { kind: 'preview' };
  const limits = limitsIn(text);
  const stated = restrictionsIn(text);
  const q = parseQuery(text);
  const statesFacts = stated.allergens.length > 0 || stated.diet !== undefined || limits.maxTotal !== undefined || limits.maxEtaMinutes !== undefined;
  if (said.refused.size && !said.rest && !statesFacts) return { kind: 'leave', refused: [...said.refused] };
  const cancel = said.refused.has('cancel') ? null : cancelIntent(text);
  if (cancel === 'request' || cancel === 'question') return { kind: 'cancel', sure: cancel === 'request', order_id: text.match(/\btw-[0-9a-f]{12}\b/i)?.[0].toUpperCase() };
  const button = text.match(ADD_BUTTON);
  if (button) return { kind: 'add', dish_id: button[1]!.toUpperCase() };
  if (onlyStatesAllergy(text) || (stated.allergens.length && said.refused.size && !said.rest)) return { kind: 'note_allergy' };
  if (lifted.limits.length && !q.terms.some(isMenuWord) && !q.cuisine) return { kind: 'lift_limits', ...lifted };
  if (asked?.kind === 'clarification') return { kind: 'agent' };

  const namesFood = q.terms.length > 0 || Boolean(q.cuisine);
  if (REFERS_BACK.test(text) && !state.shown.length) {
    if (cart.length === 0 && !namesFood) {
      return { kind: 'ask', question: 'Your cart is empty, so I\'m not sure what you mean. What would you like to order?', options: moodOptions(who, city) };
    }
  }
  if (/\b(make (it|that) (a )?(\d+|two|three|four|five|double)|double (it|that)|do kar do|teen kar do)\b/i.test(text) && cart.length > 1 && !namesFood) {
    return { kind: 'ask', question: 'Which one should I change?', options: cart.slice(0, 4).map((l) => l.name) };
  }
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
