import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type pg from 'pg';
import { withTenant } from '../lib/db';
import { decryptJson } from '../lib/crypto';
import type { BrowserPool, StorageState } from './browser';
import { COSTS, DEFAULT_RUN_BUDGET_USD, roundUsd } from './costs';
import { extractFromHtml, extractFromJson, type Item } from './extract';
import { judge, type Criteria, type Judgement } from './judge';
import { climb, type Method } from './ladder';
import { domainOf, planMethods, remember } from './memory';
import { BudgetExceededError, type Router } from './router';

export interface EngineDeps {
  pool: pg.Pool;
  browser: BrowserPool | null;
  /** Optional. Without a model provider the deterministic judge decides alone. */
  router?: Router | null;
  evidenceDir: string;
  /** Key for customers' connected sessions. Without it, connected sessions are not used. */
  sessionKey?: Buffer | null;
  budgetUsd?: number;
}

export interface SourceReport {
  url: string;
  readable: boolean;
  method?: Method;
  tried: Method[];
  reason?: string;
  detail?: string;
  found: number;
  kept: number;
  newResults: number;
  costUsd: number;
}

export interface RunReport {
  runId: string;
  costUsd: number;
  newResults: number;
  attempts: number;
  sources: SourceReport[];
}

interface AgentRow {
  id: string;
  name: string;
  instruction: string;
  sources: string[];
  criteria: Criteria;
}

const sha = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');

async function saveScreenshot(dir: string, tenantId: string, runId: string, url: string, png: Buffer): Promise<string> {
  const rel = path.join(tenantId, runId, `${sha(url).slice(0, 16)}.png`);
  await mkdir(path.join(dir, tenantId, runId), { recursive: true });
  await writeFile(path.join(dir, rel), png);
  return rel;
}

/**
 * One run of one agent. Every read and write of customer data goes through withTenant, so the
 * database enforces that this run only touches its own customer's rows. Page fetching happens
 * outside transactions, so a slow site never holds a database connection.
 */
export async function runAgent(deps: EngineDeps, tenantId: string, agentId: string): Promise<RunReport> {
  const { pool } = deps;
  const budget = deps.budgetUsd ?? DEFAULT_RUN_BUDGET_USD;

  const agent = await withTenant(pool, tenantId, async (sql) => {
    const { rows } = await sql.query<AgentRow>('SELECT id, name, instruction, sources, criteria FROM agents WHERE id = $1', [agentId]);
    return rows[0];
  });
  if (!agent) throw new Error('Agent not found for this tenant');

  const runId = await withTenant(pool, tenantId, async (sql) => {
    const { rows } = await sql.query<{ id: string }>(
      'INSERT INTO runs (tenant_id, agent_id, sources_total) VALUES ($1, $2, $3) RETURNING id',
      [tenantId, agentId, agent.sources.length],
    );
    return rows[0]!.id;
  });

  const logCost = (kind: string, detail: string, costUsd: number) =>
    withTenant(pool, tenantId, (sql) =>
      sql.query('INSERT INTO cost_log (tenant_id, run_id, kind, detail, cost_usd) VALUES ($1, $2, $3, $4, $5)', [tenantId, runId, kind, detail, costUsd]),
    );

  let spent = 0;
  let attemptsTotal = 0;
  const reports: SourceReport[] = [];

  try {
    for (const url of agent.sources) {
      const domain = domainOf(url);
      const { plan, storageState } = await withTenant(pool, tenantId, async (sql) => {
        const plan = await planMethods(sql, domain);
        let storageState: StorageState | null = null;
        if (deps.sessionKey) {
          const { rows } = await sql.query<{ encrypted_state: string }>('SELECT encrypted_state FROM connected_sessions WHERE domain = $1', [domain]);
          if (rows[0]) storageState = decryptJson<StorageState>(rows[0].encrypted_state, deps.sessionKey);
        }
        return { plan, storageState };
      });

      if (plan.cooldownUntil) {
        const [reason, ...rest] = (plan.lastError ?? 'unreadable').split(': ');
        const detail = `Skipped without a request: ${rest.join(': ') || reason} on the last runs. Retest after ${plan.cooldownUntil.toISOString().slice(0, 16).replace('T', ' ')} UTC.`;
        await withTenant(pool, tenantId, (sql) =>
          sql.query('INSERT INTO unreadable (tenant_id, run_id, source_url, reason, last_method, detail) VALUES ($1, $2, $3, $4, $5, $6)', [
            tenantId, runId, url, reason, 'memory', detail,
          ]),
        );
        reports.push({ url, readable: false, tried: [], reason, detail, found: 0, kept: 0, newResults: 0, costUsd: 0 });
        continue;
      }

      const ladder = await climb({ url, methods: plan.methods, budgetUsd: budget - spent, browser: deps.browser, storageState });
      spent += ladder.costUsd;
      attemptsTotal += ladder.attempts.length;
      await withTenant(pool, tenantId, async (sql) => {
        await remember(sql, tenantId, domain, ladder.attempts);
        for (const a of ladder.attempts) {
          await sql.query('INSERT INTO cost_log (tenant_id, run_id, kind, detail, cost_usd) VALUES ($1, $2, $3, $4, $5)', [
            tenantId, runId, a.method, `${url} ${a.ok ? 'ok' : a.reason}`, a.costUsd,
          ]);
        }
      });
      const tried = ladder.attempts.map((a) => a.method);

      if (!ladder.readable) {
        const shot = ladder.screenshot ? await saveScreenshot(deps.evidenceDir, tenantId, runId, url, ladder.screenshot) : null;
        const lastMethod = ladder.attempts.at(-1)?.method ?? 'none';
        await withTenant(pool, tenantId, (sql) =>
          sql.query(
            'INSERT INTO unreadable (tenant_id, run_id, source_url, reason, last_method, detail, screenshot_path) VALUES ($1, $2, $3, $4, $5, $6, $7)',
            [tenantId, runId, url, ladder.reason, lastMethod, ladder.detail ?? null, shot],
          ),
        );
        reports.push({ url, readable: false, tried, reason: ladder.reason, detail: ladder.detail, found: 0, kept: 0, newResults: 0, costUsd: ladder.costUsd });
        continue;
      }

      const items: Item[] = ladder.json !== undefined ? extractFromJson(ladder.json, ladder.finalUrl) : extractFromHtml(ladder.html ?? '', ladder.finalUrl);
      const judged: Array<{ item: Item; j: Judgement }> = items.map((item) => ({ item, j: judge(item, agent.criteria) }));

      // Borderline items get a second opinion from a model, when one is configured and budget allows.
      if (deps.router) {
        for (const entry of judged.filter((e) => e.j.borderline).slice(0, 5)) {
          try {
            const answer = await deps.router.complete(
              'judge',
              `Customer instruction: ${agent.instruction}\n\nCandidate:\nTitle: ${entry.item.title}\nText: ${entry.item.text.slice(0, 1500)}\n\nAnswer KEEP or DROP only.`,
              { maxTokens: 5 },
            );
            const keep = /keep/i.test(answer.text);
            entry.j = { ...entry.j, keep, reasons: [...entry.j.reasons, `model ${keep ? 'kept' : 'dropped'} (${answer.model})`] };
          } catch (err) {
            if (err instanceof BudgetExceededError) break;
          }
        }
      }

      const kept = judged
        .filter((e) => e.j.keep)
        .sort((a, b) => b.j.score - a.j.score)
        .map((e) => ({ ...e, fingerprint: sha(`${e.item.title.toLowerCase()}|${e.item.url ?? url}`) }));

      // Results already delivered in an earlier run are not new: no need to pay for fresh evidence.
      const known = await withTenant(pool, tenantId, async (sql) => {
        const { rows } = await sql.query<{ fingerprint: string }>(
          'SELECT fingerprint FROM results WHERE agent_id = $1 AND fingerprint = ANY($2)',
          [agentId, kept.map((k) => k.fingerprint)],
        );
        return new Set(rows.map((r) => r.fingerprint));
      });
      const fresh = kept.filter((k) => !known.has(k.fingerprint));

      let shot: string | null = null;
      let sourceCost = ladder.costUsd;
      if (fresh.length > 0) {
        let png = ladder.screenshot;
        if (!png && deps.browser && spent + COSTS.evidence <= budget) {
          try {
            png = (await deps.browser.render(ladder.method === 'feed' ? url : ladder.finalUrl, { storageState })).screenshot;
            spent += COSTS.evidence;
            sourceCost += COSTS.evidence;
            await logCost('evidence', url, COSTS.evidence);
          } catch {
            png = undefined;
          }
        }
        if (png) shot = await saveScreenshot(deps.evidenceDir, tenantId, runId, url, png);
      }

      const newResults = await withTenant(pool, tenantId, async (sql) => {
        let inserted = 0;
        for (const { item, j, fingerprint } of fresh) {
          const { rowCount } = await sql.query(
            `INSERT INTO results (tenant_id, agent_id, run_id, source_url, item_url, title, snippet, score, reasons, method, fingerprint, screenshot_path)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
             ON CONFLICT (tenant_id, agent_id, fingerprint) DO NOTHING`,
            [tenantId, agentId, runId, url, item.url ?? null, item.title, item.text.slice(0, 400), j.score, JSON.stringify(j.reasons), ladder.method, fingerprint, shot],
          );
          inserted += rowCount ?? 0;
        }
        return inserted;
      });

      reports.push({ url, readable: true, method: ladder.method, tried, found: items.length, kept: kept.length, newResults, costUsd: roundUsd(sourceCost) });
    }

    const modelSpend = deps.router?.spentUsd ?? 0;
    const total = roundUsd(spent + modelSpend);
    const newResults = reports.reduce((n, r) => n + r.newResults, 0);
    await withTenant(pool, tenantId, (sql) =>
      sql.query(
        `UPDATE runs SET status = 'done', finished_at = now(), sources_unreadable = $2, attempts = $3, new_results = $4, cost_usd = $5 WHERE id = $1`,
        [runId, reports.filter((r) => !r.readable).length, attemptsTotal, newResults, total],
      ),
    );
    return { runId, costUsd: total, newResults, attempts: attemptsTotal, sources: reports };
  } catch (err) {
    await withTenant(pool, tenantId, (sql) =>
      sql.query(`UPDATE runs SET status = 'failed', finished_at = now(), error = $2, cost_usd = $3 WHERE id = $1`, [runId, String(err).slice(0, 1000), roundUsd(spent)]),
    ).catch(() => undefined);
    throw err;
  }
}
