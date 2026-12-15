import { describe, expect, it } from 'vitest';
import { withTenant, asSystem } from '../src/lib/db';
import { planMethods, remember } from '../src/engine/memory';
import type { Attempt } from '../src/engine/ladder';
import { newTenant, pool } from './helpers';

const fail = (method: Attempt['method'], reason: Attempt['reason'] = 'empty_shell'): Attempt => ({ method, ok: false, reason, costUsd: 0.001, ms: 5 });
const ok = (method: Attempt['method']): Attempt => ({ method, ok: true, costUsd: 0.001, ms: 5 });

describe('domain memory', () => {
  it('skips a method after it failed twice in a row on that domain', async () => {
    const t = await newTenant();
    for (let i = 0; i < 2; i++) await withTenant(pool(), t, (sql) => remember(sql, t, 'js.test', [fail('http'), ok('browser')]));
    const plan = await withTenant(pool(), t, (sql) => planMethods(sql, 'js.test'));
    expect(plan.methods).toEqual(['feed', 'browser']);
    expect(plan.skipped).toEqual(['http']);
  });

  it('puts a domain on cooldown when everything tried there keeps failing', async () => {
    const t = await newTenant();
    for (let i = 0; i < 2; i++) await withTenant(pool(), t, (sql) => remember(sql, t, 'blocked.test', [fail('http', 'blocked'), fail('browser', 'blocked')]));
    const plan = await withTenant(pool(), t, (sql) => planMethods(sql, 'blocked.test'));
    expect(plan.methods).toEqual([]);
    expect(plan.cooldownUntil).toBeInstanceOf(Date);
    expect(plan.lastError).toMatch(/^blocked/);
  });

  it('forgets failures after the retest window, because sites change', async () => {
    const t = await newTenant();
    for (let i = 0; i < 2; i++) await withTenant(pool(), t, (sql) => remember(sql, t, 'old.test', [fail('http')]));
    await asSystem(pool(), (sql) => sql.query("UPDATE domain_memory SET updated_at = now() - interval '25 hours' WHERE tenant_id = $1", [t]));
    const plan = await withTenant(pool(), t, (sql) => planMethods(sql, 'old.test'));
    expect(plan.methods).toEqual(['http', 'feed', 'browser']);
  });

  it('does not count a step that discovered a cheaper JSON source as a failure', async () => {
    const t = await newTenant();
    for (let i = 0; i < 3; i++) await withTenant(pool(), t, (sql) => remember(sql, t, 'shell.test', [{ ...fail('http'), discovery: true }, ok('feed')]));
    const plan = await withTenant(pool(), t, (sql) => planMethods(sql, 'shell.test'));
    expect(plan.methods).toContain('http');
  });

  it('keeps each customer\'s memory separate', async () => {
    const a = await newTenant();
    const b = await newTenant();
    for (let i = 0; i < 2; i++) await withTenant(pool(), a, (sql) => remember(sql, a, 'shared.test', [fail('http'), fail('browser')]));
    const planB = await withTenant(pool(), b, (sql) => planMethods(sql, 'shared.test'));
    expect(planB.methods).toEqual(['http', 'feed', 'browser']);
  });
});
