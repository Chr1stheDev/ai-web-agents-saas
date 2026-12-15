import { hostname } from 'node:os';
import { asSystem, closePools, getPool, withTenant } from './lib/db';
import { BrowserPool } from './engine/browser';
import { runAgent } from './engine/agent';
import { DEFAULT_RUN_BUDGET_USD } from './engine/costs';
import { claim, complete, fail, requeueStale, scheduleDue } from './engine/queue';
import { routerFromEnv } from './engine/router';

const workerId = `${hostname()}-${process.pid}`;
const pool = getPool();
const browser = new BrowserPool();
const evidenceDir = process.env.EVIDENCE_DIR ?? './data/evidence';
const sessionKey = process.env.SESSION_STATE_KEY ? Buffer.from(process.env.SESSION_STATE_KEY, 'base64') : null;

let stopping = false;
const stop = () => {
  stopping = true;
  console.log('Stopping after the current job...');
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  console.log(`Worker ${workerId} started`);
  let lastSchedule = 0;
  while (!stopping) {
    if (Date.now() - lastSchedule > 60_000) {
      lastSchedule = Date.now();
      const [queued, recovered] = await asSystem(pool, async (sql) => [await scheduleDue(sql), await requeueStale(sql)]);
      if (queued || recovered) console.log(`Scheduler: ${queued} queued, ${recovered} recovered`);
    }

    const job = await asSystem(pool, (sql) => claim(sql, workerId));
    if (!job) {
      await sleep(2_000);
      continue;
    }

    // A fresh router per run, so the model budget and cost log belong to this run only.
    const router = routerFromEnv(DEFAULT_RUN_BUDGET_USD, (e) =>
      withTenant(pool, job.tenant_id, (sql) =>
        sql.query('INSERT INTO cost_log (tenant_id, kind, detail, cost_usd) VALUES ($1, $2, $3, $4)', [
          job.tenant_id, 'model', `${e.task} ${e.provider}/${e.model} ${e.ok ? 'ok' : `failed: ${e.error}`}`, e.costUsd,
        ]),
      ).then(() => undefined),
    );

    try {
      const report = await runAgent({ pool, browser, router, evidenceDir, sessionKey }, job.tenant_id, job.agent_id);
      await asSystem(pool, (sql) => complete(sql, job.id));
      console.log(`Job ${job.id}: ${report.newResults} new results, ${report.attempts} attempts, ${report.costUsd} USD`);
    } catch (err) {
      const outcome = await asSystem(pool, (sql) => fail(sql, job.id, String(err)));
      console.error(`Job ${job.id} failed (${outcome}):`, err);
    }
  }
  await browser.close();
  await closePools();
}

main().catch(async (err) => {
  console.error(err);
  await browser.close();
  await closePools();
  process.exit(1);
});
