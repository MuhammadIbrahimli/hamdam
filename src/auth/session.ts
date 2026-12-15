import { createHash, randomBytes } from 'node:crypto';
import { and, eq, gt } from 'drizzle-orm';
import { db, schema } from '../db/index.ts';
import type { User } from '../db/schema.ts';
import { verifyPassword } from './password.ts';

const SESSION_DAYS = 30;
const MAX_ATTEMPTS = 5;
const LOCK_MS = 5 * 60 * 1000;

/** The cookie holds a random token; the database keeps only its hash. */
const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

export function createSession(userId: number): { token: string; expiresAt: Date } {
  const token = randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 24 * 3600 * 1000);
  db().insert(schema.sessions).values({ id: hashToken(token), userId, expiresAt }).run();
  return { token, expiresAt };
}

export function userForSession(token: string | undefined): User | undefined {
  if (!token) return undefined;
  const row = db()
    .select({ user: schema.users })
    .from(schema.sessions)
    .innerJoin(schema.users, eq(schema.users.id, schema.sessions.userId))
    .where(and(eq(schema.sessions.id, hashToken(token)), gt(schema.sessions.expiresAt, new Date())))
    .get();
  return row?.user;
}

export function destroySession(token: string | undefined): void {
  if (token) db().delete(schema.sessions).where(eq(schema.sessions.id, hashToken(token))).run();
}

export type LoginResult = { ok: true; user: User } | { ok: false; reason: 'invalid' | 'locked' };

/** Checks email and password, locking the email for 5 minutes after 5 misses. */
export async function attemptLogin(email: string, password: string): Promise<LoginResult> {
  const key = email.trim().toLowerCase();
  const attempt = db().select().from(schema.loginAttempts).where(eq(schema.loginAttempts.key, key)).get();
  if (attempt?.lockedUntil && attempt.lockedUntil > new Date()) {
    return { ok: false, reason: 'locked' };
  }

  const user = db().select().from(schema.users).where(eq(schema.users.email, key)).get();
  if (user && (await verifyPassword(password, user.passwordHash))) {
    db().delete(schema.loginAttempts).where(eq(schema.loginAttempts.key, key)).run();
    return { ok: true, user };
  }

  const count = (attempt?.lockedUntil ? 0 : (attempt?.count ?? 0)) + 1;
  const lockedUntil = count >= MAX_ATTEMPTS ? new Date(Date.now() + LOCK_MS) : null;
  db()
    .insert(schema.loginAttempts)
    .values({ key, count, lockedUntil })
    .onConflictDoUpdate({ target: schema.loginAttempts.key, set: { count, lockedUntil } })
    .run();
  return { ok: false, reason: lockedUntil ? 'locked' : 'invalid' };
}
