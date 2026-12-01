-- ============================================================================
-- PARKBNB COMPLETE PARKING AVAILABILITY, OWNER CONTROL & CONCURRENCY MIGRATION
-- ============================================================================

-- 1. Extend parking_spaces with authoritative availability & timezone controls
ALTER TABLE parking_spaces
  ADD COLUMN IF NOT EXISTS availability_status text NOT NULL DEFAULT 'open',
  ADD COLUMN IF NOT EXISTS availability_schedule_mode text NOT NULL DEFAULT 'every_day',
  ADD COLUMN IF NOT EXISTS availability_timezone text NOT NULL DEFAULT 'Asia/Kolkata',
  ADD COLUMN IF NOT EXISTS availability_updated_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS availability_updated_by uuid REFERENCES profiles(id),
  ADD COLUMN IF NOT EXISTS admin_availability_override text,
  ADD COLUMN IF NOT EXISTS min_lead_time_minutes integer NOT NULL DEFAULT 0;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_parking_spaces_avail_status') THEN
    ALTER TABLE parking_spaces ADD CONSTRAINT chk_parking_spaces_avail_status
      CHECK (availability_status IN ('open', 'closed'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_parking_spaces_sched_mode') THEN
    ALTER TABLE parking_spaces ADD CONSTRAINT chk_parking_spaces_sched_mode
      CHECK (availability_schedule_mode IN ('every_day', 'custom_weekly'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_parking_spaces_admin_override') THEN
    ALTER TABLE parking_spaces ADD CONSTRAINT chk_parking_spaces_admin_override
      CHECK (admin_availability_override IS NULL OR admin_availability_override IN ('force_closed'));
  END IF;
EXCEPTION WHEN OTHERS THEN NULL;
END $$;

-- 2. Extend availability_rules for rich weekly recurring windows
ALTER TABLE availability_rules
  ADD COLUMN IF NOT EXISTS is_enabled boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

-- 3. Extend provider_blocks for date/time/recurring blocks & private notes
ALTER TABLE provider_blocks
  ADD COLUMN IF NOT EXISTS block_type text NOT NULL DEFAULT 'time_range',
  ADD COLUMN IF NOT EXISTS private_note text,
  ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS created_by uuid REFERENCES profiles(id),
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

-- 4. Availability Audit Logs
CREATE TABLE IF NOT EXISTS availability_audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  space_id uuid NOT NULL REFERENCES parking_spaces(id) ON DELETE CASCADE,
  actor_id uuid REFERENCES profiles(id),
  actor_role text NOT NULL,
  action_type text NOT NULL,
  previous_state jsonb,
  new_state jsonb,
  reason text,
  reference_id text,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 5. Indexes for high-performance availability queries
CREATE INDEX IF NOT EXISTS idx_availability_rules_space_day ON availability_rules(space_id, day_of_week);
CREATE INDEX IF NOT EXISTS idx_provider_blocks_space_active ON provider_blocks(space_id, is_active, start_time, end_time);
CREATE INDEX IF NOT EXISTS idx_booking_holds_space_active ON booking_holds(space_id, is_active, expires_at);
CREATE INDEX IF NOT EXISTS idx_bookings_space_status ON bookings(space_id, status, start_time, end_time);
CREATE INDEX IF NOT EXISTS idx_availability_audit_space ON availability_audit_logs(space_id, created_at DESC);

-- 6. Database-level Exclusion Constraint on Confirmed/Active Bookings
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'no_overlapping_confirmed_bookings') THEN
    ALTER TABLE bookings
    ADD CONSTRAINT no_overlapping_confirmed_bookings
    EXCLUDE USING gist (
      space_id WITH =,
      booking_duration_range WITH &&
    )
    WHERE (status IN ('confirmed', 'active'));
  END IF;
EXCEPTION WHEN OTHERS THEN NULL;
END $$;

-- 7. Row Level Security Policies
ALTER TABLE availability_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE provider_blocks ENABLE ROW LEVEL SECURITY;
ALTER TABLE availability_audit_logs ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  DROP POLICY IF EXISTS "Public can view enabled availability rules" ON availability_rules;
  CREATE POLICY "Public can view enabled availability rules" ON availability_rules
    FOR SELECT USING (true);

  DROP POLICY IF EXISTS "Owners can manage own space rules" ON availability_rules;
  CREATE POLICY "Owners can manage own space rules" ON availability_rules
    FOR ALL TO authenticated
    USING (
      EXISTS (SELECT 1 FROM parking_spaces ps WHERE ps.id = space_id AND ps.provider_id = auth.uid())
      OR EXISTS (SELECT 1 FROM profiles p WHERE p.id = auth.uid() AND p.role::text IN ('admin', 'super_admin', 'operations_manager'))
    );

  DROP POLICY IF EXISTS "Owners and admins can view own blocks" ON provider_blocks;
  CREATE POLICY "Owners and admins can view own blocks" ON provider_blocks
    FOR SELECT TO authenticated
    USING (
      EXISTS (SELECT 1 FROM parking_spaces ps WHERE ps.id = space_id AND ps.provider_id = auth.uid())
      OR EXISTS (SELECT 1 FROM profiles p WHERE p.id = auth.uid() AND p.role::text IN ('admin', 'super_admin', 'operations_manager'))
    );

  DROP POLICY IF EXISTS "Owners can manage own blocks" ON provider_blocks;
  CREATE POLICY "Owners can manage own blocks" ON provider_blocks
    FOR ALL TO authenticated
    USING (
      EXISTS (SELECT 1 FROM parking_spaces ps WHERE ps.id = space_id AND ps.provider_id = auth.uid())
      OR EXISTS (SELECT 1 FROM profiles p WHERE p.id = auth.uid() AND p.role::text IN ('admin', 'super_admin', 'operations_manager'))
    );

  DROP POLICY IF EXISTS "Owners and admins can view availability audit logs" ON availability_audit_logs;
  CREATE POLICY "Owners and admins can view availability audit logs" ON availability_audit_logs
    FOR SELECT TO authenticated
    USING (
      EXISTS (SELECT 1 FROM parking_spaces ps WHERE ps.id = space_id AND ps.provider_id = auth.uid())
      OR EXISTS (SELECT 1 FROM profiles p WHERE p.id = auth.uid() AND p.role::text IN ('admin', 'super_admin', 'operations_manager'))
    );
END $$;

-- 8. Authoritative Database Availability Check & Atomic Hold RPC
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
  v_conflict_count integer;
BEGIN
  IF p_end_time <= p_start_time THEN
    RETURN false;
  END IF;

  SELECT
    ps.id,
    ps.status,
    ps.is_active,
    ps.availability_status,
    ps.admin_availability_override,
    ps.availability_schedule_mode,
    ps.availability_timezone
  INTO v_space
  FROM parking_spaces ps
  WHERE ps.id = p_space_id;

  IF NOT FOUND THEN
    RETURN false;
  END IF;

  IF v_space.status <> 'approved'
     OR v_space.is_active = false
     OR v_space.availability_status <> 'open'
     OR v_space.admin_availability_override = 'force_closed' THEN
    RETURN false;
  END IF;

  -- Check provider manual blocks
  SELECT COUNT(*) INTO v_conflict_count
  FROM provider_blocks pb
  WHERE pb.space_id = p_space_id
    AND COALESCE(pb.is_active, true) = true
    AND tstzrange(pb.start_time, pb.end_time) && v_requested_range;

  IF v_conflict_count > 0 THEN
    RETURN false;
  END IF;

  -- Check confirmed or active bookings
  SELECT COUNT(*) INTO v_conflict_count
  FROM bookings b
  WHERE b.space_id = p_space_id
    AND b.status IN ('confirmed', 'active')
    AND b.booking_duration_range && v_requested_range;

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

DROP FUNCTION IF EXISTS public.create_booking_hold(uuid, uuid, timestamptz, timestamptz, integer);

CREATE OR REPLACE FUNCTION public.create_booking_hold(
  p_space_id uuid,
  p_customer_id uuid,
  p_start_time timestamptz,
  p_end_time timestamptz,
  p_hold_minutes integer DEFAULT 10
)
RETURNS TABLE (
  success boolean,
  hold_id uuid,
  expires_at timestamptz,
  error_code text,
  error_message text
)
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_hold_id uuid;
  v_expires_at timestamptz;
  v_is_available boolean;
BEGIN
  -- Serialize concurrent reservation attempts for the same space at row level
  PERFORM 1 FROM parking_spaces WHERE id = p_space_id FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::timestamptz, 'SPACE_NOT_FOUND', 'Parking space not found.';
    RETURN;
  END IF;

  -- Expire stale holds first so abandoned checkouts never permanently block inventory
  UPDATE booking_holds
  SET is_active = false
  WHERE space_id = p_space_id
    AND is_active = true
    AND expires_at <= now();

  v_is_available := public.check_space_availability(p_space_id, p_start_time, p_end_time, p_customer_id);

  IF NOT v_is_available THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::timestamptz, 'SPACE_UNAVAILABLE', 'Parking space is unavailable or already reserved for the selected period.';
    RETURN;
  END IF;

  -- Deactivate any previous hold held by this same customer on this space
  UPDATE booking_holds
  SET is_active = false
  WHERE space_id = p_space_id
    AND customer_id = p_customer_id
    AND is_active = true;

  v_expires_at := now() + make_interval(mins => GREATEST(1, p_hold_minutes));

  INSERT INTO booking_holds (
    space_id,
    customer_id,
    start_time,
    end_time,
    hold_duration_range,
    expires_at,
    is_active
  )
  VALUES (
    p_space_id,
    p_customer_id,
    p_start_time,
    p_end_time,
    tstzrange(p_start_time, p_end_time),
    v_expires_at,
    true
  )
  RETURNING id INTO v_hold_id;

  RETURN QUERY SELECT true, v_hold_id, v_expires_at, NULL::text, NULL::text;
END;
$$;
