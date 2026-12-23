/** The words dish names are made of, after spelling variants are folded together. */
import dishesJson from '../../data/dishes.json';

export const RESPELL: Record<string, string> = {
  biriyani: 'biryani', briyani: 'biryani', biryanis: 'biryani', panner: 'paneer', panir: 'paneer', idly: 'idli', dosai: 'dosa', wada: 'vada', vadas: 'vada',
  prawns: 'prawn', shrimp: 'prawn', shrimps: 'prawn', eggs: 'egg', anda: 'egg', aaloo: 'aloo', daal: 'dal', chole: 'chole', murgh: 'chicken', machli: 'fish', crabs: 'crab',
};
export const singular = (w: string) => (w.length > 4 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w);
export const tokenize = (s: string) => s.toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{M}\p{N} ]/gu, ' ').split(/\s+/).filter(Boolean);
export const nameTokens = (s: string) => new Set(tokenize(s).map((w) => RESPELL[w] ?? singular(w)));

export const dishTokens = new Map((dishesJson as { id: string; name: string }[]).map((d) => [d.id, nameTokens(d.name)]));
export const VOCAB = new Set([...dishTokens.values()].flatMap((s) => [...s]));
/** A word from some dish name, so the user is naming food. */
export const isMenuWord = (w: string) => VOCAB.has(RESPELL[w] ?? singular(w));
