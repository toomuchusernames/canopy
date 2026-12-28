/* Pre-configured public Supabase client connection for Canopy.
 * Uses ONLY the public Project URL and Publishable client key (safe for public web apps; protected by RLS).
 * Never put a secret or service_role key in this file.
 */
window.ACRELINE_CONFIG = {
  supabaseUrl: 'https://kbufhzhicvztkoplzzif.supabase.co',
  supabaseAnonKey: 'sb_publishable_HNKWgSFYCay-Uy1vqDamXQ_ftEpKJ3U',
  // Set to true later when ready to enable the 14-day trial & Stripe subscriptions ($10/$30)
  billingEnabled: false
};
