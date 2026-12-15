# ENVIRONMENT SETUP AND CONFIGURATION GUIDE

This document lists all environment variables, their purpose, scope, and instructions for local and production deployment.

## 1. Environment Variable Reference

| Variable | Scope | Required | Purpose & Format |
| :--- | :--- | :--- | :--- |
| `NEXT_PUBLIC_APP_URL` | Public / Browser | Yes | Root URL of application (e.g. `http://localhost:3000` or `https://parkbnb.in`) |
| `NEXT_PUBLIC_SUPABASE_URL` | Public / Browser | Yes | Supabase project API URL (e.g. `https://xyzproject.supabase.co`) |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Public / Browser | Yes | Supabase public anonymous API key for client queries governed by RLS |
| `SUPABASE_SERVICE_ROLE_KEY` | Server-Only | Yes | Supabase private administrative key for webhook processing & system RPCs |
| `SESSION_SECRET` | Server-Only | Optional | Stable secret used to sign local authentication sessions; keep unchanged to preserve existing sessions |
| `NEXT_PUBLIC_RAZORPAY_KEY_ID` | Public / Browser | Yes | Razorpay publishable Key ID for client checkout modal (`rzp_test_...` or `rzp_live_...`) |
| `RAZORPAY_KEY_SECRET` | Server-Only | Yes | Razorpay private secret key for order generation |
| `RAZORPAY_WEBHOOK_SECRET` | Server-Only | Yes | Secret string configured in Razorpay dashboard for HMAC-SHA256 signature verification |
| `NEXT_PUBLIC_GOOGLE_MAPS_API_KEY`| Public / Browser | Optional | Google Maps JavaScript API key restricted by HTTP referrers (Leaflet used if absent) |
| `EMAIL_PROVIDER_API_KEY` | Server-Only | Optional | Resend or Postmark API key for transactional emails |
| `EMAIL_FROM` | Server-Only | Optional | Verified sender address (e.g. `notifications@parkbnb.in`) |
| `CRON_SECRET` | Server-Only | Required in production | Random bearer secret required by both scheduled API endpoints; store it in Vercel and Supabase Vault, never in a `NEXT_PUBLIC_` variable |

### Scheduled booking lifecycle

Vercel Hobby only accepts daily cron schedules. The daily cleanup remains on Vercel; the five-minute booking lifecycle monitor is scheduled through Supabase `pg_cron` + `pg_net` and calls the existing `/api/cron/checkout-monitor` endpoint. The repository migration requires the Supabase `pg_cron`, `pg_net`, and Vault extensions, plus the two Vault secrets below, before it is applied.

1. Generate a random secret locally, for example with `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`.
2. Add it as `CRON_SECRET` in Vercel Project Settings → Environment Variables for Production, then redeploy. Keep it server-only.
3. In Supabase, enable the `pg_cron`, `pg_net`, and Vault extensions. In the SQL Editor, store the production app URL and the same secret in Vault (use your actual production URL and generated secret; do not commit them):

   ```sql
   select vault.create_secret('https://your-production-domain', 'parkbnb_app_url');
   select vault.create_secret('YOUR_GENERATED_CRON_SECRET', 'parkbnb_cron_secret');
   ```

4. Apply migrations with `supabase db push`. This creates or replaces the five-minute Supabase Cron job. Verify it in Supabase Dashboard → Integrations → Cron; its name is `parkbnb-booking-lifecycle-every-five-minutes`.
5. To rotate the cron secret, update `CRON_SECRET` in Vercel and `parkbnb_cron_secret` in Vault to the same new value, then redeploy. Adding `CRON_SECRET` no longer changes session signing. If the old `CRON_SECRET` was previously being used to sign sessions, set its old value as `SESSION_SECRET` before rotating it.

The existing Supabase `process-notifications` minute job is separate and remains unchanged. The lifecycle monitor performs booking expiry, pre-arrival and checkout reminders, automatic checkout/overstay reconciliation, expired-hold cleanup, and failed-notification retries. Checkout events and scheduled notification jobs use unique database idempotency keys to prevent duplicate processing. The in-process timer remains useful locally but is not relied on as a persistent Vercel background worker.

---

## 2. Truthful Configuration State Behavior

In accordance with rule 0.1.15 of the specification:
- If `NEXT_PUBLIC_SUPABASE_URL` or `NEXT_PUBLIC_SUPABASE_ANON_KEY` are not set, the application renders a prominent banner and operational setup view explaining that database connection credentials are required, directing the administrator or developer to configure `.env.local`.
- If Razorpay credentials are not set or in test mode, the checkout interface clearly reports the payment gateway configuration status.
- Zero fake or simulated live transactions are reported to the user.
