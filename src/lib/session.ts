import 'server-only';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { createSessionToken, readSessionToken, type SessionPayload } from './auth';

const COOKIE = 'session';

function secret(): string {
  const s = process.env.SESSION_SECRET;
  if (!s || s.length < 32) throw new Error('SESSION_SECRET must be set to at least 32 characters');
  return s;
}

export async function startSession(payload: SessionPayload): Promise<void> {
  const token = await createSessionToken(payload, secret());
  (await cookies()).set(COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: 60 * 60 * 24 * 7,
  });
}

export async function endSession(): Promise<void> {
  (await cookies()).delete(COOKIE);
}

export async function currentSession(): Promise<SessionPayload | null> {
  const token = (await cookies()).get(COOKIE)?.value;
  return token ? readSessionToken(token, secret()) : null;
}

export async function requireSession(): Promise<SessionPayload> {
  const session = await currentSession();
  if (!session) redirect('/login');
  return session;
}
