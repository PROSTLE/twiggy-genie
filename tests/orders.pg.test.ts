/**
 * Races need real concurrent connections, which PGlite does not have.
 * Run with TEST_DATABASE_URL pointing at a throwaway Postgres (CI does this automatically).
 */
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addToCart, listOrders, placeOrder, previewOrder } from '../src/server/commerce';
import type { Db } from '../src/server/db';
import { codeOf, testDb, user } from './helpers';

const url = process.env.TEST_DATABASE_URL;
describe.skipIf(!url)('concurrency on real Postgres', () => {
  let db: Db;
  beforeAll(async () => { process.env.DB_POOL_MAX = '20'; db = await testDb(); });
  afterAll(() => db?.close());
  const tally = (codes: string[]) => codes.reduce<Record<string, number>>((m, c) => ({ ...m, [c]: (m[c] ?? 0) + 1 }), {});

  it('40 simultaneous calls with one confirmation id make exactly one order', async () => {
    const u = await user(db, 'veg');
    await addToCart(db, u, { dishId: 'D2114' });
    const p = await previewOrder(db, u);
    const codes = await Promise.all(Array.from({ length: 40 }, () => codeOf(placeOrder(db, u, p.confirmation_id))));
    expect(tally(codes)).toEqual({ OK: 1, CONFIRMATION_ALREADY_USED: 39 });
    expect(await listOrders(db, u)).toHaveLength(1);
  });
  it('two previews of the same cart still make exactly one order', async () => {
    const u = await user(db, 'veg');
    await addToCart(db, u, { dishId: 'D2114' });
    const ids = [await previewOrder(db, u), await previewOrder(db, u)].map((p) => p.confirmation_id);
    const codes = await Promise.all(Array.from({ length: 40 }, (_, i) => codeOf(placeOrder(db, u, ids[i % 2]!))));
    expect(tally(codes).OK).toBe(1);
    expect(await listOrders(db, u)).toHaveLength(1);
  });
  it('a confirmation that expires while the call waits for a lock is refused', async () => {
    const u = await user(db, 'veg');
    await addToCart(db, u, { dishId: 'D2114' });
    const p = await previewOrder(db, u);
    await db.query(`UPDATE confirmations SET expires_at = clock_timestamp() + interval '700 milliseconds' WHERE user_id = $1`, [u]);
    const blocker = new pg.Client(url);
    await blocker.connect();
    await blocker.query('BEGIN');
    await blocker.query('SELECT 1 FROM carts WHERE user_id = $1 FOR UPDATE', [u]);
    const attempt = codeOf(placeOrder(db, u, p.confirmation_id)); // starts while still valid, then waits
    await new Promise((r) => setTimeout(r, 1200));
    await blocker.query('COMMIT');
    await blocker.end();
    expect(await attempt).toBe('CONFIRMATION_EXPIRED');
    expect(await listOrders(db, u)).toHaveLength(0);
  });
  it('a crash halfway through leaves no order and does not burn the confirmation', async () => {
    const u = await user(db, 'veg');
    await addToCart(db, u, { dishId: 'D2114' });
    const p = await previewOrder(db, u);
    const failing: Db = { ...db, tx: (fn) => db.tx((q) => fn({ query: (t, a) => (t.includes('INSERT INTO order_items') ? Promise.reject(new Error('disk full')) : q.query(t, a)) })) };
    await expect(placeOrder(failing, u, p.confirmation_id)).rejects.toThrow('disk full');
    expect(await listOrders(db, u)).toHaveLength(0);
    expect(await codeOf(placeOrder(db, u, p.confirmation_id))).toBe('OK');
  });
  it('parallel adds never lose an update', async () => {
    const u = await user(db, 'veg');
    await Promise.all(Array.from({ length: 20 }, () => addToCart(db, u, { dishId: 'D2114' })));
    expect((await previewOrder(db, u)).items[0]!.quantity).toBe(20);
  });
});
