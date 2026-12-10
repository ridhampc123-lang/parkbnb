-- =========================================================================
-- ParkBnB Real-Time Multi-Panel Sync & Query Performance Migration
-- Ensures instant cross-panel synchronization (Customer, Host, Admin)
-- via Supabase Realtime + fast composite indexes for slow networks.
-- =========================================================================

-- 1. Enable REPLICA IDENTITY FULL on core operational tables
ALTER TABLE IF EXISTS public.bookings REPLICA IDENTITY FULL;
ALTER TABLE IF EXISTS public.parking_spaces REPLICA IDENTITY FULL;
ALTER TABLE IF EXISTS public.provider_profiles REPLICA IDENTITY FULL;
ALTER TABLE IF EXISTS public.cancellation_requests REPLICA IDENTITY FULL;
ALTER TABLE IF EXISTS public.support_tickets REPLICA IDENTITY FULL;
ALTER TABLE IF EXISTS public.booking_extensions REPLICA IDENTITY FULL;
ALTER TABLE IF EXISTS public.occupancy_confirmations REPLICA IDENTITY FULL;
ALTER TABLE IF EXISTS public.reviews REPLICA IDENTITY FULL;
ALTER TABLE IF EXISTS public.refund_entities REPLICA IDENTITY FULL;

-- 2. Idempotently add tables to the supabase_realtime publication
DO $$

1/1

Next.js 15.5.29 (outdated)
Webpack
Runtime Error


ENOENT: no such file or directory, open 'D:\parkbnb\.next\required-server-files.json'

Call Stack
19

Show 18 ignore-listed frame(s)
async N
.next\server\app\(marketing)\page.js (1:19215)
DECLARE
  tbl text;
  tables_to_publish text[] := ARRAY[
    'bookings',
    'parking_spaces',
    'provider_profiles',
    'cancellation_requests',
    'support_tickets',
    'booking_extensions',
    'occupancy_confirmations',
    'reviews',
    'refund_entities'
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
END $$;

-- 3. Composite & Covering Indexes for Fast Portal & Mobile Queries
CREATE INDEX IF NOT EXISTS idx_bookings_customer_created
  ON public.bookings(customer_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_bookings_provider_created
  ON public.bookings(provider_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_bookings_status_updated
  ON public.bookings(status, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_parking_spaces_provider_created
  ON public.parking_spaces(provider_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_parking_spaces_approved_active_created
  ON public.parking_spaces(status, is_active, created_at DESC)
  WHERE status = 'approved' AND is_active = true;

CREATE INDEX IF NOT EXISTS idx_customer_vehicles_customer_created
  ON public.customer_vehicles(customer_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_notifications_user_unread_created
  ON public.notifications(user_id, is_read, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_cancellation_requests_status_created
  ON public.cancellation_requests(status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_support_tickets_status_created
  ON public.support_tickets(status, created_at DESC);
