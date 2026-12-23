/**
 * One Genie turn. Code decides (policy.ts), the model fills in the gaps, and code checks the result:
 *   - the model never receives place_order or cancel_order, so no prompt or injected text can trigger either
 *   - allergies, diet and limits stated in chat are written to the cart here, before the model runs
 *   - code has the last word: it shows the preview and asks the one question a bare "yes" can answer
 */
import { createMCPClient, type MCPClient } from '@ai-sdk/mcp';
import { createUIMessageStream, dynamicTool, isStepCount, jsonSchema, streamText, type ModelMessage, type ToolSet, type UIMessage, type UIMessageChunk } from 'ai';
import { getDish, getRestaurant } from '../../core/catalogue';
import { dietFor, labelOf, narrow, normalizeAllergens, stricter } from '../../core/guardrails';
import { asksToReplaceCart, dropsLimit, limitsIn, questionIn, restrictionsIn } from '../../core/language';
import { issueToken } from '../accounts';
import { getProfile, listOrders, setCartRules, usualDishes, viewCart, type CartRules, type CartView, type Profile } from '../commerce';
import type { Db } from '../db';
import { runRules } from './rules';
import { costUsd, modelChain, reasoningEffort } from './model';
import { clearAfterOrder, decide, freshState, wantsLooserDiet, type Asked, type Decision, type GenieState } from './policy';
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
export type GenieData = { choices: { options: string[] } };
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
}
export interface TurnTools {
  run: (name: string, args?: Record<string, unknown>, callId?: string) => Promise<ToolOutput>;
  say: (text: string) => void;
  choices: (options: string[]) => void;
  /** Change what the user said about this order. Any change voids the preview they were shown. */
  setRules: (rules: CartRules) => Promise<CartView>;
  db: Db;
  userId: string;
  state: GenieState;
  cart: CartView;
  profile: Profile;
  text: string;
}
/** What happened to the cart during this turn, so that code can finish the reply. */
interface Progress {
  cartChanged: boolean;
  preview?: ToolOutput;
  /** Dishes refused because the cart holds another restaurant's food. */
  refusedSwap: { dish_id: string; quantity: number }[];
  mayReplaceCart: boolean;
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
    onEnd: ({ messages }) => onEnd(messages, state),
    async execute({ writer }) {
      const write = (c: Chunk) => writer.write(c);
      write({ type: 'start' });
      const { db, userId, text } = turn;
      const token = await issueToken(db, userId, 'genie', 10);
      const mcp = await createMCPClient({ transport: { type: 'http', url: mcpUrl(), headers: { Authorization: `Bearer ${token}` } } });
      try {
        const [profile, cart, usual] = await Promise.all([getProfile(db, userId), viewCart(db, userId), usualDishes(db, userId)]);
        toolDefs ??= (await mcp.listTools()).tools;

        let spoke = false;
        const say = (t: string) => {
          spoke = true;
          const id = crypto.randomUUID();
          write({ type: 'text-start', id });
          write({ type: 'text-delta', id, delta: t });
          write({ type: 'text-end', id });
        };
        const choices = (options: string[]) => { if (options.length) write({ type: 'data-choices', data: { options } }); };

        const progress: Progress = { cartChanged: false, refusedSwap: [], mayReplaceCart: asksToReplaceCart(text), tracked: false, found: false };
        let cartNow = cart;
        const setRules: TurnTools['setRules'] = async (rules) => {
          const before = cartNow.revision;
          cartNow = await setCartRules(db, userId, rules);
          if (cartNow.revision !== before) state.pending = undefined;
          return cartNow;
        };

        // ---- every tool call, by model or by code, goes through here
        const run: TurnTools['run'] = async (name, given = {}, callId = crypto.randomUUID()) => {
          // The model can notice a restriction that our patterns missed (another language, say). It can add one, never remove one.
          if (Array.isArray(given.avoid_allergens)) state.avoid = tidy([...state.avoid, ...given.avoid_allergens.map(String)]);
          const args = enforce(name, given, state, progress.mayReplaceCart);
          write({ type: 'tool-input-available', toolCallId: callId, toolName: name, input: redact(args), dynamic: true });
          const t0 = performance.now();
          let out: ToolOutput;
          try {
            const r = await mcp.callTool({ name, arguments: args });
            out = ((r as { structuredContent?: ToolOutput }).structuredContent) ?? { ok: false, error: { code: 'BAD_ARGUMENTS', message: JSON.stringify((r as { content?: unknown }).content).slice(0, 400) } };
          } catch (e) {
            console.error('[genie] tool failed', name, e);
            out = { ok: false, error: { code: 'TOOL_UNAVAILABLE', message: 'That tool did not respond. Try once more or tell the user.' } };
          }
          meta.toolCalls++;
          out = { ...out, ms: Math.round(performance.now() - t0) };
          write({ type: 'tool-output-available', toolCallId: callId, output: redact(out), dynamic: true });
          remember(name, args, out, state, progress);
          return out;
        };

        // ---- facts stated in this message become rules on the cart, whatever happens next
        const said = restrictionsIn(text);
        state.avoid = tidy([...state.avoid, ...said.allergens]);
        state.diet = said.diet ? stricter(state.diet ?? 'nonveg', said.diet) as GenieState['diet'] : state.diet;
        if (dropsLimit(text)) { state.limits = {}; await setRules({ maxTotal: null, maxEtaMinutes: null }); }
        state.limits = { ...state.limits, ...limitsIn(text) };
        await setRules({ avoidAllergens: state.avoid, diet: state.diet, ...state.limits });

        const who = () => narrow({ diet: profile.diet, allergens: profile.allergens, otherAllergies: profile.other_allergies }, { allergens: state.avoid, diet: state.diet });
        let decision: Decision = decide(text, state, cartNow.items, who(), profile.city);
        if (decision.kind === 'agent' && wantsLooserDiet(text, state, profile.diet)) decision = { kind: 'ask_drop_diet' };
        const asked = state.asked;
        state.asked = undefined; // whatever we asked last time, this message was the answer
        const tools: TurnTools = { run, say, choices, setRules, db, userId, state, cart: cartNow, profile, text };

        const useAgent = async (request: string) => {
          tools.text = request;
          tools.cart = cartNow;
          const context = contextFor(profile, cartNow, state, usual, asked?.kind === 'clarification');
          progress.mayReplaceCart ||= asksToReplaceCart(request);
          let reply = await runModel({ tools, progress, context, history: turn.history, signal: turn.signal, write, meta });
          if (reply === null) { meta.engine = 'rules'; await runRules(tools, usual); reply = ''; }
          await finish(tools, progress, reply);
          // A model may return nothing at all. The user still gets an answer.
          if (!spoke && !reply.trim()) say(progress.found ? 'Here is what I found. Which one would you like?' : 'I did not catch that. Which dish or cuisine would you like?');
        };

        switch (decision.kind) {
          case 'place': await placePending(tools, turn.seen); break;
          case 'preview': await previewAndAsk(tools); break;
          case 'agree': await agreed(tools, progress, decision.to, useAgent); break;
          case 'cancel': await cancel(tools, decision.sure, decision.order_id); break;
          case 'decline': declined(tools, asked); break;
          case 'add': {
            const a = await run('add_to_cart', { dish_id: decision.dish_id });
            if (!a.ok && !progress.refusedSwap.length) say(plain(a.error?.message));
            await finish(tools, progress, '');
            break;
          }
          case 'note_allergy': {
            const noted = `Got it, I'll keep ${state.avoid.map(labelOf).join(' and ')} out of everything I order in this chat.`;
            if (cartNow.items.some((i) => i.blocked_reasons.length)) askToRemoveBlocked(tools, cartNow);
            else { say(noted); if (cartNow.items.length) await previewAndAsk(tools); else say('What would you like to eat?'); }
            break;
          }
          case 'ask_drop_diet': {
            const diet = state.diet === 'jain' ? 'Jain' : 'veg';
            const wanted = { nonveg: 'include non-veg', eggetarian: 'include egg', none: 'drop that' }[dietFor(text) as 'nonveg' | 'eggetarian' ?? 'none'];
            say(`You asked for ${diet} food earlier. Should I ${wanted} for this one?`);
            choices([wanted === 'drop that' ? 'Yes, drop that' : `Yes, ${wanted}`, `No, keep it ${diet}`]);
            state.asked = { kind: 'drop_diet', request: text };
            break;
          }
          case 'ask':
            say(decision.question);
            choices(decision.options);
            state.asked = { kind: 'clarification' };
            break;
          default: await useAgent(text);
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

const tidy = (words: string[]) => { const n = normalizeAllergens(words); return [...n.allergens, ...n.otherAllergies]; };

function enforce(name: string, given: Record<string, unknown>, state: GenieState, mayReplaceCart: boolean): Record<string, unknown> {
  const args = { ...given };
  const smaller = (a: unknown, b: number | undefined) => (b === undefined ? a : typeof a === 'number' ? Math.min(a, b) : b);
  if (['search_restaurants', 'get_menu', 'add_to_cart', 'preview_order'].includes(name)) {
    if (state.avoid.length) args.avoid_allergens = state.avoid;
    if (state.diet) args[state.diet] = true;
  }
  if (name === 'search_restaurants') {
    args.max_price = smaller(args.max_price, state.limits.maxTotal);
    args.max_eta_minutes = smaller(args.max_eta_minutes, state.limits.maxEtaMinutes);
  }
  if (name === 'preview_order') {
    args.max_total = state.limits.maxTotal;
    args.max_eta_minutes = state.limits.maxEtaMinutes;
  }
  // Emptying someone's cart needs their word, not the model's.
  if (name === 'add_to_cart' && !mayReplaceCart) delete args.replace_cart;
  for (const k of Object.keys(args)) if (args[k] === undefined || args[k] === null) delete args[k];
  return args;
}

function remember(name: string, args: Record<string, unknown>, out: ToolOutput, state: GenieState, p: Progress) {
  if (name === 'search_restaurants' && out.ok) {
    const from = out.restaurants?.length ? out.restaurants : (out.alternatives ?? []);
    state.shown = from.flatMap((r: any) => r.matching_dishes.slice(0, 3).map((d: any) => ({ dish_id: d.dish_id, name: d.name, price: d.price, spice_level: d.spice_level, restaurant: r.name }))).slice(0, 8);
    p.found = state.shown.length > 0;
  }
  if (name === 'add_to_cart' && out.ok) {
    state.pending = undefined; // the old preview no longer matches
    Object.assign(p, { cartChanged: true, preview: undefined, refusedSwap: [] });
  }
  if (out.error?.code === 'CART_RESTAURANT_MISMATCH' && !p.refusedSwap.some((d) => d.dish_id === args.dish_id)) {
    p.refusedSwap.push({ dish_id: String(args.dish_id), quantity: Number(args.quantity ?? 1) || 1 });
  }
  if (name === 'preview_order') {
    state.pending = out.ok ? { confirmationId: out.confirmation_id, total: out.total } : undefined;
    p.preview = out;
  }
  if (name === 'track_order' && out.ok) p.tracked = true;
}

const SECRET_KEYS = new Set(['acknowledge_token']);
/** The browser needs the confirmation id to say which card was on screen. It never needs the second token. */
function redact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, SECRET_KEYS.has(k) ? '(hidden)' : k === 'message' && typeof v === 'string' ? v.replace(/ack_[\w-]+/g, '(hidden)') : redact(v)]));
  return value;
}

// ---------------------------------------------------------------- the last word is ours

/**
 * Ends a turn that a model or the rules worked on. If the cart changed there is always a fresh
 * preview, and any question that matters is asked here, last, where state.asked can record it.
 */
async function finish(t: TurnTools, p: Progress, reply: string) {
  if (p.refusedSwap.length && !p.cartChanged) return askToReplaceCart(t, p.refusedSwap);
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
    if (open === 'other') return t.say('Nothing is ordered yet. If the card is right as it is, press Place order or say "place order".');
    if (open === 'none') t.say('Here is your order. Shall I place it?');
    t.state.asked = { kind: 'place' };
    return;
  }
  const e = p.error!;
  if (e.code === 'OVER_LIMIT') {
    t.say(`That comes to ₹${e.total}, which is over your limit of ₹${t.state.limits.maxTotal}. Should I go ahead anyway, or change something?`);
    t.state.asked = { kind: 'raise_limit', limit: 'maxTotal' };
  } else if (e.code === 'TOO_SLOW') {
    t.say(`That would take about ${e.eta_minutes} minutes, and you asked for ${t.state.limits.maxEtaMinutes}. Should I go ahead anyway, or change something?`);
    t.state.asked = { kind: 'raise_limit', limit: 'maxEtaMinutes' };
  } else if (e.code === 'ALLERGEN_BLOCKED' || e.code === 'DIET_BLOCKED') askToRemoveBlocked(t, await viewCart(t.db, t.userId));
  else t.say(plain(e.message));
}
function askToReplaceCart(t: TurnTools, dishes: { dish_id: string; quantity: number }[]) {
  const first = getDish(dishes[0]!.dish_id)!;
  t.say(`Your cart has food from ${t.cart.restaurant?.name}, and one order can only come from one restaurant. Should I replace it with ${dishes.map((d) => getDish(d.dish_id)!.name).join(' and ')} from ${getRestaurant(first.restaurant_id)!.name}?`);
  t.choices(['Yes, replace it', 'No, keep my cart']);
  t.state.asked = { kind: 'replace_cart', dishes: dishes.filter((d) => getDish(d.dish_id)!.restaurant_id === first.restaurant_id) };
}
export function askToRemoveBlocked(t: TurnTools, cart: CartView) {
  const blocked = cart.items.filter((i) => i.blocked_reasons.length);
  t.say(`${blocked.map((i) => i.blocked_reasons[0]).join('. ')}. I won't order that. Should I remove ${blocked.length > 1 ? 'them' : 'it'}?`);
  t.choices(['Yes, remove it', 'No']);
  t.state.asked = { kind: 'remove_blocked', dish_ids: blocked.map((i) => i.dish_id) };
}
/** Tool messages end with advice for agents ("Call preview_order again…"). People only need the first part. */
export const plain = (message = 'Something went wrong.') => message.split(/\s(?=Call |Use |Ask the user|This cannot be|Offer |Change the cart)/)[0]!;

// ---------------------------------------------------------------- acting on the answer, without the model

async function agreed(t: TurnTools, p: Progress, to: Asked, useAgent: (request: string) => Promise<void>) {
  switch (to.kind) {
    case 'raise_limit':
      t.state.limits[to.limit] = undefined;
      return previewAndAsk(t);
    case 'replace_cart':
      p.mayReplaceCart = true;
      for (const [i, d] of to.dishes.entries()) {
        const a = await t.run('add_to_cart', { ...d, replace_cart: i === 0 });
        if (!a.ok) t.say(plain(a.error?.message));
      }
      return finish(t, p, '');
    case 'remove_blocked': {
      for (const dish_id of to.dish_ids) await t.run('add_to_cart', { dish_id, quantity: 0, mode: 'set' });
      const left = await viewCart(t.db, t.userId);
      if (left.items.length) return previewAndAsk(t);
      t.say('Removed, and your cart is empty now. What would you like instead?');
      t.state.asked = { kind: 'clarification' };
      return;
    }
    case 'cancel_order': return cancel(t, true, to.order_id);
    case 'drop_diet':
      t.state.diet = undefined;
      await t.setRules({ diet: null });
      return useAgent(to.request);
    default:
  }
}
function declined(t: TurnTools, asked: Asked | undefined) {
  if (asked?.kind === 'cancel_order') return t.say('Okay, your order stays as it is.');
  if (asked?.kind === 'replace_cart') return t.say('Okay, I kept your cart as it was.');
  if (asked?.kind === 'drop_diet') return t.say(`Okay, only ${t.state.diet === 'jain' ? 'Jain' : 'veg'} food. What would you like?`);
  t.state.pending = undefined;
  t.say('Okay, I haven\'t ordered anything. Your cart is still here if you want to change something.');
}

/** Cancels only on a plain request for one clear order. Everything else gets a question first. */
async function cancel(t: TurnTools, sure: boolean, orderId?: string) {
  const open = (await listOrders(t.db, t.userId)).filter((o) => o.can_cancel && (!orderId || o.order_id === orderId));
  if (!open.length) {
    if (t.state.pending) return declined(t, undefined);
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
  if (sure && !t.state.pending) {
    const c = await t.run('cancel_order', { order_id: order!.order_id });
    return t.say(c.ok ? `Order ${c.order_id} is cancelled.` : plain(c.error?.message));
  }
  t.say(`Order ${name(order!)} can still be cancelled, because the kitchen has not started cooking. Should I cancel it?`);
  t.choices(['Yes, cancel it', 'No, keep it']);
  t.state.asked = { kind: 'cancel_order', order_id: order!.order_id };
}

async function placePending(t: TurnTools, seen: string | undefined) {
  const pending = t.state.pending!;
  if (seen && seen !== pending.confirmationId) {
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
    pending.acknowledgeToken = r.error.acknowledge_token;
    const why = r.error.message.match(/NOT placed yet: (.*?)\. Ask the user/)?.[1] ?? 'this needs a second look';
    t.say(`One more check before I order: ${why}. Do you still want to place it for ₹${r.error.total}?`);
    t.state.asked = { kind: 'place' };
    return;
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
    return { total: out.total_matching_dishes, restaurants: out.restaurants.map(place), excluded: out.excluded, alternatives: out.alternatives.map(place), did_you_mean: out.did_you_mean, available_in_cities: out.available_in_cities, notes: out.notes };
  }
  if (name === 'get_menu') return { restaurant: place(out.restaurant), dishes: out.dishes.map(dish) };
  const { ms: _ms, confirmation_id: _id, timeline: _t, ...rest } = out;
  return rest;
}

/** Tools with consequences are never given to a model. Code calls them, on the user's word. */
const CODE_ONLY = new Set(['place_order', 'cancel_order']);
/** Returns what the model said, or null if no model was available and nothing happened. */
async function runModel(o: {
  tools: TurnTools; progress: Progress; context: string; history: GenieMessage[]; signal?: AbortSignal; write: (c: Chunk) => void; meta: TurnMetadata;
}): Promise<string | null> {
  const { tools: t } = o;
  const allowed = toolDefs!.filter((d) => !CODE_ONLY.has(d.name));
  const toolset: ToolSet = Object.fromEntries(allowed.map((d) => [d.name, dynamicTool({
    description: d.description ?? '',
    inputSchema: jsonSchema(d.inputSchema as never),
    execute: async (args, { toolCallId }) => slim(d.name, await t.run(d.name, (args ?? {}) as Record<string, unknown>, toolCallId)) as never,
  })]));
  const messages: ModelMessage[] = [
    ...o.history.slice(-10).map((m): ModelMessage => ({ role: m.role as 'user' | 'assistant', content: m.parts.map((p) => (p.type === 'text' ? p.text : '')).filter(Boolean).join('\n').slice(0, 1500) || '(showed a card)' })),
    { role: 'user', content: t.text },
  ];

  for (const { id, model } of modelChain()) {
    let wrote = false;
    let said = '';
    let failure: unknown;
    try {
      const result = streamText({
        model,
        instructions: `${INSTRUCTIONS}\n\nCurrent situation\n${o.context}`,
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
      if (CLAIMS_ORDERED.test(said) && !o.progress.tracked) t.say('To be clear: nothing in your cart has been ordered yet. That only happens after you say yes to the preview.');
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
