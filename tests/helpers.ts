import { createEvalUser } from '../src/server/accounts';
import { embeddedDb, postgresDb, schemaSql, seed, type Db } from '../src/server/db';

/** Real Postgres when TEST_DATABASE_URL is set (CI, and the concurrency tests), otherwise PGlite. */
export async function testDb(): Promise<Db> {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) return embeddedDb();
  const db = postgresDb(url);
  await db.query(schemaSql());
  await seed(db);
  return db;
}
export const user = (db: Db, diet: string, allergens: string[] = [], city = 'Bengaluru', budget?: number) =>
  createEvalUser(db, { diet, allergens, city, budget }).then((u) => u.userId);
export const codeOf = (p: Promise<unknown>) => p.then(() => 'OK', (e) => (e as { code?: string }).code ?? String(e));
