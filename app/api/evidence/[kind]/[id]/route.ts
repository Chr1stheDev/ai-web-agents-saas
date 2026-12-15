import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { getPool, withTenant } from '@/src/lib/db';
import { currentSession } from '@/src/lib/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f-]{36}$/i;

/** Serves a screenshot only to the customer it belongs to. Anyone else gets the same 404. */
export async function GET(_req: Request, ctx: { params: Promise<{ kind: string; id: string }> }) {
  const { kind, id } = await ctx.params;
  const session = await currentSession();
  if (!session || !UUID.test(id) || (kind !== 'result' && kind !== 'unreadable')) return new Response('Not found', { status: 404 });

  const rel = await withTenant(getPool(), session.tenantId, async (sql) => {
    const table = kind === 'result' ? 'results' : 'unreadable';
    const { rows } = await sql.query<{ screenshot_path: string | null }>(`SELECT screenshot_path FROM ${table} WHERE id = $1`, [id]);
    return rows[0]?.screenshot_path ?? null;
  });
  if (!rel) return new Response('Not found', { status: 404 });

  const root = path.resolve(process.env.EVIDENCE_DIR ?? './data/evidence');
  const file = path.resolve(root, rel);
  if (!file.startsWith(root + path.sep)) return new Response('Not found', { status: 404 });
  try {
    const png = await readFile(file);
    return new Response(new Uint8Array(png), { headers: { 'content-type': 'image/png', 'cache-control': 'private, max-age=3600' } });
  } catch {
    return new Response('Not found', { status: 404 });
  }
}
