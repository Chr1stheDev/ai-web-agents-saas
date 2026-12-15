import Stripe from 'stripe';
import { NextResponse } from 'next/server';
import { asSystem, getPool } from '@/src/lib/db';
import { createCheckout } from '@/src/lib/billing';
import { currentSession } from '@/src/lib/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST() {
  const session = await currentSession();
  const appUrl = process.env.APP_URL ?? 'http://localhost:3000';
  if (!session) return NextResponse.redirect(`${appUrl}/login`, 303);
  if (!process.env.STRIPE_SECRET_KEY || !process.env.STRIPE_PRICE_PRO) {
    return NextResponse.redirect(`${appUrl}/billing?error=${encodeURIComponent('Stripe is not configured on this server')}`, 303);
  }
  const email = await asSystem(getPool(), async (sql) => (await sql.query<{ email: string }>('SELECT email FROM users WHERE id = $1', [session.userId])).rows[0]?.email ?? '');
  const url = await createCheckout(new Stripe(process.env.STRIPE_SECRET_KEY), {
    tenantId: session.tenantId,
    email,
    priceId: process.env.STRIPE_PRICE_PRO,
    appUrl,
  });
  return NextResponse.redirect(url, 303);
}
