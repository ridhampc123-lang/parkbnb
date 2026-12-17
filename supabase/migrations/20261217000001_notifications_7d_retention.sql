-- =========================================================================
-- 7-day automatic retention for public.notifications
-- =========================================================================

CREATE INDEX IF NOT EXISTS idx_notifications_created_at
  ON public.notifications(created_at);

CREATE OR REPLACE FUNCTION public.cleanup_expired_notifications(retention_days integer DEFAULT 7)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  deleted_count integer := 0;
BEGIN
  DELETE FROM public.notifications
  WHERE created_at < now() - make_interval(days => GREATEST(1, retention_days));
  GET DIAGNOSTICS deleted_count = ROW_COUNT;
  RETURN deleted_count;
END;
$$;
