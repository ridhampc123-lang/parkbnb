-- ============================================================================
-- Migration: 15-Minute Pre-Checkout Reminder & Automatic Checkout Release
-- ============================================================================

-- 1. RPC to auto-complete any past confirmed/active bookings where scheduled end_time
-- has already passed and no manual overstay confirmation is set.
CREATE OR REPLACE FUNCTION public.auto_checkout_expired_bookings()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_updated integer := 0;
BEGIN
  UPDATE public.bookings
  SET
    status = 'completed',
    booking_state = 'completed',
    checkout_status = 'CHECKOUT_COMPLETED',
    occupancy_status = 'vacant_confirmed',
    gate_status = 'checked_out',
    check_out_at = COALESCE(check_out_at, end_time),
    departure_confirmed_at = COALESCE(departure_confirmed_at, now()),
    updated_at = now()
  WHERE status IN ('confirmed', 'active')
    AND end_time <= now()
    AND COALESCE(checkout_status, '') <> 'OVERSTAY_CONFIRMED'
    AND COALESCE(occupancy_status, '') <> 'overstay_confirmed';

  GET DIAGNOSTICS v_updated = ROW_COUNT;
  RETURN v_updated;
END;
$$;

-- 2. Update schedule_booking_checkout_jobs to schedule reminder at -15 minutes and auto-checkout at 0m
CREATE OR REPLACE FUNCTION public.schedule_booking_checkout_jobs(
  p_booking_id uuid,
  p_grace_minutes integer DEFAULT 10
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_booking record;
  v_version integer;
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

  v_version := COALESCE(v_booking.schedule_version, 1);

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

  -- 1) 15 minutes BEFORE scheduled end_time
  INSERT INTO public.notification_jobs (
    booking_id, user_id, recipient_role, job_type, event_type,
    scheduled_at, status, attempt_count, max_attempts,
    idempotency_key, booking_schedule_version, payload
  ) VALUES (
    v_booking.id,
    v_booking.customer_id,
    'customer',
    'reminder_15m',
    'CHECKOUT_REMINDER_15M',
    v_booking.end_time - interval '15 minutes',
    'pending',
    0,
    3,
    'job:reminder_15m:' || v_booking.id::text || ':v' || v_version::text,
    v_version,
    v_payload
  )
  ON CONFLICT (idempotency_key) DO NOTHING;
  GET DIAGNOSTICS v_cnt = ROW_COUNT;
  v_inserted := v_inserted + v_cnt;

  -- 2) Exact scheduled checkout deadline -> Auto-Checkout & Free Space
  INSERT INTO public.notification_jobs (
    booking_id, user_id, recipient_role, job_type, event_type,
    scheduled_at, status, attempt_count, max_attempts,
    idempotency_key, booking_schedule_version, payload
  ) VALUES (
    v_booking.id,
    v_booking.customer_id,
    'customer',
    'checkout_due',
    'CHECKOUT_AUTO_COMPLETED',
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

  RETURN v_inserted;
END;
$$;
