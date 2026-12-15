/**
 * Offline demo: two customers, six local websites, three runs.
 * Needs only Postgres (docker compose up -d) and a Chromium binary (CHROMIUM_PATH).
 */
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { asSystem, closePools, getPool, withTenant } from '../src/lib/db';
import { encryptJson } from '../src/lib/crypto';
import { migrate } from '../src/db/migrate';
import { BrowserPool } from '../src/engine/browser';
import { runAgent, type RunReport } from '../src/engine/agent';
import { startMockSites } from './mock-sites';

const pool = getPool();
const evidenceDir = path.resolve('demo-output/evidence');
const sessionKey = process.env.SESSION_STATE_KEY ? Buffer.from(process.env.SESSION_STATE_KEY, 'base64') : randomBytes(32);

const line = (s = '') => console.log(s);
const usd = (n: number) => `$${n.toFixed(5)}`;

function printRun(label: string, r: RunReport) {
  line(`\n${label}`);
  line(`  ${'source'.padEnd(10)} ${'outcome'.padEnd(26)} ${'methods tried'.padEnd(22)} ${'kept'.padStart(4)} ${'new'.padStart(4)} ${'cost'.padStart(9)}`);
  for (const s of r.sources) {
    const name = new URL(s.url).port ? siteName.get(s.url) ?? s.url : s.url;
    const outcome = s.readable ? `read via ${s.method}` : `unreadable: ${s.reason}`;
    const tried = s.tried.length ? s.tried.join(' > ') : 'none (memory)';
    line(`  ${name.padEnd(10)} ${outcome.padEnd(26)} ${tried.padEnd(22)} ${String(s.kept).padStart(4)} ${String(s.newResults).padStart(4)} ${usd(s.costUsd).padStart(9)}`);
  }
  line(`  total: ${r.attempts} requests, ${r.newResults} new results, ${usd(r.costUsd)}`);
}

const siteName = new Map<string, string>();

async function main() {
  const browser = new BrowserPool();
  const sites = await startMockSites();
  for (const [name, url] of Object.entries(sites.urls)) siteName.set(url, name);

  try {
    await migrate(pool);
    const [acme, birch] = await asSystem(pool, async (sql) => {
      await sql.query(`DELETE FROM tenants WHERE name LIKE 'Demo: %'`);
      const ids: string[] = [];
      for (const name of ['Demo: Acme Roofing', 'Demo: Birch Builders']) {
        const { rows } = await sql.query<{ id: string }>('INSERT INTO tenants (name, plan) VALUES ($1, $2) RETURNING id', [name, 'pro']);
        ids.push(rows[0]!.id);
      }
      return ids as [string, string];
    });

    const sources = Object.values(sites.urls);
    const criteria = { keywords: ['commercial roofing'], locations: ['Austin'], maxAgeDays: 30, minScore: 0.35 };
    const instruction = 'Find commercial roofing jobs in Austin posted in the last 30 days, hottest first.';

    const createAgent = (tenantId: string) =>
      withTenant(pool, tenantId, async (sql) => {
        const { rows } = await sql.query<{ id: string }>(
          'INSERT INTO agents (tenant_id, name, instruction, sources, criteria) VALUES ($1, $2, $3, $4, $5) RETURNING id',
          [tenantId, 'Austin commercial roofing', instruction, JSON.stringify(sources), JSON.stringify(criteria)],
        );
        return rows[0]!.id;
      });
    const acmeAgent = await createAgent(acme);
    const birchAgent = await createAgent(birch);

    // Acme connected its own account on the members site. Birch did not.
    const memberState = {
      cookies: [{ name: 'member_session', value: 'demo-member-token', domain: '127.0.0.1', path: '/', expires: -1, httpOnly: true, secure: false, sameSite: 'Lax' }],
      origins: [],
    };
    await withTenant(pool, acme, (sql) =>
      sql.query('INSERT INTO connected_sessions (tenant_id, domain, encrypted_state) VALUES ($1, $2, $3)', [acme, sites.hosts.members, encryptJson(memberState, sessionKey)]),
    );

    line('AI web agents: offline demo');
    line(`Instruction: "${instruction}"`);
    line('Six local sites: directory (server-rendered), board (app shell + JSON), scripted (JavaScript only),');
    line('blocked (403 for everyone), members (login), consent (cookie wall).');

    const deps = { pool, browser, evidenceDir, sessionKey };
    const runs: RunReport[] = [];
    for (let i = 1; i <= 3; i++) {
      const r = await runAgent(deps, acme, acmeAgent);
      runs.push(r);
      printRun(`Acme Roofing, run ${i}${i === 3 ? ' (memory now skips what failed twice)' : ''}`, r);
    }
    const birchRun = await runAgent(deps, birch, birchAgent);
    printRun('Birch Builders, run 1 (no connected session for the members site)', birchRun);

    const top = await withTenant(pool, acme, async (sql) => {
      const { rows } = await sql.query<{ title: string; score: string; reasons: string[]; method: string; screenshot_path: string | null }>(
        'SELECT title, score, reasons, method, screenshot_path FROM results WHERE agent_id = $1 ORDER BY score DESC, found_at DESC',
        [acmeAgent],
      );
      return rows;
    });
    line('\nAcme results, hottest first (each one has a screenshot and a source link):');
    for (const r of top) {
      line(`  ${Number(r.score).toFixed(2)}  ${r.title.slice(0, 58).padEnd(58)}  via ${r.method.padEnd(7)} ${r.screenshot_path ? 'evidence saved' : 'NO EVIDENCE'}`);
      line(`        ${r.reasons.join(', ')}`);
    }

    // Isolation check: Birch's session asks the database directly for Acme's data.
    const leak = await withTenant(pool, birch, async (sql) => {
      const results = await sql.query('SELECT 1 FROM results WHERE agent_id = $1', [acmeAgent]);
      const sessions = await sql.query('SELECT 1 FROM connected_sessions WHERE tenant_id = $1', [acme]);
      const update = await sql.query("UPDATE agents SET name = 'taken over' WHERE id = $1", [acmeAgent]);
      return { results: results.rowCount, sessions: sessions.rowCount, updated: update.rowCount };
    });
    line('\nIsolation check, as Birch asking for Acme\'s rows by id:');
    line(`  Acme results visible: ${leak.results}, Acme sessions visible: ${leak.sessions}, Acme agents updated: ${leak.updated}`);

    const saved = runs[0]!.costUsd - runs[2]!.costUsd;
    line(`\nRun 1 cost ${usd(runs[0]!.costUsd)} with ${runs[0]!.attempts} requests. Run 3 cost ${usd(runs[2]!.costUsd)} with ${runs[2]!.attempts} requests: ${Math.round((saved / runs[0]!.costUsd) * 100)}% cheaper, the same sources read.`);
    line(`Screenshots written to ${path.relative(process.cwd(), evidenceDir)}/`);
  } finally {
    await browser.close();
    await sites.close();
    await closePools();
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
