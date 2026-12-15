import { existsSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startMockSites, type MockSites } from '../demo/mock-sites';
import { withTenant } from '../src/lib/db';
import { encryptJson } from '../src/lib/crypto';
import { BrowserPool } from '../src/engine/browser';
import { runAgent } from '../src/engine/agent';
import { chromiumPath, memberCookie, newAgent, newTenant, pool } from './helpers';

const exe = chromiumPath();

describe.skipIf(!exe)('agent runs end to end', () => {
  let sites: MockSites;
  let browser: BrowserPool;
  let evidenceDir: string;
  const sessionKey = randomBytes(32);
  let acme: string, birch: string, acmeAgent: string, birchAgent: string;

  beforeAll(async () => {
    sites = await startMockSites();
    browser = new BrowserPool(exe!);
    evidenceDir = await mkdtemp(path.join(tmpdir(), 'evidence-'));
    acme = await newTenant('Acme');
    birch = await newTenant('Birch');
    acmeAgent = await newAgent(acme, Object.values(sites.urls));
    birchAgent = await newAgent(birch, Object.values(sites.urls));
    await withTenant(pool(), acme, (sql) =>
      sql.query('INSERT INTO connected_sessions (tenant_id, domain, encrypted_state) VALUES ($1, $2, $3)', [acme, sites.hosts.members, encryptJson(memberCookie(), sessionKey)]),
    );
  });
  afterAll(async () => {
    await browser.close();
    await sites.close();
  });

  const deps = () => ({ pool: pool(), browser, evidenceDir, sessionKey });

  it('delivers ranked results, each with a saved screenshot and a source link', async () => {
    const report = await runAgent(deps(), acme, acmeAgent);
    expect(report.newResults).toBe(5);
    const rows = await withTenant(pool(), acme, async (sql) =>
      (await sql.query<{ title: string; score: string; screenshot_path: string; source_url: string }>('SELECT title, score, screenshot_path, source_url FROM results WHERE agent_id = $1 ORDER BY score DESC', [acmeAgent])).rows,
    );
    expect(rows[0]!.title).toBe('Commercial roofing bid: medical office park');
    for (const r of rows) {
      expect(r.source_url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
      expect(existsSync(path.join(evidenceDir, r.screenshot_path))).toBe(true);
    }
    const unreadable = report.sources.filter((s) => !s.readable).map((s) => s.reason).sort();
    expect(unreadable).toEqual(['blocked', 'consent_wall']);
  });

  it('does not deliver the same lead twice and does not pay for evidence it already has', async () => {
    const report = await runAgent(deps(), acme, acmeAgent);
    expect(report.newResults).toBe(0);
    const directory = report.sources.find((s) => s.url === sites.urls.directory)!;
    expect(directory.costUsd).toBeLessThan(0.0001);
  });

  it('gets cheaper on the third run because memory skips what failed twice', async () => {
    const first = await withTenant(pool(), acme, async (sql) => (await sql.query<{ cost_usd: string }>('SELECT cost_usd FROM runs WHERE agent_id = $1 ORDER BY started_at LIMIT 1', [acmeAgent])).rows[0]!);
    const third = await runAgent(deps(), acme, acmeAgent);
    expect(third.costUsd).toBeLessThan(Number(first.cost_usd) / 2);
    expect(third.sources.find((s) => s.url === sites.urls.blocked)).toMatchObject({ readable: false, tried: [], reason: 'blocked' });
    expect(third.sources.find((s) => s.url === sites.urls.scripted)).toMatchObject({ readable: true, tried: ['browser'] });
  });

  it('never uses one customer\'s connected session for another customer', async () => {
    const report = await runAgent(deps(), birch, birchAgent);
    expect(report.sources.find((s) => s.url === sites.urls.members)).toMatchObject({ readable: false, reason: 'login_wall', tried: ['http'] });
    expect(report.newResults).toBe(3);
  });

  it('refuses to run another customer\'s agent', async () => {
    await expect(runAgent(deps(), birch, acmeAgent)).rejects.toThrow('Agent not found for this tenant');
  });
});
