-- ============================================================================
-- ParkBnB Notification Security Hardening & Trigger Alignment
-- STATUS: REVIEW REQUIRED — DO NOT APPLY TO PRODUCTION WITHOUT STAGING TEST
--
-- Fixes identified in audit:
--   1. Revoke EXECUTE from PUBLIC/anon/authenticated on SECURITY DEFINER
--      notification helper functions (restrict strictly to service_role) and
--      pin search_path = public.
--   2. Align trg_bookings_sync_notification_jobs target function
--      (schedule_booking_notification_jobs) with the current -15m reminder /
--      end_time auto-checkout workflow (removing legacy -10m / +10m jobs).
-- ============================================================================

-- 1. Harden cleanup_expired_notifications (from 20261217000001)
DO $$
BEGIN
  IF to_regprocedure('public.cleanup_expired_notifications(integer)') IS NOT NULL THEN
    ALTER FUNCTION public.cleanup_expired_notifications(integer) SET search_path = public;
    REVOKE ALL ON FUNCTION public.cleanup_expired_notifications(integer) FROM PUBLIC, anon, authenticated;
    GRANT EXECUTE ON FUNCTION public.cleanup_expired_notifications(integer) TO service_role;
  END IF;
END $$;

-- 2. Harden auto_checkout_expired_bookings (from 20261210000001)
DO $$
BEGIN
  IF to_regprocedure('public.auto_checkout_expired_bookings()') IS NOT NULL THEN
    ALTER FUNCTION public.auto_checkout_expired_bookings() SET search_path = public;
    REVOKE ALL ON FUNCTION public.auto_checkout_expired_bookings() FROM PUBLIC, anon, authenticated;
    GRANT EXECUTE ON FUNCTION public.auto_checkout_expired_bookings() TO service_role;
  END IF;
END $$;

-- 3. Harden schedule_booking_checkout_jobs (from 20261210000001)
DO $$
BEGIN
  IF to_regprocedure('public.schedule_booking_checkout_jobs(uuid)') IS NOT NULL THEN
    ALTER FUNCTION public.schedule_booking_checkout_jobs(uuid) SET search_path = public;
    REVOKE ALL ON FUNCTION public.schedule_booking_checkout_jobs(uuid) FROM PUBLIC, anon, authenticated;
    GRANT EXECUTE ON FUNCTION public.schedule_booking_checkout_jobs(uuid) TO service_role;
  END IF;
END $$;

-- 4. Align schedule_booking_notification_jobs with -15m reminder + end_time auto-checkout
--    (preserves existing RETURNS integer signature so triggers/callers remain compatible)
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
  v_booking record;
  v_version integer;
  v_version_key text;
  v_inserted integer := 0;
  v_row_count integer := 0;
BEGIN
  SELECT id, customer_id, provider_id, space_id, booking_reference,
         status, checkout_status, end_time, extension_count, schedule_version
  INTO v_booking
  FROM public.bookings
  WHERE id = p_booking_id;

  IF NOT FOUND THEN
    RETURN 0;
  END IF;

  -- Cancel any previously pending jobs for this booking
  PERFORM public.cancel_booking_notification_jobs(p_booking_id, 'Rescheduled checkout jobs');

  -- Only schedule for active confirmed bookings that have not checked out / cancelled
  IF v_booking.status::text NOT IN ('confirmed', 'checked_in', 'active', 'in_progress') THEN
    RETURN 0;
  END IF;
  IF COALESCE(v_booking.checkout_status, '') IN ('completed', 'auto_completed', 'vacant_confirmed') THEN
    RETURN 0;
  END IF;

  v_version := GREATEST(1, COALESCE(v_booking.schedule_version, COALESCE(v_booking.extension_count, 0) + 1));
  v_version_key := v_booking.end_time::text || ':v' || v_version::text || ':ext' || COALESCE(v_booking.extension_count, 0)::text;

  -- 15-minute pre-checkout reminder
  INSERT INTO public.notification_jobs (
    booking_id, user_id, recipient_role, job_type, event_type,
    scheduled_at, status, attempt_count, max_attempts,
    idempotency_key, booking_schedule_version, payload
  )
  VALUES (
    v_booking.id,
    v_booking.customer_id,
    'customer',
    'reminder_15m',
    'CHECKOUT_REMINDER_15M',
    v_booking.end_time - interval '15 minutes',
    'pending',
    0,
    3,
    'job:reminder_15m:' || v_booking.id::text || ':' || v_version_key,
    v_version,
    jsonb_build_object(
      'booking_reference', v_booking.booking_reference,
      'space_id', v_booking.space_id,
      'end_time', v_booking.end_time,
      'schedule_version', v_version,
      'display_timezone', 'Asia/Kolkata'
    )
  )
  ON CONFLICT (idempotency_key) DO NOTHING;
  GET DIAGNOSTICS v_row_count = ROW_COUNT;
  v_inserted := v_inserted + v_row_count;

  -- Checkout due (auto-checkout at end_time)
  INSERT INTO public.notification_jobs (
    booking_id, user_id, recipient_role, job_type, event_type,
    scheduled_at, status, attempt_count, max_attempts,
    idempotency_key, booking_schedule_version, payload
  )
  VALUES (
    v_booking.id,
    v_booking.customer_id,
    'customer',
    'checkout_due',
    'CHECKOUT_AUTO_COMPLETED',
    v_booking.end_time,
    'pending',
    0,
    3,
    'job:checkout_due:' || v_booking.id::text || ':' || v_version_key,
    v_version,
    jsonb_build_object(
      'booking_reference', v_booking.booking_reference,
      'space_id', v_booking.space_id,
      'end_time', v_booking.end_time,
      'schedule_version', v_version,
      'display_timezone', 'Asia/Kolkata'
    )
  )
  ON CONFLICT (idempotency_key) DO NOTHING;
  GET DIAGNOSTICS v_row_count = ROW_COUNT;
  v_inserted := v_inserted + v_row_count;

  RETURN v_inserted;
END;
$$;

REVOKE ALL ON FUNCTION public.schedule_booking_notification_jobs(uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.schedule_booking_notification_jobs(uuid, integer) TO service_role;
