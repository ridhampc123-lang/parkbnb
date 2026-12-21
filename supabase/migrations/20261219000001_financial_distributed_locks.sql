-- ============================================================================
-- ParkBnB Phase 0 — Distributed PostgreSQL Financial Lease Lock
-- STATUS: REVIEW REQUIRED — DO NOT APPLY TO PRODUCTION WITHOUT STAGING TEST
--
-- Purpose:
--   Provides cross-instance mutual exclusion for Razorpay webhook handlers,
--   booking payment confirmations, transfers, and refunds across Vercel
--   serverless isolates (replacing in-memory-only globalThis locking).
--
-- Safety:
--   - Strictly additive & idempotent (CREATE TABLE IF NOT EXISTS, OR REPLACE).
--   - Zero changes to existing tables, columns, or user records.
--   - RLS enabled with zero public policies (accessible to service_role only).
--   - Expired leases are automatically reclaimed so crashes never deadlock.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.financial_locks (
  lock_key text PRIMARY KEY,
  owner_token text NOT NULL,
  acquired_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_financial_locks_expires_at
  ON public.financial_locks(expires_at);

ALTER TABLE public.financial_locks ENABLE ROW LEVEL SECURITY;

-- Atomically acquire (or reclaim expired) distributed lease lock.
-- Returns true if acquired by p_owner_token, false if held by another active caller.
CREATE OR REPLACE FUNCTION public.acquire_financial_lock(
  p_lock_key text,
  p_owner_token text,
  p_ttl_seconds integer DEFAULT 30
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_now timestamptz := now();
  v_expires_at timestamptz := v_now + make_interval(secs => GREATEST(5, LEAST(p_ttl_seconds, 120)));
  v_holder text;
BEGIN
  IF p_lock_key IS NULL OR btrim(p_lock_key) = '' THEN
    RAISE EXCEPTION 'lock_key is required';
  END IF;
  IF p_owner_token IS NULL OR btrim(p_owner_token) = '' THEN
    RAISE EXCEPTION 'owner_token is required';
  END IF;

  INSERT INTO public.financial_locks (lock_key, owner_token, acquired_at, expires_at)
  VALUES (p_lock_key, p_owner_token, v_now, v_expires_at)
  ON CONFLICT (lock_key) DO UPDATE
    SET owner_token = EXCLUDED.owner_token,
        acquired_at = EXCLUDED.acquired_at,
        expires_at = EXCLUDED.expires_at
    WHERE public.financial_locks.expires_at < v_now
       OR public.financial_locks.owner_token = EXCLUDED.owner_token
  RETURNING owner_token INTO v_holder;

  RETURN v_holder = p_owner_token;
END;
$$;

-- Release lock only if owned by caller token.
CREATE OR REPLACE FUNCTION public.release_financial_lock(
  p_lock_key text,
  p_owner_token text
)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  DELETE FROM public.financial_locks
  WHERE lock_key = p_lock_key
    AND owner_token = p_owner_token;
$$;

-- Restrict RPC execution strictly to service_role (never anon / authenticated)
REVOKE ALL ON FUNCTION public.acquire_financial_lock(text, text, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.release_financial_lock(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.acquire_financial_lock(text, text, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.release_financial_lock(text, text) TO service_role;
