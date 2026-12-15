'use server';

import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { asSystem, getPool, withTenant } from '@/src/lib/db';
import { AuthError, login, signup } from '@/src/lib/auth';
import { agentLimitReached } from '@/src/lib/billing';
import { encryptJson, stateKeyFromEnv } from '@/src/lib/crypto';
import { enqueue } from '@/src/engine/queue';
import { endSession, requireSession, startSession } from '@/src/lib/session';

const text = (form: FormData, key: string) => String(form.get(key) ?? '').trim();
const back = (path: string, message: string) => redirect(`${path}?error=${encodeURIComponent(message)}`);

export async function signupAction(form: FormData) {
  try {
    const session = await signup(getPool(), { company: text(form, 'company'), email: text(form, 'email'), password: String(form.get('password') ?? '') });
    await startSession(session);
  } catch (err) {
    if (err instanceof AuthError) back('/login', err.message);
    throw err;
  }
  redirect('/dashboard');
}

export async function loginAction(form: FormData) {
  try {
    const session = await login(getPool(), text(form, 'email'), String(form.get('password') ?? ''));
    await startSession(session);
  } catch (err) {
    if (err instanceof AuthError) back('/login', err.message);
    throw err;
  }
  redirect('/dashboard');
}

export async function logoutAction() {
  await endSession();
  redirect('/login');
}

export async function createAgentAction(form: FormData) {
  const { tenantId } = await requireSession();
  const sources = text(form, 'sources')
    .split(/\s+/)
    .filter(Boolean)
    .filter((u) => {
      try {
        return ['http:', 'https:'].includes(new URL(u).protocol);
      } catch {
        return false;
      }
    })
    .slice(0, 25);
  const keywords = text(form, 'keywords').split(',').map((k) => k.trim()).filter(Boolean);
  const locations = text(form, 'locations').split(',').map((k) => k.trim()).filter(Boolean);
  if (!text(form, 'name') || sources.length === 0 || keywords.length === 0) back('/dashboard', 'Name, at least one source URL and one keyword are required');

  const created = await withTenant(getPool(), tenantId, async (sql) => {
    const limit = await agentLimitReached(sql);
    if (limit.reached) return `Your ${limit.plan} plan allows ${limit.limit} agents. Upgrade on the billing page.`;
    await sql.query('INSERT INTO agents (tenant_id, name, instruction, sources, criteria, schedule_minutes) VALUES ($1, $2, $3, $4, $5, $6)', [
      tenantId,
      text(form, 'name'),
      text(form, 'instruction') || `Find ${keywords.join(', ')}`,
      JSON.stringify(sources),
      JSON.stringify({ keywords, locations, maxAgeDays: Number(text(form, 'maxAgeDays')) || 30 }),
      Math.max(5, Number(text(form, 'schedule')) || 60),
    ]);
    return null;
  });
  if (created) back('/dashboard', created);
  revalidatePath('/dashboard');
  redirect('/dashboard');
}

export async function runNowAction(form: FormData) {
  const { tenantId } = await requireSession();
  const agentId = text(form, 'agentId');
  // Ownership is checked through row level security before the system-only queue is touched.
  const owned = await withTenant(getPool(), tenantId, async (sql) => (await sql.query('SELECT 1 FROM agents WHERE id = $1', [agentId])).rowCount === 1);
  if (!owned) back('/dashboard', 'Agent not found');
  await asSystem(getPool(), (sql) => enqueue(sql, tenantId, agentId));
  revalidatePath('/dashboard');
  redirect('/dashboard?queued=1');
}

export async function connectSessionAction(form: FormData) {
  const { tenantId } = await requireSession();
  let domain: string;
  try {
    domain = new URL(text(form, 'site')).host;
  } catch {
    return back('/dashboard', 'Enter the site as a full URL, for example https://example.com');
  }
  const cookie = { name: text(form, 'cookieName'), value: text(form, 'cookieValue') };
  if (!cookie.name || !cookie.value) back('/dashboard', 'Cookie name and value are required');
  const state = {
    cookies: [{ ...cookie, domain: domain.split(':')[0]!, path: '/', expires: -1, httpOnly: true, secure: false, sameSite: 'Lax' as const }],
    origins: [],
  };
  await withTenant(getPool(), tenantId, (sql) =>
    sql.query(
      `INSERT INTO connected_sessions (tenant_id, domain, encrypted_state) VALUES ($1, $2, $3)
       ON CONFLICT (tenant_id, domain) DO UPDATE SET encrypted_state = EXCLUDED.encrypted_state, created_at = now()`,
      [tenantId, domain, encryptJson(state, stateKeyFromEnv())],
    ),
  );
  revalidatePath('/dashboard');
  redirect('/dashboard?connected=1');
}
