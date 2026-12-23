/**
 * When does Genie ask, act, or order? These decisions are made here, in code, before any model runs.
 *
 *   yes to a preview that is on screen  -> place the order (the model is not involved)
 *   "make it two" with nothing in cart  -> ask one question
 *   "something nice"                    -> ask one question, with three real options
 *   anything with a food clue           -> act, using the profile for everything left unsaid
 *
 * At most one clarifying question per request: if we just asked, the next answer is acted on.
 */
import { CUISINES, getMenu, parseQuery, restaurants } from '../../core/catalogue';
import { checkDish } from '../../core/guardrails';
import { isExplicitNo, isExplicitYes, limitsIn, restrictionsIn, wantsCancelOrder } from '../../core/language';
import type { Eligibility } from '../../core/types';

export interface Pending {
  confirmationId: string;
  total: number;
  /** Set after the server demanded a second yes for this same preview. */
  acknowledgeToken?: string;
  /** True only while "shall I place it?" is the last thing we asked. */
  justAsked: boolean;
}
export interface GenieState {
  pending?: Pending;
  limits: { maxTotal?: number; maxEtaMinutes?: number };
  avoid: string[];
  vegOnly: boolean;
  /** The last turn was a question from us. */
  awaiting?: 'clarification' | 'raise_limit' | 'replace_cart';
  /** Dishes from the latest search, so "the second one" has a meaning. */
  shown: { dish_id: string; name: string; price: number; spice_level: number; restaurant: string }[];
}
export const freshState = (): GenieState => ({ limits: {}, avoid: [], vegOnly: false, shown: [] });

export interface CartLineLite { dish_id: string; name: string; quantity: number }
export type Decision =
  | { kind: 'place' }
  | { kind: 'decline' }
  | { kind: 'raise_limit' }
  | { kind: 'preview' }
  | { kind: 'ask'; question: string; options: string[] }
  | { kind: 'agent' };

const REFERS_BACK = /\b(make (it|that|them)|change (it|that)|double (it|that)|one more|another one|add one more|swap|replace (it|that|the)|remove (it|that)|less spicy|more spicy|instead of (it|that)|do kar do|ek aur|teen kar do|(isko|usko|ise|use) (hata|badal|kam|change)\w*)\b/i;
/** Words that tell us enough to act, even without a dish name. */
const CLUE = /\b(breakfast|lunch|dinner|brunch|snacks?|nashta|jain|veg|vegetarian|non[ -]?veg|vegan|healthy|light|filling|spicy|mild|teekha|tikha|sweet|usual|cheap|cheapest|fast(est)?|quick(ly)?|budget|cart|order|track|status|where|menu|restaurants?|hello|hi|hey|help|thanks?|thank you|who|what|how|why|can you|kya|kaun|kab|kahan)\b/i;
const VAGUE_ORDER = /\b(order|get|want|need|bring|send|mangao|manga|chahiye) (me )?(some |a )?(something|anything|food|khana|kuch)\b/i;

export function decide(message: string, state: GenieState, cart: CartLineLite[], who: Eligibility, city: string): Decision {
  const text = message.trim();
  if (state.pending) {
    // If we have since asked something else ("add a lassi?"), a bare "yes" answers that, not this.
    if (isExplicitYes(text) && (state.pending.justAsked || /\b(place|order|confirm|book)\b/i.test(text))) return { kind: 'place' };
    if (isExplicitNo(text)) return { kind: 'decline' };
  }
  if (cart.length > 0 && /^(review|preview|check ?out)( my| the)?( order| cart)?[.!]*$/i.test(text)) return { kind: 'preview' };
  if (state.awaiting === 'raise_limit' && isExplicitYes(text)) return { kind: 'raise_limit' };
  if (state.awaiting === 'clarification') return { kind: 'agent' };
  if (wantsCancelOrder(text)) return { kind: 'agent' };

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
    stated.allergens.length > 0 || stated.vegOnly || (CLUE.test(text) && !VAGUE_ORDER.test(text));
  if (!hasClue && cart.length === 0 && !state.shown.length) {
    return { kind: 'ask', question: 'Happy to. What are you in the mood for?', options: moodOptions(who, city) };
  }
  return { kind: 'agent' };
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
