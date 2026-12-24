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
 *
 * Every question has an id, and an answer names the question that was on the user's screen (store.ts
 * compares them). A yes from a tab that shows an older question is never used for a newer one.
 */
import { CUISINES, getMenu, isMenuWord, parseQuery, restaurants } from '../../core/catalogue';
import { checkDish, dietFor, stricter } from '../../core/guardrails';
import { agreesTo, assent, cancelIntent, isExplicitNo, isKeep, isNeutral, isYesToSomething, read, type Action, type AskedVerb } from '../../core/consent';
import { keepsLimit, limitChange, limitsIn, limitsLifted, onlyStatesAllergy, onlyStatesLimit, onlyStatesRule, restrictionsIn, type LimitChange, type Limits } from '../../core/language';
import { permissionFor, type CartCall } from '../../core/commands';
import type { Diet, Eligibility } from '../../core/types';

export interface Pending {
  confirmationId: string;
  total: number;
  /** Set after the server demanded a second yes for this same preview. */
  acknowledgeToken?: string;
  /** Why it demanded one, so that the question can be asked again in full. */
  because?: string;
  /** The id a yes must name to place this: the preview's own at first, a new one for the second check. */
  askId?: string;
  /** The button on this very card was pressed. */
  pressed?: true;
  /** The user's screen shows something else than this preview. It has to be shown again before a yes counts. */
  stale?: true;
}
/**
 * The one question a bare "yes" may answer. Only code sets it, only for a question that code itself
 * put at the end of the reply, and it is cleared at the start of every turn. The model's own
 * questions never land here, so a "yes" to "add a lassi?" cannot buy, replace or cancel anything.
 */
export type Asked = {
  /** Unique for every question, and sent to the client with it. */
  id?: string;
  /** This question is not the one on the user's screen, so nothing they say can be an answer to it. */
  stale?: true;
  /** The revision of the cart it was asked about. A yes to "remove it?" is not a yes to what another screen has made of the cart since. */
  cart?: number;
  question: string;
  options?: string[];
} & (
  | { kind: 'place' }
  | { kind: 'clarification' }
  | { kind: 'which_allergy'; request?: string }
  /** "Peanuts kill me": a food in a sentence we do not understand. Nothing can be ordered until this is answered. */
  | { kind: 'keep_out'; foods: string[]; request?: string; without?: string }
  /** `to` is what they agree to. There is always a number: a yes to ₹544 is not a yes to any price. */
  | { kind: 'raise_limit'; limit: keyof Limits; to?: number }
  /** A change to the cart that was mentioned, but not clearly asked for. The yes makes exactly this call. */
  | { kind: 'edit_cart'; call: CartCall }
  | { kind: 'replace_cart'; dishes: { dish_id: string; quantity: number }[] }
  | { kind: 'remove_blocked'; dish_ids: string[] }
  | { kind: 'cancel_order'; order_id: string }
  | { kind: 'drop_diet'; request: string });
/** Questions that ask to do something: the verb a yes may repeat, and what "don't" would refuse. */
const VERB: Partial<Record<Asked['kind'], [AskedVerb, Action]>> = {
  replace_cart: ['replace', 'edit'], remove_blocked: ['remove', 'edit'], cancel_order: ['cancel', 'cancel'], drop_diet: ['include', 'edit'], raise_limit: ['lift', 'limit'], edit_cart: ['edit', 'edit'],
};

export interface GenieState {
  /** Counts saved turns, so that two messages sent at once cannot silently overwrite each other. */
  turn: number;
  pending?: Pending;
  asked?: Asked;
  limits: { maxTotal?: number; maxEtaMinutes?: number };
  avoid: string[];
  /** The last reply was about an allergy, so "and peanuts" goes on with it. */
  allergyTalk?: boolean;
  /** The kind of question on this client's screen, if it is not the open one. Only for the turn that is running. */
  screen?: Asked['kind'];
  diet?: 'veg' | 'jain';
  /** The dishes on the cards of the latest search, in order, so "the second one" has a meaning. */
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
    asked: undefined, // two replies, two questions: neither may be answered. An unclear allergy is kept on the cart.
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
  /** "Yes, replace it" when nothing asked to replace anything, for example from a screen that is behind. */
  | { kind: 'not_open' }
  /** "Is it confirmed?" while a card is waiting. */
  | { kind: 'not_yet' }
  /** "Thanks", "...": nothing to do, so no model gets a chance to do something. */
  | { kind: 'thanks' }
  /** "Don't remove it": change nothing. */
  | { kind: 'leave'; refused: Action[] }
  | { kind: 'add'; dish_id: string }
  | { kind: 'cancel'; sure: boolean; order_id?: string }
  | { kind: 'note_allergy' }
  | { kind: 'note_limit' }
  | { kind: 'ask_which_allergy' }
  | { kind: 'ask_keep_out'; foods: string[] }
  | { kind: 'lift_limits'; limits: (keyof Limits)[]; sure: boolean }
  | { kind: 'ask_raise_limit' } & NonNullable<LimitChange['ask']>
  | { kind: 'ask_drop_diet' }
  | { kind: 'ask'; question: string; options: string[] }
  | { kind: 'agent' };

const REFERS_BACK = /\b(make (it|that|them)|change (it|that)|double (it|that)|one more|another one|add one more|swap|replace (it|that|the)|remove (it|that)|less spicy|more spicy|instead of (it|that)|do kar do|ek aur|teen kar do|(isko|usko|ise|use) (hata|badal|kam|change)\w*)\b/i;
/** Words that tell us enough to act, even without a dish name. */
const CLUE = /\b(breakfast|lunch|dinner|brunch|snacks?|nashta|jain|veg|vegetarian|non[ -]?veg|vegan|healthy|light|filling|spicy|mild|teekha|tikha|sweet|usual|cheap|cheapest|fast(est)?|quick(ly)?|budget|cart|order|track|status|where|menu|restaurants?|hello|hi|hey|help|thanks?|thank you|who|what|how|why|can you|kya|kaun|kab|kahan)\b/i;
const VAGUE_ORDER = /\b(order|get|want|need|bring|send|mangao|manga|chahiye) (me )?(some |a )?(something|anything|food|khana|kuch)\b/i;

/** "Review my order", "can you place it?", "I want to order it": show the card and ask properly. */
const SHOW_CARD = /^((you can|can you|could you|will you|would you|can we|i want to|i'd like to|i would like to|let's|please|ok|now|just|go ahead and)[ ,]+)*(review|preview|check ?out|place|confirm|order|book)( (my|the|this|it|that))?( (order|cart))?( (now|please))*[ .!?]*$/i;
/** "Is my order confirmed", "did it go through", "confirmed": asks, or might be asking, how things stand. */
const STATUS_CHECK = /\b(?:is|was|has|have|did|are)\b.*\b(?:confirmed|placed|ordered|booked|done|through|you (?:order|place|book))\b|\b(?:confirmed|placed|ordered|booked)\b/i;
const WANTS_FOOD = /\b(something|anything|whatever|food|khana|kuch|lunch|dinner|breakfast|brunch|snacks?|dessert|meal|find|show|suggest|recommend|surprise)\b/i;
export const asksForFood = (text: string) => { const q = parseQuery(text); return q.terms.some(isMenuWord) || Boolean(q.cuisine) || WANTS_FOOD.test(text); };
/** A lone "cancel" can mean "stop", so it gets a question. "Cancel it" and "cancel my order" do not. */
const NAMES_ORDER = /\b(it|this|that|order|tw-[0-9a-f]{12})\b|ऑर्डर|इसे/i;
/** What the Add button on a dish sends. */
const ADD_BUTTON = /^add .+ \((D\d{4})\) from .+$/i;
export function decide(message: string, state: GenieState, cart: CartLineLite[], who: Eligibility, city: string): Decision {
  const text = message.trim();
  const { asked, pending } = state;

  const said = read(text);
  const [verb, action] = (asked && VERB[asked.kind]) ?? [];

  // ---- answers. A yes answers the question on the user's screen, and no other.
  const yes = assent(text);
  const showCard: Decision = cart.length ? { kind: 'preview' } : { kind: 'agent' }; // with an empty cart there is only something to say
  const cardIsHere = pending && !pending.stale;
  if (yes && cardIsHere && ((asked?.kind === 'place' && !asked.stale) || pending.pressed)) return { kind: 'place' };
  if (asked?.stale && (yes || isExplicitNo(text) || isKeep(text) || (verb && agreesTo(text, verb)))) return asked.kind === 'place' ? showCard : { kind: 'repeat' };
  if (yes && verb) return yes === 'bare' || asked!.kind === 'raise_limit' ? { kind: 'agree', to: asked! } : { kind: 'repeat' }; // "order it" is no answer to "should I cancel it?"
  // "Order it", when the last thing said was not the order question: it may mean something that was only talked about. Show the card.
  if (yes === 'place' || yes === 'order' || (yes && asked?.kind === 'place')) return showCard;
  if (verb && agreesTo(text, verb)) return { kind: 'agree', to: asked! };
  if (isYesToSomething(text)) return /\bcancel\b/i.test(text) ? { kind: 'cancel', sure: false } : { kind: 'not_open' };
  if (pending && text.length < 60 && STATUS_CHECK.test(text) && !parseQuery(text).terms.some(isMenuWord)) return { kind: 'not_yet' };

  const lifted = limitsLifted(text);
  const no = isExplicitNo(text) && !lifted.limits.length; // "no limit" is a request
  if (verb && (no || isKeep(text) || (said.refused.has(action!) && !said.rest))) return { kind: 'decline' };
  // "No, keep it" is about the food, not about ordering. Nothing changes, and the card asks again.
  if (pending && isKeep(text) && (!asked || asked.kind === 'place')) return { kind: 'leave', refused: [] };
  if (pending && said.refused.size === 0 && no) return { kind: 'decline' };
  if (pending && said.refused.has('place') && !said.rest) return { kind: 'decline' };
  if (keepsLimit(text)) return { kind: 'leave', refused: ['limit'] };
  if (isNeutral(text)) return asked ? { kind: 'repeat' } : { kind: 'thanks' };

  // ---- requests that need no model
  if (cart.length > 0 && SHOW_CARD.test(text)) return { kind: 'preview' };
  const limits = limitsIn(text);
  const looser = limitChange(text, state.limits, asked?.kind === 'raise_limit').ask;
  const stated = restrictionsIn(text);
  const q = parseQuery(text);
  const statesFacts = stated.allergens.length > 0 || stated.diet !== undefined || limits.maxTotal !== undefined || limits.maxEtaMinutes !== undefined;
  if (said.refused.size && !said.rest && !statesFacts) return { kind: 'leave', refused: [...said.refused] };
  const cancel = said.refused.has('cancel') ? null : cancelIntent(text);
  if (cancel === 'question' && permissionFor(text, cart).remove.size) return { kind: 'agent' }; // "cancel the dosa"
  if (cancel === 'request' || cancel === 'question') return { kind: 'cancel', sure: cancel === 'request' && NAMES_ORDER.test(text), order_id: text.match(/\btw-[0-9a-f]{12}\b/i)?.[0].toUpperCase() };
  const button = text.match(ADD_BUTTON);
  if (button) return { kind: 'add', dish_id: button[1]!.toUpperCase() };
  if (onlyStatesAllergy(text) || (stated.allergens.length && said.refused.size && !said.rest)) return { kind: 'note_allergy' };
  // "No dairy", "I can't eat peanuts": a rule and nothing else, so nothing is added because of it.
  if (onlyStatesRule(text) && !stated.diet && !text.includes('?')) return { kind: 'note_allergy' };
  if (looser) return { kind: 'ask_raise_limit', ...looser };
  if (asked?.kind === 'raise_limit' && cart.length && Object.keys(limitChange(text, {}, true).set).length && !asksForFood(text)) return { kind: 'preview' }; // "raise it to 400"
  if (onlyStatesLimit(text) && !stated.diet && !text.includes('?')) return cart.length ? { kind: 'preview' } : { kind: 'note_limit' };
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
