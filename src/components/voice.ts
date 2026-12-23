'use client';
import { useCallback, useEffect, useRef, useState } from 'react';

type Recognition = {
  lang: string; interimResults: boolean; continuous: boolean; start(): void; stop(): void; abort(): void;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onend: (() => void) | null; onerror: ((e: { error: string }) => void) | null;
};
const PROBLEMS: Record<string, string> = {
  'not-allowed': 'The microphone is blocked. Allow it in your browser settings, or type instead.',
  'no-speech': 'I didn\'t hear anything. Tap the microphone and try again.',
  network: 'Speech recognition needs an internet connection. You can type instead.',
};

/** Speech in and out with the browser's own engine. Typing always works, so every failure here is soft. */
export function useVoice(onText: (text: string, final: boolean) => void) {
  const [canListen, setCanListen] = useState(false);
  const [canSpeak, setCanSpeak] = useState(false);
  const [listening, setListening] = useState(false);
  const [speakReplies, setSpeakReplies] = useState(false);
  const [lang, setLang] = useState<'en-IN' | 'hi-IN'>('en-IN');
  const [problem, setProblem] = useState('');
  const active = useRef<Recognition | null>(null);
  const deliver = useRef(onText);
  useEffect(() => { deliver.current = onText; });
  useEffect(() => {
    const w = window as unknown as Record<string, unknown>;
    setCanListen(Boolean(w.SpeechRecognition ?? w.webkitSpeechRecognition));
    setCanSpeak('speechSynthesis' in window);
    return () => { active.current?.abort(); if ('speechSynthesis' in window) speechSynthesis.cancel(); };
  }, []);

  const toggle = useCallback(() => {
    if (active.current) return active.current.stop();
    const w = window as unknown as Record<string, new () => Recognition>;
    const r = new (w.SpeechRecognition ?? w.webkitSpeechRecognition)!();
    if ('speechSynthesis' in window) speechSynthesis.cancel();
    r.lang = lang;
    r.interimResults = true;
    r.continuous = false;
    let text = '';
    r.onresult = (e) => { text = Array.from(e.results, (x) => x[0]!.transcript).join(' ').trim(); deliver.current(text, false); };
    r.onerror = (e) => { if (e.error !== 'aborted') setProblem(PROBLEMS[e.error] ?? 'Speech recognition stopped. You can type instead.'); };
    r.onend = () => { active.current = null; setListening(false); if (text) deliver.current(text, true); };
    setProblem('');
    try { r.start(); active.current = r; setListening(true); } catch { setProblem('Could not start the microphone. You can type instead.'); }
  }, [lang]);

  const speak = useCallback((text: string) => {
    if (!speakReplies || !('speechSynthesis' in window) || !text) return;
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text.replace(/₹\s?(\d[\d,]*)/g, '$1 rupees'));
    u.lang = /[\u0900-\u097F]/.test(text) ? 'hi-IN' : lang;
    const voice = speechSynthesis.getVoices().find((v) => v.lang.replace('_', '-') === u.lang);
    if (voice) u.voice = voice;
    speechSynthesis.speak(u);
  }, [speakReplies, lang]);

  return { canListen, canSpeak, listening, toggle, speakReplies, setSpeakReplies, lang, setLang, problem, speak };
}
