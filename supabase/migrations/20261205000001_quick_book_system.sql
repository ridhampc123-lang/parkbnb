-- ============================================================================
-- 20261205000001_quick_book_system.sql
-- ParkBnB Complete Quick Book (Park Now) Production System
-- Non-destructive, idempotent migration preserving all existing data & flows.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";
CREATE EXTENSION IF NOT EXISTS "btree_gist";

-- ----------------------------------------------------------------------------
-- 1. EXTEND PARKING_SPACES FOR MULTI-SPACE CAPACITY & GEO INDEXING
-- ----------------------------------------------------------------------------
ALTER TABLE public.parking_spaces
  ADD COLUMN IF NOT EXISTS total_capacity integer NOT NULL DEFAULT 1;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_parking_spaces_capacity') THEN
    ALTER TABLE public.parking_spaces ADD CONSTRAINT chk_parking_spaces_capacity
      CHECK (total_capacity >= 1 AND total_capacity <= 500);
  END IF;
EXCEPTION WHEN OTHERS THEN NULL;
END $$;

CREATE INDEX IF NOT EXISTS idx_properties_lat_lng
  ON public.properties (latitude, longitude);

-- ----------------------------------------------------------------------------
-- 2. GLOBAL PLATFORM & QUICK BOOK SETTINGS (Admin Governance)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.platform_settings (
  id text PRIMARY KEY DEFAULT 'default',
  platform_commission_rate numeric(5, 4) NOT NULL DEFAULT 0.1500,
  gst_rate numeric(5, 4) NOT NULL DEFAULT 0.1800,
  temporary_hold_minutes integer NOT NULL DEFAULT 10,
  cancellation_window_hours integer NOT NULL DEFAULT 2,
  emergency_maintenance_mode boolean NOT NULL DEFAULT false,
  instant_payouts_enabled boolean NOT NULL DEFAULT true,
  quick_book_enabled boolean NOT NULL DEFAULT true,
  quick_book_hold_minutes integer NOT NULL DEFAULT 5 CHECK (quick_book_hold_minutes BETWEEN 2 AND 30),
  quick_book_min_duration_minutes integer NOT NULL DEFAULT 30 CHECK (quick_book_min_duration_minutes >= 15),
  quick_book_max_duration_minutes integer NOT NULL DEFAULT 480 CHECK (quick_book_max_duration_minutes >= quick_book_min_duration_minutes),
  quick_book_allowed_durations integer[] NOT NULL DEFAULT '{30,60,120,180,240}',
  quick_book_radius_steps_km integer[] NOT NULL DEFAULT '{1,2,3,5}',
  support_hotline text DEFAULT '+91 79 4900 1234',
  support_email text DEFAULT 'ops@parkbnb.in',
  updated_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.platform_settings (id)
VALUES ('default')
ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.platform_settings ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  DROP POLICY IF EXISTS "Public can read platform settings" ON public.platform_settings;
  CREATE POLICY "Public can read platform settings" ON public.platform_settings
    FOR SELECT USING (true);

  DROP POLICY IF EXISTS "Admins can manage platform settings" ON public.platform_settings;
  CREATE POLICY "Admins can manage platform settings" ON public.platform_settings
    FOR ALL TO authenticated
    USING (
      EXISTS (
        SELECT 1 FROM public.profiles p
        WHERE p.id = auth.uid()
          AND p.role::text IN ('admin', 'super_admin', 'operations_manager')
      )
    )
    WITH CHECK (
      EXISTS (
        SELECT 1 FROM public.profiles p
        WHERE p.id = auth.uid()
          AND p.role::text IN ('admin', 'super_admin', 'operations_manager')
      )
    );
END $$;

-- ----------------------------------------------------------------------------
-- 3. QUICK BOOKING SETTINGS (Per Listing)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.quick_booking_settings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  listing_id uuid NOT NULL UNIQUE REFERENCES public.parking_spaces(id) ON DELETE CASCADE,
  is_enabled boolean NOT NULL DEFAULT true,
  admin_disabled boolean NOT NULL DEFAULT false,
  minimum_duration_minutes integer NOT NULL DEFAULT 30 CHECK (minimum_duration_minutes >= 15),
  maximum_duration_minutes integer NOT NULL DEFAULT 480 CHECK (maximum_duration_minutes >= minimum_duration_minutes),
  duration_increment_minutes integer NOT NULL DEFAULT 30 CHECK (duration_increment_minutes IN (15, 30, 60)),
  minimum_notice_minutes integer NOT NULL DEFAULT 0 CHECK (minimum_notice_minutes >= 0),
  buffer_minutes integer NOT NULL DEFAULT 10 CHECK (buffer_minutes >= 0 AND buffer_minutes <= 120),
  max_advance_days integer NOT NULL DEFAULT 7 CHECK (max_advance_days >= 1 AND max_advance_days <= 365),
  operating_hours_start time,
  operating_hours_end time,
  available_days integer[] NOT NULL DEFAULT '{0,1,2,3,4,5,6}',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_quick_booking_settings_listing
  ON public.quick_booking_settings (listing_id, is_enabled, admin_disabled);

DROP TRIGGER IF EXISTS trg_quick_booking_settings_updated_at ON public.quick_booking_settings;
CREATE TRIGGER trg_quick_booking_settings_updated_at
  BEFORE UPDATE ON public.quick_booking_settings
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at_timestamp();

-- Backfill safe default Quick Book settings for existing parking spaces without altering disabled listings
INSERT INTO public.quick_booking_settings (listing_id, is_enabled)
SELECT ps.id, COALESCE(ps.is_active, true)
FROM public.parking_spaces ps
WHERE NOT EXISTS (
  SELECT 1 FROM public.quick_booking_settings qbs WHERE qbs.listing_id = ps.id
);

ALTER TABLE public.quick_booking_settings ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  DROP POLICY IF EXISTS "Public can view quick booking settings" ON public.quick_booking_settings;
  CREATE POLICY "Public can view quick booking settings" ON public.quick_booking_settings
    FOR SELECT USING (true);

  DROP POLICY IF EXISTS "Owners and admins can manage quick booking settings" ON public.quick_booking_settings;
  CREATE POLICY "Owners and admins can manage quick booking settings" ON public.quick_booking_settings
    FOR ALL TO authenticated
    USING (
      EXISTS (SELECT 1 FROM public.parking_spaces ps WHERE ps.id = listing_id AND ps.provider_id = auth.uid())
      OR EXISTS (
        SELECT 1 FROM public.profiles p
        WHERE p.id = auth.uid()
          AND p.role::text IN ('admin', 'super_admin', 'operations_manager')
      )
    )
    WITH CHECK (
      EXISTS (SELECT 1 FROM public.parking_spaces ps WHERE ps.id = listing_id AND ps.provider_id = auth.uid())
      OR EXISTS (
        SELECT 1 FROM public.profiles p
        WHERE p.id = auth.uid()
          AND p.role::text IN ('admin', 'super_admin', 'operations_manager')
      )
    );
END $$;

-- ----------------------------------------------------------------------------
-- 4. EXTEND BOOKING_HOLDS (Statuses, Idempotency, Quick Book linkage)
-- ----------------------------------------------------------------------------
ALTER TABLE public.booking_holds
  ADD COLUMN IF NOT EXISTS vehicle_id uuid REFERENCES public.customer_vehicles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'active',
  ADD COLUMN IF NOT EXISTS booking_type text NOT NULL DEFAULT 'scheduled',
  ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'scheduled',
  ADD COLUMN IF NOT EXISTS idempotency_key text,
  ADD COLUMN IF NOT EXISTS booking_id uuid REFERENCES public.bookings(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS payment_reference text,
  ADD COLUMN IF NOT EXISTS quoted_pricing_json jsonb,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_booking_holds_status') THEN
    ALTER TABLE public.booking_holds ADD CONSTRAINT chk_booking_holds_status
      CHECK (status IN ('active', 'converted', 'expired', 'released', 'cancelled'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_booking_holds_type') THEN
    ALTER TABLE public.booking_holds ADD CONSTRAINT chk_booking_holds_type
      CHECK (booking_type IN ('instant', 'scheduled'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_booking_holds_source') THEN
    ALTER TABLE public.booking_holds ADD CONSTRAINT chk_booking_holds_source
      CHECK (source IN ('quick_book', 'scheduled'));
  END IF;
EXCEPTION WHEN OTHERS THEN NULL;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS idx_booking_holds_idempotency_key
  ON public.booking_holds (idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_booking_holds_status_expires
  ON public.booking_holds (space_id, status, is_active, expires_at);

DROP TRIGGER IF EXISTS trg_booking_holds_updated_at ON public.booking_holds;
CREATE TRIGGER trg_booking_holds_updated_at
  BEFORE UPDATE ON public.booking_holds
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at_timestamp();

-- Backfill hold status cleanly
UPDATE public.booking_holds
SET status = CASE
  WHEN is_active = true AND expires_at > now() THEN 'active'
  WHEN is_active = true AND expires_at <= now() THEN 'expired'
  ELSE COALESCE(status, 'released')
END
WHERE status IS NULL OR (status = 'active' AND is_active = false);

-- ----------------------------------------------------------------------------
-- 5. BOOKING PRICE QUOTES (Server-side tamper-proof quote validation)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.booking_price_quotes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  listing_id uuid NOT NULL REFERENCES public.parking_spaces(id) ON DELETE CASCADE,
  start_at timestamptz NOT NULL,
  end_at timestamptz NOT NULL,
  duration_minutes integer NOT NULL CHECK (duration_minutes > 0),
  pricing_breakdown jsonb NOT NULL,
  total_amount numeric(10, 2) NOT NULL CHECK (total_amount >= 0),
  currency text NOT NULL DEFAULT 'INR',
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_booking_price_quotes_lookup
  ON public.booking_price_quotes (customer_id, listing_id, expires_at DESC);

ALTER TABLE public.booking_price_quotes ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  DROP POLICY IF EXISTS "Customers and admins can view own quotes" ON public.booking_price_quotes;
  CREATE POLICY "Customers and admins can view own quotes" ON public.booking_price_quotes
    FOR SELECT TO authenticated
    USING (
      customer_id = auth.uid()
      OR EXISTS (
        SELECT 1 FROM public.profiles p
        WHERE p.id = auth.uid()
          AND p.role::text IN ('admin', 'super_admin', 'operations_manager')
      )
    );

  DROP POLICY IF EXISTS "Customers can create own quotes" ON public.booking_price_quotes;
  CREATE POLICY "Customers can create own quotes" ON public.booking_price_quotes
    FOR INSERT TO authenticated
    WITH CHECK (customer_id = auth.uid());
END $$;

-- ----------------------------------------------------------------------------
-- 6. EXTEND BOOKINGS FOR QUICK BOOK & MULTI-BAY CAPACITY
-- ----------------------------------------------------------------------------
ALTER TABLE public.bookings
  ADD COLUMN IF NOT EXISTS booking_type text NOT NULL DEFAULT 'scheduled',
  ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'scheduled',
  ADD COLUMN IF NOT EXISTS hold_id uuid REFERENCES public.booking_holds(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS quote_id uuid REFERENCES public.booking_price_quotes(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS duration_minutes integer,
  ADD COLUMN IF NOT EXISTS assigned_slot_number integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS pricing_snapshot_json jsonb;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_bookings_booking_type') THEN
    ALTER TABLE public.bookings ADD CONSTRAINT chk_bookings_booking_type
      CHECK (booking_type IN ('instant', 'scheduled'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_bookings_source') THEN
    ALTER TABLE public.bookings ADD CONSTRAINT chk_bookings_source
      CHECK (source IN ('quick_book', 'scheduled'));
  END IF;
EXCEPTION WHEN OTHERS THEN NULL;
END $$;

CREATE INDEX IF NOT EXISTS idx_bookings_type_source_created
  ON public.bookings (booking_type, source, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_bookings_hold_id
  ON public.bookings (hold_id) WHERE hold_id IS NOT NULL;

-- Multi-bay safe GiST constraint + atomic slot allocator trigger
ALTER TABLE public.bookings
  DROP CONSTRAINT IF EXISTS no_overlapping_confirmed_bookings;

ALTER TABLE public.bookings
  ADD CONSTRAINT no_overlapping_confirmed_bookings
  EXCLUDE USING gist (
    space_id WITH =,
    assigned_slot_number WITH =,
    booking_duration_range WITH &&
  )
  WHERE (status IN ('confirmed', 'active'));

CREATE OR REPLACE FUNCTION public.assign_booking_slot_and_lock()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_capacity integer := 1;
  v_candidate integer;
  v_taken boolean;
BEGIN
  IF NEW.status NOT IN ('confirmed', 'active') THEN
    RETURN NEW;
  END IF;

  -- Lock parent listing to serialize concurrent confirmations on the same space
  SELECT COALESCE(total_capacity, 1) INTO v_capacity
  FROM public.parking_spaces
  WHERE id = NEW.space_id
  FOR UPDATE;

  IF v_capacity IS NULL OR v_capacity < 1 THEN
    v_capacity := 1;
  END IF;

  -- Keep already assigned slot if still valid, otherwise find first free bay 1..v_capacity
  FOR v_candidate IN 1..v_capacity LOOP
    SELECT EXISTS (
      SELECT 1 FROM public.bookings b
      WHERE b.space_id = NEW.space_id
        AND b.id <> NEW.id
        AND b.status IN ('confirmed', 'active')
        AND b.assigned_slot_number = v_candidate
        AND b.booking_duration_range && NEW.booking_duration_range
    ) INTO v_taken;

    IF NOT v_taken THEN
      NEW.assigned_slot_number := v_candidate;
      RETURN NEW;
    END IF;
  END LOOP;

  RAISE EXCEPTION 'BOOKING_CONFLICT_DETECTED: All % bay(s) on space % are occupied for the requested window.', v_capacity, NEW.space_id
    USING ERRCODE = '23P01';
END;
$$;

DROP TRIGGER IF EXISTS trg_assign_booking_slot_and_lock ON public.bookings;
CREATE TRIGGER trg_assign_booking_slot_and_lock
  BEFORE INSERT OR UPDATE OF status, booking_duration_range, start_time, end_time ON public.bookings
  FOR EACH ROW
  EXECUTE FUNCTION public.assign_booking_slot_and_lock();

-- ----------------------------------------------------------------------------
-- 7. CAPACITY-AWARE & BUFFER-AWARE AVAILABILITY CHECK + ATOMIC QUICK BOOK HOLD RPC
-- ----------------------------------------------------------------------------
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
  v_qb record;
  v_buffer_interval interval := interval '0 minutes';
  v_block_count integer;
  v_booking_count integer;
  v_hold_count integer;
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
    COALESCE(ps.total_capacity, 1) AS total_capacity
  INTO v_space
  FROM public.parking_spaces ps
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

  SELECT COALESCE(qbs.buffer_minutes, 0) AS buffer_minutes
  INTO v_qb
  FROM public.quick_booking_settings qbs
  WHERE qbs.listing_id = p_space_id;

  IF FOUND AND v_qb.buffer_minutes > 0 THEN
    v_buffer_interval := make_interval(mins => v_qb.buffer_minutes);
  END IF;

  SELECT COUNT(*) INTO v_block_count
  FROM public.provider_blocks pb
  WHERE pb.space_id = p_space_id
    AND COALESCE(pb.is_active, true) = true
    AND tstzrange(pb.start_time, pb.end_time) && v_requested_range;

  IF v_block_count > 0 THEN
    RETURN false;
  END IF;

  SELECT COUNT(*) INTO v_booking_count
  FROM public.bookings b
  WHERE b.space_id = p_space_id
    AND b.status IN ('confirmed', 'active')
    AND tstzrange(b.start_time - v_buffer_interval, b.end_time + v_buffer_interval) && v_requested_range;

  SELECT COUNT(*) INTO v_hold_count
  FROM public.booking_holds bh
  WHERE bh.space_id = p_space_id
    AND bh.is_active = true
    AND bh.status = 'active'
    AND bh.expires_at > now()
    AND (p_excluding_customer_id IS NULL OR bh.customer_id <> p_excluding_customer_id)
    AND bh.hold_duration_range && v_requested_range;

  RETURN (v_booking_count + v_hold_count) < v_space.total_capacity;
END;
$$;

CREATE OR REPLACE FUNCTION public.create_booking_hold(
  p_space_id uuid,
  p_customer_id uuid,
  p_start_time timestamptz,
  p_end_time timestamptz,
  p_hold_minutes integer DEFAULT 5,
  p_vehicle_id uuid DEFAULT NULL,
  p_booking_type text DEFAULT 'scheduled',
  p_source text DEFAULT 'scheduled',
  p_idempotency_key text DEFAULT NULL,
  p_quoted_pricing_json jsonb DEFAULT NULL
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
  v_existing record;
BEGIN
  -- Serialize concurrent hold creation for this space
  PERFORM 1 FROM public.parking_spaces WHERE id = p_space_id FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::timestamptz, 'SPACE_NOT_FOUND', 'Parking space not found.';
    RETURN;
  END IF;

  -- Idempotency check: if identical request already created an unexpired active hold, return it
  IF p_idempotency_key IS NOT NULL AND length(trim(p_idempotency_key)) > 0 THEN
    SELECT bh.id, bh.expires_at INTO v_existing
    FROM public.booking_holds bh
    WHERE bh.idempotency_key = p_idempotency_key
      AND bh.customer_id = p_customer_id
      AND bh.is_active = true
      AND bh.status = 'active'
      AND bh.expires_at > now()
    LIMIT 1;

    IF FOUND THEN
      RETURN QUERY SELECT true, v_existing.id, v_existing.expires_at, NULL::text, NULL::text;
      RETURN;
    END IF;
  END IF;

  -- Expire stale holds first
  UPDATE public.booking_holds
  SET is_active = false, status = 'expired', updated_at = now()
  WHERE space_id = p_space_id
    AND is_active = true
    AND expires_at <= now();

  v_is_available := public.check_space_availability(p_space_id, p_start_time, p_end_time, p_customer_id);
  IF NOT v_is_available THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::timestamptz, 'SPACE_UNAVAILABLE', 'Parking space is unavailable or already reserved for the selected period.';
    RETURN;
  END IF;

  -- Release prior active hold held by this same customer on this space
  UPDATE public.booking_holds
  SET is_active = false, status = 'released', updated_at = now()
  WHERE space_id = p_space_id
    AND customer_id = p_customer_id
    AND is_active = true
    AND status = 'active';

  v_expires_at := now() + make_interval(mins => GREATEST(1, COALESCE(p_hold_minutes, 5)));

  INSERT INTO public.booking_holds (
    space_id,
    customer_id,
    vehicle_id,
    start_time,
    end_time,
    hold_duration_range,
    expires_at,
    is_active,
    status,
    booking_type,
    source,
    idempotency_key,
    quoted_pricing_json
  )
  VALUES (
    p_space_id,
    p_customer_id,
    p_vehicle_id,
    p_start_time,
    p_end_time,
    tstzrange(p_start_time, p_end_time),
    v_expires_at,
    true,
    'active',
    COALESCE(p_booking_type, 'scheduled'),
    COALESCE(p_source, 'scheduled'),
    NULLIF(trim(COALESCE(p_idempotency_key, '')), ''),
    p_quoted_pricing_json
  )
  RETURNING id INTO v_hold_id;

  RETURN QUERY SELECT true, v_hold_id, v_expires_at, NULL::text, NULL::text;
END;
$$;

-- Helper function for Cron to expire stale holds cleanly and notify/mark hold_pending bookings
CREATE OR REPLACE FUNCTION public.expire_stale_quick_book_holds()
RETURNS TABLE (expired_holds integer, expired_bookings integer)
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_holds integer := 0;
  v_bookings integer := 0;
BEGIN
  WITH expired_rows AS (
    UPDATE public.booking_holds
    SET is_active = false,
        status = 'expired',
        updated_at = now()
    WHERE is_active = true
      AND status = 'active'
      AND expires_at <= now()
    RETURNING id, booking_id
  )
  SELECT COUNT(*) INTO v_holds FROM expired_rows;

  WITH expired_bk AS (
    UPDATE public.bookings b
    SET status = 'expired',
        booking_state = 'cancelled',
        updated_at = now()
    WHERE b.status = 'hold_pending'
      AND (
        (b.hold_id IS NOT NULL AND EXISTS (
          SELECT 1 FROM public.booking_holds bh
          WHERE bh.id = b.hold_id AND (bh.status = 'expired' OR bh.expires_at <= now())
        ))
        OR (b.hold_id IS NULL AND b.created_at < now() - interval '10 minutes')
      )
    RETURNING id
  )
  SELECT COUNT(*) INTO v_bookings FROM expired_bk;

  RETURN QUERY SELECT v_holds, v_bookings;
END;
$$;

-- ----------------------------------------------------------------------------
-- 8. REALTIME PUBLICATION UPDATES FOR QUICK BOOK TABLES
-- ----------------------------------------------------------------------------
ALTER TABLE IF EXISTS public.quick_booking_settings REPLICA IDENTITY FULL;
ALTER TABLE IF EXISTS public.booking_holds REPLICA IDENTITY FULL;
ALTER TABLE IF EXISTS public.platform_settings REPLICA IDENTITY FULL;

DO $$
DECLARE
  tbl text;
  tables_to_publish text[] := ARRAY['quick_booking_settings', 'booking_holds', 'platform_settings'];
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    FOREACH tbl IN ARRAY tables_to_publish LOOP
      IF to_regclass('public.' || tbl) IS NOT NULL THEN
        IF NOT EXISTS (
          SELECT 1 FROM pg_publication_tables
          WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = tbl
        ) THEN
          EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', tbl);
        END IF;
      END IF;
    END LOOP;
  END IF;
END $$;
