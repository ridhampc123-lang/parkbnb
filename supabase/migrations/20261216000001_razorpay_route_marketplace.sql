-- ============================================================================
-- 20261216000001_razorpay_route_marketplace.sql
-- ParkXora Complete Razorpay Route Marketplace Payments, Commission Governance,
-- Immutable Ledger, Transfer Holds, Webhooks & Reconciliation Schema
-- Non-destructive, idempotent migration preserving all existing data & flows.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- Helper: Staff finance / admin check (includes super_admin, admin, finance_manager)
CREATE OR REPLACE FUNCTION public.is_finance_admin()
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  RETURN EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = auth.uid()
      AND role::text IN ('super_admin', 'admin', 'finance_manager')
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.is_super_admin()
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  RETURN EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = auth.uid()
      AND role::text = 'super_admin'
  );
END;
$$;

-- ============================================================================
-- 1. PLATFORM COMMISSION SETTINGS & IMMUTABLE COMMISSION HISTORY
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.platform_commission_settings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  settings_key text NOT NULL UNIQUE DEFAULT 'default',
  default_commission_percentage numeric(5, 2) NOT NULL DEFAULT 10.00
    CHECK (default_commission_percentage >= 0 AND default_commission_percentage <= 100),
  max_commission_percentage numeric(5, 2) NOT NULL DEFAULT 50.00
    CHECK (max_commission_percentage > 0 AND max_commission_percentage <= 100),
  require_owner_consent_on_increase boolean NOT NULL DEFAULT true,
  effective_from timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_default_le_max_commission CHECK (default_commission_percentage <= max_commission_percentage)
);

INSERT INTO public.platform_commission_settings (
  settings_key,
  default_commission_percentage,
  max_commission_percentage,
  require_owner_consent_on_increase,
  effective_from
)
SELECT 'default', 10.00, 50.00, true, now()
WHERE NOT EXISTS (
  SELECT 1 FROM public.platform_commission_settings WHERE settings_key = 'default'
);

DROP TRIGGER IF EXISTS trg_platform_commission_settings_updated_at ON public.platform_commission_settings;
CREATE TRIGGER trg_platform_commission_settings_updated_at
  BEFORE UPDATE ON public.platform_commission_settings
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at_timestamp();

-- Align existing platform_settings & commission_rules defaults to ParkXora 10% + ₹0 customer fee
DO $$
BEGIN
  IF to_regclass('public.platform_settings') IS NOT NULL THEN
    ALTER TABLE public.platform_settings
      ALTER COLUMN platform_commission_rate SET DEFAULT 0.1000,
      ALTER COLUMN gst_rate SET DEFAULT 0.0000;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.owner_commission_overrides (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL UNIQUE REFERENCES public.provider_profiles(id) ON DELETE CASCADE,
  commission_percentage numeric(5, 2) NOT NULL CHECK (commission_percentage >= 0 AND commission_percentage <= 100),
  pending_commission_percentage numeric(5, 2)
    CHECK (pending_commission_percentage IS NULL OR (pending_commission_percentage >= 0 AND pending_commission_percentage <= 100)),
  is_active boolean NOT NULL DEFAULT true,
  consent_status text NOT NULL DEFAULT 'not_required'
    CHECK (consent_status IN ('not_required', 'pending_owner_consent', 'accepted', 'declined')),
  consent_requested_at timestamptz,
  consent_responded_at timestamptz,
  effective_from timestamptz NOT NULL DEFAULT now(),
  reason text NOT NULL,
  created_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  updated_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_owner_commission_overrides_owner_active
  ON public.owner_commission_overrides (owner_id, is_active, effective_from DESC);

DROP TRIGGER IF EXISTS trg_owner_commission_overrides_updated_at ON public.owner_commission_overrides;
CREATE TRIGGER trg_owner_commission_overrides_updated_at
  BEFORE UPDATE ON public.owner_commission_overrides
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at_timestamp();

CREATE TABLE IF NOT EXISTS public.commission_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  old_percentage numeric(5, 2),
  new_percentage numeric(5, 2) NOT NULL CHECK (new_percentage >= 0 AND new_percentage <= 100),
  scope text NOT NULL CHECK (
    scope IN (
      'global_default',
      'owner_override',
      'owner_override_activated',
      'owner_override_deactivated',
      'owner_consent_requested',
      'owner_consent_accepted',
      'owner_consent_declined',
      'max_policy'
    )
  ),
  owner_id uuid REFERENCES public.provider_profiles(id) ON DELETE SET NULL,
  reason text NOT NULL,
  effective_from timestamptz NOT NULL DEFAULT now(),
  changed_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  changed_by_email text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_commission_history_scope_created
  ON public.commission_history (scope, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_commission_history_owner_created
  ON public.commission_history (owner_id, created_at DESC)
  WHERE owner_id IS NOT NULL;

DROP TRIGGER IF EXISTS trg_commission_history_immutable ON public.commission_history;
CREATE TRIGGER trg_commission_history_immutable
  BEFORE UPDATE OR DELETE ON public.commission_history
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_audit_log_mutation();

-- ============================================================================
-- 2. OWNER ROUTE ACCOUNTS (Razorpay Linked Accounts)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.owner_route_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL UNIQUE REFERENCES public.provider_profiles(id) ON DELETE CASCADE,
  razorpay_linked_account_id text UNIQUE,
  razorpay_product_id text,
  onboarding_status text NOT NULL DEFAULT 'NOT_STARTED'
    CHECK (onboarding_status IN ('NOT_STARTED', 'PENDING', 'UNDER_REVIEW', 'NEEDS_INFORMATION', 'ACTIVE', 'REJECTED', 'SUSPENDED')),
  activation_status text NOT NULL DEFAULT 'NOT_STARTED'
    CHECK (activation_status IN ('NOT_STARTED', 'PENDING', 'UNDER_REVIEW', 'NEEDS_INFORMATION', 'ACTIVE', 'REJECTED', 'SUSPENDED')),
  razorpay_raw_status text,
  reference_id text,
  business_type text,
  tnc_accepted boolean NOT NULL DEFAULT false,
  tnc_accepted_at timestamptz,
  requirements_pending jsonb NOT NULL DEFAULT '[]'::jsonb,
  last_error text,
  last_synced_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_owner_route_accounts_status
  ON public.owner_route_accounts (onboarding_status, activation_status);
CREATE INDEX IF NOT EXISTS idx_owner_route_accounts_rzp_id
  ON public.owner_route_accounts (razorpay_linked_account_id)
  WHERE razorpay_linked_account_id IS NOT NULL;

DROP TRIGGER IF EXISTS trg_owner_route_accounts_updated_at ON public.owner_route_accounts;
CREATE TRIGGER trg_owner_route_accounts_updated_at
  BEFORE UPDATE ON public.owner_route_accounts
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at_timestamp();

-- ============================================================================
-- 3. EXTEND BOOKINGS, PROVIDER_PROFILES, PAYMENT_ORDERS & PAYMENT_TRANSACTIONS
-- ============================================================================
ALTER TABLE public.bookings
  ADD COLUMN IF NOT EXISTS gross_amount_paise bigint,
  ADD COLUMN IF NOT EXISTS commission_percentage numeric(5, 2),
  ADD COLUMN IF NOT EXISTS platform_commission_paise bigint,
  ADD COLUMN IF NOT EXISTS owner_share_paise bigint,
  ADD COLUMN IF NOT EXISTS commission_source text,
  ADD COLUMN IF NOT EXISTS commission_snapshot_at timestamptz,
  ADD COLUMN IF NOT EXISTS completed_verified_by text,
  ADD COLUMN IF NOT EXISTS completed_verified_at timestamptz;

ALTER TABLE public.payment_orders
  ADD COLUMN IF NOT EXISTS amount_paise bigint,
  ADD COLUMN IF NOT EXISTS purpose text NOT NULL DEFAULT 'initial_booking',
  ADD COLUMN IF NOT EXISTS extension_id uuid REFERENCES public.booking_extensions(id) ON DELETE SET NULL;

ALTER TABLE public.payment_transactions
  ADD COLUMN IF NOT EXISTS amount_paise bigint,
  ADD COLUMN IF NOT EXISTS gateway_fee_paise bigint,
  ADD COLUMN IF NOT EXISTS gateway_tax_paise bigint,
  ADD COLUMN IF NOT EXISTS verified_via text;

-- Extend bookings tamper protection trigger to also lock commission & paise snapshots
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
       OR NEW.gross_amount_paise IS DISTINCT FROM OLD.gross_amount_paise
       OR NEW.commission_percentage IS DISTINCT FROM OLD.commission_percentage
       OR NEW.platform_commission_paise IS DISTINCT FROM OLD.platform_commission_paise
       OR NEW.owner_share_paise IS DISTINCT FROM OLD.owner_share_paise
       OR NEW.cancelled_at IS DISTINCT FROM OLD.cancelled_at
       OR NEW.cancellation_reason IS DISTINCT FROM OLD.cancellation_reason THEN
      RAISE EXCEPTION 'FORBIDDEN: Protected booking, payment, commission, cancellation, and refund states can only be updated by authorized backend workflows.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

-- Guard provider_profiles so owners cannot self-modify verification_status, commission_rate, or restriction status
CREATE OR REPLACE FUNCTION public.guard_provider_profile_protected_columns()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role' AND NOT public.is_finance_admin() THEN
    IF NEW.commission_rate IS DISTINCT FROM OLD.commission_rate
       OR NEW.verification_status IS DISTINCT FROM OLD.verification_status
       OR NEW.verified_at IS DISTINCT FROM OLD.verified_at
       OR NEW.verified_by IS DISTINCT FROM OLD.verified_by
       OR NEW.owner_cancellation_count IS DISTINCT FROM OLD.owner_cancellation_count
       OR NEW.booking_restriction_status IS DISTINCT FROM OLD.booking_restriction_status
       OR NEW.restriction_reason IS DISTINCT FROM OLD.restriction_reason
       OR NEW.restricted_at IS DISTINCT FROM OLD.restricted_at THEN
      RAISE EXCEPTION 'FORBIDDEN: Protected provider verification, restriction, and commission fields can only be modified by authorized backend workflows.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_provider_profile_protected_columns ON public.provider_profiles;
CREATE TRIGGER trg_guard_provider_profile_protected_columns
  BEFORE UPDATE ON public.provider_profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_provider_profile_protected_columns();

-- ============================================================================
-- 4. PAYMENT LEDGER (Integer Paise, Commission Snapshot & Gateway/Route Fees)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.payment_ledger (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id uuid NOT NULL REFERENCES public.bookings(id) ON DELETE RESTRICT,
  extension_id uuid REFERENCES public.booking_extensions(id) ON DELETE RESTRICT,
  customer_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  owner_id uuid NOT NULL REFERENCES public.provider_profiles(id) ON DELETE RESTRICT,
  razorpay_order_id text NOT NULL,
  razorpay_payment_id text NOT NULL UNIQUE,
  gross_amount_paise bigint NOT NULL CHECK (gross_amount_paise >= 0),
  commission_percentage numeric(5, 2) NOT NULL CHECK (commission_percentage >= 0 AND commission_percentage <= 100),
  platform_commission_paise bigint NOT NULL CHECK (platform_commission_paise >= 0),
  owner_share_paise bigint NOT NULL CHECK (owner_share_paise >= 0),
  gateway_fee_paise bigint CHECK (gateway_fee_paise IS NULL OR gateway_fee_paise >= 0),
  gateway_tax_paise bigint CHECK (gateway_tax_paise IS NULL OR gateway_tax_paise >= 0),
  route_fee_paise bigint CHECK (route_fee_paise IS NULL OR route_fee_paise >= 0),
  route_tax_paise bigint CHECK (route_tax_paise IS NULL OR route_tax_paise >= 0),
  payment_status text NOT NULL DEFAULT 'captured'
    CHECK (payment_status IN ('created', 'authorized', 'captured', 'failed', 'refunded', 'partially_refunded')),
  entry_kind text NOT NULL DEFAULT 'payment'
    CHECK (entry_kind IN ('payment', 'extension_payment', 'adjustment')),
  notes jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_payment_ledger_split_invariant CHECK (
    entry_kind = 'adjustment' OR gross_amount_paise = platform_commission_paise + owner_share_paise
  )
);

CREATE INDEX IF NOT EXISTS idx_payment_ledger_booking
  ON public.payment_ledger (booking_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_payment_ledger_owner
  ON public.payment_ledger (owner_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_payment_ledger_customer
  ON public.payment_ledger (customer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_payment_ledger_status_created
  ON public.payment_ledger (payment_status, created_at DESC);

DROP TRIGGER IF EXISTS trg_payment_ledger_updated_at ON public.payment_ledger;
CREATE TRIGGER trg_payment_ledger_updated_at
  BEFORE UPDATE ON public.payment_ledger
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at_timestamp();

-- ============================================================================
-- 5. OWNER TRANSFER RECORDS & TRANSFER REVERSALS
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.owner_transfer_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id uuid NOT NULL REFERENCES public.bookings(id) ON DELETE RESTRICT,
  extension_id uuid REFERENCES public.booking_extensions(id) ON DELETE RESTRICT,
  payment_ledger_id uuid REFERENCES public.payment_ledger(id) ON DELETE RESTRICT,
  owner_id uuid NOT NULL REFERENCES public.provider_profiles(id) ON DELETE RESTRICT,
  razorpay_payment_id text,
  razorpay_linked_account_id text,
  razorpay_transfer_id text UNIQUE,
  idempotency_key text NOT NULL UNIQUE,
  amount_paise bigint NOT NULL CHECK (amount_paise >= 0),
  reversed_amount_paise bigint NOT NULL DEFAULT 0 CHECK (reversed_amount_paise >= 0 AND reversed_amount_paise <= amount_paise),
  transfer_status text NOT NULL DEFAULT 'pending_account'
    CHECK (transfer_status IN ('pending_account', 'pending_route_approval', 'created', 'pending', 'processed', 'failed', 'reversed', 'partially_reversed')),
  settlement_status text NOT NULL DEFAULT 'pending'
    CHECK (settlement_status IN ('pending', 'on_hold', 'processing', 'settled', 'failed', 'reversed')),
  on_hold boolean NOT NULL DEFAULT true,
  on_hold_until timestamptz,
  razorpay_settlement_id text,
  route_fee_paise bigint,
  route_tax_paise bigint,
  released_at timestamptz,
  released_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  settled_at timestamptz,
  failure_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Prevent duplicate active transfers for the same booking (initial payment or specific extension)
CREATE UNIQUE INDEX IF NOT EXISTS idx_owner_transfer_one_active_per_booking
  ON public.owner_transfer_records (booking_id)
  WHERE extension_id IS NULL AND transfer_status <> 'failed';

CREATE UNIQUE INDEX IF NOT EXISTS idx_owner_transfer_one_active_per_extension
  ON public.owner_transfer_records (extension_id)
  WHERE extension_id IS NOT NULL AND transfer_status <> 'failed';

CREATE INDEX IF NOT EXISTS idx_owner_transfer_owner_status
  ON public.owner_transfer_records (owner_id, transfer_status, settlement_status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_owner_transfer_rzp_transfer_id
  ON public.owner_transfer_records (razorpay_transfer_id)
  WHERE razorpay_transfer_id IS NOT NULL;

DROP TRIGGER IF EXISTS trg_owner_transfer_records_updated_at ON public.owner_transfer_records;
CREATE TRIGGER trg_owner_transfer_records_updated_at
  BEFORE UPDATE ON public.owner_transfer_records
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at_timestamp();

CREATE TABLE IF NOT EXISTS public.transfer_reversals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  transfer_record_id uuid NOT NULL REFERENCES public.owner_transfer_records(id) ON DELETE RESTRICT,
  refund_id uuid REFERENCES public.refunds(id) ON DELETE SET NULL,
  booking_id uuid NOT NULL REFERENCES public.bookings(id) ON DELETE RESTRICT,
  razorpay_transfer_id text NOT NULL,
  razorpay_reversal_id text UNIQUE,
  amount_paise bigint NOT NULL CHECK (amount_paise > 0),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processed', 'failed')),
  idempotency_key text NOT NULL UNIQUE,
  failure_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_transfer_reversals_booking
  ON public.transfer_reversals (booking_id, created_at DESC);

DROP TRIGGER IF EXISTS trg_transfer_reversals_updated_at ON public.transfer_reversals;
CREATE TRIGGER trg_transfer_reversals_updated_at
  BEFORE UPDATE ON public.transfer_reversals
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at_timestamp();

-- ============================================================================
-- 6. DURABLE WEBHOOK EVENT INBOX
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.webhook_event_inbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  razorpay_event_id text NOT NULL UNIQUE,
  event_type text NOT NULL,
  entity_id text,
  payload jsonb NOT NULL,
  signature_verified boolean NOT NULL DEFAULT false,
  processing_status text NOT NULL DEFAULT 'received'
    CHECK (processing_status IN ('received', 'processing', 'processed', 'failed', 'ignored')),
  processing_attempts integer NOT NULL DEFAULT 0,
  last_error text,
  received_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz
);

CREATE INDEX IF NOT EXISTS idx_webhook_event_inbox_status_received
  ON public.webhook_event_inbox (processing_status, received_at DESC);
CREATE INDEX IF NOT EXISTS idx_webhook_event_inbox_entity
  ON public.webhook_event_inbox (entity_id)
  WHERE entity_id IS NOT NULL;

-- ============================================================================
-- 7. IMMUTABLE FINANCIAL AUDIT LOGS
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.financial_audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  actor_role text,
  action text NOT NULL,
  entity_type text NOT NULL,
  entity_id text NOT NULL,
  previous_values jsonb,
  new_values jsonb,
  reason text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_financial_audit_logs_entity
  ON public.financial_audit_logs (entity_type, entity_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_financial_audit_logs_actor
  ON public.financial_audit_logs (actor_id, created_at DESC)
  WHERE actor_id IS NOT NULL;

DROP TRIGGER IF EXISTS trg_financial_audit_logs_immutable ON public.financial_audit_logs;
CREATE TRIGGER trg_financial_audit_logs_immutable
  BEFORE UPDATE OR DELETE ON public.financial_audit_logs
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_audit_log_mutation();

-- ============================================================================
-- 8. FINANCIAL RECONCILIATION RUNS & TRACEABLE DISCREPANCIES
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.reconciliation_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'completed' CHECK (status IN ('running', 'completed', 'failed')),
  checked_payments integer NOT NULL DEFAULT 0,
  checked_transfers integer NOT NULL DEFAULT 0,
  discrepancy_count integer NOT NULL DEFAULT 0,
  summary jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.reconciliation_discrepancies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id uuid REFERENCES public.reconciliation_runs(id) ON DELETE SET NULL,
  discrepancy_type text NOT NULL,
  severity text NOT NULL DEFAULT 'high' CHECK (severity IN ('low', 'medium', 'high', 'critical')),
  booking_id uuid REFERENCES public.bookings(id) ON DELETE SET NULL,
  razorpay_payment_id text,
  razorpay_transfer_id text,
  expected_paise bigint,
  actual_paise bigint,
  details text NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'acknowledged', 'resolved')),
  resolution_note text,
  resolved_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  resolved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_reconciliation_discrepancies_status
  ON public.reconciliation_discrepancies (status, severity, created_at DESC);

DROP TRIGGER IF EXISTS trg_reconciliation_discrepancies_updated_at ON public.reconciliation_discrepancies;
CREATE TRIGGER trg_reconciliation_discrepancies_updated_at
  BEFORE UPDATE ON public.reconciliation_discrepancies
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at_timestamp();

-- ============================================================================
-- 9. ROW LEVEL SECURITY (RLS) POLICIES
-- ============================================================================
ALTER TABLE public.platform_commission_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.owner_commission_overrides ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.commission_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.owner_route_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.owner_transfer_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.transfer_reversals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.webhook_event_inbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.financial_audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reconciliation_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reconciliation_discrepancies ENABLE ROW LEVEL SECURITY;

-- platform_commission_settings: Finance/Admin & Providers can read; zero client writes (service role / super_admin backend only)
DROP POLICY IF EXISTS "Commission settings authorized read" ON public.platform_commission_settings;
CREATE POLICY "Commission settings authorized read"
  ON public.platform_commission_settings FOR SELECT TO authenticated
  USING (
    public.is_finance_admin()
    OR EXISTS (SELECT 1 FROM public.provider_profiles pp WHERE pp.id = auth.uid())
  );

-- owner_commission_overrides: Owner reads own, finance/admin reads all; zero client writes
DROP POLICY IF EXISTS "Owner commission overrides scoped read" ON public.owner_commission_overrides;
CREATE POLICY "Owner commission overrides scoped read"
  ON public.owner_commission_overrides FOR SELECT TO authenticated
  USING (owner_id = auth.uid() OR public.is_finance_admin());

-- commission_history: Owner reads own override history, finance/admin reads all; zero client writes
DROP POLICY IF EXISTS "Commission history scoped read" ON public.commission_history;
CREATE POLICY "Commission history scoped read"
  ON public.commission_history FOR SELECT TO authenticated
  USING (owner_id = auth.uid() OR public.is_finance_admin());

-- owner_route_accounts: Owner reads own, finance/verification/admin reads all; zero client writes
DROP POLICY IF EXISTS "Owner route accounts scoped read" ON public.owner_route_accounts;
CREATE POLICY "Owner route accounts scoped read"
  ON public.owner_route_accounts FOR SELECT TO authenticated
  USING (
    owner_id = auth.uid()
    OR public.is_finance_admin()
    OR public.has_permission('verification:audit_hosts')
  );

-- payment_ledger: Owner reads own earnings ledger, finance/admin reads all; customers NEVER read internal commission split
DROP POLICY IF EXISTS "Payment ledger scoped read" ON public.payment_ledger;
CREATE POLICY "Payment ledger scoped read"
  ON public.payment_ledger FOR SELECT TO authenticated
  USING (owner_id = auth.uid() OR public.is_finance_admin());

-- owner_transfer_records: Owner reads own transfers, finance/admin reads all; zero client writes
DROP POLICY IF EXISTS "Owner transfer records scoped read" ON public.owner_transfer_records;
CREATE POLICY "Owner transfer records scoped read"
  ON public.owner_transfer_records FOR SELECT TO authenticated
  USING (owner_id = auth.uid() OR public.is_finance_admin());

-- transfer_reversals: Owner reads own, finance/admin reads all; zero client writes
DROP POLICY IF EXISTS "Transfer reversals scoped read" ON public.transfer_reversals;
CREATE POLICY "Transfer reversals scoped read"
  ON public.transfer_reversals FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.owner_transfer_records otr
      WHERE otr.id = transfer_record_id AND otr.owner_id = auth.uid()
    )
    OR public.is_finance_admin()
  );

-- webhook_event_inbox, financial_audit_logs, reconciliation_runs, reconciliation_discrepancies: Finance/Admin read ONLY
DROP POLICY IF EXISTS "Webhook inbox admin read" ON public.webhook_event_inbox;
CREATE POLICY "Webhook inbox admin read"
  ON public.webhook_event_inbox FOR SELECT TO authenticated
  USING (public.is_finance_admin());

DROP POLICY IF EXISTS "Financial audit logs admin read" ON public.financial_audit_logs;
CREATE POLICY "Financial audit logs admin read"
  ON public.financial_audit_logs FOR SELECT TO authenticated
  USING (public.is_finance_admin() OR public.has_permission('super_admin:view_security_audit'));

DROP POLICY IF EXISTS "Reconciliation runs admin read" ON public.reconciliation_runs;
CREATE POLICY "Reconciliation runs admin read"
  ON public.reconciliation_runs FOR SELECT TO authenticated
  USING (public.is_finance_admin());

DROP POLICY IF EXISTS "Reconciliation discrepancies admin read" ON public.reconciliation_discrepancies;
CREATE POLICY "Reconciliation discrepancies admin read"
  ON public.reconciliation_discrepancies FOR SELECT TO authenticated
  USING (public.is_finance_admin());

-- Realtime publication for new operational financial tables
DO $$
DECLARE
  tbl text;
  tables_to_publish text[] := ARRAY[
    'owner_route_accounts',
    'owner_transfer_records',
    'owner_commission_overrides'
  ];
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
