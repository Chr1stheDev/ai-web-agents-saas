import { existsSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { inject } from 'vitest';
import { asSystem, getPool, withTenant } from '../src/lib/db';

export const pool = () => getPool(inject('dbUrl'));

export async function newTenant(name = 'Test tenant', plan: 'free' | 'pro' = 'free'): Promise<string> {
  return asSystem(pool(), async (sql) => (await sql.query<{ id: string }>('INSERT INTO tenants (name, plan) VALUES ($1, $2) RETURNING id', [name, plan])).rows[0]!.id);
}

export async function newAgent(tenantId: string, sources: string[], criteria: object = { keywords: ['commercial roofing'], locations: ['Austin'], maxAgeDays: 30 }): Promise<string> {
  return withTenant(pool(), tenantId, async (sql) =>
    (await sql.query<{ id: string }>('INSERT INTO agents (tenant_id, name, instruction, sources, criteria) VALUES ($1, $2, $3, $4, $5) RETURNING id', [
      tenantId, 'Test agent', 'Find commercial roofing jobs in Austin', JSON.stringify(sources), JSON.stringify(criteria),
    ])).rows[0]!.id,
  );
}

/** The Chromium the browser tests use: CHROMIUM_PATH, or the one playwright-core installed. */
export function chromiumPath(): string | null {
  if (process.env.CHROMIUM_PATH && existsSync(process.env.CHROMIUM_PATH)) return process.env.CHROMIUM_PATH;
  try {
    const p = chromium.executablePath();
    return existsSync(p) ? p : null;
  } catch {
    return null;
  }
}

export const memberCookie = (domain = '127.0.0.1') => ({
  cookies: [{ name: 'member_session', value: 'demo-member-token', domain, path: '/', expires: -1, httpOnly: true, secure: false, sameSite: 'Lax' as const }],
  origins: [],
});
