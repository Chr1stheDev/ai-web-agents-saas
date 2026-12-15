import { describe, expect, it } from 'vitest';
import { asSystem, withTenant } from '../src/lib/db';
import { claim, enqueue, fail, requeueStale, scheduleDue } from '../src/engine/queue';
import { newAgent, newTenant, pool } from './helpers';

describe('job queue', () => {
  it('keeps at most one queued or running job per agent', async () => {
    const t = await newTenant();
    const agent = await newAgent(t, ['http://example.test/']);
    const first = await asSystem(pool(), (sql) => enqueue(sql, t, agent));
    const second = await asSystem(pool(), (sql) => enqueue(sql, t, agent));
    expect([first, second]).toEqual([true, false]);
  });

  it('never hands the same job to two workers', async () => {
    const t = await newTenant();
    await asSystem(pool(), (sql) => sql.query("UPDATE jobs SET status = 'done' WHERE status IN ('queued', 'running')"));
    const agents = await Promise.all(Array.from({ length: 20 }, () => newAgent(t, ['http://example.test/'])));
    for (const id of agents) await asSystem(pool(), (sql) => enqueue(sql, t, id));

    const claimed: string[] = [];
    const worker = async (name: string) => {
      for (;;) {
        const job = await asSystem(pool(), (sql) => claim(sql, name));
        if (!job) return;
        claimed.push(job.id);
      }
    };
    await Promise.all(['w1', 'w2', 'w3', 'w4'].map(worker));
    expect(claimed.length).toBe(20);
    expect(new Set(claimed).size).toBe(20);
  });

  it('retries a failed job later, then marks it dead after the last attempt', async () => {
    const t = await newTenant();
    const agent = await newAgent(t, ['http://example.test/']);
    await asSystem(pool(), (sql) => sql.query("UPDATE jobs SET status = 'done' WHERE status IN ('queued', 'running')"));
    await asSystem(pool(), (sql) => enqueue(sql, t, agent));
    const outcomes: string[] = [];
    for (let i = 0; i < 3; i++) {
      const job = await asSystem(pool(), (sql) => claim(sql, 'w'));
      expect(job?.agent_id).toBe(agent);
      outcomes.push(await asSystem(pool(), (sql) => fail(sql, job!.id, 'boom')));
      const { rows } = await asSystem(pool(), (sql) => sql.query<{ wait: number }>('SELECT extract(epoch FROM run_after - now())::int AS wait FROM jobs WHERE id = $1', [job!.id]));
      if (i < 2) expect(rows[0]!.wait).toBeGreaterThanOrEqual(25 * 2 ** i);
      await asSystem(pool(), (sql) => sql.query('UPDATE jobs SET run_after = now() WHERE id = $1', [job!.id]));
    }
    expect(outcomes).toEqual(['retry', 'retry', 'dead']);
  });

  it('puts jobs from a crashed worker back in the queue', async () => {
    const t = await newTenant();
    const agent = await newAgent(t, ['http://example.test/']);
    await asSystem(pool(), (sql) => sql.query("UPDATE jobs SET status = 'done' WHERE status IN ('queued', 'running')"));
    await asSystem(pool(), (sql) => enqueue(sql, t, agent));
    const job = await asSystem(pool(), (sql) => claim(sql, 'crashed'));
    await asSystem(pool(), (sql) => sql.query("UPDATE jobs SET locked_at = now() - interval '1 hour' WHERE id = $1", [job!.id]));
    expect(await asSystem(pool(), (sql) => requeueStale(sql))).toBe(1);
    expect((await asSystem(pool(), (sql) => claim(sql, 'healthy')))?.id).toBe(job!.id);
  });

  it('schedules agents whose last run is older than their interval, and only those', async () => {
    const t = await newTenant();
    const due = await newAgent(t, ['http://example.test/']);
    const fresh = await newAgent(t, ['http://example.test/']);
    await withTenant(pool(), t, (sql) => sql.query('INSERT INTO runs (tenant_id, agent_id) VALUES ($1, $2)', [t, fresh]));
    await asSystem(pool(), (sql) => scheduleDue(sql));
    const queued = await asSystem(pool(), async (sql) =>
      (await sql.query<{ agent_id: string }>("SELECT agent_id FROM jobs WHERE status = 'queued' AND agent_id = ANY($1)", [[due, fresh]])).rows.map((r) => r.agent_id),
    );
    expect(queued).toEqual([due]);
  });
});
