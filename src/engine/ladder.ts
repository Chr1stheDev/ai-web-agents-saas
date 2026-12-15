import { checkPage, type Reason } from './classify';
import { COSTS, roundUsd } from './costs';
import type { BrowserPool, StorageState } from './browser';

export type Method = 'http' | 'feed' | 'browser';
export const LADDER: Method[] = ['http', 'feed', 'browser'];

export interface Attempt {
  method: Method;
  ok: boolean;
  /** True when the step found something useful for the next rung (a JSON alternate). */
  discovery?: boolean;
  reason?: Reason;
  detail?: string;
  status?: number;
  costUsd: number;
  ms: number;
}

export interface LadderInput {
  url: string;
  methods: Method[];
  budgetUsd: number;
  browser: BrowserPool | null;
  /** The customer's own connected session for this domain, if they connected one. */
  storageState?: StorageState | null;
  minChars?: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface LadderResult {
  readable: boolean;
  method?: Method;
  html?: string;
  json?: unknown;
  finalUrl: string;
  reason?: Reason;
  detail?: string;
  attempts: Attempt[];
  costUsd: number;
  /** What the browser actually saw, when the browser rung ran. Used as evidence. */
  screenshot?: Buffer;
}

/** Problems a browser cannot fix: stop instead of paying for a render. */
const FINAL: Reason[] = ['not_found', 'captcha'];

/**
 * Tries the cheapest reliable method first and climbs only when the content check fails.
 * It never guesses: if no rung returns real content, the result is unreadable with the reason
 * and the last method tried. CAPTCHAs are never solved or bypassed.
 */
export async function climb(input: LadderInput): Promise<LadderResult> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const minChars = input.minChars ?? 200;
  const timeoutMs = input.timeoutMs ?? 15_000;
  const attempts: Attempt[] = [];
  let spent = 0;
  let jsonUrl: string | undefined;
  let last: { reason: Reason; detail?: string } = { reason: 'empty_shell', detail: 'No method was available' };
  let screenshot: Buffer | undefined;

  const done = (r: Omit<LadderResult, 'attempts' | 'costUsd'>): LadderResult => ({
    ...r,
    attempts,
    costUsd: roundUsd(spent),
    screenshot: r.screenshot ?? screenshot,
  });

  for (const method of input.methods) {
    if (method === 'feed' && !jsonUrl) continue;
    if (method === 'browser' && !input.browser) continue;
    if (method === 'browser' && last.reason === 'login_wall' && !input.storageState) continue;

    const cost = COSTS[method];
    if (spent + cost > input.budgetUsd) {
      last = { reason: 'budget_exhausted', detail: `Next method (${method}) would exceed the run budget` };
      break;
    }

    const started = Date.now();
    spent += cost;
    try {
      if (method === 'http') {
        const res = await fetchImpl(input.url, {
          redirect: 'follow',
          signal: AbortSignal.timeout(timeoutMs),
          headers: { 'user-agent': 'Mozilla/5.0 (compatible; EvidenceAgents/1.0)', accept: 'text/html,application/xhtml+xml' },
        });
        const html = await res.text();
        const check = checkPage(res.status, html, res.url || input.url, minChars);
        jsonUrl = check.jsonUrl ?? jsonUrl;
        const discovery = !check.readable && !!check.jsonUrl;
        attempts.push({ method, ok: check.readable, discovery, reason: check.reason, detail: check.detail, status: res.status, costUsd: cost, ms: Date.now() - started });
        if (check.readable) return done({ readable: true, method, html, finalUrl: res.url || input.url });
        last = { reason: check.reason!, detail: check.detail };
        if (FINAL.includes(check.reason!)) break;
      } else if (method === 'feed') {
        const res = await fetchImpl(jsonUrl!, { signal: AbortSignal.timeout(timeoutMs), headers: { accept: 'application/json' } });
        let json: unknown = null;
        try {
          json = await res.json();
        } catch {
          json = null;
        }
        const items = Array.isArray(json) ? json : (json as { items?: unknown[] } | null)?.items;
        const ok = res.ok && Array.isArray(items) && items.length > 0;
        attempts.push({ method, ok, reason: ok ? undefined : 'invalid_feed', detail: ok ? undefined : `JSON at ${jsonUrl} had no items`, status: res.status, costUsd: cost, ms: Date.now() - started });
        if (ok) return done({ readable: true, method, json, finalUrl: jsonUrl! });
        last = { reason: 'invalid_feed', detail: `JSON at ${jsonUrl} had no items` };
      } else {
        const page = await input.browser!.render(input.url, { storageState: input.storageState, timeoutMs });
        screenshot = page.screenshot;
        const check = checkPage(page.status, page.html, page.finalUrl, minChars);
        attempts.push({ method, ok: check.readable, reason: check.reason, detail: check.detail, status: page.status, costUsd: cost, ms: Date.now() - started });
        if (check.readable) return done({ readable: true, method, html: page.html, finalUrl: page.finalUrl, screenshot: page.screenshot });
        last = { reason: check.reason!, detail: check.detail };
        if (FINAL.includes(check.reason!)) break;
      }
    } catch (err) {
      const timeout = err instanceof Error && (err.name === 'TimeoutError' || /timeout/i.test(err.message));
      const reason: Reason = timeout ? 'timeout' : 'network_error';
      const detail = err instanceof Error ? err.message.split('\n')[0] : String(err);
      attempts.push({ method, ok: false, reason, detail, costUsd: cost, ms: Date.now() - started });
      last = { reason, detail };
    }
  }

  return done({ readable: false, finalUrl: input.url, reason: last.reason, detail: last.detail });
}
