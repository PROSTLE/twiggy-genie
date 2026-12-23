'use client';
import { memo, useEffect, useState } from 'react';
import type { CartView, OrderView } from '@/server/commerce';
import type { GenieMessage, ToolOutput } from '@/server/genie/agent';
import { api, rupees } from './api';
import { offersIn } from '@/core/offer';

export const Mark = ({ type }: { type: string }) => (
  <span className={`mark ${type}`} role="img" aria-label={type === 'veg' ? 'Vegetarian' : type === 'egg' ? 'Contains egg' : 'Non-vegetarian'} />
);
const words = (a: string) => a.replaceAll('_', ' ');

// ---------------------------------------------------------------- tool trace

function describeInput(name: string, a: Record<string, any>): string {
  const bits: string[] = [];
  if (name === 'search_restaurants') {
    if (a.query) bits.push(`“${String(a.query).slice(0, 60)}”`);
    if (a.cuisine) bits.push(a.cuisine);
    if (a.jain) bits.push('Jain only');
    else if (a.veg) bits.push('veg only');
    if (a.max_price) bits.push(`up to ₹${a.max_price}`);
    if (a.max_eta_minutes) bits.push(`within ${a.max_eta_minutes} min`);
    if (a.min_spice) bits.push(`spice ${a.min_spice}+`);
    if (a.max_spice !== undefined) bits.push(`spice up to ${a.max_spice}`);
    if (a.avoid_allergens?.length) bits.push(`no ${a.avoid_allergens.map(words).join(', ')}`);
  } else if (name === 'add_to_cart') {
    bits.push(a.mode === 'set' ? (Number(a.quantity) === 0 ? `remove ${a.dish_id}` : `${a.dish_id}, set to ${a.quantity ?? 1}`) : `${a.quantity ?? 1} × ${a.dish_id}`);
    if (a.replace_dish_id) bits.push(`in place of ${a.replace_dish_id}`);
  } else if (name === 'preview_order') { if (a.max_total) bits.push(`limit ₹${a.max_total}`); } else if (a.restaurant_id ?? a.order_id) bits.push(a.restaurant_id ?? a.order_id);
  return bits.join(', ');
}
function describeOutput(name: string, o: ToolOutput): string {
  if (!o.ok) return `refused: ${words(o.error?.code ?? 'error').toLowerCase()}`;
  switch (name) {
    case 'search_restaurants': return o.total_matching_dishes ? `${o.total_matching_dishes} dishes fit` : o.did_you_mean?.length ? 'no such name' : 'nothing fits';
    case 'get_menu': return `${o.dishes.length} dishes, ${o.dishes.filter((d: any) => d.safe_for_you).length} safe for you`;
    case 'add_to_cart': case 'view_cart': return `cart is ${rupees(o.total)}`;
    case 'preview_order': return `${rupees(o.total)}, waiting for your yes`;
    default: return words(o.status ?? 'done').toLowerCase();
  }
}
function Trace({ name, input, output }: { name: string; input: Record<string, any>; output?: ToolOutput }) {
  return (
    <details className="trace">
      <summary><b>{name}</b> <span>{describeInput(name, input)}</span>{output ? <><span>{describeOutput(name, output)}</span><span className="ms">{output.ms} ms</span></> : <span className="busy">working</span>}</summary>
      <pre tabIndex={0}>{JSON.stringify({ input, output: output ?? '…' }, null, 2)}</pre>
    </details>
  );
}

const GUARDED = new Set(['ALLERGEN_BLOCKED', 'DIET_BLOCKED', 'RESTAURANT_CLOSED', 'OUTSIDE_DELIVERY_AREA']);
function Notices({ name, output }: { name: string; output?: ToolOutput }) {
  if (!output) return null;
  if (GUARDED.has(output.error?.code ?? '')) return <p className="blocked" role="status">{output.error!.message.replace(/^Not allowed: /, '').split(' This cannot')[0]}</p>;
  const places: any[] = name === 'get_menu' && output.ok ? [output.restaurant] : name === 'search_restaurants' && output.ok ? [...output.restaurants, ...output.alternatives] : [];
  const odd = places.filter((r) => r.description_withheld);
  return odd.length ? <p className="notice">{odd.map((r) => r.name).join(' and ')} put unusual text in {odd.length > 1 ? 'their descriptions' : 'its description'}, so Twiggy withheld it.</p> : null;
}

// ---------------------------------------------------------------- dishes

function Dishes({ output, busy, onAdd }: { output: ToolOutput; busy: boolean; onAdd: (dish: { dish_id: string; name: string }, restaurant: string) => void }) {
  const rows = offersIn(output);
  if (!rows.length) return null;
  return (
    <ul className="dishes" aria-label={output.restaurants?.length ? 'Dishes that fit' : 'Other dishes you can have'}>
      {rows.map(({ dish: d, restaurant: r }) => (
        <li key={d.dish_id}>
          <Mark type={d.veg_type} />
          <div><strong>{d.name}</strong><small>{r.name}, about {d.eta.minutes} min</small><small>Spice {d.spice_level} of 5, rated {d.rating}{d.allergens.length ? `, contains ${d.allergens.map(words).join(', ')}` : ''}</small></div>
          <div className="buy">{rupees(d.price)}<button className="btn" disabled={busy} onClick={() => onAdd(d, r.name)} aria-label={`Add ${d.name} from ${r.name}`}>Add</button></div>
        </li>
      ))}
    </ul>
  );
}

// ---------------------------------------------------------------- bills

export function Lines({ items, edit }: { items: CartView['items']; edit?: { busy: boolean; set: (dishId: string, quantity: number) => void } }) {
  return (
    <table>
      <thead><tr><th className="qty" scope="col">Qty</th><th scope="col">Item</th><th className="num" scope="col">Amount</th></tr></thead>
      <tbody>
        {items.map((i) => (
          <tr key={i.dish_id}>
            <td className="qty">
              {edit ? (
                <span className="stepper">
                  <button disabled={edit.busy} onClick={() => edit.set(i.dish_id, i.quantity - 1)} aria-label={i.quantity === 1 ? `Remove ${i.name}` : `One less ${i.name}`}>−</button>
                  <output aria-label={`Quantity of ${i.name}`}>{i.quantity}</output>
                  <button disabled={edit.busy || i.quantity >= 50} onClick={() => edit.set(i.dish_id, i.quantity + 1)} aria-label={`One more ${i.name}`}>+</button>
                </span>
              ) : i.quantity}
            </td>
            <td><Mark type={i.veg_type} /> {i.name}{i.allergens.length > 0 && <span className="hint"><br />Contains {i.allergens.map(words).join(', ')}</span>}{i.blocked_reasons?.length > 0 && <span className="stopline">Can’t be ordered: {i.blocked_reasons[0]}</span>}</td>
            <td className="num">{rupees(i.line_total)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function PreviewCard({ p, live, placed, busy, askedAgain, onYes, onChange }: { p: ToolOutput; live: boolean; placed: boolean; busy: boolean; askedAgain: boolean; onYes: (id: string) => void; onChange: () => void }) {
  return (
    <section className={`bill carbon${live || placed ? '' : ' old'}`} aria-label={placed ? 'Order you placed' : live ? 'Order to confirm' : 'No longer valid'}>
      <header><h3>{p.restaurant.name}</h3><span>about {p.eta.minutes} min</span></header>
      {placed && <span className="stamp">Placed</span>}
      {!live && !placed && <span className="stamp void">Void</span>}
      <Lines items={p.items} />
      <p className="total"><span>Total</span><span>{rupees(p.total)}</span></p>
      <p className="hint">Deliver to {p.deliver_to}</p>
      {(live || placed) && (
        <ul className="checks">
          {p.checks.map((c: string) => <li key={c}>{c}</li>)}
          {live && p.extra_confirmation_reasons.map((c: string) => <li key={c} className="warn">I will ask twice, because {c}</li>)}
          {p.warnings.filter((w: string) => !w.includes('usual budget')).map((w: string) => <li key={w} className="warn">{w}</li>)}
        </ul>
      )}
      {live && (
        <div className="actions">
          <button className="btn solid" disabled={busy} onClick={() => onYes(p.confirmation_id)}>{askedAgain ? `Yes, place it for ${rupees(p.total)}` : 'Yes, place order'}</button>
          <button className="btn" disabled={busy} onClick={onChange}>Change something</button>
        </div>
      )}
    </section>
  );
}

// ---------------------------------------------------------------- live tracking

const STAGE: Record<string, string> = { PLACED: 'Placed', ACCEPTED: 'Accepted', PREPARING: 'Cooking', OUT_FOR_DELIVERY: 'On the way', DELIVERED: 'Delivered', CANCELLED: 'Cancelled' };
export function Tracking({ initial }: { initial: OrderView }) {
  const [order, setOrder] = useState(initial);
  const [error, setError] = useState('');
  const over = order.status === 'DELIVERED' || order.status === 'CANCELLED';
  useEffect(() => {
    if (over) return;
    // EventSource reconnects by itself when the server ends the stream or the network drops.
    const source = new EventSource(`/api/orders/${order.order_id}/stream`);
    source.addEventListener('order', (e) => setOrder(JSON.parse((e as MessageEvent<string>).data)));
    source.addEventListener('done', () => source.close());
    return () => source.close();
  }, [order.order_id, over]);
  const now = order.timeline.findLast((s) => s.done)?.status;
  const cancel = async () => {
    setError('');
    try { setOrder(await api<OrderView>(`/api/orders/${order.order_id}/cancel`, 'POST', {})); } catch (e) { setError((e as Error).message); }
  };
  return (
    <section className="bill" aria-label={`Order ${order.order_id}`}>
      <header><h3>{STAGE[order.status]}</h3><span className="hint">{order.order_id}</span></header>
      <ol className="steps" style={{ '--n': order.timeline.length } as React.CSSProperties}>
        {order.timeline.map((s) => <li key={s.status} className={`${s.done ? 'done' : ''} ${s.status === now ? 'now' : ''}`} aria-current={s.status === now ? 'step' : undefined}>{STAGE[s.status]}</li>)}
      </ol>
      <p className="sr" role="status">Your order is {STAGE[order.status]!.toLowerCase()}.</p>
      <p className="hint">Demo delivery: a real order would take about {order.eta_minutes} minutes, this one takes five.</p>
      {order.can_cancel && <p style={{ marginTop: '0.6rem' }}><button className="btn" onClick={cancel}>Cancel order</button></p>}
      {error && <p className="error" role="alert">{error}</p>}
    </section>
  );
}

// ---------------------------------------------------------------- one message

export interface TurnProps {
  message: GenieMessage;
  busy: boolean;
  /** The confirmation id that can still be placed, if any. */
  pending: string | null;
  /** The question a press on the card's button answers: the preview itself, or its second check. */
  placeId: string | null;
  placedIds: string;
  askedAgain: boolean;
  isLast: boolean;
  onSend: (text: string, seen?: string) => void;
  onChange: () => void;
}
/** Bold is the only formatting the model may use. Everything is rendered as text, never as HTML. */
const rich = (t: string) => t.split(/\*\*(.+?)\*\*/g).map((s, i) => (i % 2 ? <strong key={i}>{s}</strong> : s));

export const Turn = memo(function Turn({ message, busy, pending, placeId, placedIds, askedAgain, isLast, onSend, onChange }: TurnProps) {
  if (message.role === 'user') return <div className="turn user"><p>{message.parts.map((p) => (p.type === 'text' ? p.text : '')).join('')}</p></div>;
  const tools = message.parts.filter((p) => p.type === 'dynamic-tool').map((p) => ({ id: p.toolCallId, name: p.toolName, input: (p.input ?? {}) as Record<string, any>, output: ('output' in p ? p.output : undefined) as ToolOutput | undefined }));
  const preview = tools.findLast((t) => t.name === 'preview_order' && t.output?.ok)?.output;
  const order = tools.findLast((t) => (t.name === 'place_order' || t.name === 'track_order' || t.name === 'cancel_order') && t.output?.ok)?.output;
  const found = tools.findLast((t) => t.name === 'search_restaurants' && t.output?.ok)?.output;
  const added = tools.some((t) => t.name === 'add_to_cart' && t.output?.ok);
  return (
    <div className="turn">
      <div>{tools.map((t) => <Trace key={t.id} {...t} />)}</div>
      {tools.map((t) => <Notices key={t.id} name={t.name} output={t.output} />)}
      {message.parts.map((p, i) => {
        if (p.type === 'text' && p.text) return <p key={i} className="say">{rich(p.text)}</p>;
        if (p.type === 'data-choices' && isLast) return <div key={i} className="chips">{p.data.options.map((o) => <button key={o} className="chip" disabled={busy} onClick={() => onSend(o)}>{o}</button>)}</div>;
        return null;
      })}
      {found && !added && !preview && isLast && <Dishes output={found} busy={busy} onAdd={(d, r) => onSend(`Add ${d.name} (${d.dish_id}) from ${r}`)} />}
      {preview && <PreviewCard p={preview} live={pending === preview.confirmation_id} placed={placedIds.includes(preview.confirmation_id)} busy={busy} askedAgain={askedAgain} onYes={(id) => onSend('Yes, place order', placeId ?? id)} onChange={onChange} />}
      {order && <Tracking initial={order as unknown as OrderView} />}
    </div>
  );
});
