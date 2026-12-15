import { getPool, withTenant } from './db';
import { PLAN_LIMITS, type Plan } from './billing';

export interface DashboardData {
  tenant: { name: string; plan: Plan };
  limit: number;
  agents: Array<{
    id: string;
    name: string;
    instruction: string;
    sources: string[];
    last_status: string | null;
    last_started: Date | null;
    last_new: number | null;
    last_cost: string | null;
  }>;
  results: Array<{
    id: string;
    title: string;
    snippet: string | null;
    score: string;
    reasons: string[];
    method: string;
    source_url: string;
    item_url: string | null;
    has_evidence: boolean;
    agent_name: string;
    found_at: Date;
  }>;
  /** Latest state per source. shot_id points at the most recent screenshot of what was seen there. */
  unreadable: Array<{ id: string; source_url: string; reason: string; last_method: string; detail: string | null; shot_id: string | null; at: Date }>;
  runs: Array<{ id: string; agent_name: string; status: string; started_at: Date; attempts: number; new_results: number; sources_unreadable: number; cost_usd: string }>;
  spend30d: string;
}

/** Everything the dashboard shows, read as the tenant: row level security applies to every query. */
export async function dashboardData(tenantId: string): Promise<DashboardData> {
  return withTenant(getPool(), tenantId, async (sql) => {
    const tenant = (await sql.query<{ name: string; plan: Plan }>('SELECT name, plan FROM tenants')).rows[0]!;
    const agents = await sql.query(
      `SELECT a.id, a.name, a.instruction, a.sources,
              r.status AS last_status, r.started_at AS last_started, r.new_results AS last_new, r.cost_usd AS last_cost
       FROM agents a
       LEFT JOIN LATERAL (SELECT * FROM runs WHERE agent_id = a.id ORDER BY started_at DESC LIMIT 1) r ON true
       ORDER BY a.created_at`,
    );
    const results = await sql.query(
      `SELECT r.id, r.title, r.snippet, r.score, r.reasons, r.method, r.source_url, r.item_url,
              r.screenshot_path IS NOT NULL AS has_evidence, a.name AS agent_name, r.found_at
       FROM results r JOIN agents a ON a.id = r.agent_id
       ORDER BY r.score DESC, r.found_at DESC LIMIT 50`,
    );
    const unreadable = await sql.query(
      `SELECT DISTINCT ON (u.source_url) u.id, u.source_url, u.reason, u.last_method, u.detail, u.at,
              (SELECT s.id FROM unreadable s WHERE s.source_url = u.source_url AND s.screenshot_path IS NOT NULL ORDER BY s.at DESC LIMIT 1) AS shot_id
       FROM unreadable u ORDER BY u.source_url, u.at DESC`,
    );
    const runs = await sql.query(
      `SELECT r.id, a.name AS agent_name, r.status, r.started_at, r.attempts, r.new_results, r.sources_unreadable, r.cost_usd
       FROM runs r JOIN agents a ON a.id = r.agent_id ORDER BY r.started_at DESC LIMIT 10`,
    );
    const spend = await sql.query<{ total: string }>(`SELECT COALESCE(sum(cost_usd), 0)::text AS total FROM runs WHERE started_at > now() - interval '30 days'`);
    return {
      tenant,
      limit: PLAN_LIMITS[tenant.plan].agents,
      agents: agents.rows,
      results: results.rows,
      unreadable: unreadable.rows,
      runs: runs.rows,
      spend30d: spend.rows[0]!.total,
    };
  });
}
