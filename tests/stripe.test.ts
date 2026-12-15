import Stripe from 'stripe';
import { describe, expect, it } from 'vitest';
import { asSystem } from '../src/lib/db';
import { handleStripeEvent, verifyStripeEvent } from '../src/lib/billing';
import { newTenant, pool } from './helpers';

const stripe = new Stripe('sk_test_dummy');
const secret = 'whsec_test_secret';
let counter = 0;

function signed(type: string, object: Record<string, unknown>, created = Math.floor(Date.now() / 1000)) {
  const payload = JSON.stringify({ id: `evt_test_${++counter}_${Date.now()}`, object: 'event', type, created, data: { object } });
  return { payload, header: stripe.webhooks.generateTestHeaderString({ payload, secret }) };
}

const planOf = (tenantId: string) =>
  asSystem(pool(), async (sql) => (await sql.query<{ plan: string }>('SELECT plan FROM tenants WHERE id = $1', [tenantId])).rows[0]!.plan);

describe('Stripe webhooks', () => {
  it('upgrades the plan from a correctly signed checkout event', async () => {
    const t = await newTenant();
    const { payload, header } = signed('checkout.session.completed', { id: 'cs_1', object: 'checkout.session', client_reference_id: t, customer: 'cus_1', subscription: `sub_${t}` });
    const event = verifyStripeEvent(stripe, payload, header, secret);
    expect(await handleStripeEvent(pool(), event)).toBe('applied');
    expect(await planOf(t)).toBe('pro');
  });

  it('rejects an event with a bad or missing signature', () => {
    const { payload } = signed('checkout.session.completed', {});
    const forged = stripe.webhooks.generateTestHeaderString({ payload, secret: 'whsec_attacker' });
    expect(() => verifyStripeEvent(stripe, payload, forged, secret)).toThrow();
    expect(() => verifyStripeEvent(stripe, payload, null, secret)).toThrow('Missing Stripe-Signature header');
    const tampered = signed('checkout.session.completed', { client_reference_id: 'x' });
    expect(() => verifyStripeEvent(stripe, tampered.payload.replace('"x"', '"y"'), tampered.header, secret)).toThrow();
  });

  it('applies a redelivered event only once', async () => {
    const t = await newTenant();
    const { payload, header } = signed('checkout.session.completed', { id: 'cs_2', object: 'checkout.session', client_reference_id: t, customer: `cus_${t}`, subscription: `sub_${t}` });
    const event = verifyStripeEvent(stripe, payload, header, secret);
    expect(await handleStripeEvent(pool(), event)).toBe('applied');
    expect(await handleStripeEvent(pool(), event)).toBe('duplicate');
  });

  it('ignores an older event that arrives after a newer one', async () => {
    const t = await newTenant();
    const now = Math.floor(Date.now() / 1000);
    const sub = (status: string) => ({ id: `sub_${t}`, object: 'subscription', status, customer: `cus_${t}`, metadata: { tenant_id: t }, items: { data: [] } });
    const newer = signed('customer.subscription.updated', sub('active'), now);
    const older = signed('customer.subscription.updated', sub('past_due'), now - 60);
    expect(await handleStripeEvent(pool(), verifyStripeEvent(stripe, newer.payload, newer.header, secret))).toBe('applied');
    expect(await handleStripeEvent(pool(), verifyStripeEvent(stripe, older.payload, older.header, secret))).toBe('stale');
    expect(await planOf(t)).toBe('pro');
  });

  it('moves the customer back to free when the subscription is cancelled', async () => {
    const t = await newTenant();
    const now = Math.floor(Date.now() / 1000);
    const start = signed('checkout.session.completed', { client_reference_id: t, customer: `cus_${t}`, subscription: `sub_${t}` }, now - 10);
    await handleStripeEvent(pool(), verifyStripeEvent(stripe, start.payload, start.header, secret));
    // No metadata on purpose: the tenant is found through the stored subscription id.
    const end = signed('customer.subscription.deleted', { id: `sub_${t}`, object: 'subscription', status: 'canceled', customer: `cus_${t}`, items: { data: [] } }, now);
    expect(await handleStripeEvent(pool(), verifyStripeEvent(stripe, end.payload, end.header, secret))).toBe('applied');
    expect(await planOf(t)).toBe('free');
  });
});
