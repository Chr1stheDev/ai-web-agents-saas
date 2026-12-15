import { describe, expect, it } from 'vitest';
import { anthropicProvider, AllProvidersFailedError, BudgetExceededError, Router, type CostEntry, type Provider } from '../src/engine/router';

const provider = (name: string, behaviour: 'ok' | 'fail', calls: string[]): Provider => ({
  name,
  async complete(req) {
    calls.push(`${name}/${req.model}`);
    if (behaviour === 'fail') throw new Error('HTTP 529');
    return { text: 'KEEP', inputTokens: 1000, outputTokens: 10 };
  },
});

const routes = {
  judge: [
    { provider: 'primary', model: 'small', inPerMTok: 1, outPerMTok: 5 },
    { provider: 'backup', model: 'small-b', inPerMTok: 2, outPerMTok: 8 },
  ],
  plan: [{ provider: 'primary', model: 'large', inPerMTok: 3, outPerMTok: 15 }],
};

describe('model router', () => {
  it('falls back to the next provider and logs both attempts with their cost', async () => {
    const calls: string[] = [];
    const log: CostEntry[] = [];
    const router = new Router({ providers: [provider('primary', 'fail', calls), provider('backup', 'ok', calls)], routes, budgetUsd: 1, onCost: (e) => void log.push(e) });
    const out = await router.complete('judge', 'Is this a lead?');
    expect(out).toMatchObject({ provider: 'backup', model: 'small-b', fallbackUsed: true, costUsd: 0.00208 });
    expect(calls).toEqual(['primary/small', 'backup/small-b']);
    expect(log.map((e) => [e.provider, e.ok, e.costUsd])).toEqual([['primary', false, 0], ['backup', true, 0.00208]]);
    expect(router.spentUsd).toBe(0.00208);
  });

  it('routes each task to its own model', async () => {
    const calls: string[] = [];
    const router = new Router({ providers: [provider('primary', 'ok', calls)], routes, budgetUsd: 1 });
    await router.complete('plan', 'Plan the search');
    await router.complete('judge', 'Judge');
    expect(calls).toEqual(['primary/large', 'primary/small']);
  });

  it('stops before a call that could exceed the run budget', async () => {
    const router = new Router({ providers: [provider('primary', 'ok', [])], routes, budgetUsd: 0.0001 });
    await expect(router.complete('judge', 'x'.repeat(4000))).rejects.toBeInstanceOf(BudgetExceededError);
  });

  it('reports clearly when no provider could answer', async () => {
    const router = new Router({ providers: [provider('primary', 'fail', []), provider('backup', 'fail', [])], routes, budgetUsd: 1 });
    await expect(router.complete('judge', 'x')).rejects.toBeInstanceOf(AllProvidersFailedError);
  });

  it('sends the Anthropic Messages API request and reads tokens from the response', async () => {
    let seen: { url: string; headers: Record<string, string>; body: any } | null = null;
    const fakeFetch = (async (url: string, init: RequestInit) => {
      seen = { url, headers: init.headers as Record<string, string>, body: JSON.parse(init.body as string) };
      return new Response(JSON.stringify({ content: [{ type: 'text', text: 'DROP' }], usage: { input_tokens: 42, output_tokens: 1 } }), { status: 200 });
    }) as unknown as typeof fetch;
    const out = await anthropicProvider('test-key', fakeFetch).complete({ model: 'claude-haiku-5-5', prompt: 'p', maxTokens: 5 });
    expect(out).toEqual({ text: 'DROP', inputTokens: 42, outputTokens: 1 });
    expect(seen!.url).toBe('https://api.anthropic.com/v1/messages');
    expect(seen!.headers['x-api-key']).toBe('test-key');
    expect(seen!.body).toMatchObject({ model: 'claude-haiku-5-5', max_tokens: 5, messages: [{ role: 'user', content: 'p' }] });
  });
});
