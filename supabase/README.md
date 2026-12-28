# Connecting Acreline to Supabase (Cloud Sync Across iPhone, Android & Computer)

Acreline works offline-first out of the box with local IndexedDB storage. Connecting a free **Supabase** project enables accounts, encrypted multi-device sync, and private cloud storage for your drone photography.

## 1. Create a Supabase Project
1. Sign up at [supabase.com](https://supabase.com) and click **New Project**.
2. Open **SQL Editor → New Query**, paste the contents of `supabase/schema.sql`, and click **Run**.
   - This creates the `farms`, `captures`, `fields`, `livestock`, `livestock_logs`, `observations`, `crop_logs`, and `tasks` tables with Row-Level Security (RLS) so each account only sees its own data.
   - It also creates a private `drone-imagery` Storage bucket for your uploaded drone photos.

## 2. Connect Acreline to Your Project
In **Project Settings → API**, copy your:
- **Project URL** (looks like `https://your-project.supabase.co`)
- **Publishable / Anon Key** (`sb_publishable_...` or `eyJ...`)

You can connect either way:
- **In the app (easiest):** Open Acreline → **Cloud Sync** (top-right slider icon) → paste your Project URL and Anon Key → create your account or sign in.
- **Baked into your GitHub Pages deploy:** Put your URL and public Anon Key into `js/config.js` before pushing. (Never put a `service_role` key in client code!)

## 3. Recommended Auth Settings
In **Authentication → URL Configuration**:
- Set **Site URL** to your live GitHub Pages URL (e.g., `https://<username>.github.io/acreline/`).
- Add the same URL to **Redirect URLs** if you use magic-link sign-in.
