# ParkBnB — Supabase Notification Architecture & Firebase FCM Implementation Report

## 1. Existing Tables Discovered on Live Supabase (`vfgagycdlphosxkjfxuv.supabase.co`)
Direct REST/OpenAPI inspection against the live Supabase project verified these existing tables and RPCs:
- **Existing Tables**: `audit_logs`, `availability_audit_logs`, `availability_rules`, `booking_holds`, `booking_price_lines`, `booking_status_events`, `bookings`, `cities`, `commission_rules`, `customer_data_access_logs`, `customer_vehicles`, `financial_ledger_entries`, `parking_space_photos`, `parking_space_vehicle_types`, `parking_spaces`, `payment_orders`, `payment_transactions`, `payment_webhook_events`, `profiles`, `properties`, `provider_blocks`, `provider_documents`, `provider_profiles`, `reviews`, `service_areas`, `support_messages`, `support_tickets`.
- **Existing Verified Admin Helper RPC**: `public.is_admin()` (`SECURITY DEFINER`).
- **Missing on Live Database Prior to Migration Execution**: All 5 notification tables (`notifications`, `notification_devices`, `notification_preferences`, `notification_jobs`, `notification_deliveries`) returned `404 PGRST205` on the live REST endpoint, confirming the new migration SQL files in `supabase/migrations/` have not yet been executed in the live Supabase SQL Editor.

---

## 2. Tables Defined & Configured in Migration SQL
Defined in [20261202000002_firebase_fcm_notifications.sql](file:///d:/parkbnb/supabase/migrations/20261202000002_firebase_fcm_notifications.sql) (without creating a duplicate `notification_events` table, removed from [20261202000001_overstay_and_checkout.sql](file:///d:/parkbnb/supabase/migrations/20261202000001_overstay_and_checkout.sql)):
1. **`public.notifications`** — authoritative in-app notification records (`id`, `user_id`, `booking_id` with `ON DELETE SET NULL`, `recipient_role`, `title`, `message`, `notification_type`, `data` JSONB, `link`, `actions_json`, `idempotency_key`, `is_read`, `read_at`, `created_at`). `REPLICA IDENTITY FULL` enabled for Realtime.
2. **`public.notification_devices`** — FCM tokens per user (`id`, `user_id`, `fcm_token` UNIQUE, `platform` CHECK `('web','android','ios')`, `device_name`, `user_agent`, `is_active`, `last_seen_at`, `revoked_at`, `created_at`, `updated_at`).
3. **`public.notification_preferences`** — per-user Push + In-App preferences ONLY, zero email columns (`id`, `user_id` UNIQUE FK, `push_enabled`, `in_app_enabled`, category toggles, `created_at`, `updated_at`).
4. **`public.notification_jobs`** — durable scheduled checkout reminders & alerts (`id`, `booking_id` `ON DELETE SET NULL`, `user_id`, `recipient_role`, `job_type`, `event_type`, `scheduled_at`, `status` CHECK `('pending','processing','completed','failed','cancelled')`, `attempt_count`, `max_attempts`, `idempotency_key` UNIQUE, `booking_schedule_version`, `payload`, `last_error`, `processed_at`, `created_at`, `updated_at`).
5. **`public.notification_deliveries`** — verified delivery audit log (`id`, `notification_id`, `job_id`, `user_id`, `device_id`, `channel` CHECK `('push','in_app')`, `status` CHECK `('pending','sent','failed','skipped')`, `provider_message_id`, `provider_response`, `error_code`, `error_message`, `attempt_count`, `sent_at`, `created_at`). Push rows record `'sent'` and `sent_at` strictly when Firebase returns a verified message ID.

---

## 3. Existing Tables Safely Extended
- **`public.bookings`** in [20261202000001_overstay_and_checkout.sql](file:///d:/parkbnb/supabase/migrations/20261202000001_overstay_and_checkout.sql) & [20261202000002_firebase_fcm_notifications.sql](file:///d:/parkbnb/supabase/migrations/20261202000002_firebase_fcm_notifications.sql):
  - Safely added `schedule_version integer NOT NULL DEFAULT 1` along with checkout/occupancy lifecycle columns via `ADD COLUMN IF NOT EXISTS` (zero drops/resets; existing booking/user/listing data preserved).
  - Removed email preference flags (`marketing_emails`, `notify_email`) from [database.ts](file:///d:/parkbnb/src/types/database.ts), [customer-actions.ts](file:///d:/parkbnb/src/server/actions/customer-actions.ts), [profile-actions.ts](file:///d:/parkbnb/src/server/actions/profile-actions.ts), [profile-client.tsx](file:///d:/parkbnb/src/app/(customer)/account/profile/profile-client.tsx), [supabase-repository.ts](file:///d:/parkbnb/src/lib/db/supabase-repository.ts), [otp-actions.ts](file:///d:/parkbnb/src/server/actions/otp-actions.ts), and [marketplace-store.ts](file:///d:/parkbnb/src/lib/store/marketplace-store.ts).

---

## 4. Keys, Indexes, Constraints & Triggers Added
- **Foreign Keys & Delete Rules**:
  - `user_id -> public.profiles(id) ON DELETE CASCADE` across all 5 tables.
  - `booking_id -> public.bookings(id) ON DELETE SET NULL` on `notifications` and `notification_jobs` so historical audit records survive even if bookings are archived/removed.
  - `notification_id -> public.notifications(id) ON DELETE CASCADE`, `job_id -> public.notification_jobs(id) ON DELETE SET NULL`, `device_id -> public.notification_devices(id) ON DELETE SET NULL` on `notification_deliveries`.
- **Unique Constraints**: `notifications.idempotency_key`, `notification_devices.fcm_token`, `notification_preferences.user_id`, `notification_jobs.idempotency_key`.
- **Indexes**:
  - `idx_notifications_user_created (user_id, created_at DESC)`
  - `idx_notifications_user_unread (user_id, is_read, created_at DESC)`
  - `idx_notifications_booking (booking_id, created_at DESC)`
  - `idx_notification_devices_user_active (user_id, is_active, last_seen_at DESC)`
  - `idx_notification_preferences_user (user_id)`
  - `idx_notification_jobs_pending_due (status, scheduled_at ASC)`
  - `idx_notification_jobs_booking (booking_id, status, scheduled_at ASC)`
  - `idx_notification_jobs_user (user_id, status, scheduled_at DESC)`
  - `idx_notification_deliveries_notification (notification_id, created_at DESC)`
  - `idx_notification_deliveries_user (user_id, created_at DESC)`
  - `idx_notification_deliveries_retry (channel, status, attempt_count, created_at)`
- **Triggers & Automatic Database Functions (`SECURITY DEFINER`)**:
  - `set_updated_at_timestamp()` trigger on `notification_devices`, `notification_preferences`, `notification_jobs`.
  - `bump_booking_schedule_version()` trigger on `bookings` incrementing `schedule_version` when `start_time` or `end_time` changes.
  - `guard_notification_user_update()` trigger on `notifications` ensuring authenticated users can update ONLY `is_read` and `read_at`.
  - `schedule_booking_notification_jobs(p_booking_id, p_grace_minutes)`, `cancel_booking_notification_jobs(p_booking_id, p_reason)`, `claim_due_notification_jobs(p_limit)` (using **`FOR UPDATE SKIP LOCKED`**), `record_notification_job_outcome(...)`, and trigger `trg_bookings_sync_notification_jobs` — all locked via `REVOKE ALL ... FROM PUBLIC, anon, authenticated; GRANT EXECUTE ... TO service_role`.

---

## 5. RLS Policies & Security Isolation
Enabled RLS on all 5 tables (`ALTER TABLE ... ENABLE ROW LEVEL SECURITY`):
- `notifications`: `SELECT` restricted to `user_id = auth.uid() OR public.is_admin()`; `UPDATE` restricted to `user_id = auth.uid()` (guarded by column trigger); zero client `INSERT`/`DELETE`.
- `notification_devices`: `SELECT`, `INSERT`, `UPDATE`, `DELETE` strictly restricted to `user_id = auth.uid()` so NO other user can read or tamper with another user's FCM tokens. Client APIs ([api/notifications/route.ts](file:///d:/parkbnb/src/app/api/notifications/route.ts), [devices/route.ts](file:///d:/parkbnb/src/app/api/notifications/devices/route.ts)) and Server Components redact `fcm_token` (`'protected'`).
- `notification_preferences`: `SELECT`, `INSERT`, `UPDATE` restricted to `user_id = auth.uid()`.
- `notification_jobs`: `SELECT` restricted strictly to `public.is_admin()`; zero client `INSERT`/`UPDATE`/`DELETE`.
- `notification_deliveries`: `SELECT` restricted to `user_id = auth.uid() OR public.is_admin()`; zero client `INSERT`/`UPDATE`/`DELETE`.

---

## 6. Realtime Configuration
- Migration adds `public.notifications` to `supabase_realtime` publication and sets `REPLICA IDENTITY FULL`.
- [notification-bell.tsx](file:///d:/parkbnb/src/components/notifications/notification-bell.tsx) and [notification-center.tsx](file:///d:/parkbnb/src/components/notifications/notification-center.tsx) open authenticated `postgres_changes` channels filtered by `user_id=eq.${userId}`, updating unread counts, dropdown bell items, full list, and read status in real time, and clean up channels via `supabase.removeChannel(channel)` on unmount AND `SIGNED_OUT` auth transitions.

---

## 7. Migration Filenames
- [20261202000001_overstay_and_checkout.sql](file:///d:/parkbnb/supabase/migrations/20261202000001_overstay_and_checkout.sql)
- [20261202000002_firebase_fcm_notifications.sql](file:///d:/parkbnb/supabase/migrations/20261202000002_firebase_fcm_notifications.sql)

---

## 8. Edge Functions Connected
- [supabase/functions/process-notifications/index.ts](file:///d:/parkbnb/supabase/functions/process-notifications/index.ts) (configured with `verify_jwt = false` in [supabase/config.toml](file:///d:/parkbnb/supabase/config.toml) and `withSupabase({ auth: 'secret' }, ...)` per `@supabase/server`):
  - Claims due jobs atomically via `admin.rpc('claim_due_notification_jobs', { p_limit: 100 })` (`FOR UPDATE SKIP LOCKED`).
  - Validates `booking_schedule_version` so superseded reminder jobs never fire after extensions or cancellations.
  - Inserts into `public.notifications`, sends FCM HTTP v1 pushes to active `notification_devices`, records `'sent'` + `sent_at` strictly upon Firebase `json.name` confirmation, revokes invalid tokens (`is_active: false`), retries failed deliveries (`attempt_count < 3`), and completes/fails jobs via `record_notification_job_outcome`.

---

## 9. Cron Scheduling Configuration
- **Supabase `pg_cron` + `pg_net`** (in migration `20261202000002`): Schedules `parkbnb-process-notifications-every-minute` (`* * * * *`) calling `/functions/v1/process-notifications` with `apikey` from Supabase Vault.
- **Vercel / App Cron** ([vercel.json](file:///d:/parkbnb/vercel.json)): Runs `/api/cron/checkout-monitor` (`*/5 * * * *`) and `/api/cron/cleanup` (`0 0 * * *`).

---

## 10. Tests Executed & Actual Verified Results
- **`npx tsc --noEmit`**: Exited with code `0` (zero TypeScript errors).
- **`npm test`** (`node --import tsx --test tests/**/*.test.*`): **69 suites / 247 tests ran — 247 passed, 0 failed, 0 skipped, 0 cancelled**, including all 11 subtests in [tests/firebase-notifications.test.ts](file:///d:/parkbnb/tests/firebase-notifications.test.ts) (FCM HTTP v1 payload safety, missing credential honesty, multi-device dispatch + idempotency deduplication, invalid token revocation, customer/owner/admin isolation, `-10m` / `0m` / `+10m` job scheduling & extension/cancellation invalidation, concurrent `claimDueNotificationJobs` mutual exclusion + `booking_schedule_version`, redacted client devices, store restart persistence, and zero email/SMTP/Resend checks).
- **`npm run build`**: Exited with code `0` (`✓ Compiled successfully in 17.0s`); all pages and API routes compiled cleanly.
- *Scope note*: Automated tests exercise in-memory/file-backed store simulation with injected Firebase transport mocks because live PostgreSQL migrations & Firebase service-account private keys are not yet applied in `.env.local` / live Supabase.

---

## 11. Remaining Manual Supabase & Environment Configuration
Because no `DATABASE_URL`, `SUPABASE_ACCESS_TOKEN`, or `FIREBASE_CLIENT_EMAIL`/`FIREBASE_PRIVATE_KEY` server key exists in `.env.local`, complete these manual steps in your Supabase & Firebase dashboards:
1. **Run SQL Migrations in Supabase SQL Editor** (in exact order):
   1. Run `supabase/migrations/20261202000001_overstay_and_checkout.sql`
   2. Run `supabase/migrations/20261202000002_firebase_fcm_notifications.sql`
2. **Deploy the Edge Function & Set Secrets** (using Supabase CLI locally or Dashboard):
   - Set Edge Function secrets: `FIREBASE_SERVICE_ACCOUNT_JSON` (or `FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, `FIREBASE_PRIVATE_KEY`).
   - Deploy: `supabase functions deploy process-notifications --no-verify-jwt`.
3. **Add Firebase Server Account Env Vars to `.env.local` & Vercel**:
   - Add `FIREBASE_SERVICE_ACCOUNT_JSON` (or `FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, `FIREBASE_PRIVATE_KEY`) alongside existing `NEXT_PUBLIC_FIREBASE_*` and `NEXT_PUBLIC_FIREBASE_VAPID_KEY`.
4. **Configure Vault Secrets for `pg_cron` (in Supabase SQL Editor)** (if using Supabase `pg_cron` + `pg_net`):
   - Enable `pg_cron` and `pg_net` extensions under **Database -> Extensions**.
   - Store Vault secrets `supabase_project_url` and `supabase_secret_key` (`sb_secret_...`), then re-run section 6 of `20261202000002_firebase_fcm_notifications.sql`.
5. **Post-Migration Verification SQL (Run in Supabase SQL Editor)**:
   ```sql
   SELECT tablename, rowsecurity FROM pg_tables WHERE schemaname = 'public' AND tablename LIKE 'notification%';
   SELECT tablename, policyname, cmd FROM pg_policies WHERE schemaname = 'public' AND tablename LIKE 'notification%';
   SELECT pubname, tablename FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND tablename = 'notifications';
   SELECT proname FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname LIKE '%notification%';
   ```
