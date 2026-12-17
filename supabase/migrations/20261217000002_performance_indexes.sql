-- =========================================================================
-- ParkBnB Database Query Performance & Composite Indexes Migration
-- Non-destructive, idempotent indexes matching production filter/sort paths.
-- =========================================================================

CREATE INDEX IF NOT EXISTS idx_parking_spaces_property_status_active
  ON public.parking_spaces(property_id, status, is_active);

CREATE INDEX IF NOT EXISTS idx_parking_space_photos_space_order
  ON public.parking_space_photos(space_id, is_primary DESC, display_order ASC);

CREATE INDEX IF NOT EXISTS idx_properties_city_lower
  ON public.properties(lower(city));

CREATE INDEX IF NOT EXISTS idx_bookings_hold_pending_created
  ON public.bookings(status, created_at)
  WHERE status = 'hold_pending';

CREATE INDEX IF NOT EXISTS idx_bookings_created_at_desc
  ON public.bookings(created_at DESC);

CREATE INDEX IF NOT EXISTS idx_financial_ledger_entries_created_desc
  ON public.financial_ledger_entries(created_at DESC);

CREATE INDEX IF NOT EXISTS idx_audit_logs_created_desc
  ON public.audit_logs(created_at DESC);

CREATE INDEX IF NOT EXISTS idx_profiles_role_status
  ON public.profiles(role, status);

DO $$
BEGIN
  IF to_regclass('public.quick_booking_settings') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS idx_quick_booking_settings_listing
      ON public.quick_booking_settings(listing_id);
  END IF;
END $$;
