-- ============================================================================
-- 20261202000002_firebase_fcm_notifications.sql
-- Complete Supabase Database Architecture for Real-Time Notifications & FCM Push
-- Strictly NO Email / SMTP / Resend tables or columns.
-- Uses Asia/Kolkata for display context and UTC timestamptz for all storage.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- Ensure bookings has schedule_version for safe extension rescheduling
ALTER TABLE public.bookings
  ADD COLUMN IF NOT EXISTS schedule_version integer NOT NULL DEFAULT 1;

-- Shared updated_at trigger function
CREATE OR REPLACE FUNCTION public.set_updated_at_timestamp()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

-- Bump booking schedule_version whenever booking schedule changes
CREATE OR REPLACE FUNCTION public.bump_booking_schedule_version()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF (NEW.start_time IS DISTINCT FROM OLD.start_time)
     OR (NEW.end_time IS DISTINCT FROM OLD.end_time) THEN
    NEW.schedule_version := COALESCE(OLD.schedule_version, 1) + 1;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_bookings_bump_schedule_version ON public.bookings;
CREATE TRIGGER trg_bookings_bump_schedule_version
  BEFORE UPDATE ON public.bookings
  FOR EACH ROW
  EXECUTE FUNCTION public.bump_booking_schedule_version();

-- ============================================================================
-- 1A. public.notifications — Authoritative In-App Notification Records
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  booking_id uuid REFERENCES public.bookings(id) ON DELETE SET NULL,
  recipient_role text NOT NULL CHECK (recipient_role IN ('customer', 'provider', 'admin')) DEFAULT 'customer',
  title text NOT NULL,
  message text NOT NULL,
  notification_type text NOT NULL,
  data jsonb NOT NULL DEFAULT '{}'::jsonb,
  link text,
  actions_json jsonb,
  idempotency_key text UNIQUE,
  is_read boolean NOT NULL DEFAULT false,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Safe additive alignment if partial table pre-existed
ALTER TABLE public.notifications
  ADD COLUMN IF NOT EXISTS booking_id uuid REFERENCES public.bookings(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS recipient_role text NOT NULL DEFAULT 'customer',
  ADD COLUMN IF NOT EXISTS notification_type text,
  ADD COLUMN IF NOT EXISTS data jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS link text,
  ADD COLUMN IF NOT EXISTS actions_json jsonb,
  ADD COLUMN IF NOT EXISTS idempotency_key text,
  ADD COLUMN IF NOT EXISTS is_read boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS read_at timestamptz;

-- Ensure Realtime receives full old/new rows on filtered updates
ALTER TABLE public.notifications REPLICA IDENTITY FULL;

-- Prevent authenticated users from modifying anything except read status on notifications
CREATE OR REPLACE FUNCTION public.guard_notification_user_update()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.user_id IS DISTINCT FROM OLD.user_id
       OR NEW.booking_id IS DISTINCT FROM OLD.booking_id
       OR NEW.recipient_role IS DISTINCT FROM OLD.recipient_role
       OR NEW.title IS DISTINCT FROM OLD.title
       OR NEW.message IS DISTINCT FROM OLD.message
       OR NEW.notification_type IS DISTINCT FROM OLD.notification_type
       OR NEW.data IS DISTINCT FROM OLD.data
       OR NEW.link IS DISTINCT FROM OLD.link
       OR NEW.actions_json IS DISTINCT FROM OLD.actions_json
       OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
       OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
      RAISE EXCEPTION 'Authenticated users may only update read status on their notifications.';
    END IF;
    IF NEW.is_read = true AND NEW.read_at IS NULL THEN
      NEW.read_at := now();
    ELSIF NEW.is_read = false THEN
      NEW.read_at := NULL;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_notification_user_update ON public.notifications;
CREATE TRIGGER trg_guard_notification_user_update
  BEFORE UPDATE ON public.notifications
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_notification_user_update();

-- ============================================================================
-- 1B. public.notification_devices — FCM Device Registration Tokens
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.notification_devices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  fcm_token text NOT NULL UNIQUE,
  platform text NOT NULL CHECK (platform IN ('web', 'android', 'ios')) DEFAULT 'web',
  device_name text,
  user_agent text,
  is_active boolean NOT NULL DEFAULT true,
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.notification_devices
  ADD COLUMN IF NOT EXISTS device_name text,
  ADD COLUMN IF NOT EXISTS user_agent text,
  ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS last_seen_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS revoked_at timestamptz,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

DROP TRIGGER IF EXISTS trg_notification_devices_updated_at ON public.notification_devices;
CREATE TRIGGER trg_notification_devices_updated_at
  BEFORE UPDATE ON public.notification_devices
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at_timestamp();

-- ============================================================================
-- 1C. public.notification_preferences — Push + In-App Only (NO Email)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.notification_preferences (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL UNIQUE REFERENCES public.profiles(id) ON DELETE CASCADE,
  push_enabled boolean NOT NULL DEFAULT true,
  in_app_enabled boolean NOT NULL DEFAULT true,
  checkout_reminders_enabled boolean NOT NULL DEFAULT true,
  booking_alerts_enabled boolean NOT NULL DEFAULT true,
  overstay_alerts_enabled boolean NOT NULL DEFAULT true,
  admin_alerts_enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.notification_preferences
  ADD COLUMN IF NOT EXISTS id uuid DEFAULT gen_random_uuid(),
  ADD COLUMN IF NOT EXISTS push_enabled boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS in_app_enabled boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS checkout_reminders_enabled boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS booking_alerts_enabled boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS overstay_alerts_enabled boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS admin_alerts_enabled boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

DROP TRIGGER IF EXISTS trg_notification_preferences_updated_at ON public.notification_preferences;
CREATE TRIGGER trg_notification_preferences_updated_at
  BEFORE UPDATE ON public.notification_preferences
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at_timestamp();

-- ============================================================================
-- 1D. public.notification_jobs — Scheduled Notification & Checkout Queue
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.notification_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id uuid REFERENCES public.bookings(id) ON DELETE SET NULL,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  recipient_role text NOT NULL CHECK (recipient_role IN ('customer', 'provider', 'admin')) DEFAULT 'customer',
  job_type text NOT NULL,
  event_type text NOT NULL,
  scheduled_at timestamptz NOT NULL,
  status text NOT NULL CHECK (status IN ('pending', 'processing', 'completed', 'failed', 'cancelled')) DEFAULT 'pending',
  attempt_count integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL DEFAULT 3,
  idempotency_key text NOT NULL UNIQUE,
  booking_schedule_version integer NOT NULL DEFAULT 1,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  last_error text,
  processed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.notification_jobs
  ADD COLUMN IF NOT EXISTS booking_schedule_version integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS attempt_count integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS max_attempts integer NOT NULL DEFAULT 3,
  ADD COLUMN IF NOT EXISTS payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS last_error text,
  ADD COLUMN IF NOT EXISTS processed_at timestamptz,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

DROP TRIGGER IF EXISTS trg_notification_jobs_updated_at ON public.notification_jobs;
CREATE TRIGGER trg_notification_jobs_updated_at
  BEFORE UPDATE ON public.notification_jobs
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at_timestamp();

-- ============================================================================
-- 1E. public.notification_deliveries — Verified FCM Push & In-App Audit
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.notification_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  notification_id uuid REFERENCES public.notifications(id) ON DELETE CASCADE,
  job_id uuid REFERENCES public.notification_jobs(id) ON DELETE SET NULL,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  device_id uuid REFERENCES public.notification_devices(id) ON DELETE SET NULL,
  channel text NOT NULL CHECK (channel IN ('push', 'in_app')),
  status text NOT NULL CHECK (status IN ('pending', 'sent', 'failed', 'skipped')) DEFAULT 'pending',
  provider_message_id text,
  provider_response jsonb,
  error_code text,
  error_message text,
  attempt_count integer NOT NULL DEFAULT 0,
  sent_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ============================================================================
-- 2. Performance Indexes
-- ============================================================================
CREATE INDEX IF NOT EXISTS idx_notifications_user_created
  ON public.notifications (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_notifications_user_unread
  ON public.notifications (user_id, is_read, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_notifications_booking
  ON public.notifications (booking_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_notification_devices_user_active
  ON public.notification_devices (user_id, is_active, last_seen_at DESC);

CREATE INDEX IF NOT EXISTS idx_notification_preferences_user
  ON public.notification_preferences (user_id);

CREATE INDEX IF NOT EXISTS idx_notification_jobs_pending_due
  ON public.notification_jobs (status, scheduled_at ASC);

CREATE INDEX IF NOT EXISTS idx_notification_jobs_booking
  ON public.notification_jobs (booking_id, status, scheduled_at ASC);

CREATE INDEX IF NOT EXISTS idx_notification_jobs_user
  ON public.notification_jobs (user_id, status, scheduled_at DESC);

CREATE INDEX IF NOT EXISTS idx_notification_deliveries_notification
  ON public.notification_deliveries (notification_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_notification_deliveries_user
  ON public.notification_deliveries (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_notification_deliveries_retry
  ON public.notification_deliveries (channel, status, attempt_count, created_at);

-- ============================================================================
-- 3. Row Level Security (RLS) — Verified ParkBnB Authorization
-- ============================================================================
ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notification_devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notification_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notification_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notification_deliveries ENABLE ROW LEVEL SECURITY;

-- notifications: users read own notifications (verified admins via public.is_admin()); users update ONLY own read status
DROP POLICY IF EXISTS "Users can view own notifications" ON public.notifications;
CREATE POLICY "Users can view own notifications"
  ON public.notifications FOR SELECT TO authenticated
  USING (user_id = auth.uid() OR public.is_admin());

DROP POLICY IF EXISTS "Users can mark own notifications read" ON public.notifications;
CREATE POLICY "Users can mark own notifications read"
  ON public.notifications FOR UPDATE TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());

-- notification_devices: strict owner-only access so NO other user (nor client) can read someone else's FCM tokens
DROP POLICY IF EXISTS "Users can view own notification devices" ON public.notification_devices;
CREATE POLICY "Users can view own notification devices"
  ON public.notification_devices FOR SELECT TO authenticated
  USING (user_id = auth.uid());

DROP POLICY IF EXISTS "Users can register own notification devices" ON public.notification_devices;
CREATE POLICY "Users can register own notification devices"
  ON public.notification_devices FOR INSERT TO authenticated
  WITH CHECK (user_id = auth.uid());

DROP POLICY IF EXISTS "Users can update own notification devices" ON public.notification_devices;
CREATE POLICY "Users can update own notification devices"
  ON public.notification_devices FOR UPDATE TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());

DROP POLICY IF EXISTS "Users can delete own notification devices" ON public.notification_devices;
CREATE POLICY "Users can delete own notification devices"
  ON public.notification_devices FOR DELETE TO authenticated
  USING (user_id = auth.uid());

-- notification_preferences: strict user isolation
DROP POLICY IF EXISTS "Users can view own notification preferences" ON public.notification_preferences;
CREATE POLICY "Users can view own notification preferences"
  ON public.notification_preferences FOR SELECT TO authenticated
  USING (user_id = auth.uid());

DROP POLICY IF EXISTS "Users can upsert own notification preferences" ON public.notification_preferences;
CREATE POLICY "Users can upsert own notification preferences"
  ON public.notification_preferences FOR INSERT TO authenticated
  WITH CHECK (user_id = auth.uid());

DROP POLICY IF EXISTS "Users can update own notification preferences" ON public.notification_preferences;
CREATE POLICY "Users can update own notification preferences"
  ON public.notification_preferences FOR UPDATE TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());

-- notification_jobs: ONLY verified admins can inspect; ZERO client INSERT/UPDATE/DELETE policies
DROP POLICY IF EXISTS "Admin staff can inspect notification jobs" ON public.notification_jobs;
CREATE POLICY "Admin staff can inspect notification jobs"
  ON public.notification_jobs FOR SELECT TO authenticated
  USING (public.is_admin());

-- notification_deliveries: recipient (own rows) or verified admins can inspect; ZERO client INSERT/UPDATE/DELETE policies
DROP POLICY IF EXISTS "Admin staff can inspect notification deliveries" ON public.notification_deliveries;
DROP POLICY IF EXISTS "Users and admins can inspect own notification deliveries" ON public.notification_deliveries;
CREATE POLICY "Users and admins can inspect own notification deliveries"
  ON public.notification_deliveries FOR SELECT TO authenticated
  USING (user_id = auth.uid() OR public.is_admin());

-- ============================================================================
-- 4. Automatic Scheduling, Cancellation & Concurrency-Safe Claiming Functions
-- ============================================================================

-- Cancel obsolete pending/processing jobs when a booking is cancelled, completed, or rescheduled
CREATE OR REPLACE FUNCTION public.cancel_booking_notification_jobs(
  p_booking_id uuid,
  p_reason text DEFAULT 'Superseded by booking update'
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_cancelled integer := 0;
BEGIN
  UPDATE public.notification_jobs
  SET
    status = 'cancelled',
    last_error = COALESCE(p_reason, 'Cancelled'),
    updated_at = now()
  WHERE booking_id = p_booking_id
    AND status IN ('pending', 'processing');

  GET DIAGNOSTICS v_cancelled = ROW_COUNT;
  RETURN v_cancelled;
END;
$$;

-- Create or reschedule -10m, 0m checkout, and +10m overdue jobs for a booking
CREATE OR REPLACE FUNCTION public.schedule_booking_notification_jobs(
  p_booking_id uuid,
  p_grace_minutes integer DEFAULT NULL
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_booking public.bookings%ROWTYPE;
  v_grace integer := 10;
  v_version integer := 1;
  v_inserted integer := 0;
  v_cnt integer := 0;
  v_payload jsonb;
BEGIN
  SELECT * INTO v_booking
  FROM public.bookings
  WHERE id = p_booking_id;

  IF NOT FOUND THEN
    RETURN 0;
  END IF;

  IF v_booking.status NOT IN ('confirmed', 'active') THEN
    RETURN 0;
  END IF;

  IF p_grace_minutes IS NOT NULL THEN
    v_grace := GREATEST(0, LEAST(60, p_grace_minutes));
  ELSE
    SELECT COALESCE(pp.overstay_grace_minutes, 10)
    INTO v_grace
    FROM public.provider_profiles pp
    WHERE pp.id = v_booking.provider_id;
    v_grace := COALESCE(v_grace, 10);
  END IF;

  v_version := COALESCE(v_booking.schedule_version, 1);

  -- Cancel stale jobs from older schedule versions or prior runs before inserting current schedule
  PERFORM public.cancel_booking_notification_jobs(
    p_booking_id,
    'Rescheduled for booking schedule version v' || v_version::text
  );

  v_payload := jsonb_build_object(
    'booking_reference', v_booking.booking_reference,
    'space_id', v_booking.space_id,
    'end_time', v_booking.end_time,
    'display_timezone', 'Asia/Kolkata',
    'schedule_version', v_version
  );

  -- 1) 10 minutes BEFORE checkout (customer reminder + owner heads-up)
  INSERT INTO public.notification_jobs (
    booking_id, user_id, recipient_role, job_type, event_type,
    scheduled_at, status, attempt_count, max_attempts,
    idempotency_key, booking_schedule_version, payload
  ) VALUES (
    v_booking.id,
    v_booking.customer_id,
    'customer',
    'reminder_10m',
    'CHECKOUT_REMINDER_10M',
    v_booking.end_time - interval '10 minutes',
    'pending',
    0,
    3,
    'job:reminder_10m:' || v_booking.id::text || ':v' || v_version::text,
    v_version,
    v_payload
  )
  ON CONFLICT (idempotency_key) DO NOTHING;
  GET DIAGNOSTICS v_cnt = ROW_COUNT;
  v_inserted := v_inserted + v_cnt;

  -- 2) Exact scheduled checkout deadline (0m)
  INSERT INTO public.notification_jobs (
    booking_id, user_id, recipient_role, job_type, event_type,
    scheduled_at, status, attempt_count, max_attempts,
    idempotency_key, booking_schedule_version, payload
  ) VALUES (
    v_booking.id,
    v_booking.customer_id,
    'customer',
    'checkout_due',
    'CHECKOUT_TIME_ENDED',
    v_booking.end_time,
    'pending',
    0,
    3,
    'job:checkout_due:' || v_booking.id::text || ':v' || v_version::text,
    v_version,
    v_payload
  )
  ON CONFLICT (idempotency_key) DO NOTHING;
  GET DIAGNOSTICS v_cnt = ROW_COUNT;
  v_inserted := v_inserted + v_cnt;

  -- 3) 10 minutes (or configured grace minutes) AFTER checkout if still overdue/unconfirmed
  INSERT INTO public.notification_jobs (
    booking_id, user_id, recipient_role, job_type, event_type,
    scheduled_at, status, attempt_count, max_attempts,
    idempotency_key, booking_schedule_version, payload
  ) VALUES (
    v_booking.id,
    v_booking.provider_id,
    'provider',
    'grace_expired_overdue',
    'GRACE_PERIOD_EXPIRED_OVERDUE',
    v_booking.end_time + make_interval(mins => v_grace),
    'pending',
    0,
    3,
    'job:grace_expired_overdue:' || v_booking.id::text || ':v' || v_version::text,
    v_version,
    v_payload
  )
  ON CONFLICT (idempotency_key) DO NOTHING;
  GET DIAGNOSTICS v_cnt = ROW_COUNT;
  v_inserted := v_inserted + v_cnt;

  RETURN v_inserted;
END;
$$;

-- Transactional row-locked claim for concurrent workers / Edge Functions (FOR UPDATE SKIP LOCKED)
CREATE OR REPLACE FUNCTION public.claim_due_notification_jobs(
  p_limit integer DEFAULT 50
)
RETURNS SETOF public.notification_jobs
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  RETURN QUERY
  WITH due_ids AS (
    SELECT nj.id
    FROM public.notification_jobs nj
    WHERE nj.status = 'pending'
      AND nj.scheduled_at <= now()
      AND nj.attempt_count < nj.max_attempts
    ORDER BY nj.scheduled_at ASC
    LIMIT GREATEST(1, LEAST(200, COALESCE(p_limit, 50)))
    FOR UPDATE SKIP LOCKED
  )
  UPDATE public.notification_jobs nj
  SET
    status = 'processing',
    attempt_count = nj.attempt_count + 1,
    updated_at = now()
  FROM due_ids
  WHERE nj.id = due_ids.id
  RETURNING nj.*;
END;
$$;

-- Record final job processing outcome cleanly
CREATE OR REPLACE FUNCTION public.record_notification_job_outcome(
  p_job_id uuid,
  p_success boolean,
  p_error text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_job public.notification_jobs%ROWTYPE;
BEGIN
  SELECT * INTO v_job FROM public.notification_jobs WHERE id = p_job_id;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  IF p_success THEN
    UPDATE public.notification_jobs
    SET status = 'completed', processed_at = now(), last_error = NULL, updated_at = now()
    WHERE id = p_job_id;
  ELSE
    UPDATE public.notification_jobs
    SET
      status = CASE WHEN v_job.attempt_count >= v_job.max_attempts THEN 'failed' ELSE 'pending' END,
      last_error = COALESCE(p_error, 'Delivery processing failed'),
      updated_at = now()
    WHERE id = p_job_id;
  END IF;
END;
$$;

-- Lock privileged job functions strictly to backend / service_role execution
REVOKE ALL ON FUNCTION public.cancel_booking_notification_jobs(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_booking_notification_jobs(uuid, text) TO service_role;

REVOKE ALL ON FUNCTION public.schedule_booking_notification_jobs(uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.schedule_booking_notification_jobs(uuid, integer) TO service_role;

REVOKE ALL ON FUNCTION public.claim_due_notification_jobs(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_due_notification_jobs(integer) TO service_role;

REVOKE ALL ON FUNCTION public.record_notification_job_outcome(uuid, boolean, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_notification_job_outcome(uuid, boolean, text) TO service_role;

-- Automatic booking lifecycle trigger: keep notification_jobs synchronized with bookings
CREATE OR REPLACE FUNCTION public.trg_sync_booking_notification_jobs()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- Cancel pending reminders if booking is completed, cancelled, expired, or physically vacant
  IF NEW.status IN ('completed', 'cancelled_by_customer', 'cancelled_by_provider', 'cancelled_by_admin', 'expired', 'payment_failed')
     OR COALESCE(NEW.checkout_status, '') = 'CHECKOUT_COMPLETED'
     OR COALESCE(NEW.occupancy_status, '') = 'vacant_confirmed' THEN
    PERFORM public.cancel_booking_notification_jobs(
      NEW.id,
      'Booking closed/vacant (' || COALESCE(NEW.checkout_status, NEW.status::text) || ')'
    );
    RETURN NEW;
  END IF;

  -- Schedule/reschedule when newly confirmed/active or end_time changed
  IF TG_OP = 'INSERT' AND NEW.status IN ('confirmed', 'active') THEN
    PERFORM public.schedule_booking_notification_jobs(NEW.id, NULL);
  ELSIF TG_OP = 'UPDATE' AND (
    (OLD.status NOT IN ('confirmed', 'active') AND NEW.status IN ('confirmed', 'active'))
    OR (NEW.status IN ('confirmed', 'active') AND NEW.end_time IS DISTINCT FROM OLD.end_time)
  ) THEN
    PERFORM public.schedule_booking_notification_jobs(NEW.id, NULL);
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_bookings_sync_notification_jobs ON public.bookings;
CREATE TRIGGER trg_bookings_sync_notification_jobs
  AFTER INSERT OR UPDATE OF status, end_time, checkout_status, occupancy_status ON public.bookings
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_sync_booking_notification_jobs();

-- ============================================================================
-- 5. Enable Supabase Realtime on public.notifications
-- ============================================================================
DO $$
BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE public.notifications;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN undefined_object THEN NULL;
END $$;

-- ============================================================================
-- 6. Supabase pg_cron + pg_net Scheduler (1-minute cadence -> Edge Function)
-- Note: Requires pg_cron and pg_net extensions and Vault secrets
--       'supabase_project_url' and 'supabase_secret_key'.
-- ============================================================================
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron')
     AND EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_net') THEN
    PERFORM cron.unschedule('parkbnb-process-notifications-every-minute')
    WHERE EXISTS (
      SELECT 1 FROM cron.job WHERE jobname = 'parkbnb-process-notifications-every-minute'
    );

    PERFORM cron.schedule(
      'parkbnb-process-notifications-every-minute',
      '* * * * *',
      $cron$
      SELECT net.http_post(
        url := COALESCE(
          (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'supabase_project_url' LIMIT 1),
          'https://vfgagycdlphosxkjfxuv.supabase.co'
        ) || '/functions/v1/process-notifications',
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'apikey', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'supabase_secret_key' LIMIT 1)
        ),
        body := jsonb_build_object('source', 'pg_cron', 'triggered_at', now())
      );
      $cron$
    );
  END IF;
EXCEPTION WHEN OTHERS THEN
  NULL;
END $$;
