import type { Sql } from '../lib/db';
import { LADDER, type Attempt, type Method } from './ladder';

/** A method that failed this many times in a row on a domain is skipped there. */
export const SKIP_AFTER_FAILURES = 2;
/** Skipped methods are tried again after this long, because sites change. */
export const RETEST_AFTER_HOURS = 24;

interface MemoryRow {
  method: Method;
  successes: number;
  failures: number;
  consecutive_failures: number;
  last_error: string | null;
  updated_at: Date;
}

export interface Plan {
  methods: Method[];
  skipped: Method[];
  /** Every method is on cooldown: report the source unreadable without spending anything. */
  cooldownUntil?: Date;
  /** The most recent failure on this domain, e.g. "blocked: HTTP 403". */
  lastError?: string;
}

export function domainOf(url: string): string {
  return new URL(url).host;
}

/**
 * Builds the method order for one domain from this tenant's memory. Runs inside withTenant,
 * so one customer's memory is never read for another customer.
 */
export async function planMethods(sql: Sql, domain: string, now = new Date()): Promise<Plan> {
  const { rows } = await sql.query<MemoryRow>(
    'SELECT method, successes, failures, consecutive_failures, last_error, updated_at FROM domain_memory WHERE domain = $1',
    [domain],
  );
  const byMethod = new Map(rows.map((r) => [r.method, r]));
  const retestBefore = now.getTime() - RETEST_AFTER_HOURS * 3_600_000;
  const methods: Method[] = [];
  const skipped: Method[] = [];
  let latestFailure = 0;
  let lastError: string | undefined;

  for (const m of LADDER) {
    const r = byMethod.get(m);
    const failing = r && r.consecutive_failures >= SKIP_AFTER_FAILURES && r.updated_at.getTime() > retestBefore;
    if (failing) {
      skipped.push(m);
      if (r!.updated_at.getTime() >= latestFailure) {
        latestFailure = r!.updated_at.getTime();
        lastError = r!.last_error ?? undefined;
      }
    } else {
      methods.push(m);
    }
  }

  // Every method that was ever tried here keeps failing: wait for the retest window.
  const tried = LADDER.filter((m) => byMethod.has(m));
  const allTriedFailing = tried.length > 0 && tried.every((m) => skipped.includes(m));
  if (allTriedFailing) {
    return { methods: [], skipped, lastError, cooldownUntil: new Date(latestFailure + RETEST_AFTER_HOURS * 3_600_000) };
  }
  return { methods, skipped };
}

/** Records what each attempt did. A discovery step (it found a cheaper JSON source) is not a failure. */
export async function remember(sql: Sql, tenantId: string, domain: string, attempts: Attempt[]): Promise<void> {
  for (const a of attempts) {
    const success = a.ok || a.discovery === true;
    await sql.query(
      `INSERT INTO domain_memory (tenant_id, domain, method, successes, failures, consecutive_failures, total_cost_usd, last_error, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now())
       ON CONFLICT (tenant_id, domain, method) DO UPDATE SET
         successes = domain_memory.successes + EXCLUDED.successes,
         failures = domain_memory.failures + EXCLUDED.failures,
         consecutive_failures = CASE WHEN EXCLUDED.successes > 0 THEN 0 ELSE domain_memory.consecutive_failures + 1 END,
         total_cost_usd = domain_memory.total_cost_usd + EXCLUDED.total_cost_usd,
         last_error = EXCLUDED.last_error,
         updated_at = now()`,
      [tenantId, domain, a.method, success ? 1 : 0, success ? 0 : 1, success ? 0 : 1, a.costUsd, success ? null : `${a.reason}: ${a.detail ?? ''}`.slice(0, 500)],
    );
  }
}
