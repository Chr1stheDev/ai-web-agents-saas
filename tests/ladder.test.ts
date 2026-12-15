import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startMockSites, type MockSites } from '../demo/mock-sites';
import { BrowserPool } from '../src/engine/browser';
import { climb, LADDER } from '../src/engine/ladder';
import { chromiumPath, memberCookie } from './helpers';

const exe = chromiumPath();

describe.skipIf(!exe)('retrieval ladder on live local sites', () => {
  let sites: MockSites;
  let browser: BrowserPool;
  const methods = (r: { attempts: Array<{ method: string }> }) => r.attempts.map((a) => a.method);

  beforeAll(async () => {
    sites = await startMockSites();
    browser = new BrowserPool(exe!);
  });
  afterAll(async () => {
    await browser.close();
    await sites.close();
  });

  it('reads a server-rendered page with one plain request', async () => {
    const r = await climb({ url: sites.urls.directory, methods: LADDER, budgetUsd: 1, browser });
    expect(r).toMatchObject({ readable: true, method: 'http' });
    expect(methods(r)).toEqual(['http']);
  });

  it('reads an app shell through its JSON instead of paying for a browser', async () => {
    const r = await climb({ url: sites.urls.board, methods: LADDER, budgetUsd: 1, browser: null });
    expect(r).toMatchObject({ readable: true, method: 'feed' });
    expect(methods(r)).toEqual(['http', 'feed']);
    expect(r.attempts[0]!.discovery).toBe(true);
  });

  it('uses the browser only when the content exists only after JavaScript', async () => {
    const r = await climb({ url: sites.urls.scripted, methods: LADDER, budgetUsd: 1, browser });
    expect(r).toMatchObject({ readable: true, method: 'browser' });
    expect(r.html).toContain('Data center commercial roofing upgrade');
    expect(r.screenshot?.subarray(1, 4).toString()).toBe('PNG');
  });

  it('reports a blocked site as unreadable, with what the browser saw, and returns no content', async () => {
    const r = await climb({ url: sites.urls.blocked, methods: LADDER, budgetUsd: 1, browser });
    expect(r).toMatchObject({ readable: false, reason: 'blocked' });
    expect(r.html).toBeUndefined();
    expect(methods(r)).toEqual(['http', 'browser']);
    expect(r.screenshot).toBeDefined();
  });

  it('does not open a browser for a login wall when the customer has no connected session', async () => {
    const r = await climb({ url: sites.urls.members, methods: LADDER, budgetUsd: 1, browser });
    expect(r).toMatchObject({ readable: false, reason: 'login_wall' });
    expect(methods(r)).toEqual(['http']);
  });

  it('reads behind the login with the customer\'s own session', async () => {
    const r = await climb({ url: sites.urls.members, methods: LADDER, budgetUsd: 1, browser, storageState: memberCookie() });
    expect(r).toMatchObject({ readable: true, method: 'browser' });
    expect(r.html).toContain('Private tender');
  });

  it('stops before a method that would exceed the budget', async () => {
    const r = await climb({ url: sites.urls.scripted, methods: LADDER, budgetUsd: 0.0001, browser });
    expect(r).toMatchObject({ readable: false, reason: 'budget_exhausted' });
    expect(methods(r)).toEqual(['http']);
  });

  it('reports an unreachable host as a network error instead of throwing', async () => {
    const r = await climb({ url: 'http://127.0.0.1:9/', methods: ['http'], budgetUsd: 1, browser: null, timeoutMs: 2000 });
    expect(r).toMatchObject({ readable: false });
    expect(['network_error', 'timeout']).toContain(r.reason);
  });
});
