-- ============================================================================
-- 20261211000001_legal_compliance_and_deletion.sql
-- ParkBnB Legal, Privacy, Policy Versioning, Consent & Data Deletion System
-- Strictly non-destructive, idempotent migration preserving all existing data.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

CREATE OR REPLACE FUNCTION public.set_updated_at_timestamp()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.prevent_audit_log_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Audit and consent records are strictly immutable and cannot be modified or deleted.';
END;
$$;

CREATE OR REPLACE FUNCTION public.is_legal_admin()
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

-- Extend profiles safely for anonymization / deletion lifecycle tracking
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS deleted_at timestamptz,
  ADD COLUMN IF NOT EXISTS anonymized_at timestamptz;

-- ============================================================================
-- 1. LEGAL & BUSINESS CONFIGURATION (Admin-managed, never fabricated)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.legal_business_settings (
  id text PRIMARY KEY DEFAULT 'default',
  brand_name text NOT NULL DEFAULT 'ParkBnB',
  legal_entity_name text,
  company_registration_cin text,
  gstin text,
  registered_address text,
  support_email text,
  support_phone text,
  privacy_email text,
  grievance_officer_name text,
  grievance_officer_designation text,
  grievance_officer_email text,
  grievance_officer_phone text,
  grievance_officer_address text,
  governing_jurisdiction text NOT NULL DEFAULT 'India (Specific court jurisdiction pending verified entity registration)',
  updated_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

DROP TRIGGER IF EXISTS trg_legal_business_settings_updated_at ON public.legal_business_settings;
CREATE TRIGGER trg_legal_business_settings_updated_at
  BEFORE UPDATE ON public.legal_business_settings
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at_timestamp();

INSERT INTO public.legal_business_settings (id, brand_name)
VALUES ('default', 'ParkBnB')
ON CONFLICT (id) DO NOTHING;

-- ============================================================================
-- 2. LEGAL DOCUMENTS (Versioned Policy & Informational Pages)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.legal_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_type text NOT NULL CHECK (
    document_type IN (
      'privacy_policy',
      'terms_and_conditions',
      'cancellation_refund',
      'data_deletion',
      'contact',
      'about'
    )
  ),
  title text NOT NULL,
  slug text NOT NULL,
  version text NOT NULL,
  summary text,
  content text NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'archived')),
  requires_reconsent boolean NOT NULL DEFAULT false,
  effective_at timestamptz,
  published_at timestamptz,
  created_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  updated_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (document_type, version)
);

-- Guarantee at most one currently published version per document_type
CREATE UNIQUE INDEX IF NOT EXISTS idx_legal_documents_one_published
  ON public.legal_documents (document_type)
  WHERE status = 'published';

CREATE INDEX IF NOT EXISTS idx_legal_documents_type_status
  ON public.legal_documents (document_type, status, published_at DESC);

DROP TRIGGER IF EXISTS trg_legal_documents_updated_at ON public.legal_documents;
CREATE TRIGGER trg_legal_documents_updated_at
  BEFORE UPDATE ON public.legal_documents
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at_timestamp();

-- ============================================================================
-- 3. LEGAL ACCEPTANCES (Immutable Historical Consent Records)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.legal_acceptances (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  user_public_ref text,
  document_id uuid REFERENCES public.legal_documents(id) ON DELETE SET NULL,
  document_type text NOT NULL CHECK (
    document_type IN (
      'privacy_policy',
      'terms_and_conditions',
      'cancellation_refund',
      'data_deletion',
      'owner_responsibilities',
      'marketing_communications'
    )
  ),
  document_version text NOT NULL,
  accepted boolean NOT NULL DEFAULT true CHECK (accepted = true),
  accepted_at timestamptz NOT NULL DEFAULT now(),
  acceptance_context text NOT NULL CHECK (
    acceptance_context IN ('registration', 'checkout', 'owner_listing', 'policy_update')
  ),
  related_booking_id uuid REFERENCES public.bookings(id) ON DELETE SET NULL,
  marketing_consent boolean NOT NULL DEFAULT false,
  ip_address text,
  user_agent text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_legal_acceptances_user
  ON public.legal_acceptances (user_id, document_type, accepted_at DESC);

CREATE INDEX IF NOT EXISTS idx_legal_acceptances_booking
  ON public.legal_acceptances (related_booking_id, accepted_at DESC)
  WHERE related_booking_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_legal_acceptances_type_version
  ON public.legal_acceptances (document_type, document_version, accepted_at DESC);

-- Prevent historical acceptance tampering (no updates or deletes by users)
CREATE OR REPLACE FUNCTION public.prevent_legal_acceptance_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Historical legal acceptance records are immutable and cannot be modified or deleted.';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_legal_acceptances_immutable ON public.legal_acceptances;
CREATE TRIGGER trg_legal_acceptances_immutable
  BEFORE UPDATE OR DELETE ON public.legal_acceptances
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_legal_acceptance_mutation();

-- ============================================================================
-- 4. ACCOUNT DELETION REQUESTS (Customer & Owner Deletion Workflow)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.account_deletion_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_reference text NOT NULL UNIQUE,
  user_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  user_public_ref text,
  user_role text NOT NULL,
  reason text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (
    status IN ('pending', 'under_review', 'approved', 'rejected', 'processing', 'completed')
  ),
  reauthenticated_at timestamptz,
  requested_at timestamptz NOT NULL DEFAULT now(),
  reviewed_at timestamptz,
  reviewed_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  completed_at timestamptz,
  rejection_reason text,
  retention_reason text,
  retention_review_date timestamptz,
  obligations_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  processing_summary jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Prevent unlimited duplicate open deletion requests per user
CREATE UNIQUE INDEX IF NOT EXISTS idx_deletion_requests_one_active_per_user
  ON public.account_deletion_requests (user_id)
  WHERE user_id IS NOT NULL AND status IN ('pending', 'under_review', 'approved', 'processing');

CREATE INDEX IF NOT EXISTS idx_deletion_requests_status_role
  ON public.account_deletion_requests (status, user_role, requested_at DESC);

CREATE INDEX IF NOT EXISTS idx_deletion_requests_user
  ON public.account_deletion_requests (user_id, requested_at DESC);

DROP TRIGGER IF EXISTS trg_account_deletion_requests_updated_at ON public.account_deletion_requests;
CREATE TRIGGER trg_account_deletion_requests_updated_at
  BEFORE UPDATE ON public.account_deletion_requests
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at_timestamp();

-- Internal admin notes stored separately so users can never query internal notes
CREATE TABLE IF NOT EXISTS public.account_deletion_admin_notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  deletion_request_id uuid NOT NULL REFERENCES public.account_deletion_requests(id) ON DELETE CASCADE,
  author_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  author_role text NOT NULL,
  note text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_deletion_admin_notes_req
  ON public.account_deletion_admin_notes (deletion_request_id, created_at DESC);

-- ============================================================================
-- 5. DATA RETENTION RECORDS (Anonymized / Statutory Retention Tracking)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.data_retention_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  deletion_request_id uuid REFERENCES public.account_deletion_requests(id) ON DELETE SET NULL,
  subject_ref text NOT NULL,
  data_category text NOT NULL CHECK (
    data_category IN (
      'payment_transactions',
      'tax_accounting',
      'booking_records',
      'consent_evidence',
      'dispute_fraud'
    )
  ),
  legal_basis text NOT NULL,
  retention_review_date timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'retained' CHECK (status IN ('retained', 'reviewed', 'purged')),
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_data_retention_records_review
  ON public.data_retention_records (status, retention_review_date ASC);

DROP TRIGGER IF EXISTS trg_data_retention_records_updated_at ON public.data_retention_records;
CREATE TRIGGER trg_data_retention_records_updated_at
  BEFORE UPDATE ON public.data_retention_records
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at_timestamp();

-- ============================================================================
-- 6. CONTACT US & GRIEVANCE SUBMISSIONS
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.contact_submissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference_number text NOT NULL UNIQUE,
  user_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  name text NOT NULL,
  email text NOT NULL,
  phone text,
  category text NOT NULL CHECK (
    category IN (
      'booking_support',
      'owner_support',
      'payment_refund',
      'privacy_deletion',
      'complaint_grievance',
      'general'
    )
  ),
  booking_reference text,
  subject text NOT NULL,
  message text NOT NULL,
  status text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'in_progress', 'resolved', 'closed')),
  ip_hash text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_contact_submissions_status
  ON public.contact_submissions (status, category, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_contact_submissions_ip_hash
  ON public.contact_submissions (ip_hash, created_at DESC)
  WHERE ip_hash IS NOT NULL;

DROP TRIGGER IF EXISTS trg_contact_submissions_updated_at ON public.contact_submissions;
CREATE TRIGGER trg_contact_submissions_updated_at
  BEFORE UPDATE ON public.contact_submissions
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at_timestamp();

-- ============================================================================
-- 7. LEGAL & COMPLIANCE AUDIT LOGS (Strictly Append-Only, Admin Only)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.legal_audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  actor_role text NOT NULL,
  action text NOT NULL,
  entity_type text NOT NULL CHECK (
    entity_type IN (
      'legal_document',
      'legal_acceptance',
      'deletion_request',
      'business_settings',
      'contact_submission',
      'data_retention'
    )
  ),
  entity_id text NOT NULL,
  target_user_id uuid,
  details text NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_legal_audit_logs_entity
  ON public.legal_audit_logs (entity_type, entity_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_legal_audit_logs_created
  ON public.legal_audit_logs (created_at DESC);

DROP TRIGGER IF EXISTS trg_legal_audit_logs_immutable ON public.legal_audit_logs;
CREATE TRIGGER trg_legal_audit_logs_immutable
  BEFORE UPDATE OR DELETE ON public.legal_audit_logs
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_audit_log_mutation();

-- ============================================================================
-- 8. ROW LEVEL SECURITY (RLS)
-- ============================================================================
ALTER TABLE public.legal_business_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.legal_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.legal_acceptances ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.account_deletion_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.account_deletion_admin_notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.data_retention_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.contact_submissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.legal_audit_logs ENABLE ROW LEVEL SECURITY;

-- legal_business_settings: Public read of business/contact configuration; Admin only write
DROP POLICY IF EXISTS "Legal business settings public read" ON public.legal_business_settings;
CREATE POLICY "Legal business settings public read"
  ON public.legal_business_settings FOR SELECT
  USING (true);

DROP POLICY IF EXISTS "Legal business settings admin manage" ON public.legal_business_settings;
CREATE POLICY "Legal business settings admin manage"
  ON public.legal_business_settings FOR ALL TO authenticated
  USING (public.is_legal_admin())
  WITH CHECK (public.is_legal_admin());

-- legal_documents: Public can read published only; Admins can read/write all
DROP POLICY IF EXISTS "Legal documents published read" ON public.legal_documents;
CREATE POLICY "Legal documents published read"
  ON public.legal_documents FOR SELECT
  USING (status = 'published' OR public.is_legal_admin());

DROP POLICY IF EXISTS "Legal documents admin manage" ON public.legal_documents;
CREATE POLICY "Legal documents admin manage"
  ON public.legal_documents FOR ALL TO authenticated
  USING (public.is_legal_admin())
  WITH CHECK (public.is_legal_admin());

-- legal_acceptances: Users read own; Admins read all; Users can insert own accepted=true only; immutable
DROP POLICY IF EXISTS "Legal acceptances read own or admin" ON public.legal_acceptances;
CREATE POLICY "Legal acceptances read own or admin"
  ON public.legal_acceptances FOR SELECT TO authenticated
  USING (user_id = auth.uid() OR public.is_legal_admin());

DROP POLICY IF EXISTS "Legal acceptances insert own" ON public.legal_acceptances;
CREATE POLICY "Legal acceptances insert own"
  ON public.legal_acceptances FOR INSERT TO authenticated
  WITH CHECK (
    user_id = auth.uid()
    AND accepted = true
  );

-- account_deletion_requests: Users read own and create own pending; Admins manage
DROP POLICY IF EXISTS "Deletion requests read own or admin" ON public.account_deletion_requests;
CREATE POLICY "Deletion requests read own or admin"
  ON public.account_deletion_requests FOR SELECT TO authenticated
  USING (user_id = auth.uid() OR public.is_legal_admin());

DROP POLICY IF EXISTS "Deletion requests insert own" ON public.account_deletion_requests;
CREATE POLICY "Deletion requests insert own"
  ON public.account_deletion_requests FOR INSERT TO authenticated
  WITH CHECK (
    user_id = auth.uid()
    AND status = 'pending'
    AND reviewed_by IS NULL
    AND reviewed_at IS NULL
    AND completed_at IS NULL
  );

DROP POLICY IF EXISTS "Deletion requests admin update" ON public.account_deletion_requests;
CREATE POLICY "Deletion requests admin update"
  ON public.account_deletion_requests FOR UPDATE TO authenticated
  USING (public.is_legal_admin())
  WITH CHECK (public.is_legal_admin());

-- account_deletion_admin_notes: Strictly admin-only (never exposed to ordinary users)
DROP POLICY IF EXISTS "Deletion admin notes admin only" ON public.account_deletion_admin_notes;
CREATE POLICY "Deletion admin notes admin only"
  ON public.account_deletion_admin_notes FOR ALL TO authenticated
  USING (public.is_legal_admin())
  WITH CHECK (public.is_legal_admin());

-- data_retention_records: Strictly admin-only
DROP POLICY IF EXISTS "Data retention records admin only" ON public.data_retention_records;
CREATE POLICY "Data retention records admin only"
  ON public.data_retention_records FOR ALL TO authenticated
  USING (public.is_legal_admin())
  WITH CHECK (public.is_legal_admin());

-- contact_submissions: Users can read their own authenticated submissions; admins read/update all
DROP POLICY IF EXISTS "Contact submissions read own or admin" ON public.contact_submissions;
CREATE POLICY "Contact submissions read own or admin"
  ON public.contact_submissions FOR SELECT TO authenticated
  USING (user_id = auth.uid() OR public.is_legal_admin());

DROP POLICY IF EXISTS "Contact submissions admin update" ON public.contact_submissions;
CREATE POLICY "Contact submissions admin update"
  ON public.contact_submissions FOR UPDATE TO authenticated
  USING (public.is_legal_admin())
  WITH CHECK (public.is_legal_admin());

-- legal_audit_logs: Admin read only, zero ordinary user read/write
DROP POLICY IF EXISTS "Legal audit logs admin read" ON public.legal_audit_logs;
CREATE POLICY "Legal audit logs admin read"
  ON public.legal_audit_logs FOR SELECT TO authenticated
  USING (public.is_legal_admin());
