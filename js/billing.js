/* Client-side subscription & 14-day free trial helper for Canopy (Basic $10/mo & Pro Unlimited $30/mo) */
(function () {
  const CACHE_KEY = 'canopy_sub_cache_v1';

  const PLANS = {
    basic: {
      id: 'basic',
      name: 'Basic',
      price: '$10',
      period: '/month',
      maxFarms: 1,
      features: [
        '1 farm property with real satellite GPS maps',
        'Unlimited fields, crops, herds, pins & tasks',
        'Up to 50 aerial / drone flights & canopy trends',
        'Automatic cloud sync on iPhone, Android & desktop',
        'Offline field mode + JSON / GeoJSON backups'
      ]
    },
    pro: {
      id: 'pro',
      name: 'Pro Unlimited',
      price: '$30',
      period: '/month',
      maxFarms: Infinity,
      features: [
        'Unlimited farms & properties',
        'Unlimited aerial / drone flights & photo history',
        'Full KML / GeoJSON import & export',
        'Split, Blend & Dual comparison + VARI canopy analysis',
        'Priority support & automatic multi-device sync'
      ]
    }
  };

  function getCached() {
    try { return JSON.parse(localStorage.getItem(CACHE_KEY) || 'null'); } catch { return null; }
  }

  function setCached(sub) {
    if (sub) localStorage.setItem(CACHE_KEY, JSON.stringify(sub));
    else localStorage.removeItem(CACHE_KEY);
  }

  function summarize(sub) {
    if (!sub) {
      return {
        plan: 'trial',
        status: 'guest',
        isOwner: false,
        isActive: false,
        isTrial: false,
        isLocked: false,
        daysLeft: 14,
        maxFarms: Infinity,
        planLabel: 'Free Demo'
      };
    }

    const now = Date.now();
    const trialEnd = sub.trial_ends_at ? Date.parse(sub.trial_ends_at) : now + 14 * 86400000;
    const daysLeft = Math.max(0, Math.ceil((trialEnd - now) / 86400000));
    const isOwner = Boolean(sub.is_owner);
    const isActive = isOwner || sub.status === 'active';
    const isTrial = !isActive && sub.status === 'trialing' && trialEnd > now;
    const isLocked = !isOwner && !isActive && !isTrial;

    let maxFarms = Infinity;
    if (isActive && !isOwner && sub.plan === 'basic') maxFarms = 1;
    if (isLocked) maxFarms = 0;

    let planLabel = '14-Day Trial';
    if (isOwner) planLabel = 'Owner (Pro)';
    else if (sub.status === 'active' && sub.plan === 'pro') planLabel = 'Pro Unlimited';
    else if (sub.status === 'active' && sub.plan === 'basic') planLabel = 'Basic';
    else if (isTrial) planLabel = `Trial · ${daysLeft}d left`;
    else if (sub.status === 'past_due') planLabel = 'Payment Due';
    else planLabel = 'Trial Ended';

    return {
      ...sub,
      isOwner,
      isActive,
      isTrial,
      isLocked,
      daysLeft,
      maxFarms,
      planLabel
    };
  }

  async function fetchSubscription() {
    const cloud = window.AcrelineCloud;
    if (!cloud?.isConfigured() || !cloud?.getSession()?.access_token) {
      setCached(null);
      return summarize(null);
    }
    const cfg = cloud.getConfig();
    const sess = cloud.getSession();
    try {
      const res = await fetch(`${cfg.url}/rest/v1/subscriptions?select=*&limit=1`, {
        method: 'GET',
        headers: {
          apikey: cfg.anonKey,
          Authorization: `Bearer ${sess.access_token}`
        }
      });
      if (!res.ok) {
        // Table not installed yet -> gracefully treat as open trial until billing_schema.sql is run
        if (res.status === 404 || res.status === 401) {
          return summarize(getCached());
        }
        return summarize(getCached());
      }
      const rows = await res.json();
      const row = rows?.[0] || null;
      if (row) setCached(row);
      return summarize(row);
    } catch {
      return summarize(getCached());
    }
  }

  async function startCheckout(plan) {
    const cloud = window.AcrelineCloud;
    const cfg = cloud.getConfig();
    const sess = cloud.getSession();
    if (!sess?.access_token) throw new Error('Please sign in or create your free account first.');

    const returnUrl = window.location.origin + window.location.pathname;
    const res = await fetch(`${cfg.url}/functions/v1/create-checkout`, {
      method: 'POST',
      headers: {
        apikey: cfg.anonKey,
        Authorization: `Bearer ${sess.access_token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ action: 'checkout', plan, returnUrl })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.url) {
      throw new Error(data.error || 'Online checkout is not active yet — see supabase/STRIPE_SETUP.md to finish connecting Stripe.');
    }
    window.location.href = data.url;
  }

  async function openPortal() {
    const cloud = window.AcrelineCloud;
    const cfg = cloud.getConfig();
    const sess = cloud.getSession();
    if (!sess?.access_token) throw new Error('Please sign in first.');

    const returnUrl = window.location.origin + window.location.pathname;
    const res = await fetch(`${cfg.url}/functions/v1/create-checkout`, {
      method: 'POST',
      headers: {
        apikey: cfg.anonKey,
        Authorization: `Bearer ${sess.access_token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ action: 'portal', returnUrl })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.url) {
      throw new Error(data.error || 'Billing portal is not active yet — finish Stripe setup in supabase/STRIPE_SETUP.md.');
    }
    window.location.href = data.url;
  }

  window.CanopyBilling = {
    PLANS,
    summarize,
    getCached,
    fetchSubscription,
    startCheckout,
    openPortal
  };
})();
