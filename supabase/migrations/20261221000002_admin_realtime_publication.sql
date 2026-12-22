-- =========================================================================
-- ParkBnB Admin Decisions & Rules Real-Time Publication Migration
-- Idempotently enables REPLICA IDENTITY FULL and adds remaining admin
-- rule, profile, legal, guide, quick-book, and ledger tables to
-- supabase_realtime so multi-container cloud deployments sync every panel.
-- =========================================================================

ALTER TABLE IF EXISTS public.profiles REPLICA IDENTITY FULL;
ALTER TABLE IF EXISTS public.legal_documents REPLICA IDENTITY FULL;
ALTER TABLE IF EXISTS public.account_deletion_requests REPLICA IDENTITY FULL;
ALTER TABLE IF EXISTS public.how_it_works_guides REPLICA IDENTITY FULL;
ALTER TABLE IF EXISTS public.quick_book_settings REPLICA IDENTITY FULL;
ALTER TABLE IF EXISTS public.ledger_entries REPLICA IDENTITY FULL;

DO $$
DECLARE
  tbl text;
  tables_to_publish text[] := ARRAY[
    'profiles',
    'legal_documents',
    'account_deletion_requests',
    'how_it_works_guides',
    'quick_book_settings',
    'ledger_entries'
  ];
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    FOREACH tbl IN ARRAY tables_to_publish LOOP
      IF to_regclass('public.' || tbl) IS NOT NULL THEN
        IF NOT EXISTS (
          SELECT 1
          FROM pg_publication_tables
          WHERE pubname = 'supabase_realtime'
            AND schemaname = 'public'
            AND tablename = tbl
        ) THEN
          EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', tbl);
        END IF;
      END IF;
    END LOOP;
  END IF;
EXCEPTION WHEN OTHERS THEN
  NULL;
END $$;
