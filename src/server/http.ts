/** Shared request plumbing: who is calling, are they allowed to, and one error format. */
import { Refusal, type RefusalCode } from '../core/errors';
import { rateLimit, sessionUser, SESSION_DAYS, tokenUser } from './accounts';
import { getDb, type Db } from './db';
import { mcpHandler } from './mcp';

const STATUS: Partial<Record<RefusalCode, number>> = {
  UNAUTHORIZED: 401, RATE_LIMITED: 429, INVALID_INPUT: 400, INVALID_QUANTITY: 400,
  DISH_NOT_FOUND: 404, RESTAURANT_NOT_FOUND: 404, ORDER_NOT_FOUND: 404, CONFIRMATION_NOT_FOUND: 404,
};
export const json = (data: unknown, status = 200, headers: HeadersInit = {}) =>
  Response.json(data, { status, headers: { 'cache-control': 'no-store', ...headers } });

export function errorResponse(e: unknown): Response {
  if (e instanceof Refusal) return json({ error: { code: e.code, message: e.message, ...e.details } }, STATUS[e.code] ?? 409);
  console.error('[api] unexpected error', e);
  return json({ error: { code: 'INTERNAL', message: 'Something went wrong on our side. Nothing was changed.' } }, 500);
}

// ---------------------------------------------------------------- cookies

const secure = process.env.NODE_ENV === 'production' && process.env.INSECURE_COOKIES !== '1';
/** The __Host- prefix makes browsers refuse the cookie unless it is Secure, host-only and Path=/. */
const COOKIE = secure ? '__Host-twiggy' : 'twiggy';
export const sessionCookie = (token: string) =>
  `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${token ? SESSION_DAYS * 86_400 : 0}${secure ? '; Secure' : ''}`;
export function readSession(req: Request): string | undefined {
  for (const part of (req.headers.get('cookie') ?? '').split(';')) {
    const [name, ...value] = part.trim().split('=');
    if (name === COOKIE) return value.join('=');
  }
  return undefined;
}

// ---------------------------------------------------------------- identity

/** On Vercel this header is set by the platform and cannot be spoofed by the client. */
export const clientIp = (req: Request) => (req.headers.get('x-vercel-forwarded-for') ?? req.headers.get('x-forwarded-for') ?? 'local').split(',')[0]!.trim();
export const bearer = (req: Request) => req.headers.get('authorization')?.match(/^Bearer +(\S+)$/i)?.[1];

export async function currentUser(db: Db, req: Request): Promise<string | null> {
  const token = bearer(req);
  if (token) return (await tokenUser(db, token))?.userId ?? null;
  return sessionUser(db, readSession(req));
}
/** Cookies are sent automatically, so a write must also prove it came from our own pages. */
function assertSameOrigin(req: Request) {
  if (['GET', 'HEAD'].includes(req.method) || bearer(req)) return;
  const origin = req.headers.get('origin');
  if (origin && new URL(origin).host !== (req.headers.get('x-forwarded-host') ?? req.headers.get('host'))) throw new Refusal('UNAUTHORIZED', 'Cross-site request refused');
}

const MAX_BODY = 32 * 1024;
export async function readJson(req: Request): Promise<Record<string, unknown>> {
  const text = await req.text();
  if (text.length > MAX_BODY) throw new Refusal('INVALID_INPUT', 'Request body is too large');
  try {
    const body: unknown = text ? JSON.parse(text) : {};
    if (body && typeof body === 'object' && !Array.isArray(body)) return body as Record<string, unknown>;
  } catch { /* fall through */ }
  throw new Refusal('INVALID_INPUT', 'Send a JSON object');
}

export interface Ctx {
  db: Db;
  req: Request;
  params: Record<string, string>;
}
type NextArgs = { params: Promise<Record<string, string>> };

export const publicRoute = (fn: (c: Ctx) => Promise<Response>) => async (req: Request, args?: NextArgs) => {
  try {
    assertSameOrigin(req);
    return await fn({ db: await getDb(), req, params: (await args?.params) ?? {} });
  } catch (e) {
    return errorResponse(e);
  }
};
export const userRoute = (fn: (c: Ctx & { userId: string }) => Promise<Response>) =>
  publicRoute(async (c) => {
    const userId = await currentUser(c.db, c.req);
    if (!userId) throw new Refusal('UNAUTHORIZED', 'Log in first');
    return fn({ ...c, userId });
  });

export const limitByIp = (c: Ctx, action: string, max: number, windowSeconds: number) => rateLimit(c.db, `${action}:${clientIp(c.req)}`, max, windowSeconds);

// ---------------------------------------------------------------- MCP endpoint

const CORS = {
  'access-control-allow-methods': 'POST, GET, DELETE, OPTIONS',
  'access-control-allow-headers': 'authorization, content-type, accept, mcp-protocol-version, mcp-session-id, mcp-method, mcp-name, last-event-id',
  'access-control-expose-headers': 'mcp-session-id, www-authenticate',
  'access-control-max-age': '86400',
};
/** The spec asks servers to reject unexpected browser origins. No Origin header means a normal (non-browser) client. */
function originAllowed(req: Request): boolean {
  const origin = req.headers.get('origin');
  if (!origin) return true;
  try {
    const { host, hostname } = new URL(origin);
    if (hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]') return true; // MCP Inspector
    if (host === (req.headers.get('x-forwarded-host') ?? req.headers.get('host'))) return true;
    return (process.env.MCP_ALLOWED_ORIGINS ?? 'https://claude.ai,https://chatgpt.com').split(',').map((s) => s.trim()).includes(origin);
  } catch {
    return false;
  }
}

/** Per-token burst guard. In memory on purpose: one instance shielding itself, with no database round trip per tool call. */
const bursts = new Map<string, { start: number; count: number }>();
function tooFast(userId: string, max = 300): boolean {
  const now = Date.now();
  const b = bursts.get(userId);
  if (!b || now - b.start > 60_000) {
    if (bursts.size > 5000) bursts.clear();
    bursts.set(userId, { start: now, count: 1 });
    return false;
  }
  return ++b.count > max;
}

let cached: { db: Db; handler: ReturnType<typeof mcpHandler> } | undefined;
export async function handleMcp(req: Request, db?: Db): Promise<Response> {
  if (!originAllowed(req)) return json({ error: 'Origin not allowed' }, 403);
  const origin = req.headers.get('origin');
  const cors = origin ? { ...CORS, 'access-control-allow-origin': origin, vary: 'origin' } : undefined;
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  try {
    db ??= await getDb();
    const token = bearer(req);
    const who = token ? await tokenUser(db, token) : null;
    if (!who) {
      const why = token ? 'The access token is unknown, expired or revoked' : 'Missing Authorization header';
      return json(
        { error: 'invalid_token', error_description: `${why}. Get a test token from POST /api/eval/token.` }, 401,
        { ...cors, 'www-authenticate': `Bearer realm="twiggy", error="invalid_token", error_description="${why}"` },
      );
    }
    if (tooFast(who.userId)) return json({ error: 'rate_limited' }, 429, { ...cors, 'retry-after': '60' });
    if (cached?.db !== db) cached = { db, handler: mcpHandler(db) };
    const res = await cached.handler.fetch(req, {
      authInfo: { token: token!, clientId: who.userId, scopes: [], expiresAt: Math.floor(who.expiresAt.getTime() / 1000), extra: { userId: who.userId } },
    });
    if (!cors) return res;
    const headers = new Headers(res.headers);
    for (const [k, v] of Object.entries(cors)) headers.set(k, v);
    return new Response(res.body, { status: res.status, headers });
  } catch (e) {
    return errorResponse(e);
  }
}
