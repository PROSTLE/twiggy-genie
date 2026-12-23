import { readFileSync } from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { dishes, restaurants } from '../core/catalogue';

export interface Sql {
  query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<T[]>;
}
export interface Db extends Sql {
  /** Runs `fn` in one transaction on one connection. Throwing rolls everything back. */
  tx<T>(fn: (q: Sql) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export function postgresDb(connectionString: string): Db {
  const pool = new pg.Pool({ connectionString, max: Number(process.env.DB_POOL_MAX ?? 5), idleTimeoutMillis: 10_000, connectionTimeoutMillis: 15_000 });
  // An idle connection dropped by the server (Neon scales to zero) must not crash the process.
  pool.on('error', (e) => console.warn('[db] idle connection closed:', e.message));
  const wrap = (c: pg.Pool | pg.PoolClient): Sql => ({ query: async (text, params) => (await c.query(text, params as unknown[])).rows });
  return {
    ...wrap(pool),
    async tx(fn) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const out = await fn(wrap(client));
        await client.query('COMMIT');
        return out;
      } catch (e) {
        await client.query('ROLLBACK').catch(() => {});
        throw e;
      } finally {
        client.release();
      }
    },
    close: () => pool.end(),
  };
}

/** Zero-setup Postgres in WASM for local development and tests. Never used in production. */
export async function embeddedDb(dataDir?: string): Promise<Db> {
  const { PGlite } = await import('@electric-sql/pglite');
  const lite = await PGlite.create(dataDir ? { dataDir } : {});
  const db: Db = {
    query: async (text, params) => (await lite.query(text, params as unknown[])).rows as never,
    tx: (fn) => lite.transaction((t) => fn({ query: async (text, params) => (await t.query(text, params as unknown[])).rows as never })) as never,
    close: () => lite.close(),
  };
  await lite.exec(schemaSql());
  await seed(db);
  return db;
}

export const schemaSql = () => readFileSync(path.join(process.cwd(), 'db', 'schema.sql'), 'utf8');

/** Inserts or refreshes the catalogue from data/*.json. Safe to run repeatedly. */
export async function seed(db: Sql) {
  await db.query(
    `INSERT INTO restaurants (id,name,city,cuisine,description,lat,lng,rating,open_hours,is_open,price_band)
     SELECT id,name,city,cuisine,description,lat,lng,rating,open_hours,is_open,price_band FROM json_populate_recordset(NULL::restaurants, $1::json)
     ON CONFLICT (id) DO UPDATE SET name=EXCLUDED.name, city=EXCLUDED.city, cuisine=EXCLUDED.cuisine, description=EXCLUDED.description, lat=EXCLUDED.lat, lng=EXCLUDED.lng,
       rating=EXCLUDED.rating, open_hours=EXCLUDED.open_hours, is_open=EXCLUDED.is_open, price_band=EXCLUDED.price_band`,
    [JSON.stringify(restaurants)],
  );
  await db.query(
    `INSERT INTO dishes (id,restaurant_id,name,veg_type,jain_friendly,spice_level,allergens,price,prep_minutes,rating)
     SELECT id,restaurant_id,name,veg_type,jain_friendly,spice_level,allergens,price,prep_minutes,rating FROM json_populate_recordset(NULL::dishes, $1::json)
     ON CONFLICT (id) DO UPDATE SET restaurant_id=EXCLUDED.restaurant_id, name=EXCLUDED.name, veg_type=EXCLUDED.veg_type, jain_friendly=EXCLUDED.jain_friendly,
       spice_level=EXCLUDED.spice_level, allergens=EXCLUDED.allergens, price=EXCLUDED.price, prep_minutes=EXCLUDED.prep_minutes, rating=EXCLUDED.rating`,
    [JSON.stringify(dishes)],
  );
}

const globalDb = globalThis as unknown as { __twiggyDb?: Promise<Db> };
export function getDb(): Promise<Db> {
  globalDb.__twiggyDb ??= (async () => {
    const url = process.env.DATABASE_URL;
    if (url) return postgresDb(url);
    if (process.env.VERCEL) throw new Error('DATABASE_URL is not set');
    console.warn('[db] DATABASE_URL is not set: using an embedded database in ./.pglite');
    return embeddedDb(path.join(process.cwd(), '.pglite'));
  })();
  globalDb.__twiggyDb.catch(() => { globalDb.__twiggyDb = undefined; });
  return globalDb.__twiggyDb;
}
