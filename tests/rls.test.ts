import { describe, expect, it, beforeAll } from 'vitest';
import { asSystem, withTenant } from '../src/lib/db';
import { encryptJson } from '../src/lib/crypto';
import { newAgent, newTenant, pool } from './helpers';

describe('row level security between customers', () => {
  let a: string, b: string, agentA: string, runA: string, resultA: string;

  beforeAll(async () => {
    a = await newTenant('Tenant A');
    b = await newTenant('Tenant B');
    agentA = await newAgent(a, ['http://example.test/']);
    await newAgent(b, ['http://example.test/']);
    [runA, resultA] = await withTenant(pool(), a, async (sql) => {
      const run = (await sql.query<{ id: string }>('INSERT INTO runs (tenant_id, agent_id) VALUES ($1, $2) RETURNING id', [a, agentA])).rows[0]!.id;
      const res = (await sql.query<{ id: string }>(
        `INSERT INTO results (tenant_id, agent_id, run_id, source_url, title, score, method, fingerprint) VALUES ($1, $2, $3, 'http://example.test/', 'A lead', 0.9, 'http', 'fp-a') RETURNING id`,
        [a, agentA, run],
      )).rows[0]!.id;
      await sql.query('INSERT INTO connected_sessions (tenant_id, domain, encrypted_state) VALUES ($1, $2, $3)', [a, 'example.test', encryptJson({ secret: 1 }, Buffer.alloc(32, 7))]);
      return [run, res];
    });
  });

  it('shows each customer only its own agents', async () => {
    const names = await withTenant(pool(), a, async (sql) => (await sql.query('SELECT tenant_id FROM agents')).rows);
    expect(names.length).toBe(1);
    expect(names.every((r) => r.tenant_id === a)).toBe(true);
  });

  it('returns nothing when another customer asks for rows by id', async () => {
    const seen = await withTenant(pool(), b, async (sql) => ({
      result: (await sql.query('SELECT 1 FROM results WHERE id = $1', [resultA])).rowCount,
      run: (await sql.query('SELECT 1 FROM runs WHERE id = $1', [runA])).rowCount,
      session: (await sql.query('SELECT 1 FROM connected_sessions WHERE tenant_id = $1', [a])).rowCount,
      tenant: (await sql.query('SELECT 1 FROM tenants WHERE id = $1', [a])).rowCount,
    }));
    expect(seen).toEqual({ result: 0, run: 0, session: 0, tenant: 0 });
  });

  it('cannot update or delete another customer\'s rows', async () => {
    const changed = await withTenant(pool(), b, async (sql) => ({
      updated: (await sql.query("UPDATE agents SET name = 'taken' WHERE id = $1", [agentA])).rowCount,
      deleted: (await sql.query('DELETE FROM results WHERE id = $1', [resultA])).rowCount,
    }));
    expect(changed).toEqual({ updated: 0, deleted: 0 });
    const name = await asSystem(pool(), async (sql) => (await sql.query<{ name: string }>('SELECT name FROM agents WHERE id = $1', [agentA])).rows[0]!.name);
    expect(name).toBe('Test agent');
  });

  it('rejects writing a row that claims to belong to another customer', async () => {
    await expect(
      withTenant(pool(), b, (sql) => sql.query("INSERT INTO agents (tenant_id, name, instruction) VALUES ($1, 'x', 'y')", [a])),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('returns no rows at all when no customer is set', async () => {
    const client = await pool().connect();
    try {
      await client.query('BEGIN');
      await client.query('SET LOCAL ROLE app_user');
      const { rowCount } = await client.query('SELECT 1 FROM agents');
      expect(rowCount).toBe(0);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it('keeps the job queue out of reach of customer requests', async () => {
    await expect(withTenant(pool(), a, (sql) => sql.query('SELECT 1 FROM jobs'))).rejects.toMatchObject({ code: '42501' });
  });

  it('refuses a malformed tenant id before touching the database', async () => {
    await expect(withTenant(pool(), "x' OR 1=1 --", async () => 1)).rejects.toThrow('Invalid tenant id');
  });
});
