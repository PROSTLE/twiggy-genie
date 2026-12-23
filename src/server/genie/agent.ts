/**
 * One Genie turn. Code decides (policy.ts), the model fills in the gaps, and code checks the result:
 *   - the model never receives place_order, so no prompt or injected text can trigger a purchase
 *   - allergies and limits stated in chat are added to every tool call here, even if the model forgets them
 *   - if the cart changed, a preview is always shown, even if the model forgets to ask for one
 */
import { createMCPClient, type MCPClient } from '@ai-sdk/mcp';
import { createUIMessageStream, dynamicTool, isStepCount, jsonSchema, streamText, type ModelMessage, type ToolSet, type UIMessage, type UIMessageChunk } from 'ai';
import { dropsLimit, limitsIn, restrictionsIn, wantsCancelOrder } from '../../core/language';
import { narrow, normalizeAllergens } from '../../core/guardrails';
import { issueToken } from '../accounts';
import { getProfile, usualDishes, viewCart, type CartView, type Profile } from '../commerce';
import type { Db } from '../db';
import { runRules } from './rules';
import { costUsd, modelChain, reasoningEffort } from './model';
import { decide, freshState, type GenieState } from './policy';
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
export type ToolOutput = { ok: boolean; error?: { code: string; message: string; total?: number; acknowledge_token?: string }; ms?: number } & Record<string, any>;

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
  state: GenieState;
  cart: CartView;
  profile: Profile;
  text: string;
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

        const say = (t: string) => {
          const id = crypto.randomUUID();
          write({ type: 'text-start', id });
          write({ type: 'text-delta', id, delta: t });
          write({ type: 'text-end', id });
        };
        const choices = (options: string[]) => { if (options.length) write({ type: 'data-choices', data: { options } }); };

        // ---- every tool call, by model or by code, goes through here
        let cartDirty = false;
        const run: TurnTools['run'] = async (name, given = {}, callId = crypto.randomUUID()) => {
          const args = enforce(name, given, state, text);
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
          remember(name, out, state);
          if (name === 'add_to_cart' && out.ok) cartDirty = true;
          if (name === 'preview_order') cartDirty = false;
          return out;
        };

        // ---- facts stated in this message become constraints
        const said = restrictionsIn(text);
        const avoid = normalizeAllergens([...state.avoid, ...said.allergens]);
        state.avoid = [...avoid.allergens, ...avoid.otherAllergies];
        state.vegOnly ||= said.vegOnly;
        if (dropsLimit(text)) state.limits = {};
        state.limits = { ...state.limits, ...limitsIn(text) };

        const who = narrow({ diet: profile.diet, allergens: profile.allergens, otherAllergies: profile.other_allergies }, { allergens: state.avoid, vegOnly: state.vegOnly });
        const decision = decide(text, state, cart.items, who, profile.city);
        const tools: TurnTools = { run, say, choices, state, cart, profile, text };
        if (state.pending && decision.kind !== 'place') state.pending.justAsked = false;

        if (decision.kind === 'place') {
          await placePending(tools, turn.seen);
        } else if (decision.kind === 'decline') {
          state.pending = undefined;
          say('Okay, I haven\'t ordered anything. Your cart is still here if you want to change something.');
        } else if (decision.kind === 'raise_limit') {
          state.limits.maxTotal = undefined;
          state.awaiting = undefined;
          await previewAndAsk(tools);
        } else if (decision.kind === 'preview') {
          await previewAndAsk(tools);
        } else if (decision.kind === 'ask') {
          say(decision.question);
          choices(decision.options);
          state.awaiting = 'clarification';
        } else {
          const wasAsked = state.awaiting;
          const context = contextFor(profile, cart, state, usual);
          state.awaiting = undefined;
          const ran = await runModel({ tools, context, history: turn.history, signal: turn.signal, write, meta, wasAsked });
          if (!ran) { meta.engine = 'rules'; await runRules(tools, usual); }
          if (cartDirty && (await viewCart(db, userId)).items.length) await previewAndAsk(tools);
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

const AGREES_TO_REPLACE = /\b(replace|instead|new cart|empty|clear|start over|switch|yes|haan|ok|okay|sure|badal|hata)\b/i;
function enforce(name: string, given: Record<string, unknown>, state: GenieState, text: string): Record<string, unknown> {
  const args = { ...given };
  const smaller = (a: unknown, b: number | undefined) => (b === undefined ? a : typeof a === 'number' ? Math.min(a, b) : b);
  if (['search_restaurants', 'get_menu', 'add_to_cart'].includes(name)) {
    const avoid = [...new Set([...(Array.isArray(args.avoid_allergens) ? args.avoid_allergens : []), ...state.avoid])];
    if (avoid.length) args.avoid_allergens = avoid;
    if (state.vegOnly) args.veg = true;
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
  if (name === 'add_to_cart' && args.replace_cart && !(state.awaiting === 'replace_cart' || AGREES_TO_REPLACE.test(text))) delete args.replace_cart;
  for (const k of Object.keys(args)) if (args[k] === undefined || args[k] === null) delete args[k];
  return args;
}

function remember(name: string, out: ToolOutput, state: GenieState) {
  if (name === 'search_restaurants' && out.ok) {
    const from = out.restaurants?.length ? out.restaurants : (out.alternatives ?? []);
    state.shown = from.flatMap((r: any) => r.matching_dishes.slice(0, 3).map((d: any) => ({ dish_id: d.dish_id, name: d.name, price: d.price, spice_level: d.spice_level, restaurant: r.name }))).slice(0, 8);
  }
  if (name === 'add_to_cart' && out.ok) state.pending = undefined; // the old preview no longer matches
  if (name === 'preview_order') state.pending = out.ok ? { confirmationId: out.confirmation_id, total: out.total, justAsked: true } : undefined;
  if (out.error?.code === 'CART_RESTAURANT_MISMATCH') state.awaiting = 'replace_cart';
  if (out.error?.code === 'OVER_LIMIT') state.awaiting = 'raise_limit';
}

const SECRET_KEYS = new Set(['acknowledge_token']);
/** The browser needs the confirmation id to say which card was on screen. It never needs the second token. */
function redact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, SECRET_KEYS.has(k) ? '(hidden)' : k === 'message' && typeof v === 'string' ? v.replace(/ack_[\w-]+/g, '(hidden)') : redact(v)]));
  return value;
}

// ---------------------------------------------------------------- ordering, without the model

export async function previewAndAsk(t: TurnTools) {
  const p = await t.run('preview_order');
  if (p.ok) t.say('Here is your order. Shall I place it?');
  else if (p.error?.code === 'OVER_LIMIT') t.say(`That comes to ₹${p.error.total}, which is over your limit of ₹${t.state.limits.maxTotal}. Should I go ahead anyway, or change something?`);
  else t.say(plain(p.error?.message));
}
/** Tool messages end with advice for agents ("Call preview_order again…"). People only need the first part. */
export const plain = (message = 'Something went wrong.') => message.split(/\s(?=Call |Use |Ask the user|This cannot be|Offer |Change the cart)/)[0]!;

async function placePending(t: TurnTools, seen: string | undefined) {
  const pending = t.state.pending!;
  if (seen && seen !== pending.confirmationId) {
    t.say('Your order changed since that card was shown, so please check it once more.');
    return previewAndAsk(t);
  }
  const r = await t.run('place_order', { confirmation_id: pending.confirmationId, ...(pending.acknowledgeToken ? { acknowledge_token: pending.acknowledgeToken } : {}) });
  if (r.ok) {
    Object.assign(t.state, freshState());
    t.say(`Done! Your order from ${r.restaurant.name} is placed: ₹${r.total}, arriving in about ${r.eta_minutes} minutes. You can cancel until the kitchen starts cooking.`);
    return;
  }
  if (r.error?.code === 'EXTRA_CONFIRMATION_REQUIRED') {
    pending.acknowledgeToken = r.error.acknowledge_token;
    const why = r.error.message.match(/NOT placed yet: (.*?)\. Ask the user/)?.[1] ?? 'this needs a second look';
    t.say(`One more check before I order: ${why}. Do you still want to place it for ₹${r.error.total}?`);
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
  if (!out.ok) return { ok: false, error: { code: out.error?.code, message: out.error?.message } };
  if (name === 'search_restaurants') {
    return { total: out.total_matching_dishes, restaurants: out.restaurants.map(place), excluded: out.excluded, alternatives: out.alternatives.map(place), did_you_mean: out.did_you_mean, available_in_cities: out.available_in_cities, notes: out.notes };
  }
  if (name === 'get_menu') return { restaurant: place(out.restaurant), dishes: out.dishes.map(dish) };
  const { ms: _ms, confirmation_id: _id, timeline: _t, ...rest } = out;
  return rest;
}

async function runModel(o: {
  tools: TurnTools; context: string; history: GenieMessage[]; signal?: AbortSignal; write: (c: Chunk) => void; meta: TurnMetadata; wasAsked: GenieState['awaiting'];
}): Promise<boolean> {
  const { tools: t } = o;
  if (o.wasAsked === 'replace_cart') t.state.awaiting = 'replace_cart';
  const allowed = toolDefs!.filter((d) => d.name !== 'place_order' && (d.name !== 'cancel_order' || wantsCancelOrder(t.text)));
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
      if (CLAIMS_ORDERED.test(said)) t.say('To be clear: nothing has been ordered yet. I only place an order after you say yes to the preview.');
      return true;
    } catch (e) {
      if (o.signal?.aborted) throw e;
      console.warn(`[genie] ${id} failed:`, e instanceof Error ? e.message.slice(0, 300) : e);
      // Once tools have run or text is on screen, a second model could repeat the work. Stop and say so.
      if (wrote) { t.say('Sorry, I lost my train of thought there. Nothing was ordered. Could you say that again?'); o.meta.engine = id; return true; }
    }
  }
  return false;
}
