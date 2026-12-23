'use client';
import { useChat } from '@ai-sdk/react';
import { DefaultChatTransport } from 'ai';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import type { CartView } from '@/server/commerce';
import type { GenieMessage, ToolOutput } from '@/server/genie/agent';
import { api, rupees, type ProfileView } from './api';
import { Connect } from './connect';
import { Lines, Turn } from './parts';
import { DIETS, ProfileFields, readProfile } from './profile-fields';
import { useVoice } from './voice';

interface Props {
  cities: string[];
  profile: ProfileView;
  initialCart: CartView;
  usual: { dish_id: string; name: string; restaurant: string }[];
  suggestions: { meal: string; ideas: string[] };
  chatId: string;
  initialMessages: GenieMessage[];
}
const toolsIn = (m: GenieMessage) => m.parts.filter((p) => p.type === 'dynamic-tool').map((p) => ({ name: p.toolName, input: p.input as Record<string, any>, output: ('output' in p ? p.output : undefined) as ToolOutput | undefined }));

/**
 * Which preview can still be confirmed, which became orders, and which question was asked last.
 * Derived from the conversation this screen received, so it cannot drift from what the person sees.
 */
function orderState(messages: GenieMessage[], cartRevision: number) {
  let pending: string | null = null;
  let revision = -1;
  let askedAgain = false;
  /** The last question of any kind, and the last one a press on the order card answers. */
  let question: string | null = null;
  let placeId: string | null = null;
  const placed: string[] = [];
  for (const m of messages) for (const part of m.parts) {
    if (part.type === 'data-question') { question = part.data.id; if (part.data.kind === 'place') placeId = part.data.id; }
    if (part.type !== 'dynamic-tool' || !('output' in part) || !part.output) continue;
    const { toolName: name } = part, input = part.input as Record<string, any>, output = part.output as ToolOutput;
    if (name === 'preview_order') { // a card is on the screen: its own id answers it until a question says otherwise
      pending = output.ok ? output.confirmation_id : null;
      if (pending) question = placeId = pending;
      revision = output.revision ?? -1;
      askedAgain = false;
    }
    if (name === 'add_to_cart' && output.ok) pending = null;
    if (name === 'place_order') {
      if (output.ok) { placed.push(input.confirmation_id); pending = null; }
      else if (output.error?.code === 'EXTRA_CONFIRMATION_REQUIRED') askedAgain = true;
      else pending = null;
    }
  }
  if (pending && revision !== cartRevision) pending = null; // the cart was edited in the side panel
  return { pending, placedIds: placed.join(' '), askedAgain, question, placeId };
}

export function Genie(props: Props) {
  const [cart, setCart] = useState(props.initialCart);
  const [profile, setProfile] = useState(props.profile);
  const [draft, setDraft] = useState('');
  const [cartBusy, setCartBusy] = useState(false);
  const [cartError, setCartError] = useState('');
  const log = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const sheet = useRef<HTMLDialogElement>(null);
  const settings = useRef<HTMLDialogElement>(null);
  const connect = useRef<HTMLDialogElement>(null);
  const cartRevision = useRef(props.initialCart.revision);
  const seen = useRef<{ question: string | null; card: string | null }>({ question: null, card: null });

  const transport = useMemo(() => new DefaultChatTransport<GenieMessage>({
    api: '/api/chat',
    // Only the new message travels. History and the pending order live on the server.
    prepareSendMessagesRequest: ({ id, messages, body }) => {
      const last = messages.at(-1);
      return { body: { id, text: last?.parts.map((p) => (p.type === 'text' ? p.text : '')).join('') ?? '', ...body } };
    },
  }), []);
  const refreshCart = useCallback(() => api<CartView>('/api/cart').then(setCart).catch(() => {}), []);
  const { messages, sendMessage, status, error, stop, clearError } = useChat<GenieMessage>({
    id: props.chatId, messages: props.initialMessages, transport, throttle: 50, onFinish: () => { void refreshCart(); },
  });
  const busy = status === 'submitted' || status === 'streaming';

  // The bill updates the moment a tool changes the cart, not when the reply ends.
  const last = messages.at(-1);
  const latestCart = last?.role === 'assistant' ? toolsIn(last).findLast((t) => t.output?.ok && ['add_to_cart', 'view_cart', 'preview_order'].includes(t.name))?.output : undefined;
  const latestKey = latestCart ? `${last!.id}:${latestCart.revision}` : '';
  useEffect(() => { if (busy && latestCart) setCart(latestCart as unknown as CartView); }, [latestKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const { pending, placedIds, askedAgain, question, placeId } = useMemo(() => orderState(messages, cart.revision), [messages, cart.revision]);
  useEffect(() => { cartRevision.current = cart.revision; }, [cart.revision]);
  useEffect(() => { seen.current = { question, card: pending && placeId }; }, [question, pending, placeId]);

  /** Every message says which question, which open card and which version of the cart were on this screen. A "yes" to any other one is asked again, not acted on. */
  const send = useCallback((text: string, pressed?: string) => {
    const t = text.trim();
    if (!t) return;
    clearError();
    setDraft('');
    sheet.current?.close();
    void sendMessage({ text: t }, { body: { seen: seen.current.question ?? undefined, card: seen.current.card ?? undefined, pressed, cart: cartRevision.current } });
  }, [sendMessage, clearError]);

  const voice = useVoice((text, final) => { setDraft(text); if (final) send(text); });
  const { speak } = voice;
  const wasBusy = useRef(false);
  useEffect(() => {
    if (wasBusy.current && !busy && last?.role === 'assistant') speak(last.parts.map((p) => (p.type === 'text' ? p.text : '')).join(' '));
    wasBusy.current = busy;
  }, [busy, last, speak]);

  // Follow the conversation, unless the reader has scrolled up. The order card grows its buttons a moment
  // after the text, so this watches the page itself and not only the messages.
  const near = useRef(true);
  useEffect(() => {
    const el = log.current;
    if (!el) return;
    const follow = () => { if (near.current) el.scrollTo({ top: el.scrollHeight }); };
    const grows = new MutationObserver(follow), resizes = new ResizeObserver(follow);
    grows.observe(el, { childList: true, subtree: true, characterData: true });
    resizes.observe(el);
    follow();
    return () => { grows.disconnect(); resizes.disconnect(); };
  }, []);

  const change = useCallback(() => box.current?.focus(), []);
  const setQuantity = async (dish_id: string, quantity: number) => {
    setCartBusy(true);
    setCartError('');
    try { setCart(await api<CartView>('/api/cart', 'POST', { dish_id, quantity, mode: 'set' })); } catch (e) { setCartError((e as Error).message); } finally { setCartBusy(false); }
  };
  const saveProfile = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const note = form.querySelector<HTMLElement>('[data-error]')!;
    try {
      const r = await api<{ profile: ProfileView }>('/api/profile', 'PUT', readProfile(form));
      setProfile(r.profile);
      settings.current?.close();
      void refreshCart();
    } catch (err) { note.textContent = (err as Error).message; }
  };
  const logOut = async () => { await api('/api/auth/logout', 'POST', {}); location.assign('/'); };

  const count = cart.items.reduce((s, i) => s + i.quantity, 0);
  const diet = DIETS.find(([v]) => v === profile.diet)?.[1];
  const bill = (
    <section className="bill" aria-label="Your cart">
      <header><h2>{cart.restaurant?.name ?? 'Your bill'}</h2>{cart.eta && <span>about {cart.eta.minutes} min</span>}</header>
      {count === 0 ? <p style={{ padding: '1rem 0 0.4rem' }}>Nothing here yet. Tell Genie what you feel like, and it will fill this in.</p> : (
        <>
          <Lines items={cart.items} edit={{ busy: cartBusy || busy, set: setQuantity }} />
          <p className="total"><span>Total</span><span>{rupees(cart.total)}</span></p>
          {cart.warnings.length > 0 && <ul className="checks">{cart.warnings.map((w) => <li key={w} className="warn">{w}</li>)}</ul>}
          {!pending && <button className="btn solid" style={{ width: '100%', marginTop: '0.5rem' }} disabled={busy || cartBusy} onClick={() => send('Review my order')}>Review order</button>}
          {pending && <p className="hint">Waiting for your yes in the chat.</p>}
        </>
      )}
      {cartError && <p className="error" role="alert">{cartError}</p>}
    </section>
  );

  return (
    <div className="app">
      <header className="top">
        <span className="wordmark">Twiggy Genie</span>
        <button className="link" onClick={() => connect.current?.showModal()}>Use in Claude</button>
        <div className="who">
          <button className="link" onClick={() => settings.current?.showModal()} aria-label={`Edit profile of ${profile.name}`}>{profile.name}</button>
          <small>{[diet, profile.allergens.length ? `no ${profile.allergens.map((a) => a.replace('_', ' ')).join(', ')}` : null, profile.city].filter(Boolean).join(', ')}</small>
        </div>
      </header>

      <main className="chat">
        <div className="log" ref={log} role="log" aria-label="Conversation with Genie" aria-busy={busy} tabIndex={0}
          onScroll={(e) => { const el = e.currentTarget; near.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120; }}>
          {messages.length === 0 && (
            <div className="welcome">
              <h1>What do you feel like, {profile.name}?</h1>
              <p>{props.suggestions.meal} in {profile.city}. Pick one, or just say it your way, in English or Hinglish.</p>
              <div className="chips">
                {props.usual[0] && <button className="chip" onClick={() => send('My usual, please')}>Your usual: {props.usual[0].name}</button>}
                {[...props.suggestions.ideas.map((s) => s[0]!.toUpperCase() + s.slice(1)), 'Something spicy under ₹300'].map((s) => <button key={s} className="chip" onClick={() => send(s)}>{s}</button>)}
              </div>
            </div>
          )}
          {messages.map((m, i) => (
            <Turn key={m.id} message={m} busy={busy} pending={pending} placeId={placeId} placedIds={placedIds} askedAgain={askedAgain} isLast={i === messages.length - 1} onSend={send} onChange={change} />
          ))}
          {status === 'submitted' && <p className="busy" role="status">Genie is looking</p>}
          {error && <p className="error" role="alert">{readable(error)}</p>}
        </div>
        <div className="composer">
          <form onSubmit={(e) => { e.preventDefault(); if (!busy) send(draft); }}>
            <textarea ref={box} rows={1} value={draft} maxLength={1000} aria-label="Message to Genie" enterKeyHint="send"
              placeholder={voice.listening ? 'Listening…' : pending ? 'Say yes to order, or what to change' : 'Something spicy under ₹300, no peanuts'}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); if (!busy) send(draft); } }} />
            {voice.canListen && (
              <button type="button" className={`icon${voice.listening ? ' on' : ''}`} onClick={voice.toggle} disabled={busy} aria-pressed={voice.listening} aria-label={voice.listening ? 'Stop listening' : 'Speak your order'}>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3" /></svg>
              </button>
            )}
            {busy
              ? <button type="button" className="btn" onClick={() => stop()}>Stop</button>
              : <button className="btn solid" disabled={!draft.trim()}>Send</button>}
          </form>
          {(voice.canListen || voice.canSpeak) && (
            <div className="voicebar">
              {voice.canSpeak && <label><input type="checkbox" checked={voice.speakReplies} onChange={(e) => voice.setSpeakReplies(e.target.checked)} />Read replies aloud</label>}
              {voice.canListen && <label>I speak <select value={voice.lang} onChange={(e) => voice.setLang(e.target.value as 'en-IN' | 'hi-IN')}><option value="en-IN">English</option><option value="hi-IN">Hindi</option></select></label>}
              {voice.problem && <span className="error" role="status">{voice.problem}</span>}
            </div>
          )}
        </div>
      </main>

      <aside className="side" aria-label="Bill">{bill}</aside>
      <button className="billbar" onClick={() => sheet.current?.showModal()}><span>{count ? `${count} ${count === 1 ? 'item' : 'items'}, ${rupees(cart.total)}` : 'Your bill is empty'}</span><u>View bill</u></button>

      <dialog ref={sheet} className="sheet" aria-label="Your bill"><div><div className="dialoghead"><h2>Your bill</h2><button className="btn" onClick={() => sheet.current?.close()}>Close</button></div>{bill}</div></dialog>
      <dialog ref={settings} aria-label="Your profile">
        <div>
          <div className="dialoghead"><h2>Your profile</h2><button className="btn" onClick={() => settings.current?.close()}>Close</button></div>
          <form className="form" onSubmit={saveProfile} key={JSON.stringify(profile)}>
            <ProfileFields cities={props.cities} value={profile} />
            <p className="error" role="alert" data-error />
            <button className="btn solid">Save changes</button>
          </form>
          <button className="link" onClick={logOut}>Log out</button>
        </div>
      </dialog>
      <dialog ref={connect} aria-label="Use Twiggy in another assistant"><Connect onClose={() => connect.current?.close()} /></dialog>
    </div>
  );
}

function readable(e: Error): string {
  try { return JSON.parse(e.message).error.message; } catch { return e.message.length < 200 && !e.message.includes('<') ? e.message : 'Could not reach Genie. Check your connection and try again.'; }
}
