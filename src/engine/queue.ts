import type { Sql } from '../lib/db';

export interface Job {
  id: string;
  tenant_id: string;
  agent_id: string;
  attempts: number;
  max_attempts: number;
}

/** Queues a run. A second request while one is queued or running is ignored. */
export async function enqueue(sql: Sql, tenantId: string, agentId: string, runAfter = new Date()): Promise<boolean> {
  const { rowCount } = await sql.query(
    `INSERT INTO jobs (tenant_id, agent_id, run_after) VALUES ($1, $2, $3)
     ON CONFLICT (agent_id) WHERE status IN ('queued', 'running') DO NOTHING`,
    [tenantId, agentId, runAfter],
  );
  return rowCount === 1;
}

/**
 * Claims the next ready job. FOR UPDATE SKIP LOCKED lets any number of workers pull from the
 * same table without ever handing the same job to two of them.
 */
export async function claim(sql: Sql, workerId: string): Promise<Job | null> {
  const { rows } = await sql.query<Job>(
    `UPDATE jobs SET status = 'running', locked_by = $1, locked_at = now(), attempts = attempts + 1
     WHERE id = (
       SELECT id FROM jobs
       WHERE status = 'queued' AND run_after <= now()
       ORDER BY run_after, id
       FOR UPDATE SKIP LOCKED
       LIMIT 1
     )
     RETURNING id, tenant_id, agent_id, attempts, max_attempts`,
    [workerId],
  );
  return rows[0] ?? null;
}

export async function complete(sql: Sql, jobId: string): Promise<void> {
  await sql.query(`UPDATE jobs SET status = 'done', locked_by = NULL WHERE id = $1`, [jobId]);
}

/** Retries with exponential backoff (30 s, 60 s, 120 s ...) until max_attempts, then dead. */
export async function fail(sql: Sql, jobId: string, error: string, baseSeconds = 30): Promise<'retry' | 'dead'> {
  const { rows } = await sql.query<{ status: 'queued' | 'dead' }>(
    `UPDATE jobs SET
       status = CASE WHEN attempts >= max_attempts THEN 'dead' ELSE 'queued' END,
       run_after = now() + make_interval(secs => $3 * power(2, attempts - 1)),
       last_error = left($2, 1000),
       locked_by = NULL
     WHERE id = $1
     RETURNING status`,
    [jobId, error, baseSeconds],
  );
  return rows[0]?.status === 'dead' ? 'dead' : 'retry';
}

/** A worker that crashed mid-job leaves it running. Put such jobs back in the queue. */
export async function requeueStale(sql: Sql, olderThanMinutes = 15): Promise<number> {
  const { rowCount } = await sql.query(
    `UPDATE jobs SET status = 'queued', locked_by = NULL
     WHERE status = 'running' AND locked_at < now() - make_interval(mins => $1)`,
    [olderThanMinutes],
  );
  return rowCount ?? 0;
}

/** Queues every active agent whose last run is older than its schedule. */
export async function scheduleDue(sql: Sql): Promise<number> {
  const { rowCount } = await sql.query(
    `INSERT INTO jobs (tenant_id, agent_id)
     SELECT a.tenant_id, a.id FROM agents a
     WHERE a.active AND NOT EXISTS (
       SELECT 1 FROM runs r WHERE r.agent_id = a.id AND r.started_at > now() - make_interval(mins => a.schedule_minutes)
     )
     ON CONFLICT (agent_id) WHERE status IN ('queued', 'running') DO NOTHING`,
  );
  return rowCount ?? 0;
}
