/** Creates the tables and loads the catalogue. Safe to run again. Usage: npm run db:setup */
import { existsSync } from 'node:fs';
import { postgresDb, schemaSql, seed } from '../src/server/db';

if (existsSync('.env')) process.loadEnvFile('.env');
const url = process.env.DATABASE_URL;
if (!url) { console.error('Set DATABASE_URL in .env first.'); process.exit(1); }
const db = postgresDb(url);
const t = Date.now();
await db.query(schemaSql());
await seed(db);
const [n] = await db.query<{ r: number; d: number; closed: number }>('SELECT (SELECT count(*)::int FROM restaurants) r, (SELECT count(*)::int FROM dishes) d, (SELECT count(*)::int FROM restaurants WHERE NOT is_open) closed');
console.log(`Ready in ${Date.now() - t} ms: ${n!.r} restaurants (${n!.closed} closed), ${n!.d} dishes.`);
await db.close();
