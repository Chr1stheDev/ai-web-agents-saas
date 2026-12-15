import { Header } from '../header';
import { getPool, withTenant } from '@/src/lib/db';
import { PLAN_LIMITS, type Plan } from '@/src/lib/billing';
import { requireSession } from '@/src/lib/session';

export const dynamic = 'force-dynamic';

export default async function Billing({ searchParams }: { searchParams: Promise<{ checkout?: string; error?: string }> }) {
  const { tenantId } = await requireSession();
  const params = await searchParams;
  const { tenant, sub } = await withTenant(getPool(), tenantId, async (sql) => ({
    tenant: (await sql.query<{ name: string; plan: Plan }>('SELECT name, plan FROM tenants')).rows[0]!,
    sub: (await sql.query<{ status: string; current_period_end: Date | null }>('SELECT status, current_period_end FROM subscriptions')).rows[0],
  }));

  return (
    <>
      <Header company={tenant.name} plan={tenant.plan} />
      <main>
        {params.error && <div className="alert error">{params.error}</div>}
        {params.checkout === 'success' && <div className="alert info">Payment received. The plan switches as soon as Stripe confirms the subscription.</div>}
        <h1>Billing</h1>
        <p className="muted">Payments run through Stripe Checkout. The plan changes only from Stripe&apos;s signed webhook, never from the browser.</p>
        <div className="two" style={{ marginTop: 20 }}>
          <div className="panel">
            <h2 style={{ marginTop: 0 }}>Free</h2>
            <p>{PLAN_LIMITS.free.agents} agents</p>
            {tenant.plan === 'free' && <span className="badge">current plan</span>}
          </div>
          <div className="panel">
            <h2 style={{ marginTop: 0 }}>Pro</h2>
            <p>Up to {PLAN_LIMITS.pro.agents} agents, connected sessions, scheduled runs</p>
            {tenant.plan === 'pro' ? (
              <p><span className="badge pro">current plan</span> {sub?.status && <span className="muted">Stripe status: {sub.status}{sub.current_period_end ? `, renews ${new Date(sub.current_period_end).toLocaleDateString('en-GB')}` : ''}</span>}</p>
            ) : (
              <form action="/api/stripe/checkout" method="post"><button type="submit">Upgrade with Stripe</button></form>
            )}
          </div>
        </div>
      </main>
    </>
  );
}
