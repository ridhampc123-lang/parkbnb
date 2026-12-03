-- ============================================================================
-- PARKBNB LATE CHECKOUT, OVERSTAY MANAGEMENT & AUTOMATED OCCUPANCY MIGRATION
-- ============================================================================

-- 1. Extend bookings with explicit checkout, occupancy, grace-period & departure fields
ALTER TABLE bookings
  ADD COLUMN IF NOT EXISTS scheduled_start_at timestamptz,
  ADD COLUMN IF NOT EXISTS scheduled_end_at timestamptz,
  ADD COLUMN IF NOT EXISTS checkout_status text NOT NULL DEFAULT 'PENDING',
  ADD COLUMN IF NOT EXISTS occupancy_status text NOT NULL DEFAULT 'reserved',
  ADD COLUMN IF NOT EXISTS customer_response_status text NOT NULL DEFAULT 'none',
  ADD COLUMN IF NOT EXISTS customer_response_at timestamptz,
  ADD COLUMN IF NOT EXISTS checkout_reminder_sent_at timestamptz,
  ADD COLUMN IF NOT EXISTS checkout_due_notice_sent_at timestamptz,
  ADD COLUMN IF NOT EXISTS grace_period_ends_at timestamptz,
  ADD COLUMN IF NOT EXISTS overstay_started_at timestamptz,
  ADD COLUMN IF NOT EXISTS departure_declared_at timestamptz,
  ADD COLUMN IF NOT EXISTS departure_confirmed_at timestamptz,
  ADD COLUMN IF NOT EXISTS departure_confirmed_by uuid REFERENCES profiles(id),
  ADD COLUMN IF NOT EXISTS extension_requested_at timestamptz,
  ADD COLUMN IF NOT EXISTS extension_approved_at timestamptz,
  ADD COLUMN IF NOT EXISTS extension_count integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS schedule_version integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS overstay_fee_settled boolean NOT NULL DEFAULT false;

-- Backfill scheduled_start_at & scheduled_end_at for existing bookings cleanly
UPDATE bookings
SET
  scheduled_start_at = COALESCE(scheduled_start_at, start_time),
  scheduled_end_at = COALESCE(scheduled_end_at, end_time),
  checkout_status = CASE
    WHEN status = 'completed' THEN 'CHECKOUT_COMPLETED'
    WHEN status IN ('cancelled_by_customer', 'cancelled_by_provider', 'cancelled_by_admin', 'expired', 'payment_failed') THEN 'CANCELLED'
    WHEN status = 'disputed' THEN 'DISPUTED'
    WHEN status = 'active' THEN 'CHECKED_IN'
    WHEN status = 'confirmed' THEN 'CONFIRMED'
    ELSE 'PENDING'
  END,
  occupancy_status = CASE
    WHEN status = 'completed' THEN 'vacant_confirmed'
    WHEN status IN ('cancelled_by_customer', 'cancelled_by_provider', 'cancelled_by_admin', 'expired', 'payment_failed') THEN 'vacant_confirmed'
    WHEN status = 'active' THEN 'occupied'
    ELSE 'reserved'
  END
WHERE scheduled_start_at IS NULL OR scheduled_end_at IS NULL;

-- 2. Extend provider_profiles with configurable Owner Overstay Policy
ALTER TABLE provider_profiles
  ADD COLUMN IF NOT EXISTS overstay_grace_minutes integer NOT NULL DEFAULT 10,
  ADD COLUMN IF NOT EXISTS overstay_hourly_multiplier numeric(4, 2) NOT NULL DEFAULT 1.50,
  ADD COLUMN IF NOT EXISTS allow_extensions boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS immediate_overstay_alerts boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS allow_new_booking_on_unconfirmed_departure boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS overstay_policy_acknowledged_at timestamptz;

-- 3. Booking Extensions table (server-verified payment & availability extensions)
CREATE TABLE IF NOT EXISTS booking_extensions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id uuid NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
  space_id uuid NOT NULL REFERENCES parking_spaces(id) ON DELETE CASCADE,
  customer_id uuid NOT NULL REFERENCES profiles(id),
  additional_minutes integer NOT NULL CHECK (additional_minutes > 0),
  previous_end_time timestamptz NOT NULL,
  requested_end_time timestamptz NOT NULL,
  base_amount numeric(10, 2) NOT NULL CHECK (base_amount >= 0),
  platform_fee numeric(10, 2) NOT NULL CHECK (platform_fee >= 0),
  tax_amount numeric(10, 2) NOT NULL DEFAULT 0.00 CHECK (tax_amount >= 0),
  total_amount numeric(10, 2) NOT NULL CHECK (total_amount >= 0),
  provider_payout_amount numeric(10, 2) NOT NULL CHECK (provider_payout_amount >= 0),
  status text NOT NULL DEFAULT 'payment_pending',
  razorpay_order_id text,
  razorpay_payment_id text,
  razorpay_signature text,
  idempotency_key text UNIQUE NOT NULL,
  rejection_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 4. Booking Checkout Events (idempotent reminder, grace & overdue transitions)
CREATE TABLE IF NOT EXISTS booking_checkout_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id uuid NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
  event_type text NOT NULL,
  event_key text UNIQUE NOT NULL,
  actor_id uuid REFERENCES profiles(id),
  actor_role text NOT NULL DEFAULT 'system',
  payload jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 5. Booking Status History (immutable audit log of lifecycle transitions)
CREATE TABLE IF NOT EXISTS booking_status_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id uuid NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
  previous_status text,
  new_status text,
  previous_checkout_status text,
  new_checkout_status text,
  previous_occupancy_status text,
  new_occupancy_status text,
  actor_id uuid REFERENCES profiles(id),
  actor_role text NOT NULL DEFAULT 'system',
  reason text,
  metadata jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- (Notification persistence & delivery tracking live in public.notifications & public.notification_deliveries in 20261202000002)

-- 7. Occupancy Confirmations (customer declarations, owner remote confirmations, future sensors/gates)
CREATE TABLE IF NOT EXISTS occupancy_confirmations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id uuid NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
  space_id uuid NOT NULL REFERENCES parking_spaces(id) ON DELETE CASCADE,
  signal_source text NOT NULL DEFAULT 'owner_remote',
  signal_state text NOT NULL,
  actor_id uuid REFERENCES profiles(id),
  actor_role text NOT NULL DEFAULT 'owner',
  notes text,
  metadata jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 8. Indexes for fast background workers & queries
CREATE INDEX IF NOT EXISTS idx_bookings_checkout_monitor
  ON bookings(status, checkout_status, occupancy_status, end_time);
CREATE INDEX IF NOT EXISTS idx_booking_extensions_booking
  ON booking_extensions(booking_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_booking_status_history_booking
  ON booking_status_history(booking_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_occupancy_confirmations_booking
  ON occupancy_confirmations(booking_id, created_at DESC);

-- 9. Enable Row Level Security & Policies
ALTER TABLE booking_extensions ENABLE ROW LEVEL SECURITY;
ALTER TABLE booking_checkout_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE booking_status_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE occupancy_confirmations ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  -- booking_extensions
  DROP POLICY IF EXISTS "Users can view own booking extensions" ON booking_extensions;
  CREATE POLICY "Users can view own booking extensions" ON booking_extensions
    FOR SELECT TO authenticated
    USING (
      customer_id = auth.uid()
      OR EXISTS (SELECT 1 FROM bookings b WHERE b.id = booking_id AND b.provider_id = auth.uid())
      OR EXISTS (SELECT 1 FROM profiles p WHERE p.id = auth.uid() AND p.role::text IN ('admin', 'super_admin', 'operations_manager', 'finance_manager', 'support_agent'))
    );

  DROP POLICY IF EXISTS "Customers and admins can create booking extensions" ON booking_extensions;
  CREATE POLICY "Customers and admins can create booking extensions" ON booking_extensions
    FOR INSERT TO authenticated
    WITH CHECK (
      customer_id = auth.uid()
      OR EXISTS (SELECT 1 FROM profiles p WHERE p.id = auth.uid() AND p.role::text IN ('admin', 'super_admin', 'operations_manager'))
    );

  -- booking_checkout_events
  DROP POLICY IF EXISTS "Booking participants and admins can view checkout events" ON booking_checkout_events;
  CREATE POLICY "Booking participants and admins can view checkout events" ON booking_checkout_events
    FOR SELECT TO authenticated
    USING (
      EXISTS (SELECT 1 FROM bookings b WHERE b.id = booking_id AND (b.customer_id = auth.uid() OR b.provider_id = auth.uid()))
      OR EXISTS (SELECT 1 FROM profiles p WHERE p.id = auth.uid() AND p.role::text IN ('admin', 'super_admin', 'operations_manager', 'support_agent'))
    );

  -- booking_status_history
  DROP POLICY IF EXISTS "Booking participants and admins can view status history" ON booking_status_history;
  CREATE POLICY "Booking participants and admins can view status history" ON booking_status_history
    FOR SELECT TO authenticated
    USING (
      EXISTS (SELECT 1 FROM bookings b WHERE b.id = booking_id AND (b.customer_id = auth.uid() OR b.provider_id = auth.uid()))
      OR EXISTS (SELECT 1 FROM profiles p WHERE p.id = auth.uid() AND p.role::text IN ('admin', 'super_admin', 'operations_manager', 'support_agent'))
    );

  -- occupancy_confirmations
  DROP POLICY IF EXISTS "Participants and admins can view occupancy confirmations" ON occupancy_confirmations;
  CREATE POLICY "Participants and admins can view occupancy confirmations" ON occupancy_confirmations
    FOR SELECT TO authenticated
    USING (
      EXISTS (SELECT 1 FROM bookings b WHERE b.id = booking_id AND (b.customer_id = auth.uid() OR b.provider_id = auth.uid()))
      OR EXISTS (SELECT 1 FROM profiles p WHERE p.id = auth.uid() AND p.role::text IN ('admin', 'super_admin', 'operations_manager', 'support_agent'))
    );
END $$;

-- 10. Upgrade check_space_availability to protect space during unconfirmed departure / active overstay
DROP FUNCTION IF EXISTS public.check_space_availability(uuid, timestamptz, timestamptz);
DROP FUNCTION IF EXISTS public.check_space_availability(uuid, timestamptz, timestamptz, uuid);

CREATE OR REPLACE FUNCTION public.check_space_availability(
  p_space_id uuid,
  p_start_time timestamptz,
  p_end_time timestamptz,
  p_excluding_customer_id uuid DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_requested_range tstzrange := tstzrange(p_start_time, p_end_time);
  v_space record;
  v_allow_unconfirmed boolean := false;
  v_conflict_count integer;
BEGIN
  IF p_end_time <= p_start_time THEN
    RETURN false;
  END IF;

  SELECT
    ps.id,
    ps.provider_id,
    ps.status,
    ps.is_active,
    ps.availability_status,
    ps.admin_availability_override
  INTO v_space
  FROM parking_spaces ps
  WHERE ps.id = p_space_id;

  IF NOT FOUND THEN
    RETURN false;
  END IF;

  IF v_space.status <> 'approved'
     OR v_space.is_active = false
     OR COALESCE(v_space.availability_status, 'open') <> 'open'
     OR v_space.admin_availability_override = 'force_closed' THEN
    RETURN false;
  END IF;

  SELECT COALESCE(pp.allow_new_booking_on_unconfirmed_departure, false)
  INTO v_allow_unconfirmed
  FROM provider_profiles pp
  WHERE pp.id = v_space.provider_id;

  -- Check provider manual blocks
  SELECT COUNT(*) INTO v_conflict_count
  FROM provider_blocks pb
  WHERE pb.space_id = p_space_id
    AND COALESCE(pb.is_active, true) = true
    AND tstzrange(pb.start_time, pb.end_time) && v_requested_range;

  IF v_conflict_count > 0 THEN
    RETURN false;
  END IF;

  -- Check confirmed or active bookings within scheduled interval
  SELECT COUNT(*) INTO v_conflict_count
  FROM bookings b
  WHERE b.space_id = p_space_id
    AND b.status IN ('confirmed', 'active')
    AND b.booking_duration_range && v_requested_range;

  IF v_conflict_count > 0 THEN
    RETURN false;
  END IF;

  -- Check ongoing unconfirmed physical occupancy or confirmed overstay protecting post-end intervals
  SELECT COUNT(*) INTO v_conflict_count
  FROM bookings b
  WHERE b.space_id = p_space_id
    AND b.occupancy_status IN ('overstay_confirmed', 'occupied', 'departure_unconfirmed', 'departure_declared')
    AND COALESCE(b.departure_confirmed_at IS NULL, true)
    AND p_end_time > b.start_time
    AND (
      b.occupancy_status = 'overstay_confirmed'
      OR NOT v_allow_unconfirmed
      OR b.occupancy_status <> 'departure_declared'
    )
    AND (
      b.end_time <= now() + interval '15 minutes'
      OR b.checkout_status IN ('OVERDUE_UNCONFIRMED', 'OVERSTAY_CONFIRMED', 'CHECKOUT_EXPECTED', 'DEPARTURE_DECLARED')
    );

  IF v_conflict_count > 0 THEN
    RETURN false;
  END IF;

  -- Check unexpired temporary holds
  SELECT COUNT(*) INTO v_conflict_count
  FROM booking_holds bh
  WHERE bh.space_id = p_space_id
    AND bh.is_active = true
    AND bh.expires_at > now()
    AND (p_excluding_customer_id IS NULL OR bh.customer_id <> p_excluding_customer_id)
    AND bh.hold_duration_range && v_requested_range;

  IF v_conflict_count > 0 THEN
    RETURN false;
  END IF;

  RETURN true;
END;
$$;
