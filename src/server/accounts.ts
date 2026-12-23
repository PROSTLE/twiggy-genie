/** Accounts, sessions and MCP tokens. Secrets are random 256-bit values; only their SHA-256 is stored. */
import { createHash, randomBytes } from 'node:crypto';
import { hash, verify } from '@node-rs/argon2';
import { cityCentre, CITIES, normalizeCity } from '../core/catalogue';
import { Refusal } from '../core/errors';
import { haversineKm } from '../core/eta';
import { normalizeAllergens, normalizeDiet } from '../core/guardrails';
import type { Db, Sql } from './db';

const digest = (s: string) => createHash('sha256').update(s).digest('hex');
const newSecret = (prefix: string) => `${prefix}_${randomBytes(32).toString('base64url')}`;
/** OWASP Password Storage Cheat Sheet: Argon2id, 19 MiB, 2 iterations, 1 lane. */
const ARGON = { memoryCost: 19_456, timeCost: 2, parallelism: 1 };
export const MIN_PASSWORD = 12;
export const SESSION_DAYS = 30;

const bad = (message: string) => new Refusal('INVALID_INPUT', message);

export interface ProfileInput {
  name?: unknown;
  diet?: unknown;
  allergens?: unknown;
  city?: unknown;
  address?: unknown;
  lat?: unknown;
  lng?: unknown;
  budget?: unknown;
}
/** Turns untrusted input into a profile, or says exactly what is wrong with it. */
export function parseProfile(input: ProfileInput) {
  const diet = normalizeDiet(input.diet);
  if (!diet) throw bad('diet must be one of: veg, eggetarian, jain, nonveg');
  const city = normalizeCity(input.city);
  if (!city) throw bad(`city must be one of: ${CITIES.join(', ')}`);
  let budget: number | null = null;
  if (input.budget !== undefined && input.budget !== null && input.budget !== '') {
    budget = Math.floor(Number(input.budget));
    if (!Number.isFinite(budget) || budget < 1 || budget > 1_000_000) throw bad('budget must be a positive number of rupees');
  }
  const { allergens, otherAllergies } = normalizeAllergens(input.allergens);
  const centre = cityCentre[city]!;
  let at = { ...centre, exact: false };
  if (input.lat !== undefined && input.lat !== null && input.lng !== undefined && input.lng !== null) {
    const point = { lat: Number(input.lat), lng: Number(input.lng) };
    if (!Number.isFinite(point.lat) || !Number.isFinite(point.lng) || Math.abs(point.lat) > 90 || Math.abs(point.lng) > 180) throw bad('lat and lng must be valid coordinates');
    if (haversineKm(centre, point) > 40) throw bad(`That location is not in ${city}`);
    at = { ...point, exact: true };
  }
  const text = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');
  return { name: text(input.name, 60) || 'Guest', diet, allergens, otherAllergies, city, address: text(input.address, 200) || null, ...at, budget };
}

async function insertUser(q: Sql, kind: 'web' | 'guest' | 'eval', profile: ReturnType<typeof parseProfile>, login?: { email: string; passwordHash: string }) {
  const [u] = await q.query<{ id: string }>('INSERT INTO users (kind, email, password_hash) VALUES ($1,$2,$3) RETURNING id', [kind, login?.email ?? null, login?.passwordHash ?? null]);
  await q.query(
    `INSERT INTO profiles (user_id, name, diet, allergens, other_allergies, city, address, lat, lng, location_exact, budget) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [u!.id, profile.name, profile.diet, profile.allergens, profile.otherAllergies, profile.city, profile.address, profile.lat, profile.lng, profile.exact, profile.budget],
  );
  return u!.id;
}

export function parseEmail(v: unknown): string {
  const email = typeof v === 'string' ? v.trim().toLowerCase() : '';
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw bad('Enter a valid email address');
  return email;
}
export async function signUp(db: Db, input: ProfileInput & { email?: unknown; password?: unknown }) {
  const email = parseEmail(input.email);
  const password = typeof input.password === 'string' ? input.password : '';
  if (password.length < MIN_PASSWORD) throw bad(`Use a password of at least ${MIN_PASSWORD} characters`);
  if (password.length > 128) throw bad('Use a password of at most 128 characters');
  const profile = parseProfile(input);
  const passwordHash = await hash(password, ARGON);
  try {
    return await db.tx((q) => insertUser(q, 'web', profile, { email, passwordHash }));
  } catch (e) {
    if ((e as { code?: string }).code === '23505') throw bad('That email already has an account. Log in instead.');
    throw e;
  }
}
let decoy: Promise<string> | undefined;
export async function logIn(db: Sql, emailInput: unknown, passwordInput: unknown): Promise<string> {
  const email = typeof emailInput === 'string' ? emailInput.trim().toLowerCase() : '';
  const password = typeof passwordInput === 'string' ? passwordInput.slice(0, 128) : '';
  const [u] = await db.query<{ id: string; password_hash: string }>(`SELECT id, password_hash FROM users WHERE email = $1 AND kind = 'web'`, [email]);
  // Hash even when the account does not exist, so response time does not reveal which emails do.
  const stored = u?.password_hash ?? (await (decoy ??= hash(randomBytes(16).toString('hex'), ARGON)));
  const ok = await verify(stored, password).catch(() => false);
  if (!u || !ok) throw new Refusal('UNAUTHORIZED', 'Wrong email or password');
  return u.id;
}
export const createGuest = (db: Db, input: ProfileInput) => db.tx((q) => insertUser(q, 'guest', parseProfile(input)));

/** POST /api/eval/token: a fresh, isolated user and a bearer token for it. */
export async function createEvalUser(db: Db, input: ProfileInput) {
  const profile = parseProfile({ name: 'Eval user', ...input, city: input.city ?? 'Bengaluru' });
  const userId = await db.tx((q) => insertUser(q, 'eval', profile));
  return { userId, token: await issueToken(db, userId, 'eval', 60 * 24 * 60) };
}

export async function updateProfile(db: Sql, userId: string, input: ProfileInput) {
  const p = parseProfile(input);
  await db.query(
    `UPDATE profiles SET name=$2, diet=$3, allergens=$4, other_allergies=$5, city=$6, address=$7, lat=$8, lng=$9, location_exact=$10, budget=$11, version = version + 1 WHERE user_id=$1`,
    [userId, p.name, p.diet, p.allergens, p.otherAllergies, p.city, p.address, p.lat, p.lng, p.exact, p.budget],
  );
}

// ---------------------------------------------------------------- browser sessions

export async function createSession(db: Sql, userId: string) {
  const token = newSecret('ses');
  await db.query('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1,$2, now() + make_interval(days => $3))', [digest(token), userId, SESSION_DAYS]);
  await db.query('DELETE FROM sessions WHERE user_id = $1 AND expires_at < now()', [userId]);
  return token;
}
export async function sessionUser(db: Sql, token: string | undefined): Promise<string | null> {
  if (!token) return null;
  const [s] = await db.query<{ user_id: string }>('SELECT user_id FROM sessions WHERE token_hash = $1 AND expires_at > now()', [digest(token)]);
  return s?.user_id ?? null;
}
export const endSession = (db: Sql, token: string) => db.query('DELETE FROM sessions WHERE token_hash = $1', [digest(token)]);

// ---------------------------------------------------------------- MCP bearer tokens

export async function issueToken(db: Sql, userId: string, label: string, minutes: number) {
  const token = newSecret('twg');
  await db.query('INSERT INTO api_tokens (token_hash, user_id, label, expires_at) VALUES ($1,$2,$3, now() + make_interval(mins => $4))', [digest(token), userId, label.slice(0, 60), minutes]);
  return token;
}
export async function tokenUser(db: Sql, token: string): Promise<{ userId: string; expiresAt: Date } | null> {
  if (!/^twg_[\w-]{43}$/.test(token)) return null;
  const [t] = await db.query<{ user_id: string; expires_at: Date }>('SELECT user_id, expires_at FROM api_tokens WHERE token_hash = $1 AND revoked_at IS NULL AND expires_at > now()', [digest(token)]);
  return t ? { userId: t.user_id, expiresAt: new Date(t.expires_at) } : null;
}
export const listTokens = (db: Sql, userId: string) =>
  db.query<{ id: string; label: string; created_at: Date; expires_at: Date }>(
    `SELECT id, label, created_at, expires_at FROM api_tokens WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > now() AND label <> 'genie' ORDER BY created_at DESC`, [userId]);
export const revokeToken = (db: Sql, userId: string, id: string) => db.query('UPDATE api_tokens SET revoked_at = now() WHERE id = $1 AND user_id = $2', [id, userId]);

// ---------------------------------------------------------------- rate limits (shared by every server instance)

export async function rateLimit(db: Sql, key: string, max: number, windowSeconds: number) {
  const [r] = await db.query<{ count: number }>(
    `INSERT INTO rate_limits (key, window_start, count) VALUES ($1, to_timestamp(floor(extract(epoch FROM now()) / $2) * $2), 1)
     ON CONFLICT (key, window_start) DO UPDATE SET count = rate_limits.count + 1 RETURNING count`,
    [key, windowSeconds],
  );
  if (r!.count > max) throw new Refusal('RATE_LIMITED', 'Too many requests. Wait a little and try again.');
  if (Math.random() < 0.01) await db.query(`DELETE FROM rate_limits WHERE window_start < now() - interval '2 days'`);
}
