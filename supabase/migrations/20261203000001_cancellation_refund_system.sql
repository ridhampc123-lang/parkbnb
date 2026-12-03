-- ============================================================================
-- 20261203000001_cancellation_refund_system.sql
-- ParkBnB Complete Cancellation, Refund & Booking Protection System
-- Non-destructive, idempotent migration preserving all existing data & flows.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- Shared updated_at trigger helper (safe if already defined)
CREATE OR REPLACE FUNCTION public.set_updated_at_timestamp()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

-- Staff cancellation / refund authorization helper
CREATE OR REPLACE FUNCTION public.is_cancellation_admin()
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  RETURN EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = auth.uid()
      AND role::text IN ('admin', 'super_admin', 'operations_manager', 'finance_manager')
  );
END;
$$;

-- ============================================================================
-- 1. CANCELLATION POLICIES (Versioned & Configurable by Admins)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.cancellation_policies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  description text NOT NULL,
  policy_content text NOT NULL,
  policy_version text NOT NULL UNIQUE,
  context text NOT NULL DEFAULT 'standard_parking',
  is_active boolean NOT NULL DEFAULT false,
  effective_from timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Ensure at most one active policy per booking context
CREATE UNIQUE INDEX IF NOT EXISTS idx_cancellation_policies_one_active
  ON public.cancellation_policies (context)
  WHERE is_active = true;

CREATE INDEX IF NOT EXISTS idx_cancellation_policies_version
  ON public.cancellation_policies (policy_version, effective_from DESC);

DROP TRIGGER IF EXISTS trg_cancellation_policies_updated_at ON public.cancellation_policies;
CREATE TRIGGER trg_cancellation_policies_updated_at
  BEFORE UPDATE ON public.cancellation_policies
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at_timestamp();

-- Seed initial active policy version v1.0.0 if none exists for standard_parking
INSERT INTO public.cancellation_policies (
  name,
  description,
  policy_content,
  policy_version,
  context,
  is_active,
  effective_from
)
SELECT
  'ParkBnB Restricted Booking Protection Policy',
  'Confirmed bookings cannot be freely self-cancelled. Voluntary customer cancellations are generally non-refundable unless approved through exceptional admin review, owner unavailability, or platform/access failure under applicable Indian consumer protection and payment laws.',
  E'1. Restricted Voluntary Cancellation: Once payment is captured and a booking is confirmed, customers cannot freely cancel confirmed reservations. Voluntary customer cancellations are generally non-refundable under this policy.\n2. Exceptional Review Requests: Customers experiencing verified emergencies or exceptional situations may submit a Cancellation Request for administrative review. Submitting a request does not automatically cancel a booking or issue a refund.\n3. Owner Unavailability & Access Denial: If a parking owner cannot provide the confirmed space, or if gate access is denied upon arrival, the customer is eligible for a 100% full refund processed to the original payment method via Razorpay after verification.\n4. Platform Failures & Duplicate Payments: Platform-side errors, invalid listings, and verified duplicate captures are eligible for full refund reconciliation.\n5. Consumer Protection & Payment Compliance: Nothing in this policy overrides mandatory protections under the Consumer Protection Act, 2019 or RBI/Razorpay payment regulations.\n6. Refund Timeline: Approved Razorpay refunds are initiated only after authorized backend verification and typically settle to the original UPI, card, or bank source within 5-7 banking business days.',
  'v1.0.0',
  'standard_parking',
  true,
  now()
WHERE NOT EXISTS (
  SELECT 1 FROM public.cancellation_policies WHERE context = 'standard_parking' AND is_active = true
);

-- ============================================================================
-- 2. EXTEND BOOKINGS, PROVIDER_PROFILES & PAYMENT_TRANSACTIONS SAFELY
-- ============================================================================
ALTER TABLE public.bookings
  ADD COLUMN IF NOT EXISTS booking_state text NOT NULL DEFAULT 'pending_payment',
  ADD COLUMN IF NOT EXISTS payment_status text NOT NULL DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS cancellation_status text,
  ADD COLUMN IF NOT EXISTS refund_status text NOT NULL DEFAULT 'not_applicable',
  ADD COLUMN IF NOT EXISTS captured_amount numeric(10, 2) NOT NULL DEFAULT 0.00,
  ADD COLUMN IF NOT EXISTS refunded_amount numeric(10, 2) NOT NULL DEFAULT 0.00,
  ADD COLUMN IF NOT EXISTS accepted_policy_id uuid REFERENCES public.cancellation_policies(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS accepted_policy_version text,
  ADD COLUMN IF NOT EXISTS policy_accepted_at timestamptz;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_bookings_booking_state') THEN
    ALTER TABLE public.bookings ADD CONSTRAINT chk_bookings_booking_state
      CHECK (booking_state IN ('pending_payment', 'confirmed', 'cancellation_requested', 'cancellation_under_review', 'cancelled', 'completed', 'overdue'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_bookings_payment_status') THEN
    ALTER TABLE public.bookings ADD CONSTRAINT chk_bookings_payment_status
      CHECK (payment_status IN ('pending', 'authorized', 'captured', 'failed', 'partially_refunded', 'refunded'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_bookings_cancellation_status') THEN
    ALTER TABLE public.bookings ADD CONSTRAINT chk_bookings_cancellation_status
      CHECK (cancellation_status IS NULL OR cancellation_status IN ('submitted', 'under_review', 'approved', 'rejected', 'cancelled_by_customer', 'completed'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_bookings_refund_status') THEN
    ALTER TABLE public.bookings ADD CONSTRAINT chk_bookings_refund_status
      CHECK (refund_status IN ('not_applicable', 'pending', 'processing', 'completed', 'failed', 'manual_review'));
  END IF;
EXCEPTION WHEN OTHERS THEN NULL;
END $$;

-- Backfill distinct status columns on existing bookings without overwriting valid history
UPDATE public.bookings
SET
  booking_state = CASE
    WHEN status IN ('cancelled_by_customer', 'cancelled_by_provider', 'cancelled_by_admin', 'expired') THEN 'cancelled'
    WHEN status = 'completed' THEN 'completed'
    WHEN checkout_status IN ('OVERDUE_UNCONFIRMED', 'OVERSTAY_CONFIRMED') OR occupancy_status = 'overstay_confirmed' THEN 'overdue'
    WHEN status IN ('confirmed', 'active') THEN 'confirmed'
    ELSE 'pending_payment'
  END,
  payment_status = CASE
    WHEN status = 'payment_failed' THEN 'failed'
    WHEN status IN ('confirmed', 'active', 'completed') THEN 'captured'
    ELSE 'pending'
  END,
  captured_amount = CASE
    WHEN status IN ('confirmed', 'active', 'completed', 'cancelled_by_customer', 'cancelled_by_provider', 'cancelled_by_admin') AND captured_amount = 0 THEN total_amount
    ELSE captured_amount
  END
WHERE booking_state = 'pending_payment' AND status <> 'hold_pending';

-- Extend provider_profiles for repeated owner cancellation tracking & restriction
ALTER TABLE public.provider_profiles
  ADD COLUMN IF NOT EXISTS owner_cancellation_count integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS booking_restriction_status text NOT NULL DEFAULT 'none',
  ADD COLUMN IF NOT EXISTS restriction_reason text,
  ADD COLUMN IF NOT EXISTS restricted_at timestamptz;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_provider_booking_restriction') THEN
    ALTER TABLE public.provider_profiles ADD CONSTRAINT chk_provider_booking_restriction
      CHECK (booking_restriction_status IN ('none', 'warned', 'restricted', 'suspended'));
  END IF;
EXCEPTION WHEN OTHERS THEN NULL;
END $$;

-- Extend payment_transactions to track order ref, currency, refunded_amount, duplicate guard
ALTER TABLE public.payment_transactions
  ADD COLUMN IF NOT EXISTS razorpay_order_id text,
  ADD COLUMN IF NOT EXISTS currency text NOT NULL DEFAULT 'INR',
  ADD COLUMN IF NOT EXISTS refunded_amount numeric(10, 2) NOT NULL DEFAULT 0.00,
  ADD COLUMN IF NOT EXISTS is_duplicate boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS notes jsonb NOT NULL DEFAULT '{}'::jsonb;

-- ============================================================================
-- 3. BOOKING POLICY ACCEPTANCES (Pre-Payment Evidence)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.booking_policy_acceptances (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id uuid NOT NULL REFERENCES public.bookings(id) ON DELETE CASCADE,
  checkout_session_ref text,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  policy_id uuid NOT NULL REFERENCES public.cancellation_policies(id) ON DELETE RESTRICT,
  policy_version text NOT NULL,
  accepted boolean NOT NULL CHECK (accepted = true),
  accepted_at timestamptz NOT NULL DEFAULT now(),
  ip_address text,
  user_agent text,
  booking_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(booking_id, user_id, policy_id)
);

CREATE INDEX IF NOT EXISTS idx_policy_acceptances_booking
  ON public.booking_policy_acceptances (booking_id, accepted_at DESC);
CREATE INDEX IF NOT EXISTS idx_policy_acceptances_user
  ON public.booking_policy_acceptances (user_id, accepted_at DESC);

-- ============================================================================
-- 4. CANCELLATION REQUESTS
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.cancellation_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id uuid NOT NULL REFERENCES public.bookings(id) ON DELETE RESTRICT,
  requested_by uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  requester_role text NOT NULL CHECK (requester_role IN ('customer', 'provider', 'admin', 'system')),
  request_type text NOT NULL CHECK (request_type IN ('customer_request', 'owner_unavailable', 'platform_failure', 'safety_issue', 'admin_initiated')),
  reason text NOT NULL,
  description text,
  status text NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted', 'under_review', 'approved', 'rejected', 'cancelled_by_customer', 'completed')),
  admin_reviewed_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  admin_reviewed_at timestamptz,
  admin_decision_reason text,
  internal_notes text,
  escalated boolean NOT NULL DEFAULT false,
  escalated_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Prevent duplicate open cancellation requests for the same booking
CREATE UNIQUE INDEX IF NOT EXISTS idx_cancellation_requests_active_booking
  ON public.cancellation_requests (booking_id)
  WHERE status IN ('submitted', 'under_review');

CREATE INDEX IF NOT EXISTS idx_cancellation_requests_booking
  ON public.cancellation_requests (booking_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_cancellation_requests_requester
  ON public.cancellation_requests (requested_by, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_cancellation_requests_status_date
  ON public.cancellation_requests (status, request_type, created_at DESC);

DROP TRIGGER IF EXISTS trg_cancellation_requests_updated_at ON public.cancellation_requests;
CREATE TRIGGER trg_cancellation_requests_updated_at
  BEFORE UPDATE ON public.cancellation_requests
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at_timestamp();

-- ============================================================================
-- 5. REFUNDS (Authoritative Gateway-Verified Refund Records)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.refunds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id uuid NOT NULL REFERENCES public.bookings(id) ON DELETE RESTRICT,
  cancellation_request_id uuid REFERENCES public.cancellation_requests(id) ON DELETE SET NULL,
  payment_id uuid REFERENCES public.payment_transactions(id) ON DELETE RESTRICT,
  razorpay_payment_id text,
  requested_amount numeric(10, 2) NOT NULL CHECK (requested_amount > 0),
  approved_amount numeric(10, 2) CHECK (approved_amount IS NULL OR approved_amount >= 0),
  currency text NOT NULL DEFAULT 'INR',
  reason text NOT NULL,
  refund_type text NOT NULL DEFAULT 'full' CHECK (refund_type IN ('full', 'partial', 'duplicate_payment', 'payment_failure')),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'processing', 'completed', 'failed', 'retry_pending', 'manual_review')),
  payment_provider text NOT NULL DEFAULT 'razorpay',
  provider_refund_id text UNIQUE,
  idempotency_key text NOT NULL UNIQUE,
  failure_reason text,
  retry_count integer NOT NULL DEFAULT 0,
  approved_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  initiated_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_refunds_booking
  ON public.refunds (booking_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_refunds_cancellation_request
  ON public.refunds (cancellation_request_id);
CREATE INDEX IF NOT EXISTS idx_refunds_status
  ON public.refunds (status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_refunds_provider_ref
  ON public.refunds (provider_refund_id)
  WHERE provider_refund_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_refunds_payment
  ON public.refunds (payment_id)
  WHERE payment_id IS NOT NULL;

DROP TRIGGER IF EXISTS trg_refunds_updated_at ON public.refunds;
CREATE TRIGGER trg_refunds_updated_at
  BEFORE UPDATE ON public.refunds
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at_timestamp();

-- ============================================================================
-- 6. APPEND-ONLY AUDIT LOGS (CANCELLATION & REFUND)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.cancellation_audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id uuid NOT NULL REFERENCES public.bookings(id) ON DELETE RESTRICT,
  cancellation_request_id uuid REFERENCES public.cancellation_requests(id) ON DELETE SET NULL,
  actor_user_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  actor_role text NOT NULL,
  action text NOT NULL,
  previous_status text,
  new_status text,
  reason text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_cancellation_audit_booking
  ON public.cancellation_audit_logs (booking_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_cancellation_audit_request
  ON public.cancellation_audit_logs (cancellation_request_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.refund_audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  refund_id uuid NOT NULL REFERENCES public.refunds(id) ON DELETE RESTRICT,
  actor_user_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  actor_role text NOT NULL DEFAULT 'system',
  action text NOT NULL,
  previous_status text,
  new_status text,
  provider_reference text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_refund_audit_refund
  ON public.refund_audit_logs (refund_id, created_at DESC);

-- Prevent UPDATE or DELETE on append-only audit logs
CREATE OR REPLACE FUNCTION public.prevent_audit_log_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Audit logs are strictly append-only and cannot be modified or deleted.';
END;
$$;

DROP TRIGGER IF EXISTS trg_cancellation_audit_immutable ON public.cancellation_audit_logs;
CREATE TRIGGER trg_cancellation_audit_immutable
  BEFORE UPDATE OR DELETE ON public.cancellation_audit_logs
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_audit_log_mutation();

DROP TRIGGER IF EXISTS trg_refund_audit_immutable ON public.refund_audit_logs;
CREATE TRIGGER trg_refund_audit_immutable
  BEFORE UPDATE OR DELETE ON public.refund_audit_logs
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_audit_log_mutation();

-- ============================================================================
-- 7. BOOKINGS TAMPER PROTECTION TRIGGER
-- Prevent customers or owners from modifying booking/payment/cancellation/refund
-- statuses directly through frontend PostgREST calls.
-- ============================================================================
CREATE OR REPLACE FUNCTION public.guard_booking_protected_columns()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role' AND NOT public.is_cancellation_admin() THEN
    IF NEW.status IS DISTINCT FROM OLD.status
       OR NEW.booking_state IS DISTINCT FROM OLD.booking_state
       OR NEW.payment_status IS DISTINCT FROM OLD.payment_status
       OR NEW.cancellation_status IS DISTINCT FROM OLD.cancellation_status
       OR NEW.refund_status IS DISTINCT FROM OLD.refund_status
       OR NEW.captured_amount IS DISTINCT FROM OLD.captured_amount
       OR NEW.refunded_amount IS DISTINCT FROM OLD.refunded_amount
       OR NEW.total_amount IS DISTINCT FROM OLD.total_amount
       OR NEW.provider_payout_amount IS DISTINCT FROM OLD.provider_payout_amount
       OR NEW.cancelled_at IS DISTINCT FROM OLD.cancelled_at
       OR NEW.cancellation_reason IS DISTINCT FROM OLD.cancellation_reason THEN
      RAISE EXCEPTION 'FORBIDDEN: Protected booking, payment, cancellation, and refund states can only be updated by authorized backend workflows.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_booking_protected_columns ON public.bookings;
CREATE TRIGGER trg_guard_booking_protected_columns
  BEFORE UPDATE ON public.bookings
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_booking_protected_columns();

-- ============================================================================
-- 8. ATOMIC TRANSACTION-SAFE STATE HELPER RPCS (SERVICE ROLE ONLY)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.record_refund_db_safely(
  p_booking_id uuid,
  p_cancellation_request_id uuid,
  p_payment_id uuid,
  p_razorpay_payment_id text,
  p_requested_amount numeric,
  p_approved_amount numeric,
  p_reason text,
  p_refund_type text,
  p_idempotency_key text,
  p_actor_user_id uuid
)
RETURNS public.refunds
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_booking public.bookings%ROWTYPE;
  v_existing public.refunds%ROWTYPE;
  v_already_refunded numeric(10,2);
  v_eligible_remaining numeric(10,2);
  v_target_amount numeric(10,2);
  v_created public.refunds%ROWTYPE;
BEGIN
  SELECT * INTO v_existing FROM public.refunds WHERE idempotency_key = p_idempotency_key;
  IF FOUND THEN
    RETURN v_existing;
  END IF;

  SELECT * INTO v_booking FROM public.bookings WHERE id = p_booking_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'BOOKING_NOT_FOUND';
  END IF;

  IF v_booking.payment_status NOT IN ('captured', 'partially_refunded', 'authorized') AND v_booking.captured_amount <= 0 THEN
    RAISE EXCEPTION 'NO_CAPTURED_PAYMENT: Booking has no captured payment eligible for refund.';
  END IF;

  SELECT COALESCE(SUM(COALESCE(approved_amount, requested_amount)), 0)
  INTO v_already_refunded
  FROM public.refunds
  WHERE booking_id = p_booking_id
    AND status IN ('pending', 'approved', 'processing', 'completed', 'retry_pending');

  v_eligible_remaining := GREATEST(0, COALESCE(NULLIF(v_booking.captured_amount, 0), v_booking.total_amount) - v_already_refunded);
  v_target_amount := COALESCE(p_approved_amount, p_requested_amount);

  IF v_target_amount <= 0 OR v_target_amount > v_eligible_remaining THEN
    RAISE EXCEPTION 'REFUND_EXCEEDS_ELIGIBLE_AMOUNT: Requested % exceeds remaining eligible %', v_target_amount, v_eligible_remaining;
  END IF;

  INSERT INTO public.refunds (
    booking_id,
    cancellation_request_id,
    payment_id,
    razorpay_payment_id,
    requested_amount,
    approved_amount,
    currency,
    reason,
    refund_type,
    status,
    payment_provider,
    idempotency_key,
    approved_by,
    initiated_at
  ) VALUES (
    p_booking_id,
    p_cancellation_request_id,
    p_payment_id,
    p_razorpay_payment_id,
    p_requested_amount,
    v_target_amount,
    'INR',
    p_reason,
    p_refund_type,
    'approved',
    'razorpay',
    p_idempotency_key,
    p_actor_user_id,
    now()
  )
  RETURNING * INTO v_created;

  INSERT INTO public.refund_audit_logs (
    refund_id, actor_user_id, actor_role, action, previous_status, new_status, metadata
  ) VALUES (
    v_created.id, p_actor_user_id, 'admin', 'REFUND_APPROVED', NULL, 'approved',
    jsonb_build_object('booking_id', p_booking_id, 'amount', v_target_amount, 'refund_type', p_refund_type)
  );

  UPDATE public.bookings
  SET refund_status = 'pending', updated_at = now()
  WHERE id = p_booking_id;

  RETURN v_created;
END;
$$;

REVOKE ALL ON FUNCTION public.record_refund_db_safely(uuid, uuid, uuid, text, numeric, numeric, text, text, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_refund_db_safely(uuid, uuid, uuid, text, numeric, numeric, text, text, text, uuid) TO service_role;

-- ============================================================================
-- 9. ROW LEVEL SECURITY (RLS) POLICIES FOR ALL NEW & PAYMENT TABLES
-- ============================================================================
ALTER TABLE public.cancellation_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.booking_policy_acceptances ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cancellation_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.refunds ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cancellation_audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.refund_audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_webhook_events ENABLE ROW LEVEL SECURITY;

-- cancellation_policies: Public read active policies (or all for admin); only admin writes
DROP POLICY IF EXISTS "Policies public read" ON public.cancellation_policies;
CREATE POLICY "Policies public read"
  ON public.cancellation_policies FOR SELECT
  USING (is_active = true OR public.is_cancellation_admin());

DROP POLICY IF EXISTS "Policies admin manage" ON public.cancellation_policies;
CREATE POLICY "Policies admin manage"
  ON public.cancellation_policies FOR ALL TO authenticated
  USING (public.is_cancellation_admin())
  WITH CHECK (public.is_cancellation_admin());

-- booking_policy_acceptances: Customer reads own, admin reads all; customer inserts own only; immutable
DROP POLICY IF EXISTS "Policy acceptances read own" ON public.booking_policy_acceptances;
CREATE POLICY "Policy acceptances read own"
  ON public.booking_policy_acceptances FOR SELECT TO authenticated
  USING (user_id = auth.uid() OR public.is_cancellation_admin());

DROP POLICY IF EXISTS "Policy acceptances insert own" ON public.booking_policy_acceptances;
CREATE POLICY "Policy acceptances insert own"
  ON public.booking_policy_acceptances FOR INSERT TO authenticated
  WITH CHECK (
    user_id = auth.uid()
    AND accepted = true
    AND EXISTS (SELECT 1 FROM public.bookings b WHERE b.id = booking_id AND b.customer_id = auth.uid())
  );

-- cancellation_requests: Strictly scoped read/insert, admin-only update
DROP POLICY IF EXISTS "Cancellation requests select scoped" ON public.cancellation_requests;
CREATE POLICY "Cancellation requests select scoped"
  ON public.cancellation_requests FOR SELECT TO authenticated
  USING (
    requested_by = auth.uid()
    OR EXISTS (
      SELECT 1 FROM public.bookings b
      WHERE b.id = booking_id AND (b.customer_id = auth.uid() OR b.provider_id = auth.uid())
    )
    OR public.is_cancellation_admin()
  );

DROP POLICY IF EXISTS "Cancellation requests insert scoped" ON public.cancellation_requests;
CREATE POLICY "Cancellation requests insert scoped"
  ON public.cancellation_requests FOR INSERT TO authenticated
  WITH CHECK (
    requested_by = auth.uid()
    AND status = 'submitted'
    AND (
      (
        requester_role = 'customer'
        AND request_type = 'customer_request'
        AND EXISTS (SELECT 1 FROM public.bookings b WHERE b.id = booking_id AND b.customer_id = auth.uid())
      )
      OR (
        requester_role = 'provider'
        AND request_type = 'owner_unavailable'
        AND EXISTS (SELECT 1 FROM public.bookings b WHERE b.id = booking_id AND b.provider_id = auth.uid())
      )
      OR public.is_cancellation_admin()
    )
  );

DROP POLICY IF EXISTS "Cancellation requests admin update" ON public.cancellation_requests;
CREATE POLICY "Cancellation requests admin update"
  ON public.cancellation_requests FOR UPDATE TO authenticated
  USING (public.is_cancellation_admin())
  WITH CHECK (public.is_cancellation_admin());

-- refunds: Customer/Owner can inspect refunds for their own bookings; admins inspect all; ZERO client writes
DROP POLICY IF EXISTS "Refunds scoped read" ON public.refunds;
CREATE POLICY "Refunds scoped read"
  ON public.refunds FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.bookings b
      WHERE b.id = booking_id AND (b.customer_id = auth.uid() OR b.provider_id = auth.uid())
    )
    OR public.is_cancellation_admin()
  );

-- cancellation_audit_logs & refund_audit_logs: Admin read (participants can read cancellation audit for own booking); ZERO client writes
DROP POLICY IF EXISTS "Cancellation audit read" ON public.cancellation_audit_logs;
CREATE POLICY "Cancellation audit read"
  ON public.cancellation_audit_logs FOR SELECT TO authenticated
  USING (
    public.is_cancellation_admin()
    OR EXISTS (
      SELECT 1 FROM public.bookings b
      WHERE b.id = booking_id AND (b.customer_id = auth.uid() OR b.provider_id = auth.uid())
    )
  );

DROP POLICY IF EXISTS "Refund audit read" ON public.refund_audit_logs;
CREATE POLICY "Refund audit read"
  ON public.refund_audit_logs FOR SELECT TO authenticated
  USING (
    public.is_cancellation_admin()
    OR EXISTS (
      SELECT 1 FROM public.refunds r
      JOIN public.bookings b ON b.id = r.booking_id
      WHERE r.id = refund_id AND b.customer_id = auth.uid()
    )
  );

-- payment_orders & payment_transactions: Participant read, ZERO client writes
DROP POLICY IF EXISTS "Payment orders scoped read" ON public.payment_orders;
CREATE POLICY "Payment orders scoped read"
  ON public.payment_orders FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.bookings b
      WHERE b.id = booking_id AND (b.customer_id = auth.uid() OR b.provider_id = auth.uid())
    )
    OR public.is_cancellation_admin()
  );

DROP POLICY IF EXISTS "Payment transactions scoped read" ON public.payment_transactions;
CREATE POLICY "Payment transactions scoped read"
  ON public.payment_transactions FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.bookings b
      WHERE b.id = booking_id AND (b.customer_id = auth.uid() OR b.provider_id = auth.uid())
    )
    OR public.is_cancellation_admin()
  );

DROP POLICY IF EXISTS "Payment webhook events admin read" ON public.payment_webhook_events;
CREATE POLICY "Payment webhook events admin read"
  ON public.payment_webhook_events FOR SELECT TO authenticated
  USING (public.is_cancellation_admin());
