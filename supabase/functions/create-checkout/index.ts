// Supabase Edge Function: create-checkout
// Creates a Stripe Checkout Session (Basic $10/mo or Pro Unlimited $30/mo) or Billing Portal Session.
// Deploy with: supabase functions deploy create-checkout
// Required secrets:
//   STRIPE_SECRET_KEY      (sk_test_... or sk_live_...)
//   STRIPE_PRICE_BASIC     (price_... for $10/mo)
//   STRIPE_PRICE_PRO       (price_... for $30/mo)

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
};

async function stripeRequest(path: string, secretKey: string, params: Record<string, string>) {
  const res = await fetch(`https://api.stripe.com/v1${path}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${secretKey}`,
      'Content-Type': 'application/x-www-form-urlencoded'
    },
    body: new URLSearchParams(params).toString()
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data?.error?.message || `Stripe request failed (${res.status})`);
  }
  return data;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });

  try {
    const authHeader = req.headers.get('Authorization') || '';
    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const anonKey = Deno.env.get('SUPABASE_ANON_KEY')!;
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const stripeKey = Deno.env.get('STRIPE_SECRET_KEY') || '';
    const priceBasic = Deno.env.get('STRIPE_PRICE_BASIC') || '';
    const pricePro = Deno.env.get('STRIPE_PRICE_PRO') || '';

    if (!stripeKey) {
      return new Response(JSON.stringify({ error: 'Stripe is not configured yet. Add STRIPE_SECRET_KEY in Supabase Edge Function Secrets.' }), {
        status: 503,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    // Verify signed-in user from JWT
    const userClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authHeader } }
    });
    const { data: { user }, error: userErr } = await userClient.auth.getUser();
    if (userErr || !user) {
      return new Response(JSON.stringify({ error: 'Please sign in first.' }), {
        status: 401,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    const body = await req.json().catch(() => ({}));
    const action = body.action || 'checkout';
    const plan = body.plan === 'pro' ? 'pro' : 'basic';
    const returnUrl = typeof body.returnUrl === 'string' && body.returnUrl.startsWith('http')
      ? body.returnUrl
      : 'https://toomuchusernames.github.io/canopy/';

    const admin = createClient(supabaseUrl, serviceKey);
    const { data: sub } = await admin
      .from('subscriptions')
      .select('stripe_customer_id')
      .eq('user_id', user.id)
      .maybeSingle();

    let customerId = sub?.stripe_customer_id || '';
    if (!customerId) {
      const cust = await stripeRequest('/customers', stripeKey, {
        email: user.email || '',
        'metadata[supabase_user_id]': user.id
      });
      customerId = cust.id;
      await admin.from('subscriptions').upsert({
        user_id: user.id,
        stripe_customer_id: customerId,
        updated_at: new Date().toISOString()
      }, { onConflict: 'user_id' });
    }

    // Billing Portal (update card / switch plan / cancel subscription)
    if (action === 'portal') {
      const portal = await stripeRequest('/billing_portal/sessions', stripeKey, {
        customer: customerId,
        return_url: returnUrl
      });
      return new Response(JSON.stringify({ url: portal.url }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    // Hosted Stripe Checkout for Basic ($10/mo) or Pro Unlimited ($30/mo)
    const priceId = plan === 'pro' ? pricePro : priceBasic;
    if (!priceId) {
      return new Response(JSON.stringify({ error: `Missing STRIPE_PRICE_${plan.toUpperCase()} secret.` }), {
        status: 503,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    const session = await stripeRequest('/checkout/sessions', stripeKey, {
      mode: 'subscription',
      customer: customerId,
      'line_items[0][price]': priceId,
      'line_items[0][quantity]': '1',
      success_url: `${returnUrl}${returnUrl.includes('?') ? '&' : '?'}billing=success`,
      cancel_url: `${returnUrl}${returnUrl.includes('?') ? '&' : '?'}billing=canceled`,
      allow_promotion_codes: 'true',
      'metadata[supabase_user_id]': user.id,
      'metadata[plan]': plan,
      'subscription_data[metadata][supabase_user_id]': user.id,
      'subscription_data[metadata][plan]': plan
    });

    return new Response(JSON.stringify({ url: session.url }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  } catch (err) {
    return new Response(JSON.stringify({ error: err instanceof Error ? err.message : 'Checkout error' }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  }
});
