import type Stripe from 'stripe';
import type pg from 'pg';
import { asSystem, type Sql } from './db';

export const PLAN_LIMITS = {
  free: { agents: 2 },
  pro: { agents: 100 },
} as const;

export type Plan = keyof typeof PLAN_LIMITS;
export type WebhookOutcome = 'applied' | 'duplicate' | 'stale' | 'ignored';

/** Rejects anything not signed by Stripe with this endpoint's secret. */
export function verifyStripeEvent(stripe: Stripe, rawBody: string, signature: string | null, secret: string): Stripe.Event {
  if (!signature) throw new Error('Missing Stripe-Signature header');
  return stripe.webhooks.constructEvent(rawBody, signature, secret);
}

export async function createCheckout(
  stripe: Stripe,
  input: { tenantId: string; email: string; priceId: string; appUrl: string },
): Promise<string> {
  const session = await stripe.checkout.sessions.create({
    mode: 'subscription',
    line_items: [{ price: input.priceId, quantity: 1 }],
    client_reference_id: input.tenantId,
    customer_email: input.email,
    metadata: { tenant_id: input.tenantId },
    subscription_data: { metadata: { tenant_id: input.tenantId } },
    success_url: `${input.appUrl}/billing?checkout=success`,
    cancel_url: `${input.appUrl}/billing?checkout=cancelled`,
  });
  if (!session.url) throw new Error('Stripe returned no checkout URL');
  return session.url;
}

const PAID = new Set(['active', 'trialing']);

async function applySubscription(
  sql: Sql,
  s: { tenantId: string; customerId: string | null; subscriptionId: string | null; status: string; periodEnd: number | null; eventAt: number },
): Promise<WebhookOutcome> {
  const plan: Plan = PAID.has(s.status) ? 'pro' : 'free';
  // The WHERE clause drops events older than the last one applied: Stripe does not guarantee order.
  const { rowCount } = await sql.query(
    `INSERT INTO subscriptions (tenant_id, stripe_customer_id, stripe_subscription_id, status, plan, current_period_end, last_event_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, to_timestamp($6), to_timestamp($7), now())
     ON CONFLICT (tenant_id) DO UPDATE SET
       stripe_customer_id = COALESCE(EXCLUDED.stripe_customer_id, subscriptions.stripe_customer_id),
       stripe_subscription_id = COALESCE(EXCLUDED.stripe_subscription_id, subscriptions.stripe_subscription_id),
       status = EXCLUDED.status,
       plan = EXCLUDED.plan,
       current_period_end = COALESCE(EXCLUDED.current_period_end, subscriptions.current_period_end),
       last_event_at = EXCLUDED.last_event_at,
       updated_at = now()
     WHERE subscriptions.last_event_at <= EXCLUDED.last_event_at`,
    [s.tenantId, s.customerId, s.subscriptionId, s.status, plan, s.periodEnd, s.eventAt],
  );
  if (rowCount === 0) return 'stale';
  await sql.query('UPDATE tenants SET plan = $2 WHERE id = $1', [s.tenantId, plan]);
  return 'applied';
}

const idOf = (v: string | { id: string } | null | undefined) => (typeof v === 'string' ? v : v?.id ?? null);

/**
 * Applies one verified Stripe event exactly once. The event id is recorded in the same
 * transaction as its effect: a redelivery is a no-op, and a failure rolls both back so
 * Stripe's retry applies it cleanly.
 */
export async function handleStripeEvent(pool: pg.Pool, event: Stripe.Event): Promise<WebhookOutcome> {
  return asSystem(pool, async (sql) => {
    const first = await sql.query('INSERT INTO stripe_events (id, type) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING', [event.id, event.type]);
    if (first.rowCount === 0) return 'duplicate';

    if (event.type === 'checkout.session.completed') {
      const session = event.data.object as Stripe.Checkout.Session;
      const tenantId = session.client_reference_id ?? session.metadata?.tenant_id;
      if (!tenantId) return 'ignored';
      return applySubscription(sql, {
        tenantId,
        customerId: idOf(session.customer),
        subscriptionId: idOf(session.subscription),
        status: 'active',
        periodEnd: null,
        eventAt: event.created,
      });
    }

    if (event.type === 'customer.subscription.updated' || event.type === 'customer.subscription.deleted') {
      const sub = event.data.object as Stripe.Subscription;
      let tenantId: string | undefined = sub.metadata?.tenant_id;
      if (!tenantId) {
        const { rows } = await sql.query<{ tenant_id: string }>('SELECT tenant_id FROM subscriptions WHERE stripe_subscription_id = $1', [sub.id]);
        tenantId = rows[0]?.tenant_id;
      }
      if (!tenantId) return 'ignored';
      // Newer API versions moved the period end onto the subscription items.
      const periodEnd = (sub.items?.data?.[0] as { current_period_end?: number } | undefined)?.current_period_end
        ?? (sub as unknown as { current_period_end?: number }).current_period_end
        ?? null;
      return applySubscription(sql, {
        tenantId,
        customerId: idOf(sub.customer as string | { id: string }),
        subscriptionId: sub.id,
        status: event.type === 'customer.subscription.deleted' ? 'canceled' : sub.status,
        periodEnd,
        eventAt: event.created,
      });
    }

    return 'ignored';
  });
}

/** Plan limit check, run as the tenant so the count only sees its own agents. */
export async function agentLimitReached(sql: Sql): Promise<{ reached: boolean; used: number; limit: number; plan: Plan }> {
  const { rows } = await sql.query<{ plan: Plan; used: string }>(
    'SELECT t.plan, (SELECT count(*) FROM agents) AS used FROM tenants t',
  );
  const plan = rows[0]?.plan ?? 'free';
  const used = Number(rows[0]?.used ?? 0);
  const limit = PLAN_LIMITS[plan].agents;
  return { reached: used >= limit, used, limit, plan };
}
