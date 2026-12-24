-- Fix enum cast error: invalid input value for enum booking_status: "checked_in"

DO $$
BEGIN
  ALTER TYPE public.booking_status ADD VALUE IF NOT EXISTS 'checked_in';
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  ALTER TYPE public.booking_status ADD VALUE IF NOT EXISTS 'in_progress';
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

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
