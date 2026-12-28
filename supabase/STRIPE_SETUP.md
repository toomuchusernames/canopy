# Canopy Subscriptions Setup (14-Day Free Trial + Stripe)

Your plans:
- **Free Trial:** 14 days automatically on sign-up, **no credit card required**
- **Basic:** **$10/month** (1 farm, unlimited fields/records, drone photography & canopy trends, cloud sync)
- **Pro Unlimited:** **$30/month** (unlimited farms, unlimited aerial flights & cloud photo storage)
- **Demo Farm:** stays open for everyone before signing up

---

## Step 1 — Run the billing SQL once in Supabase
Open your [Supabase SQL Editor](https://supabase.com/dashboard/project/kbufhzhicvztkoplzzif/sql/new), paste `supabase/billing_schema.sql`, and click **Run**.

To keep **your own founder account** free forever (never paywalled), run this one line right after with your email:
```sql
update public.subscriptions
set is_owner = true, plan = 'pro', status = 'active'
where user_id = (select id from auth.users where email = 'YOUR-EMAIL@EXAMPLE.COM');
```

## Step 2 — Create your 2 plans in Stripe
1. Sign up at [stripe.com](https://stripe.com) and finish activating your account (bank account for payouts).
2. Go to **Products → Add product**:
   - **Canopy Basic** — Recurring, **$10.00 / month** → copy its Price ID (`price_...`)
   - **Canopy Pro Unlimited** — Recurring, **$30.00 / month** → copy its Price ID (`price_...`)
3. Copy your **Secret key** (`sk_test_...` first for testing, then `sk_live_...` when ready).
4. Under **Settings → Billing → Customer Portal**, turn on card updates, plan switching, and cancellations.

## Step 3 — Deploy the 2 Edge Functions (Supabase Dashboard or CLI)
Add these 4 secrets in **Supabase → Project Settings → Edge Functions → Secrets**:
- `STRIPE_SECRET_KEY` = `sk_...`
- `STRIPE_PRICE_BASIC` = `price_...` ($10/mo)
- `STRIPE_PRICE_PRO` = `price_...` ($30/mo)
- `STRIPE_WEBHOOK_SECRET` = `whsec_...` (from Step 4 below)

Then deploy from a computer with the Supabase CLI:
```bash
supabase login
supabase link --project-ref kbufhzhicvztkoplzzif
supabase functions deploy create-checkout
supabase functions deploy stripe-webhook --no-verify-jwt
```

## Step 4 — Connect the Stripe Webhook
1. In **Stripe → Developers → Webhooks → Add endpoint**:
   - **Endpoint URL:** `https://kbufhzhicvztkoplzzif.supabase.co/functions/v1/stripe-webhook`
   - **Events to listen for:**
     - `checkout.session.completed`
     - `customer.subscription.created`
     - `customer.subscription.updated`
     - `customer.subscription.deleted`
2. Copy the **Signing secret** (`whsec_...`) and save it as `STRIPE_WEBHOOK_SECRET` in Supabase.

## Step 5 — Test & Go Live
- Sign up with a test email in Canopy → verify the **14 days left in your free trial** banner appears.
- Click **Upgrade** → complete Stripe checkout using Stripe's test card (`4242 4242 ...`).
- Verify Canopy flips straight to **Basic ($10/mo)** or **Pro Unlimited ($30/mo)** and shows **Manage Billing**.
