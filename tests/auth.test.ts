import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { asSystem } from '../src/lib/db';
import { AuthError, createSessionToken, login, readSessionToken, signup } from '../src/lib/auth';
import { pool } from './helpers';

const secret = 'a-test-secret-that-is-long-enough-1234';
const email = () => `user-${randomUUID()}@test.dev`;

describe('accounts and sessions', () => {
  it('creates a company with its first user and signs in', async () => {
    const e = email();
    const created = await signup(pool(), { company: 'Acme', email: e, password: 'long-enough-password' }, 4);
    const signedIn = await login(pool(), e.toUpperCase(), 'long-enough-password');
    expect(signedIn).toEqual(created);
  });

  it('rejects a wrong password, an unknown email and a duplicate account', async () => {
    const e = email();
    await signup(pool(), { company: 'Acme', email: e, password: 'long-enough-password' }, 4);
    await expect(login(pool(), e, 'wrong-password-here')).rejects.toMatchObject({ code: 'invalid' });
    await expect(login(pool(), email(), 'whatever-password')).rejects.toMatchObject({ code: 'invalid' });
    await expect(signup(pool(), { company: 'Acme 2', email: e, password: 'long-enough-password' }, 4)).rejects.toMatchObject({ code: 'exists' });
  });

  it('refuses short passwords', async () => {
    await expect(signup(pool(), { company: 'A', email: email(), password: 'short' })).rejects.toBeInstanceOf(AuthError);
  });

  it('locks the account after five wrong passwords, even for the right one', async () => {
    const e = email();
    await signup(pool(), { company: 'Acme', email: e, password: 'long-enough-password' }, 4);
    for (let i = 0; i < 5; i++) await expect(login(pool(), e, 'wrong-password-here')).rejects.toBeInstanceOf(AuthError);
    await expect(login(pool(), e, 'long-enough-password')).rejects.toMatchObject({ code: 'locked' });
    const { rows } = await asSystem(pool(), (sql) => sql.query<{ locked: boolean }>('SELECT locked_until > now() AS locked FROM users WHERE lower(email) = $1', [e]));
    expect(rows[0]!.locked).toBe(true);
  });

  it('issues signed session tokens and rejects tampered or expired ones', async () => {
    const payload = { userId: randomUUID(), tenantId: randomUUID() };
    const token = await createSessionToken(payload, secret);
    expect(await readSessionToken(token, secret)).toEqual(payload);
    expect(await readSessionToken(token, `${secret}-other`)).toBeNull();
    const [h, , s] = token.split('.');
    const forgedBody = Buffer.from(JSON.stringify({ sub: payload.userId, tid: randomUUID(), exp: 9999999999 })).toString('base64url');
    expect(await readSessionToken(`${h}.${forgedBody}.${s}`, secret)).toBeNull();
    expect(await readSessionToken(await createSessionToken(payload, secret, '-1s'), secret)).toBeNull();
  });
});
