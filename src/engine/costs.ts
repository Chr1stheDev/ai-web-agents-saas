/**
 * Unit costs used to account for every operation. The defaults are estimates for a small
 * cloud setup (bandwidth for a plain request, CPU time for a browser render). Override them
 * with your own measured numbers through the COST_* environment variables.
 */
function num(name: string, fallback: number): number {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v >= 0 ? v : fallback;
}

export const COSTS = {
  http: num('COST_HTTP_USD', 0.00002),
  feed: num('COST_FEED_USD', 0.00002),
  browser: num('COST_BROWSER_USD', 0.002),
  evidence: num('COST_EVIDENCE_USD', 0.0015),
};

export const DEFAULT_RUN_BUDGET_USD = num('RUN_BUDGET_USD', 0.05);

export function roundUsd(n: number): number {
  return Math.round(n * 1e6) / 1e6;
}
