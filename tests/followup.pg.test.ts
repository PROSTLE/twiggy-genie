/**
 * Optional coverage of the two races on real connections. Put this file under tests/.
 * TEST_DATABASE_URL must refer to a disposable test database. The helper seeds the catalogue.
 * The deterministic tests in followup.test.ts also cover both without needing separate connections.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addToCart, previewOrder, viewCart } from '../src/server/commerce';
import type { Db } from '../src/server/db';
import { testDb, user } from './helpers';

describe.skipIf(!process.env.TEST_DATABASE_URL)('simultaneous operations on the same cart', () => {
  let db: Db;
  beforeAll(async () => { db = await testDb(); });
  afterAll(async () => { await db?.close(); });

  it('preserves the allergen supplied on an add while the last existing item is removed', async () => {
    const unsafe: number[] = [];
    for (let i = 1; i <= 12; i++) {
      const id = await user(db,'veg');
      await addToCart(db,id,{dishId:'D0169'});
      const [add] = await Promise.all([
        addToCart(db,id,{dishId:'D0164',avoidAllergens:['peanut']}).then(() => 'accepted', e => e.code),
        addToCart(db,id,{dishId:'D0169',mode:'set',quantity:0}),
      ]);
      expect(['accepted','ALLERGEN_BLOCKED','CART_CHANGED']).toContain(add);
      const cart = await viewCart(db,id);
      if (add === 'accepted' || cart.items.some(i => i.allergens.includes('peanut'))) unsafe.push(i);
    }
    expect(unsafe, 'Trials that accepted a peanut dish on a request excluding peanuts').toEqual([]);
  });

  it('preserves each individual spending limit through preview creation', async () => {
    const unsafe: number[] = [];
    for (let i = 1; i <= 12; i++) {
      const id = await user(db,'veg');
      await addToCart(db,id,{dishId:'D2114'});
      const [tight] = await Promise.all([100,500].map(async maxTotal => {
        try {
          return (await previewOrder(db,id,{maxTotal})).total;
        } catch (err) {
          expect(['OVER_LIMIT','CART_CHANGED']).toContain((err as { code?: string }).code);
          return 0;
        }
      }));
      if (tight! > 100) unsafe.push(i);
    }
    expect(unsafe, 'Trials that returned an over-budget preview for the 100 rupee request').toEqual([]);
  });
});

