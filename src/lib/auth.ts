import bcrypt from 'bcryptjs';
import { SignJWT, jwtVerify } from 'jose';
import type pg from 'pg';
import { asSystem } from './db';

export interface SessionPayload {
  userId: string;
  tenantId: string;
}

export class AuthError extends Error {
  constructor(message: string, readonly code: 'invalid' | 'locked' | 'exists' | 'weak') {
    super(message);
    this.name = 'AuthError';
  }
}

const MAX_FAILED = 5;
const LOCK_MINUTES = 15;
// Compared against when the email is unknown, so a wrong email takes as long as a wrong password.
const DUMMY_HASH = '$2b$11$GuwuX/KWD2nUSc5b7oHiGetgeSNcTvI1m2Lz42EhLvxGFKWtSbJWu';

export async function hashPassword(password: string, rounds = 11): Promise<string> {
  if (password.length < 10) throw new AuthError('Use at least 10 characters', 'weak');
  return bcrypt.hash(password, rounds);
}

/** Creates the company (tenant) and its first user in one transaction. */
export async function signup(pool: pg.Pool, input: { company: string; email: string; password: string }, rounds?: number): Promise<SessionPayload> {
  const hash = await hashPassword(input.password, rounds);
  try {
    return await asSystem(pool, async (sql) => {
      const t = await sql.query<{ id: string }>('INSERT INTO tenants (name) VALUES ($1) RETURNING id', [input.company.trim() || 'My company']);
      const tenantId = t.rows[0]!.id;
      const u = await sql.query<{ id: string }>('INSERT INTO users (tenant_id, email, password_hash) VALUES ($1, $2, $3) RETURNING id', [
        tenantId, input.email.trim().toLowerCase(), hash,
      ]);
      return { userId: u.rows[0]!.id, tenantId };
    });
  } catch (err) {
    if ((err as { code?: string }).code === '23505') throw new AuthError('This email is already registered', 'exists');
    throw err;
  }
}

/** Five wrong passwords lock the account for 15 minutes. */
export async function login(pool: pg.Pool, email: string, password: string): Promise<SessionPayload> {
  const user = await asSystem(pool, async (sql) => {
    const { rows } = await sql.query<{ id: string; tenant_id: string; password_hash: string; locked_until: Date | null }>(
      'SELECT id, tenant_id, password_hash, locked_until FROM users WHERE lower(email) = lower($1)',
      [email.trim()],
    );
    return rows[0];
  });

  if (!user) {
    await bcrypt.compare(password, DUMMY_HASH);
    throw new AuthError('Wrong email or password', 'invalid');
  }
  if (user.locked_until && user.locked_until > new Date()) {
    throw new AuthError('Too many attempts. Try again in a few minutes.', 'locked');
  }

  const ok = await bcrypt.compare(password, user.password_hash);
  await asSystem(pool, (sql) =>
    ok
      ? sql.query('UPDATE users SET failed_logins = 0, locked_until = NULL WHERE id = $1', [user.id])
      : sql.query(
          `UPDATE users SET failed_logins = failed_logins + 1,
             locked_until = CASE WHEN failed_logins + 1 >= $2 THEN now() + make_interval(mins => $3) ELSE NULL END
           WHERE id = $1`,
          [user.id, MAX_FAILED, LOCK_MINUTES],
        ),
  );
  if (!ok) throw new AuthError('Wrong email or password', 'invalid');
  return { userId: user.id, tenantId: user.tenant_id };
}

const key = (secret: string) => new TextEncoder().encode(secret);

export async function createSessionToken(payload: SessionPayload, secret: string, ttl = '7d'): Promise<string> {
  if (secret.length < 32) throw new Error('SESSION_SECRET must be at least 32 characters');
  return new SignJWT({ tid: payload.tenantId })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(payload.userId)
    .setIssuedAt()
    .setExpirationTime(ttl)
    .sign(key(secret));
}

/** Returns null for a missing, expired or tampered token. */
export async function readSessionToken(token: string, secret: string): Promise<SessionPayload | null> {
  try {
    const { payload } = await jwtVerify(token, key(secret), { algorithms: ['HS256'] });
    if (typeof payload.sub !== 'string' || typeof payload.tid !== 'string') return null;
    return { userId: payload.sub, tenantId: payload.tid };
  } catch {
    return null;
  }
}
