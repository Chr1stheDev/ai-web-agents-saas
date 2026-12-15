import Stripe from 'stripe';
import { NextResponse } from 'next/server';
import { getPool } from '@/src/lib/db';
import { handleStripeEvent, verifyStripeEvent } from '@/src/lib/billing';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret || !process.env.STRIPE_SECRET_KEY) return NextResponse.json({ error: 'Stripe is not configured' }, { status: 503 });
  const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);

  // The signature covers the exact bytes Stripe sent, so read the raw body, never parsed JSON.
  const raw = await req.text();
  let event: Stripe.Event;
  try {
    event = verifyStripeEvent(stripe, raw, req.headers.get('stripe-signature'), secret);
  } catch {
    return NextResponse.json({ error: 'Invalid signature' }, { status: 400 });
  }

  // A thrown error returns 500, the transaction rolls back, and Stripe retries the event later.
  const outcome = await handleStripeEvent(getPool(), event);
  return NextResponse.json({ received: true, outcome });
}
