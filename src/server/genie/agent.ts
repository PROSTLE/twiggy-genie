/**
 * One Genie turn. Code decides (policy.ts), the model fills in the gaps, and code checks the result:
 *   - the model never receives place_order or cancel_order, so no prompt or injected text can trigger either
 *   - allergies, diet and limits stated in chat are written to the cart here, before the model runs
 *   - every change to the cart is compared with what the message asked for (commands.ts), at the point
 *     where the tool runs, so neither a model nor our own rules can remove food because of a question
 *   - code has the last word: it shows the preview and asks the one question a bare "yes" can answer
 */
import { createMCPClient, type MCPClient } from '@ai-sdk/mcp';
import { createUIMessageStream, dynamicTool, isStepCount, jsonSchema, streamText, type ModelMessage, type ToolSet, type UIMessage, type UIMessageChunk } from 'ai';
import { getDish, getRestaurant } from '../../core/catalogue';
import { dietFor, labelOf, narrow, normalizeAllergens, stricter } from '../../core/guardrails';
import { check, permissionFor, type CartCall, type Line, type Permission } from '../../core/commands';
import { agreesTo, isExplicitNo, isInfoQuestion, isNeutral, questionIn, saysNone } from '../../core/consent';
import { allergiesNamed, doubtfulIn, isKnownAllergen, limitChange, namesMore, onlyFoods, onlyStatesAllergy, restrictionsIn, strangeIn } from '../../core/language';
import { offersIn } from '../../core/offer';
import { issueToken } from '../accounts';
import { getProfile, listOrders, setCartRules, usualDishes, viewCart, type CartRules, type CartView, type Profile } from '../commerce';
import type { Diet, Eligibility } from '../../core/types';
import type { Db } from '../db';
import { runRules } from './rules';
import { costUsd, modelChain, reasoningEffort } from './model';
import { asksForFood, clearAfterOrder, decide, freshState, wantsLooserDiet, type Asked, type Decision, type GenieState } from './policy';
import { contextFor, INSTRUCTIONS } from './prompt';

export const MAX_STEPS = 8;
export interface TurnMetadata {
  /** A model id, "rules" (no model available) or "code" (no model needed). */
  engine: string;
  ms: number;
  toolCalls: number;
  tokens?: { input: number; cached: number; output: number };
  costUsd?: number | null;
}
export type GenieData = {
  choices: { options: string[] };
  /** The question that ends this reply. The client sends the id back with the next message. */
  question: { id: string; kind: Asked['kind'] };
};
export type GenieMessage = UIMessage<TurnMetadata, GenieData>;
type Chunk = UIMessageChunk<TurnMetadata, GenieData>;
export type ToolOutput = { ok: boolean; error?: { code: string; message: string; total?: number; eta_minutes?: number; acknowledge_token?: string }; ms?: number } & Record<string, any>;

/** Our own origin comes from configuration, never from the request, because a user token is sent to it. */
export function mcpUrl(): string {
  if (process.env.GENIE_MCP_URL) return process.env.GENIE_MCP_URL;
  if (process.env.VERCEL_PROJECT_PRODUCTION_URL) return `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}/mcp`;
  return `http://127.0.0.1:${process.env.PORT ?? 3000}/mcp`;
}

export interface Turn {
  db: Db;
  userId: string;
  text: string;
  history: GenieMessage[];
  state: GenieState;
  signal?: AbortSignal;
  /** The confirmation id of the preview card on the user's screen, if the client knows it. */
  seen?: string;
  /** The day's budget for the model is used up. Genie goes on with rules instead of turning people away. */
  noModel?: boolean;
  /** The version of the cart on the user's screen. If it is behind, "remove it" may mean something else. */
  cartSeen?: number;
}
export interface TurnTools {
  /** `agreed`: the user said yes to exactly this call, so it needs no permission from the message. */
  run: (name: string, args?: Record<string, unknown>, callId?: string, agreed?: boolean) => Promise<ToolOutput>;
  say: (text: string) => void;
  choices: (options: string[]) => void;
  question: (id: string, kind: Asked['kind']) => void;
  /** What the message being answered allows to happen to the cart, and the cart it was about. */
  may: Permission;
  before: Line[];
  /** The cart's revision right now. */
  revision: () => number;
  /** Change what the user said about this order. Any change voids the preview they were shown. */
  setRules: (rules: CartRules) => Promise<CartView>;
  db: Db;
  userId: string;
  state: GenieState;
  cart: CartView;
  profile: Profile;
  text: string;
  /** The profile, narrowed by what was said in this chat. */
  who: Eligibility;
}
/** What happened to the cart during this turn, so that code can finish the reply. */
interface Progress {
  cartChanged: boolean;
  preview?: ToolOutput;
  /** Dishes refused because the cart holds another restaurant's food. */
  refusedSwap: { dish_id: string; quantity: number }[];
  /** A change that was mentioned but not clearly asked for. The turn ends by asking about it. */
  unasked?: CartCall;
  tracked: boolean;
  found: boolean;
}

let toolDefs: Awaited<ReturnType<MCPClient['listTools']>>['tools'] | undefined;

export function genieTurn(turn: Turn, onEnd: (messages: GenieMessage[], state: GenieState) => Promise<void>) {
  const state: GenieState = { ...freshState(), ...structuredClone(turn.state) };
  const started = Date.now();
  const meta: TurnMetadata = { engine: 'code', ms: 0, toolCalls: 0 };
  const userMessage: GenieMessage = { id: crypto.randomUUID(), role: 'user', parts: [{ type: 'text', text: turn.text }] };

  return createUIMessageStream<GenieMessage>({
    originalMessages: [...turn.history, userMessage],
    generateId: () => crypto.randomUUID(),
    onError: (e) => { console.error('[genie] turn failed', e); return 'Genie hit a problem. Nothing was ordered. Please try again.'; },
    onEnd: ({ messages }) => { delete state.pending?.stale; delete state.pending?.pressed; delete state.screen; return onEnd(messages, state); }, // what one screen has not seen is not a fact about the chat
    async execute({ writer }) {
      const write = (c: Chunk) => writer.write(c);
      write({ type: 'start' });
      const { db, userId, text } = turn;
      const token = await issueToken(db, userId, 'genie', 10);
      const mcp = await createMCPClient({ transport: { type: 'http', url: mcpUrl(), headers: { Authorization: `Bearer ${token}` } } });
      try {
        const [profile, cart, usual] = await Promise.all([getProfile(db, userId), viewCart(db, userId), usualDishes(db, userId)]);
        toolDefs ??= (await mcp.listTools()).tools;

        let spoke = false, lastSaid = '';
        const say = (t: string) => {
          spoke = true;
          lastSaid = t;
          const id = crypto.randomUUID();
          write({ type: 'text-start', id });
          write({ type: 'text-delta', id, delta: t });
          write({ type: 'text-end', id });
        };
        const choices = (options: string[]) => { if (options.length) write({ type: 'data-choices', data: { options } }); };

        const question = (id: string, kind: Asked['kind']) => write({ type: 'data-question', data: { id, kind } });

        const progress: Progress = { cartChanged: false, refusedSwap: [], tracked: false, found: false };
        let cartNow = cart;
        let lines: Line[] = cart.items, revision = cart.revision; // as the calls of this turn leave them
        const setRules: TurnTools['setRules'] = async (rules) => {
          const before = cartNow.revision;
          cartNow = await setCartRules(db, userId, rules);
          lines = cartNow.items;
          revision = cartNow.revision;
          if (cartNow.revision !== before) state.pending = undefined;
          return cartNow;
        };

        // ---- every tool call, by model or by code, goes through here
        const run: TurnTools['run'] = async (name, given = {}, callId = crypto.randomUUID(), agreed = false) => {
          // The model can notice a restriction that our patterns missed (another language, say). It can add one, never remove one.
          if (Array.isArray(given.avoid_allergens)) state.avoid = tidy([...state.avoid, ...given.avoid_allergens.map(String)]);
          const args = enforce(name, given, state, agreed || tools.may.empty);
          write({ type: 'tool-input-available', toolCallId: callId, toolName: name, input: redact(args), dynamic: true });
          const t0 = performance.now();
          let out: ToolOutput;
          const verdict = name === 'add_to_cart' && !agreed ? check(args as unknown as CartCall, tools.may, tools.before, tools.text, lines) : { ok: true as const };
          if (!verdict.ok) {
            if (verdict.ask) progress.unasked ??= args as unknown as CartCall;
            out = { ok: false, error: { code: 'NOT_ASKED', message: `${verdict.why} Nothing was changed.${verdict.ask ? ' The app now asks the user about it. End your turn without a question.' : ''}` } };
          } else {
            try {
              const r = await mcp.callTool({ name, arguments: args });
              out = ((r as { structuredContent?: ToolOutput }).structuredContent) ?? { ok: false, error: { code: 'BAD_ARGUMENTS', message: JSON.stringify((r as { content?: unknown }).content).slice(0, 400) } };
            } catch (e) {
              console.error('[genie] tool failed', name, e);
              out = { ok: false, error: { code: 'TOOL_UNAVAILABLE', message: 'That tool did not respond. Try once more or tell the user.' } };
            }
            meta.toolCalls++;
            if (name === 'add_to_cart' && out.ok) { lines = out.items; revision = out.revision; }
          }
          out = { ...out, ms: Math.round(performance.now() - t0) };
          write({ type: 'tool-output-available', toolCallId: callId, output: redact(out), dynamic: true });
          remember(name, args, out, state, progress);
          return out;
        };

        // ---- facts stated in this message become rules on the cart, whatever happens next.
        // The cart is shared by every chat and every connected assistant, so what was said there counts here too.
        const asked = state.asked;
        state.asked = undefined; // whatever we asked last time, this message was the answer
        // Limits and "veg today" belong to one order, so the cart alone knows them. What this chat remembers may be from before
        // another chat ordered, or lifted the limit. Allergies are the exception: what was said here holds in this chat.
        const fromCart = (c: CartView) => { state.limits = { maxTotal: c.rules.max_total, maxEtaMinutes: c.rules.max_eta_minutes }; state.diet = c.rules.diet as GenieState['diet']; };
        fromCart(cart);
        const said = restrictionsIn(text);
        // An allergy without a food is a hold on the cart. Only an answer to that very question ends it.
        const held = cart.rules.allergy_unclear;
        const here = asked?.kind === 'which_allergy' || state.screen === 'which_allergy';
        const wasAllergyTalk = state.allergyTalk;
        state.allergyTalk = undefined;
        const onFile = [...state.avoid, ...cart.rules.avoid_allergens, ...profile.allergens, ...profile.other_allergies];
        const kept = held && asked?.kind === 'keep_out' && !asked.stale ? (agreesTo(text, 'keep_out') || asked.foods.every((f) => said.allergens.includes(f)) ? 'out' : SAYS_FINE.test(text) ? 'in' : undefined) : undefined;
        const more = wasAllergyTalk && !here ? onlyFoods(text) : null; // right after an allergy: "and peanuts"
        const none = here && saysNone(text);
        const named = kept === 'out' && asked?.kind === 'keep_out' ? asked.foods : none ? [] : here ? allergiesNamed(text) : more?.more ? more.foods : said.allergens;
        const doubtful = kept || none ? { foods: [], words: [], rest: '' } : more && !more.more ? { foods: more.foods, words: more.foods.map(labelOf), rest: '' } : doubtfulIn(text);
        doubtful.foods = doubtful.foods.filter((f) => !onFile.includes(f) && !named.includes(f));
        // While a question about foods is open, a doubtful food is kept out at once. It does not answer the question:
        // "doctor said to stay away from milk" says nothing about what the son is allergic to.
        const aside = held ? doubtful.foods.splice(0) : [];
        named.push(...aside);
        const settled = held && (kept !== undefined || (here && !aside.length && !asked?.stale && asked?.kind === 'which_allergy' && (none || (named.length > 0 && named.every(isKnownAllergen) && !said.unclear && !namesMore(text)))));
        const unclear = !settled && !(here && held) && ((Boolean(said.unclear) && !(onFile.length > 0 && ALREADY_KNOWN.test(text))) || strangeIn(text).length > 0);
        state.avoid = tidy([...state.avoid, ...cart.rules.avoid_allergens, ...named]);
        // Only what this message says is written. The rest may have changed since we read it.
        await setRules({
          avoidAllergens: state.avoid, diet: said.diet, ...limitChange(text, state.limits, asked?.kind === 'raise_limit').set, limitsSeen: { ...state.limits },
          allergyUnclear: settled ? false : unclear || doubtful.foods.length > 0 ? true : undefined,
        });
        fromCart(cartNow);

        const sameCart = turn.cartSeen === undefined || turn.cartSeen === cart.revision;
        const who = () => narrow({ diet: profile.diet, allergens: profile.allergens, otherAllergies: profile.other_allergies }, { allergens: state.avoid, diet: state.diet });
        const tools: TurnTools = { run, say, choices, question, setRules, db, userId, state, cart: cartNow, profile, text, who: who(), may: permissionFor(text, cartNow.items, sameCart), before: cartNow.items, revision: () => revision };
        const decideOn = (message: string, open: Asked | undefined): Decision => {
          const d = decide(message, { ...state, asked: open }, cartNow.items, who(), profile.city);
          return d.kind === 'agent' && wantsLooserDiet(message, state, profile.diet) ? { kind: 'ask_drop_diet' } : d;
        };
        let request = text;
        let decision = decideOn(text, asked);
        if (settled && (asked?.kind === 'which_allergy' || asked?.kind === 'keep_out')) {
          // Go on with what they wanted before we had to ask, without the food if they do not want it.
          const wish = kept === 'out' && asked.kind === 'keep_out' ? asked.without : asked.request;
          request = wish ?? text;
          decision = wish ? decideOn(wish, undefined) : { kind: 'note_allergy' };
        } else if (doubtful.foods.length) decision = { kind: 'ask_keep_out', foods: doubtful.foods };
        else if (cartNow.rules.allergy_unclear) {
          // Until we know which food it is, nothing is an order. Looking at the cart or cancelling an earlier order is harmless.
          const looks = decision.kind === 'agent' && !unclear && isInfoQuestion(text) && /\b(cart|order|track|status|total|cost|price|budget|limit)\b/i.test(text);
          if (asked?.kind === 'keep_out' && !asked.stale && !named.length && decision.kind !== 'cancel' && !looks) decision = { kind: 'repeat' };
          else if (decision.kind !== 'cancel' && !looks) decision = { kind: 'ask_which_allergy' };
        } else if (here && named.length && !said.allergens.length) decision = { kind: 'note_allergy' }; // asked here, and settled in another tab meanwhile
        else if (more?.more) decision = { kind: 'note_allergy' };
        state.allergyTalk = ['note_allergy', 'ask_which_allergy', 'ask_keep_out'].includes(decision.kind) || said.allergens.length > 0 || undefined;

        const useAgent = async (wish: string) => {
          Object.assign(tools, { text: wish, cart: cartNow, may: permissionFor(wish, cartNow.items, sameCart), before: cartNow.items });
          const context = contextFor(profile, cartNow, state, usual, asked?.kind === 'clarification', mayChange(tools.may));
          let reply = turn.noModel ? null : await runModel({ tools, progress, context, history: turn.history, signal: turn.signal, write, meta });
          if (reply === null) { meta.engine = 'rules'; await runRules(tools, usual); reply = ''; }
          await finish(tools, progress, reply);
          // An answer to a side question should not leave the open order hanging. Not after another question, though: one yes, one meaning.
          const quiet = meta.engine === 'rules' ? lastSaid && !lastSaid.trimEnd().endsWith('?') : reply.trim() && questionIn(reply) === 'none';
          if (quiet && state.pending && !state.asked && !progress.preview) await remindOfPreview(tools);
          // A model may return nothing at all. The user still gets an answer.
          if (!spoke && !reply.trim()) say(progress.found ? 'Here is what I found. Which one would you like?' : 'I did not catch that. Which dish or cuisine would you like?');
        };

        switch (decision.kind) {
          case 'place': await placePending(tools, turn.seen); break;
          case 'preview': await previewAndAsk(tools); break;
          case 'agree': await agreed(tools, progress, decision.to, useAgent); break;
          case 'cancel': await cancel(tools, decision.sure, decision.order_id); break;
          case 'decline': await declined(tools, asked); break;
          case 'repeat': {
            if (asked!.kind === 'place' && state.pending?.stale) { await previewAndAsk(tools); break; } // another screen changed the order, so show it
            const { stale: _s, ...again } = asked!;
            ask(tools, { ...again, question: SORRY + again.question.replace(SORRY, '') });
            break;
          }
          case 'not_open':
            say('That question is not open any more, so I have not changed anything.');
            if (cartNow.items.length) await previewAndAsk(tools);
            break;
          case 'not_yet': say('Not yet: nothing is ordered until you say yes.'); await remindOfPreview(tools); break;
          case 'thanks': say(/\p{L}|🙏/u.test(text) ? 'You\'re welcome!' : 'What would you like to eat?'); break;
          case 'leave':
            say(decision.refused.includes('cancel') ? 'Okay, your order stays as it is.' : decision.refused.includes('limit') ? 'Okay, I will keep to your limit.' : 'Okay, I have not changed anything.');
            await remindOfPreview(tools);
            break;
          case 'ask_raise_limit': {
            const { limit, to } = decision;
            if (to === undefined) ask(tools, { kind: 'clarification', question: `Your limit is ${limitText(limit, state)}. What should it be? For example: "my budget is 400".` });
            else ask(tools, { kind: 'raise_limit', limit, to, question: `Should I raise your limit from ${limitText(limit, state)} to ${limitText(limit, { limits: { [limit]: to } })}?`, options: ['Yes, raise it', 'No, keep it'] });
            break;
          }
          case 'lift_limits': {
            const [limit] = decision.limits;
            if (decision.limits.every((l) => state.limits[l] === undefined)) {
              say(profile.budget && limit === 'maxTotal' ? `You have not set a limit in this chat. Your profile has a usual budget of ₹${profile.budget}: above that I ask twice.` : 'You have not set a limit in this chat, so there is nothing to lift.');
              await remindOfPreview(tools);
              break;
            }
            if (!decision.sure) {
              ask(tools, { kind: 'raise_limit', limit: limit!, question: `Should I drop your limit of ${limitText(limit!, state)}?`, options: ['Yes, drop it', 'No, keep it'] });
              break;
            }
            for (const l of decision.limits) state.limits[l] = undefined;
            await setRules(Object.fromEntries(decision.limits.map((l) => [l, null])));
            say(`Okay, no ${decision.limits.map((l) => (l === 'maxTotal' ? 'spending' : 'time')).join(' or ')} limit now.`);
            if (cartNow.items.length) await previewAndAsk(tools); else say('What would you like to eat?');
            break;
          }
          case 'ask_keep_out': {
            const foods = decision.foods.map(labelOf).join(' and ');
            const asksFor = (t: string) => (tools.may.add && asksForFood(t) ? t : undefined);
            ask(tools, { kind: 'keep_out', foods: decision.foods, request: asksFor(text), without: asksFor(doubtful.rest), question: `You mentioned ${doubtful.words.join(' and ')}. Should I keep ${foods} out of your food?`, options: ['Yes, keep it out', 'No, it is fine'] });
            break;
          }
          case 'ask_which_allergy': {
            const again = asked?.kind === 'which_allergy';
            const odd = named.filter((f) => !isKnownAllergen(f));
            const start = named.length ? `I'll keep ${named.map(labelOf).join(' and ')} out${odd.length ? `, although I do not know ${odd.map((f) => `"${f}"`).join(' or ')} as a food on our menus` : ''}. ` : isExplicitNo(text) ? 'Okay, nothing is ordered. ' : again ? SORRY : '';
            const wish = again ? asked.request : tools.may.add && !onlyStatesAllergy(text) && asksForFood(text) ? text : undefined;
            ask(tools, {
              kind: 'which_allergy', ...(wish ? { request: wish } : {}),
              question: `${start}Before I order anything: which ${named.length ? 'other ' : ''}foods should I keep out because of the allergy? If there are ${named.length ? 'no others' : 'none'}, say "none".`,
            });
            break;
          }
          case 'add': {
            const a = await run('add_to_cart', { dish_id: decision.dish_id }, undefined, true);
            if (!a.ok && !progress.refusedSwap.length) say(plain(a.error?.message));
            await finish(tools, progress, '');
            break;
          }
          case 'note_allergy': {
            const noted = state.avoid.length ? `Got it, I'll keep ${state.avoid.map(labelOf).join(' and ')} out of everything I order in this chat.` : 'Okay, nothing to keep out.';
            if (cartNow.items.some((i) => i.blocked_reasons.length)) askToRemoveBlocked(tools, cartNow);
            else { say(noted); if (cartNow.items.length) await previewAndAsk(tools); else say('What would you like to eat?'); }
            break;
          }
          case 'note_limit': say(`Noted: ${[state.limits.maxTotal && `at most ${limitText('maxTotal', state)}`, state.limits.maxEtaMinutes && `within ${limitText('maxEtaMinutes', state)}`].filter(Boolean).join(', ')}. What would you like to eat?`); break;
          case 'ask_drop_diet': {
            const diet = state.diet === 'jain' ? 'Jain' : 'veg';
            const wanted = { nonveg: 'include non-veg', eggetarian: 'include egg', none: 'drop that' }[dietFor(text) as 'nonveg' | 'eggetarian' ?? 'none'];
            ask(tools, { kind: 'drop_diet', request: text, question: `You asked for ${diet} food earlier. Should I ${wanted} for this one?`, options: [`Yes, ${wanted}`, `No, keep it ${diet}`] });
            break;
          }
          case 'ask': ask(tools, { kind: 'clarification', question: decision.question, options: decision.options }); break;
          default: await useAgent(request);
        }
      } finally {
        await mcp.close().catch(() => {});
        await db.query(`DELETE FROM api_tokens WHERE user_id = $1 AND label = 'genie' AND (expires_at < now() OR token_hash = encode(sha256($2::bytea), 'hex'))`, [userId, Buffer.from(token)]).catch(() => {});
        meta.ms = Date.now() - started;
        write({ type: 'message-metadata', messageMetadata: meta });
        write({ type: 'finish' });
      }
    },
  });
}

// ---------------------------------------------------------------- code-side enforcement

/** "No, it is fine", to "should I keep peanut out?". "Fine" alone agrees to keep it out. "Stop" and "cancel" do not say that peanuts are fine. */
const SAYS_FINE = /^\W*(?:no|nope|nah|nahi|nahin)(?:\W+(?:thanks|thank you|please|need|it's fine|it is fine))*\W*$|^\W*no\W+(?:(?:it|that|this|they)(?:'s| is|'re| are)? )?(?:is )?(?:fine|ok|okay|allowed|no problem|not a problem)(?: (?:for me|with me|thanks|thank you|please))*\W*$|^\W*(?:it|they)(?:'s| is|'re| are) (?:fine|ok|okay|allowed) (?:for|with) (?:me|us|him|her|them)\W*$|^\W*no\W+(?:i|we) (?:can|do) (?:eat|have) (?:it|that|them)\W*$/i;
/** "Safe for my allergies": about the ones on file, not a new one. */
const ALREADY_KNOWN = /\b(?:safe|ok|okay|fine|good|suitable|right) (?:for|with) my allerg|\b(?:with|given|considering) my allerg|\bmy allergies in mind/i;
const tidy = (words: string[]) => { const n = normalizeAllergens(words); return [...n.allergens, ...n.otherAllergies]; };

function enforce(name: string, given: Record<string, unknown>, state: GenieState, mayReplaceCart: boolean): Record<string, unknown> {
  const args = { ...given };
  for (const k of ['dish_id', 'replace_dish_id']) if (typeof args[k] === 'string') args[k] = args[k].trim().toUpperCase(); // as the server reads them, so that the check below sees the same dish
  const smaller = (a: unknown, b: number | undefined) => (b === undefined ? a : typeof a === 'number' ? Math.min(a, b) : b);
  if (['search_restaurants', 'get_menu', 'add_to_cart', 'preview_order'].includes(name)) {
    if (state.avoid.length) args.avoid_allergens = state.avoid;
    if (state.diet) args[state.diet] = true;
  }
  if (name === 'search_restaurants') {
    args.max_price = smaller(args.max_price, state.limits.maxTotal);
    args.max_eta_minutes = smaller(args.max_eta_minutes, state.limits.maxEtaMinutes);
  }
  if (name === 'preview_order') { // limits are on the cart. A model cannot change them.
    delete args.max_total;
    delete args.max_eta_minutes;
  }
  // Emptying someone's cart needs their word, not the model's.
  if (name === 'add_to_cart' && !mayReplaceCart) delete args.replace_cart;
  for (const k of Object.keys(args)) if (args[k] === undefined || args[k] === null) delete args[k];
  return args;
}

function remember(name: string, args: Record<string, unknown>, out: ToolOutput, state: GenieState, p: Progress) {
  if (name === 'search_restaurants' && out.ok) {
    state.shown = offersIn(out).map(({ dish: d, restaurant: r }) => ({ dish_id: d.dish_id, name: d.name, price: d.price, spice_level: d.spice_level, restaurant: r.name }));
    p.found = state.shown.length > 0;
  }
  if (name === 'add_to_cart' && out.ok) {
    state.pending = undefined; // the old preview no longer matches
    Object.assign(p, { cartChanged: true, preview: undefined, refusedSwap: [], unasked: undefined });
  }
  if (out.error?.code === 'CART_RESTAURANT_MISMATCH' && !p.refusedSwap.some((d) => d.dish_id === args.dish_id)) {
    p.refusedSwap.push({ dish_id: String(args.dish_id), quantity: Number(args.quantity ?? 1) || 1 });
  }
  if (name === 'preview_order') {
    state.pending = out.ok ? { confirmationId: out.confirmation_id, total: out.total, askId: out.confirmation_id } : undefined;
    p.preview = out;
  }
  if (name === 'track_order' && out.ok) p.tracked = true;
}

/** Could this message change the cart at all? If not, the model is only given tools that look. */
const mayChange = (p: Permission) => p.add || p.empty || p.unclear || p.remove.size + p.swap.size + p.quantity.size > 0;
const SECRET_KEYS = new Set(['acknowledge_token']);
/** The browser needs the confirmation id to say which card was on screen. It never needs the second token. */
function redact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, SECRET_KEYS.has(k) ? '(hidden)' : k === 'message' && typeof v === 'string' ? v.replace(/ack_[\w-]+/g, '(hidden)') : redact(v)]));
  return value;
}

// ---------------------------------------------------------------- the last word is ours

const SORRY = 'Sorry, I want to be sure. ';
/** The only way a question with consequences is asked: say it, offer the answers, record it, and send its id. */
export function ask(t: TurnTools, asked: Asked) {
  t.say(asked.question);
  t.choices(asked.options ?? []);
  record(t, asked);
}
/**
 * A question about a preview has the id of that preview (or of its second check). Every other question gets a
 * new one, and so does a question about a card this screen has not shown: a yes to it can only bring up the card.
 */
function record(t: TurnTools, asked: Asked) {
  const { pending } = t.state;
  const id = (asked.kind === 'place' && !pending?.stale && pending?.askId) || `${asked.kind}:${crypto.randomUUID()}`; // the kind tells a later turn what an old screen was asking
  t.state.asked = { ...asked, id, cart: t.revision() };
  t.question(id, asked.kind);
}
/** After a side question is settled, the order card may still be waiting for its own answer. */
async function remindOfPreview(t: TurnTools) {
  const { pending } = t.state;
  if (!pending) return;
  if (pending.stale) return previewAndAsk(t); // this screen never showed that card
  if (pending.because) return askTwice(t);
  ask(t, { kind: 'place', question: `Your ₹${pending.total} order is still waiting. Shall I place it?` });
}
function askTwice(t: TurnTools) {
  const { because, total } = t.state.pending!;
  ask(t, { kind: 'place', question: `One more check before I order: ${because}. Do you still want to place it for ₹${total}?` });
}
const limitText = (limit: 'maxTotal' | 'maxEtaMinutes', s: Pick<GenieState, 'limits'>) => (limit === 'maxTotal' ? `₹${s.limits.maxTotal}` : `${s.limits.maxEtaMinutes} minutes`);

/**
 * Ends a turn that a model or the rules worked on. If the cart changed there is always a fresh
 * preview, and any question that matters is asked here, last, where state.asked can record it.
 */
async function finish(t: TurnTools, p: Progress, reply: string) {
  if (p.refusedSwap.length && !p.cartChanged) return askToReplaceCart(t, p.refusedSwap);
  if (p.unasked && !p.cartChanged) return askToEdit(t, p.unasked);
  if (p.preview) return explainPreview(t, p.preview, reply);
  if (p.cartChanged && (await viewCart(t.db, t.userId)).items.length) await previewAndAsk(t, reply);
}
export async function previewAndAsk(t: TurnTools, reply = '') {
  await explainPreview(t, await t.run('preview_order'), reply);
}
async function explainPreview(t: TurnTools, p: ToolOutput, reply = '') {
  if (p.ok) {
    // Two open questions and one "yes" is how people buy things they did not mean to.
    const open = questionIn(reply);
    if (open === 'other') return t.say('Nothing is ordered yet. If the card is right as it is, press "Yes, place order" on it, or say "review my order".');
    if (open === 'none') return ask(t, { kind: 'place', question: /[\u0900-\u097f]{2}/.test(t.text) ? 'यह रहा आपका ऑर्डर। क्या मैं इसे प्लेस कर दूँ?' : 'Here is your order. Shall I place it?' });
    record(t, { kind: 'place', question: 'Shall I place it?' }); // the model has just asked exactly this
    return;
  }
  const e = p.error!;
  if (e.code === 'OVER_LIMIT') {
    ask(t, { kind: 'raise_limit', limit: 'maxTotal', to: e.total, question: `That comes to ₹${e.total}, which is over your limit of ${limitText('maxTotal', t.state)}. Should I go ahead anyway, or change something?` });
  } else if (e.code === 'TOO_SLOW') {
    ask(t, { kind: 'raise_limit', limit: 'maxEtaMinutes', to: e.eta_minutes!, question: `That would take about ${e.eta_minutes} minutes, and you asked for ${t.state.limits.maxEtaMinutes}. Should I go ahead anyway, or change something?` });
  } else if (e.code === 'ALLERGEN_BLOCKED' || e.code === 'DIET_BLOCKED') askToRemoveBlocked(t, await viewCart(t.db, t.userId));
  else t.say(plain(e.message));
}
function askToReplaceCart(t: TurnTools, dishes: { dish_id: string; quantity: number }[]) {
  const first = getDish(dishes[0]!.dish_id)!;
  ask(t, {
    kind: 'replace_cart',
    dishes: dishes.filter((d) => getDish(d.dish_id)!.restaurant_id === first.restaurant_id),
    question: `Your cart has food from ${t.cart.restaurant?.name}, and one order can only come from one restaurant. Should I replace it with ${dishes.map((d) => getDish(d.dish_id)!.name).join(' and ')} from ${getRestaurant(first.restaurant_id)!.name}?`,
    options: ['Yes, replace it', 'No, keep my cart'],
  });
}
/** "Will it change if I remove the dosa?": they mentioned it, so offer it. The yes makes this one call and no other. */
function askToEdit(t: TurnTools, call: CartCall) {
  const line = t.before.find((l) => l.dish_id === (call.replace_dish_id ?? call.dish_id));
  if (!line) return t.say('I have not changed anything. Tell me what to change, for example "remove the dosa".');
  const quantity = Number(call.quantity ?? 1);
  const to = call.mode === 'set' ? quantity : line.quantity + quantity;
  const [exact, question, verb]: [CartCall, string, string] = call.replace_dish_id
    ? [call, `Should I swap ${line.name} for ${getDish(call.dish_id)?.name ?? 'the other dish'}?`, 'swap']
    : to === 0 ? [{ dish_id: line.dish_id, quantity: 0, mode: 'set' }, `Should I remove ${line.name} from your cart?`, 'remove']
      : [{ dish_id: line.dish_id, quantity: to, mode: 'set' }, `Should I change ${line.name} from ${line.quantity} to ${to}?`, 'change'];
  ask(t, { kind: 'edit_cart', call: exact, question: `I have not changed anything yet. ${question}`, options: [`Yes, ${verb} it`, 'No, keep it'] });
}
export function askToRemoveBlocked(t: TurnTools, cart: CartView) {
  const blocked = cart.items.filter((i) => i.blocked_reasons.length);
  ask(t, {
    kind: 'remove_blocked',
    dish_ids: blocked.map((i) => i.dish_id),
    question: `${blocked.map((i) => i.blocked_reasons[0]).join('. ')}. I won't order that. Should I remove ${blocked.length > 1 ? 'them' : 'it'}?`,
    options: ['Yes, remove it', 'No'],
  });
}
/** Tool messages end with advice for agents ("Call preview_order again…"). People only need the first part. */
export const plain = (message = 'Something went wrong.') => message.startsWith('The user did not ask') ? 'I was not sure what to change, so I left your cart as it is.' : message.split(/\s(?=Call |Use |Ask the user|This cannot be|Offer |Change the cart)/)[0]!;

// ---------------------------------------------------------------- acting on the answer, without the model

async function agreed(t: TurnTools, p: Progress, to: Asked, useAgent: (request: string) => Promise<void>) {
  // A yes to "raise it to ₹544?" is not a yes over a limit that another chat has set since.
  if (['edit_cart', 'replace_cart', 'raise_limit', 'drop_diet'].includes(to.kind) && to.cart !== undefined && to.cart !== t.revision()) {
    t.say(`Your ${to.kind === 'raise_limit' || to.kind === 'drop_diet' ? 'order' : 'cart'} has changed since I asked that, so I have not changed anything.`);
    if ((await viewCart(t.db, t.userId)).items.length) return previewAndAsk(t);
    return to.kind === 'raise_limit' || to.kind === 'drop_diet' ? ask(t, { kind: 'clarification', question: 'What would you like to eat?' }) : undefined;
  }
  switch (to.kind) {
    case 'raise_limit':
      t.state.limits[to.limit] = to.to;
      if ((await t.setRules({ [to.limit]: to.to ?? null })).items.length) return previewAndAsk(t);
      return ask(t, { kind: 'clarification', question: `Okay, ${to.to ? `your limit is now ${limitText(to.limit, t.state)}` : 'that limit is gone'}. What would you like to eat?` });
    case 'edit_cart': {
      const a = await t.run('add_to_cart', { ...to.call }, undefined, true);
      if (!a.ok && !p.refusedSwap.length) t.say(plain(a.error?.message));
      if (a.ok && !a.items?.length) return ask(t, { kind: 'clarification', question: 'Removed, and your cart is empty now. What would you like instead?' });
      return finish(t, p, '');
    }
    case 'replace_cart':
      for (const [i, d] of to.dishes.entries()) {
        const a = await t.run('add_to_cart', { ...d, replace_cart: i === 0 }, undefined, true);
        if (!a.ok) t.say(plain(a.error?.message));
      }
      return finish(t, p, '');
    case 'remove_blocked': {
      for (const dish_id of to.dish_ids) await t.run('add_to_cart', { dish_id, quantity: 0, mode: 'set' }, undefined, true);
      const left = await viewCart(t.db, t.userId);
      if (left.items.length) return previewAndAsk(t);
      return ask(t, { kind: 'clarification', question: 'Removed, and your cart is empty now. What would you like instead?' });
    }
    case 'cancel_order': return cancel(t, true, to.order_id); // bound to the order we named, not to "it"
    case 'drop_diet':
      t.state.diet = undefined;
      await t.setRules({ diet: null });
      return useAgent(to.request);
    default:
  }
}
async function declined(t: TurnTools, asked: Asked | undefined) {
  const kept = asked && ({
    cancel_order: 'Okay, your order stays as it is.',
    replace_cart: 'Okay, I kept your cart as it was.',
    remove_blocked: 'Okay, it stays in your cart, but I cannot order it with that rule in place.',
    drop_diet: `Okay, only ${t.state.diet === 'jain' ? 'Jain' : 'veg'} food.`,
    raise_limit: 'Okay, I will keep to your limit. Tell me what to change.',
    edit_cart: 'Okay, your cart stays as it is.',
  } as Partial<Record<Asked['kind'], string>>)[asked.kind];
  if (kept) { t.say(kept); return remindOfPreview(t); }
  t.state.pending = undefined;
  t.say('Okay, I haven\'t ordered anything. Your cart is still here if you want to change something.');
}

/** Cancels only on a plain request for one clear order. Everything else gets a question first. */
async function cancel(t: TurnTools, sure: boolean, orderId?: string) {
  const open = (await listOrders(t.db, t.userId)).filter((o) => o.can_cancel && (!orderId || o.order_id === orderId));
  if (!open.length) {
    if (t.state.pending && !orderId) return declined(t, undefined);
    const last = await t.run('track_order', orderId ? { order_id: orderId } : {});
    if (!last.ok) return t.say('You have no order to cancel.');
    if (last.status === 'CANCELLED') return t.say(`Order ${last.order_id} is already cancelled.`);
    return t.say(`Order ${last.order_id} is ${last.status.replaceAll('_', ' ').toLowerCase()}. Orders can only be cancelled before the kitchen starts cooking.`);
  }
  const name = (o: { order_id: string; total: number; restaurant: { name: string } }) => `${o.order_id} (₹${o.total} from ${o.restaurant.name})`;
  if (open.length > 1) {
    t.say(`You have ${open.length} orders that can still be cancelled: ${open.map(name).join(', ')}. Which one?`);
    return t.choices(open.slice(0, 4).map((o) => `Cancel order ${o.order_id}`));
  }
  const [order] = open;
  // With an order id there is no doubt which one. Without it, "cancel it" could also mean the card on screen.
  if (sure && (orderId || !t.state.pending)) {
    const c = await t.run('cancel_order', { order_id: order!.order_id });
    t.say(c.ok ? `Order ${c.order_id} is cancelled.` : plain(c.error?.message));
    return remindOfPreview(t);
  }
  ask(t, {
    kind: 'cancel_order',
    order_id: order!.order_id,
    question: `Order ${name(order!)} can still be cancelled, because the kitchen has not started cooking. Should I cancel it?`,
    options: ['Yes, cancel it', 'No, keep it'],
  });
}

async function placePending(t: TurnTools, seen: string | undefined) {
  const pending = t.state.pending!;
  if (seen && seen !== pending.confirmationId && seen !== pending.askId) {
    t.say('Your order changed since that card was shown, so please check it once more.');
    return previewAndAsk(t);
  }
  const r = await t.run('place_order', { confirmation_id: pending.confirmationId, ...(pending.acknowledgeToken ? { acknowledge_token: pending.acknowledgeToken } : {}) });
  if (r.ok) {
    clearAfterOrder(t.state);
    t.say(`Done! Your order from ${r.restaurant.name} is placed: ₹${r.total}, arriving in about ${r.eta_minutes} minutes. You can cancel until the kitchen starts cooking.`);
    return;
  }
  if (r.error?.code === 'EXTRA_CONFIRMATION_REQUIRED') {
    // The second check is a question of its own, with its own id. A second copy of the first yes does not answer it.
    Object.assign(pending, { acknowledgeToken: r.error.acknowledge_token, because: r.error.message.match(/NOT placed yet: (.*?)\. Ask the user/)?.[1] ?? 'this needs a second look', askId: `place:${crypto.randomUUID()}` });
    return askTwice(t);
  }
  t.state.pending = undefined;
  if (['CONFIRMATION_EXPIRED', 'CART_CHANGED', 'PROFILE_CHANGED', 'PRICE_CHANGED'].includes(r.error?.code ?? '')) {
    t.say(`${plain(r.error!.message)} Here is the current version.`);
    return previewAndAsk(t);
  }
  t.say(plain(r.error?.message));
}

// ---------------------------------------------------------------- the model loop

const CLAIMS_ORDERED = /\b(order (is|has been|was|'s) (placed|confirmed|on its way)|(i've|i have|i) (placed|confirmed) (your|the) order|order (ho gaya|place ho gaya|confirm ho gaya))\b/i;

/** Smaller tool results for the model: same facts, a fraction of the tokens. The user's trace keeps everything. */
function slim(name: string, out: ToolOutput): unknown {
  const dish = (d: any) => ({
    dish_id: d.dish_id, name: d.name, price: d.price, spice_level: d.spice_level, veg_type: d.veg_type, allergens: d.allergens, rating: d.rating, eta: d.eta.minutes,
    ...(d.safe_for_you === false ? { blocked: d.blocked_reasons } : {}), ...(d.cautions?.length ? { cautions: d.cautions } : {}),
  });
  const place = (r: any) => ({ restaurant_id: r.restaurant_id, name: r.name, cuisine: r.cuisine, rating: r.rating, dishes: r.matching_dishes?.map(dish) });
  // The app asks these questions itself, after the model has finished, so that a "yes" has one meaning.
  if (name === 'preview_order') return { ok: out.ok, ...(out.ok ? { total: out.total, eta_minutes: out.eta.minutes } : { error: { code: out.error?.code, message: out.error?.message } }), app: 'The app now shows this and asks the user what to do. End your turn without a question.' };
  if (out.error?.code === 'CART_RESTAURANT_MISMATCH') return { ok: false, error: { code: out.error.code, message: 'The cart holds food from another restaurant.' }, app: 'The app now asks the user whether to replace the cart. End your turn without a question.' };
  if (!out.ok) return { ok: false, error: { code: out.error?.code, message: out.error?.message } };
  if (name === 'search_restaurants') {
    // The same dishes in the same order as the cards on the screen, so that "the second one" means one thing.
    const shown = offersIn(out).map(({ dish: d, restaurant: r }) => place({ ...r, matching_dishes: [d] }));
    return { total: out.total_matching_dishes, [out.restaurants.length ? 'restaurants' : 'alternatives']: shown, excluded: out.excluded, did_you_mean: out.did_you_mean, available_in_cities: out.available_in_cities, notes: out.notes };
  }
  if (name === 'get_menu') return { restaurant: place(out.restaurant), dishes: out.dishes.map(dish) };
  const { ms: _ms, confirmation_id: _id, timeline: _t, ...rest } = out;
  return name === 'add_to_cart' ? { ...rest, app: 'If the cart is complete, end your turn now with one short statement about your pick. The app shows the order card and asks the user.' } : rest;
}

/** Tools with consequences are never given to a model. Code calls them, on the user's word. A question gets no cart tool either. */
const CODE_ONLY = new Set(['place_order', 'cancel_order']);
/**
 * Limits and wishes belong to one order. The cart forgets them once it is placed, so the model must not read them
 * again in the old messages: "something spicy under 300" is not part of the next "masala dosa".
 */
function sinceLastOrder(history: GenieMessage[]) {
  const orderIn = (m: GenieMessage) => m.parts.flatMap((p) => (p.type === 'dynamic-tool' && p.toolName === 'place_order' && p.state === 'output-available' ? [p.output as ToolOutput] : [])).find((o) => o.ok);
  const at = history.findLastIndex((m) => orderIn(m));
  if (at < 0) return { recent: history, placed: undefined };
  const o = orderIn(history[at]!)!;
  const items = (o.items as { quantity: number; name: string; dish_id: string }[] | undefined ?? []).map((i) => `${i.quantity} x ${i.name} [${i.dish_id}]`).join('; ');
  return { recent: history.slice(at + 1), placed: `Already ordered in this chat: ${items} from ${o.restaurant.name}. The cart is for a new order.` };
}

/** Returns what the model said, or null if no model was available and nothing happened. */
async function runModel(o: {
  tools: TurnTools; progress: Progress; context: string; history: GenieMessage[]; signal?: AbortSignal; write: (c: Chunk) => void; meta: TurnMetadata;
}): Promise<string | null> {
  const { tools: t } = o;
  const { recent, placed } = sinceLastOrder(o.history);
  const allowed = toolDefs!.filter((d) => !CODE_ONLY.has(d.name) && (d.name !== 'add_to_cart' || mayChange(t.may)));
  const toolset: ToolSet = Object.fromEntries(allowed.map((d) => [d.name, dynamicTool({
    description: d.description ?? '',
    inputSchema: jsonSchema(d.inputSchema as never),
    execute: async (args, { toolCallId }) => slim(d.name, await t.run(d.name, (args ?? {}) as Record<string, unknown>, toolCallId)) as never,
  })]));
  const messages: ModelMessage[] = [
    ...recent.slice(-10).map((m): ModelMessage => ({ role: m.role as 'user' | 'assistant', content: m.parts.map((p) => (p.type === 'text' ? p.text : '')).filter(Boolean).join('\n').slice(0, 1500) || '(showed a card)' })),
    { role: 'user', content: t.text },
  ];

  for (const { id, model } of modelChain()) {
    let wrote = false;
    let said = '';
    let failure: unknown;
    try {
      const result = streamText({
        model,
        instructions: `${INSTRUCTIONS}\n\nCurrent situation\n${o.context}${placed ? `\n${placed}` : ''}`,
        messages,
        tools: toolset,
        stopWhen: isStepCount(MAX_STEPS),
        maxOutputTokens: 3000,
        maxRetries: 1,
        reasoning: reasoningEffort(),
        timeout: { totalMs: 90_000, stepMs: 40_000 },
        abortSignal: o.signal,
        onError: ({ error }) => { failure = error; },
      });
      for await (const part of result.stream) {
        if (part.type === 'error') { failure = part.error; break; }
        if (part.type === 'text-start') o.write({ type: 'text-start', id: part.id });
        else if (part.type === 'text-delta') { wrote = true; said += part.text; o.write({ type: 'text-delta', id: part.id, delta: part.text }); }
        else if (part.type === 'text-end') o.write({ type: 'text-end', id: part.id });
        else if (part.type === 'tool-call') wrote = true;
      }
      if (failure) throw failure;
      const u = await result.totalUsage;
      const tokens = { input: u.inputTokens ?? 0, cached: u.inputTokenDetails?.cacheReadTokens ?? 0, output: u.outputTokens ?? 0 };
      Object.assign(o.meta, { engine: id, tokens, costUsd: costUsd(id, tokens) });
      // Not after track_order: "your order is on its way" is then a fact, not a claim.
      if (CLAIMS_ORDERED.test(said) && !o.progress.tracked) {
        t.say('To be clear: nothing in your cart has been ordered yet. That only happens after you say yes to the preview.');
        if (questionIn(said) === 'place') return ''; // its question is no longer the last thing on the screen, so code asks it again
      }
      return said;
    } catch (e) {
      if (o.signal?.aborted) throw e;
      console.warn(`[genie] ${id} failed:`, e instanceof Error ? e.message.slice(0, 300) : e);
      // Once tools have run or text is on screen, a second model could repeat the work. Stop and say so.
      if (wrote) { t.say('Sorry, I lost my train of thought there. Nothing was ordered. Please say that again.'); o.meta.engine = id; return said; }
    }
  }
  return null;
}
