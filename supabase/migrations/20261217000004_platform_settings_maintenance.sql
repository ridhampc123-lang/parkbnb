-- =====================================================================
-- ParkBnB Platform Settings & Instant Realtime Maintenance Mode Migration
-- Idempotently creates public.platform_settings if absent and publishes
-- maintenance state changes over Supabase Realtime.
-- =====================================================================

CREATE TABLE IF NOT EXISTS public.platform_settings (
  id text PRIMARY KEY DEFAULT 'default',
  platform_commission_rate numeric(5,2) NOT NULL DEFAULT 10.00,
  gst_rate numeric(5,2) NOT NULL DEFAULT 18.00,
  temporary_hold_minutes integer NOT NULL DEFAULT 10,
  cancellation_window_hours integer NOT NULL DEFAULT 2,
  emergency_maintenance_mode boolean NOT NULL DEFAULT false,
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
    FOR ALL USING (public.is_admin());
END $$;

ALTER TABLE IF EXISTS public.platform_settings REPLICA IDENTITY FULL;
ALTER TABLE IF EXISTS public.legal_business_settings REPLICA IDENTITY FULL;

DO $$
DECLARE
  t text;
  tables_to_publish text[] := ARRAY['platform_settings', 'legal_business_settings'];
BEGIN
  FOREACH t IN ARRAY tables_to_publish LOOP
    IF EXISTS (
      SELECT 1 FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name = t
    ) AND NOT EXISTS (
      SELECT 1 FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = t
    ) THEN
      EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', t);
    END IF;
  END LOOP;
EXCEPTION WHEN OTHERS THEN
  NULL;
END $$;

