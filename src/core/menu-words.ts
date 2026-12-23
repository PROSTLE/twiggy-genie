/** The words dish names are made of, after spelling variants are folded together. */
import dishesJson from '../../data/dishes.json';

export const RESPELL: Record<string, string> = {
  biriyani: 'biryani', briyani: 'biryani', biryanis: 'biryani', panner: 'paneer', panir: 'paneer', idly: 'idli', dosai: 'dosa', wada: 'vada', vadas: 'vada',
  // Dish words in Hindi script, so that search works without a model translating them.
  मसाला: 'masala', डोसा: 'dosa', दोसा: 'dosa', इडली: 'idli', सांभर: 'sambar', वड़ा: 'vada', वडा: 'vada', उपमा: 'upma', बिरयानी: 'biryani', चिकन: 'chicken', मटन: 'mutton', पनीर: 'paneer', मछली: 'fish', अंडा: 'egg', अंडे: 'egg', चावल: 'rice', राइस: 'rice', फ्राइड: 'fried',
  दाल: 'dal', मखनी: 'makhani', बटर: 'butter', मक्खन: 'butter', टिक्का: 'tikka', कड़ाही: 'kadai', आलू: 'aloo', पराठा: 'paratha', छोले: 'chole', भटूरे: 'bhature', पाव: 'pav', भाजी: 'bhaji', पानी: 'pani', पूरी: 'puri', पुरी: 'puri', भेल: 'bhel', चाट: 'chaat', रोल: 'roll', जीरा: 'jeera',
  वेज: 'veg', मंचूरियन: 'manchurian', मंचुरियन: 'manchurian', हक्का: 'hakka', मेदू: 'medu', मैसूर: 'mysore', मिर्च: 'chilli', कस्टर्ड: 'custard', चॉकलेट: 'chocolate', बर्गर: 'burger', फ्राई: 'fry', करी: 'curry', ग्रिल्ड: 'grilled', हैदराबादी: 'hyderabadi', दम: 'dum',
  नूडल्स: 'noodle', गुलाब: 'gulab', जामुन: 'jamun', रसमलाई: 'rasmalai', चिक्की: 'chikki', मूंगफली: 'peanut', मूँगफली: 'peanut', खिचड़ी: 'khichdi', थाली: 'thali', सलाद: 'salad', ब्राउनी: 'brownie', केकड़ा: 'crab', झींगा: 'prawn',
  prawns: 'prawn', shrimp: 'prawn', shrimps: 'prawn', eggs: 'egg', anda: 'egg', aaloo: 'aloo', daal: 'dal', chole: 'chole', murgh: 'chicken', machli: 'fish', crabs: 'crab',
};
export const singular = (w: string) => (w.endsWith('oes') ? w.slice(0, -2) : w.endsWith('berries') ? `${w.slice(0, -3)}y` : w.length > 4 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w);
export const tokenize = (s: string) => s.toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{M}\p{N} ]/gu, ' ').split(/\s+/).filter(Boolean);
export const nameTokens = (s: string) => new Set(tokenize(s).map((w) => RESPELL[w] ?? singular(w)));

export const dishTokens = new Map((dishesJson as { id: string; name: string }[]).map((d) => [d.id, nameTokens(d.name)]));
export const VOCAB = new Set([...dishTokens.values()].flatMap((s) => [...s]));
/** A word from some dish name, so the user is naming food. */
export const isMenuWord = (w: string) => VOCAB.has(RESPELL[w] ?? singular(w));

const TOGETHER = new Set([...dishTokens.values()].flatMap((t) => [...t].flatMap((a) => [...t].map((b) => `${a} ${b}`))));
/** "egg fried", "butter chicken": two words that share a dish name somewhere on the menu. */
export const inOneDish = (a: string, b: string) => TOGETHER.has(`${RESPELL[a] ?? singular(a)} ${RESPELL[b] ?? singular(b)}`);

export function editDistance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) row.push(Math.min(prev[j]! + 1, row[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1)));
    prev = row;
  }
  return prev[b.length]!;
}
