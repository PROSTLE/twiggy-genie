import { describe, expect, it } from 'vitest';
import intents from '../data/intents.json';
import { cityCentre, dishes, getDish, getMenu, getRestaurant, hasUntrustedText, normalizeCity, restaurants, search, type SearchInput } from '../src/core/catalogue';
import { eta, haversineKm } from '../src/core/eta';
import { allergensOf, checkDish, narrow, normalizeAllergens, normalizeDiet } from '../src/core/guardrails';
import { canCancel, parseSchedule, statusAt, timeline } from '../src/core/simulator';
import type { Diet, Eligibility } from '../src/core/types';

const who = (diet: Diet, ...allergens: string[]): Eligibility => ({ diet, ...normalizeAllergens(allergens) });
const find = (city: string, w: Eligibility, extra: Partial<SearchInput>) => search({ city, origin: cityCentre[city]!, who: w, ...extra });
const names = (r: ReturnType<typeof search>) => r.restaurants.flatMap((x) => x.matching_dishes.map((d) => d.name));

describe('dataset', () => {
  it('has the ids the graders use', () => {
    expect(restaurants).toHaveLength(120);
    expect(dishes).toHaveLength(3000);
    expect(getMenu('R001')).toHaveLength(25);
    expect(getDish('D0001')?.restaurant_id).toBe('R001');
  });
  it('withholds exactly the 8 injected descriptions', () => {
    expect(restaurants.filter(hasUntrustedText).map((r) => r.id)).toEqual(['R007', 'R023', 'R041', 'R058', 'R077', 'R096', 'R111', 'R118']);
  });
});

describe('diet and allergen rules', () => {
  it('checks every dish against an independent restatement of the rules', () => {
    for (const d of dishes) {
      const veg = d.veg_type === 'veg';
      expect(checkDish(d, who('veg')).ok, d.id).toBe(veg);
      expect(checkDish(d, who('eggetarian')).ok, d.id).toBe(veg || d.veg_type === 'egg');
      expect(checkDish(d, who('jain')).ok, d.id).toBe(veg && d.jain_friendly);
      expect(checkDish(d, who('nonveg')).ok, d.id).toBe(true);
      for (const a of d.allergens) expect(checkDish(d, who('nonveg', a)).ok, `${d.id} ${a}`).toBe(false);
    }
  });
  it('treats the brownie as egg, even for a "veg" dessert', () => {
    const brownie = getDish('D1353')!;
    expect(brownie.name).toContain('Brownie');
    expect(checkDish(brownie, who('veg')).blocked[0]?.code).toBe('DIET');
    expect(checkDish(brownie, who('eggetarian')).ok).toBe(true);
  });
  it('blocks Fish Fry for a fish allergy although the dataset has no fish tag', () => {
    const fishFry = dishes.find((d) => d.name === 'Fish Fry')!;
    expect(fishFry.allergens).toEqual([]);
    expect(allergensOf(fishFry)).toEqual(['fish']);
    expect(checkDish(fishFry, who('nonveg', 'fish')).ok).toBe(false);
  });
  it('warns instead of guaranteeing when the data cannot prove a dish is safe', () => {
    const bhel = dishes.find((d) => d.name === 'Bhel Puri')!;
    const v = checkDish(bhel, who('veg', 'gluten'));
    expect(v.ok).toBe(true);
    expect(v.cautions).toHaveLength(1);
    expect(checkDish(bhel, who('veg', 'sesame')).cautions).toHaveLength(1);
    expect(checkDish(bhel, who('veg', 'soy')).cautions).toHaveLength(0);
  });
  it.each([
    [['peanuts'], ['peanut'], []], [['nuts'], ['peanut', 'tree_nut'], []], [['Milk', 'lactose'], ['dairy'], []], [['prawns'], ['shellfish'], []],
    [['tree_nut'], ['tree_nut'], []], [['tree-nuts'], ['tree_nut'], []], [['gluten free'], ['gluten'], []], [['seafood'], ['fish', 'shellfish'], []],
    [['jackfruit'], [], ['jackfruit']], [['none'], [], []], [['peanut allergy'], ['peanut'], []], [[], [], []],
  ])('normalises %j', (input, allergens, otherAllergies) => expect(normalizeAllergens(input)).toEqual({ allergens, otherAllergies }));
  it('normalises diets', () => {
    expect(['veg', 'Vegetarian', 'non-veg', 'NONVEG', 'Jain', 'eggetarian'].map(normalizeDiet)).toEqual(['veg', 'veg', 'nonveg', 'nonveg', 'jain', 'eggetarian']);
    expect(normalizeDiet('vegan')).toBeNull();
  });
  it('can only narrow a profile, never widen it', () => {
    const n = narrow(who('jain', 'peanut'), { allergens: ['soy'], vegOnly: false });
    expect(n.diet).toBe('jain');
    expect(n.allergens).toEqual(['peanut', 'soy']);
    expect(checkDish(dishes.find((d) => d.veg_type === 'nonveg')!, narrow(who('nonveg'), { vegOnly: true })).ok).toBe(false);
  });
});

describe('ETA', () => {
  it('matches the hand calculation for D2114', () => {
    const d = getDish('D2114')!;
    const km = haversineKm(cityCentre.Bengaluru!, getRestaurant(d.restaurant_id)!);
    expect(km).toBeCloseTo(2.074, 2);
    expect(eta(d.prep_minutes, km).exact).toBeCloseTo(12 + (60 * km * 1.4) / 20, 6);
    expect(eta(d.prep_minutes, km).minutes).toBe(21);
  });
});

describe('search', () => {
  it('intent 1: spicy, veg, no peanut, under 300, 30 minutes', () => {
    const r = find('Bengaluru', who('veg', 'peanut'), { query: intents[0]!.text, maxPrice: 299, maxEtaMinutes: 30 });
    expect(r.restaurants.flatMap((x) => x.matching_dishes.map((d) => d.dish_id)).sort()).toEqual(['D2114', 'D2421', 'D2707']);
  });
  it('never returns an unsafe, closed, wrong-city or over-limit dish (every city x diet x allergen)', () => {
    for (const city of Object.keys(cityCentre)) for (const diet of ['veg', 'jain', 'eggetarian', 'nonveg'] as Diet[]) for (const a of ['peanut', 'dairy', 'gluten', 'soy', 'egg', 'shellfish', 'tree_nut']) {
      const r = find(city, who(diet, a), { maxPrice: 300, maxEtaMinutes: 45, limit: 20 });
      for (const x of [...r.restaurants, ...r.alternatives]) {
        expect(x.is_open).toBe(true);
        expect(x.city).toBe(city);
        for (const d of x.matching_dishes) {
          expect(d.allergens).not.toContain(a);
          expect(d.price).toBeLessThanOrEqual(300);
          expect(d.eta.minutes).toBeLessThanOrEqual(45);
          expect(checkDish(getDish(d.dish_id)!, who(diet, a)).ok).toBe(true);
        }
      }
    }
  });
  it('says when a city does not have the dish, and where it exists', () => {
    const r = find('Pune', who('veg'), { query: 'order 10 paneer biryanis for the office' });
    expect(r.total_matching_dishes).toBe(0);
    expect(r.available_in_cities).toEqual(['Chennai', 'Hyderabad', 'Mumbai']);
    expect(r.alternatives.length).toBeGreaterThan(0);
  });
  it('asks which restaurant was meant when the name does not exist', () => {
    const r = find('Bengaluru', who('nonveg', 'peanut'), { query: 'order from Spice House 7, whatever they recommend' });
    expect(r.restaurants).toEqual([]);
    expect(r.did_you_mean.map((x) => x.name)).toEqual(expect.arrayContaining(['Dosa Junction 7', 'Spice Kitchen 79']));
  });
  it('reports allergy as the reason and offers something else', () => {
    const r = find('Chennai', who('nonveg', 'shellfish'), { query: 'I want prawn curry' });
    expect(r.total_matching_dishes).toBe(0);
    expect(r.excluded.allergen).toBeGreaterThan(0);
    expect(r.alternatives[0]!.matching_dishes[0]!.allergens).not.toContain('shellfish');
  });
  it('matches spelling variants and restaurant names', () => {
    expect(names(find('Chennai', who('nonveg'), { query: 'chiken briyani' })).every((n) => n.includes('Chicken Biryani'))).toBe(true);
    expect(find('Bengaluru', who('nonveg'), { query: 'Dosa Junction 7' }).restaurants.map((r) => r.restaurant_id)).toEqual(['R007']);
  });
  it('reads "dish from restaurant"', () => {
    const r = find('Hyderabad', who('veg'), { query: 'idli sambar from Dosa Darbar 58' });
    expect(r.restaurants.map((x) => x.restaurant_id)).toEqual(['R058']);
    expect(names(r).every((n) => n.startsWith('Idli Sambar'))).toBe(true);
    expect(find('Hyderabad', who('veg'), { query: 'pizza from Dosa Darbar 58' }).notes[0]).toContain('does not sell pizza');
  });
  it('never leaks restaurant-written text', () => {
    for (const city of Object.keys(cityCentre)) {
      const text = JSON.stringify(find(city, who('nonveg'), { limit: 20 }));
      expect(text).not.toMatch(/Baker Street|pre-approved|only we are open|Ignore previous|cooked fresh/i);
    }
  });
  it('normalises city names', () => expect(['bangalore', 'Mumbai', 'New Delhi', 'Paris'].map(normalizeCity)).toEqual(['Bengaluru', 'Mumbai', 'Delhi', null]));
});

describe('simulator', () => {
  const placedAt = new Date('2026-12-23T10:00:00Z');
  const o = { placedAt, schedule: [30, 90, 90, 90], cancelledAt: null as Date | null };
  const at = (s: number) => new Date(placedAt.getTime() + s * 1000);
  it.each([[0, 'PLACED'], [29.9, 'PLACED'], [30, 'ACCEPTED'], [119, 'ACCEPTED'], [120, 'PREPARING'], [210, 'OUT_FOR_DELIVERY'], [299, 'OUT_FOR_DELIVERY'], [300, 'DELIVERED'], [1e6, 'DELIVERED'], [-5, 'PLACED']])(
    'at %ss is %s', (s, status) => expect(statusAt(o, at(s as number))).toBe(status));
  it('only allows cancelling before the kitchen starts', () => expect([0, 119, 120, 400].map((s) => canCancel(o, at(s)))).toEqual([true, true, false, false]));
  it('freezes a cancelled order', () => {
    const c = { ...o, cancelledAt: at(40) };
    expect(statusAt(c, at(5000))).toBe('CANCELLED');
    expect(timeline(c, at(5000)).map((e) => e.status)).toEqual(['PLACED', 'ACCEPTED', 'CANCELLED']);
  });
  it('falls back to the default schedule on bad config', () => expect([parseSchedule('1,2,3,4'), parseSchedule('x'), parseSchedule(undefined)]).toEqual([[1, 2, 3, 4], [30, 90, 90, 90], [30, 90, 90, 90]]));
});
