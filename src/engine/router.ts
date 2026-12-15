import { roundUsd } from './costs';

export type Task = 'plan' | 'judge';

export interface CompletionRequest {
  model: string;
  system?: string;
  prompt: string;
  maxTokens: number;
  signal?: AbortSignal;
}

export interface CompletionResponse {
  text: string;
  inputTokens: number;
  outputTokens: number;
}

export interface Provider {
  name: string;
  complete(req: CompletionRequest): Promise<CompletionResponse>;
}

export interface ModelChoice {
  provider: string;
  model: string;
  /** USD per million input and output tokens. Set these to your provider's current prices. */
  inPerMTok: number;
  outPerMTok: number;
}

export interface CostEntry {
  task: Task;
  provider: string;
  model: string;
  costUsd: number;
  ok: boolean;
  error?: string;
}

export class BudgetExceededError extends Error {
  constructor(spent: number, budget: number) {
    super(`Model budget reached: ${spent.toFixed(6)} of ${budget.toFixed(6)} USD`);
    this.name = 'BudgetExceededError';
  }
}

export class AllProvidersFailedError extends Error {
  constructor(task: Task, errors: string[]) {
    super(`Every provider failed for ${task}: ${errors.join(' | ')}`);
    this.name = 'AllProvidersFailedError';
  }
}

export interface RouterOptions {
  providers: Provider[];
  routes: Record<Task, ModelChoice[]>;
  budgetUsd: number;
  timeoutMs?: number;
  onCost?: (entry: CostEntry) => void | Promise<void>;
}

/**
 * Sends each task to the cheapest model that is good enough for it, in a fixed order of
 * choices. A provider that errors or times out is skipped and the next choice is used. Every
 * call is costed from the token counts the provider returns, and a run cannot spend past its budget.
 */
export class Router {
  private spent = 0;
  private readonly providers: Map<string, Provider>;

  constructor(private readonly opts: RouterOptions) {
    this.providers = new Map(opts.providers.map((p) => [p.name, p]));
  }

  get spentUsd(): number {
    return roundUsd(this.spent);
  }

  async complete(task: Task, prompt: string, opts: { system?: string; maxTokens?: number } = {}) {
    const maxTokens = opts.maxTokens ?? 300;
    const errors: string[] = [];
    for (const choice of this.opts.routes[task]) {
      const provider = this.providers.get(choice.provider);
      if (!provider) continue;
      const worstCase = ((prompt.length / 4) * choice.inPerMTok + maxTokens * choice.outPerMTok) / 1e6;
      if (this.spent + worstCase > this.opts.budgetUsd) throw new BudgetExceededError(this.spent, this.opts.budgetUsd);
      try {
        const res = await provider.complete({
          model: choice.model,
          system: opts.system,
          prompt,
          maxTokens,
          signal: AbortSignal.timeout(this.opts.timeoutMs ?? 20_000),
        });
        const cost = roundUsd((res.inputTokens * choice.inPerMTok + res.outputTokens * choice.outPerMTok) / 1e6);
        this.spent += cost;
        await this.opts.onCost?.({ task, provider: choice.provider, model: choice.model, costUsd: cost, ok: true });
        return { text: res.text, provider: choice.provider, model: choice.model, costUsd: cost, fallbackUsed: errors.length > 0 };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        errors.push(`${choice.provider}/${choice.model}: ${message}`);
        await this.opts.onCost?.({ task, provider: choice.provider, model: choice.model, costUsd: 0, ok: false, error: message });
      }
    }
    throw new AllProvidersFailedError(task, errors.length ? errors : ['no configured provider']);
  }
}

/** Anthropic Messages API. */
export function anthropicProvider(apiKey: string, fetchImpl: typeof fetch = fetch): Provider {
  return {
    name: 'anthropic',
    async complete(req) {
      const res = await fetchImpl('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        signal: req.signal,
        headers: { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
        body: JSON.stringify({
          model: req.model,
          max_tokens: req.maxTokens,
          system: req.system,
          messages: [{ role: 'user', content: req.prompt }],
        }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = (await res.json()) as { content: Array<{ type: string; text?: string }>; usage: { input_tokens: number; output_tokens: number } };
      return {
        text: body.content.filter((c) => c.type === 'text').map((c) => c.text).join(''),
        inputTokens: body.usage.input_tokens,
        outputTokens: body.usage.output_tokens,
      };
    },
  };
}

/** OpenAI Chat Completions API. */
export function openaiProvider(apiKey: string, fetchImpl: typeof fetch = fetch): Provider {
  return {
    name: 'openai',
    async complete(req) {
      const res = await fetchImpl('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        signal: req.signal,
        headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({
          model: req.model,
          max_tokens: req.maxTokens,
          messages: [...(req.system ? [{ role: 'system', content: req.system }] : []), { role: 'user', content: req.prompt }],
        }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = (await res.json()) as { choices: Array<{ message: { content: string } }>; usage: { prompt_tokens: number; completion_tokens: number } };
      return { text: body.choices[0]?.message.content ?? '', inputTokens: body.usage.prompt_tokens, outputTokens: body.usage.completion_tokens };
    },
  };
}

/**
 * Builds the router from the environment. With no API keys it returns null and the engine
 * relies on its deterministic judge alone, which is how the offline demo and tests run.
 */
export function routerFromEnv(budgetUsd: number, onCost?: RouterOptions['onCost']): Router | null {
  const providers: Provider[] = [];
  if (process.env.ANTHROPIC_API_KEY) providers.push(anthropicProvider(process.env.ANTHROPIC_API_KEY));
  if (process.env.OPENAI_API_KEY && process.env.OPENAI_MODEL) providers.push(openaiProvider(process.env.OPENAI_API_KEY));
  if (providers.length === 0) return null;

  const models = process.env.ROUTER_MODELS ? (JSON.parse(process.env.ROUTER_MODELS) as Partial<Record<Task, string>>) : {};
  const price = (name: string, fallback: number) => Number(process.env[name] ?? fallback);
  const anthropic = (model: string): ModelChoice => ({ provider: 'anthropic', model, inPerMTok: price('PRICE_IN_PER_MTOK', 1), outPerMTok: price('PRICE_OUT_PER_MTOK', 5) });
  const openai: ModelChoice[] = process.env.OPENAI_MODEL
    ? [{ provider: 'openai', model: process.env.OPENAI_MODEL, inPerMTok: price('OPENAI_IN_PER_MTOK', 1), outPerMTok: price('OPENAI_OUT_PER_MTOK', 4) }]
    : [];

  return new Router({
    providers,
    budgetUsd,
    onCost,
    routes: {
      judge: [anthropic(models.judge ?? 'claude-haiku-5-5'), ...openai],
      plan: [anthropic(models.plan ?? 'claude-sonnet-5-5'), ...openai],
    },
  });
}
