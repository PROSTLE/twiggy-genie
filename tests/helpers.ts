import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { Readable } from 'node:stream';
import { handleMcp } from '../src/server/http';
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

/** The real /mcp handler on a real port. */
export async function serveMcp(db: Db) {
  const server = http.createServer(async (req, res) => {
    const request = new Request(`http://${req.headers.host}${req.url}`, {
      method: req.method, headers: req.headers as Record<string, string>, ...(req.method === 'GET' || req.method === 'HEAD' ? {} : { body: Readable.toWeb(req) as ReadableStream, duplex: 'half' }),
    } as RequestInit);
    const r = await handleMcp(request, db);
    res.writeHead(r.status, Object.fromEntries(r.headers));
    if (r.body) Readable.fromWeb(r.body as never).pipe(res); else res.end();
  }).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`, close: () => { server.closeAllConnections(); server.close(); } };
}
