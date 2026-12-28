// Supabase Edge Function: stripe-webhook
// Receives verified Stripe subscription events and updates public.subscriptions using service_role.
// Deploy with: supabase functions deploy stripe-webhook --no-verify-jwt
// Required secrets:
//   STRIPE_WEBHOOK_SECRET  (whsec_...)
//   STRIPE_PRICE_BASIC     (price_... for $10/mo)
//   STRIPE_PRICE_PRO       (price_... for $30/mo)

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

function hex(buf: ArrayBuffer) {
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function verifyStripeSignature(payload: string, sigHeader: string, secret: string) {
  const parts = Object.fromEntries(sigHeader.split(',').map((kv) => {
    const idx = kv.indexOf('=');
    return [kv.slice(0, idx), kv.slice(idx + 1)];
  }));
  const timestamp = parts.t;
  const expectedSig = parts.v1;
  if (!timestamp || !expectedSig) return false;

  // Reject stale replay events (> 5 min)
  const age = Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp));
  if (isNaN(age) || age > 300) return false;

  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const signed = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${timestamp}.${payload}`));
  const computed = hex(signed);
  return computed === expectedSig;
}

function mapStripeStatus(st: string) {
  if (st === 'active') return 'active';
  if (st === 'trialing') return 'trialing';
  if (st === 'past_due' || st === 'unpaid') return 'past_due';
  if (st === 'canceled' || st === 'incomplete_expired') return 'canceled';
  return 'expired';
}

function resolvePlan(subObj: any, priceBasic: string, pricePro: string) {
  const metaPlan = subObj?.metadata?.plan;
  if (metaPlan === 'pro' || metaPlan === 'basic') return metaPlan;
  const priceId = subObj?.items?.data?.[0]?.price?.id;
  if (priceId && pricePro && priceId === pricePro) return 'pro';
  if (priceId && priceBasic && priceId === priceBasic) return 'basic';
  return 'basic';
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 });

  try {
    const webhookSecret = Deno.env.get('STRIPE_WEBHOOK_SECRET') || '';
    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const priceBasic = Deno.env.get('STRIPE_PRICE_BASIC') || '';
    const pricePro = Deno.env.get('STRIPE_PRICE_PRO') || '';

    const rawBody = await req.text();
    const sigHeader = req.headers.get('Stripe-Signature') || '';

    if (!webhookSecret || !(await verifyStripeSignature(rawBody, sigHeader, webhookSecret))) {
      return new Response('Invalid signature', { status: 400 });
    }

    const event = JSON.parse(rawBody);
    const admin = createClient(supabaseUrl, serviceKey);

    if (
      event.type === 'customer.subscription.created' ||
      event.type === 'customer.subscription.updated' ||
      event.type === 'customer.subscription.deleted'
    ) {
      const s = event.data.object;
      const customerId = typeof s.customer === 'string' ? s.customer : s.customer?.id;
      const userId = s.metadata?.supabase_user_id || null;
      const status = event.type === 'customer.subscription.deleted' ? 'canceled' : mapStripeStatus(s.status);
      const plan = status === 'canceled' ? 'trial' : resolvePlan(s, priceBasic, pricePro);
      const periodEnd = s.current_period_end ? new Date(s.current_period_end * 1000).toISOString() : null;

      const patch = {
        plan,
        status,
        stripe_customer_id: customerId,
        stripe_subscription_id: s.id,
        current_period_end: periodEnd,
        cancel_at_period_end: Boolean(s.cancel_at_period_end),
        updated_at: new Date().toISOString()
      };

      if (userId) {
        await admin.from('subscriptions').upsert({ user_id: userId, ...patch }, { onConflict: 'user_id' });
      } else if (customerId) {
        await admin.from('subscriptions').update(patch).eq('stripe_customer_id', customerId);
      }
    } else if (event.type === 'checkout.session.completed') {
      const session = event.data.object;
      const userId = session.metadata?.supabase_user_id;
      const customerId = typeof session.customer === 'string' ? session.customer : session.customer?.id;
      const plan = session.metadata?.plan === 'pro' ? 'pro' : 'basic';
      if (userId) {
        await admin.from('subscriptions').upsert({
          user_id: userId,
          plan,
          status: 'active',
          stripe_customer_id: customerId || null,
          stripe_subscription_id: typeof session.subscription === 'string' ? session.subscription : null,
          updated_at: new Date().toISOString()
        }, { onConflict: 'user_id' });
      }
    }

    return new Response(JSON.stringify({ received: true }), {
      headers: { 'Content-Type': 'application/json' }
    });
  } catch (err) {
    return new Response(JSON.stringify({ error: err instanceof Error ? err.message : 'Webhook error' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' }
    });
  }
});
