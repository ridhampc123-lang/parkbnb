-- ============================================================================
-- PARKBNB ADVANCED LOCATION, CITY SELECTION & GEO-DISCOVERY MIGRATION
-- ============================================================================

-- 1. Countries Table
CREATE TABLE IF NOT EXISTS countries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL UNIQUE,
  iso_code text NOT NULL UNIQUE,
  currency text NOT NULL DEFAULT 'INR',
  phone_code text NOT NULL DEFAULT '+91',
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 2. States Table
CREATE TABLE IF NOT EXISTS states (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  country_id uuid NOT NULL REFERENCES countries(id) ON DELETE RESTRICT,
  name text NOT NULL,
  code text NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(country_id, name)
);

-- 3. Enhance Cities Table
ALTER TABLE cities ADD COLUMN IF NOT EXISTS state_id uuid REFERENCES states(id) ON DELETE RESTRICT;
ALTER TABLE cities ADD COLUMN IF NOT EXISTS country_id uuid REFERENCES countries(id) ON DELETE RESTRICT;
ALTER TABLE cities ADD COLUMN IF NOT EXISTS code text;
ALTER TABLE cities ADD COLUMN IF NOT EXISTS latitude numeric(10, 7);
ALTER TABLE cities ADD COLUMN IF NOT EXISTS longitude numeric(10, 7);
ALTER TABLE cities ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

-- Prevent duplicate cities within the same state
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'uq_cities_name_state'
  ) THEN
    ALTER TABLE cities ADD CONSTRAINT uq_cities_name_state UNIQUE (name, state);
  END IF;
EXCEPTION WHEN OTHERS THEN
  NULL;
END $$;

-- 4. Localities / Areas Table
CREATE TABLE IF NOT EXISTS localities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  city_id uuid NOT NULL REFERENCES cities(id) ON DELETE RESTRICT,
  name text NOT NULL,
  postal_code text,
  latitude numeric(10, 7),
  longitude numeric(10, 7),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(city_id, name)
);

-- 5. Properties Foreign Keys & Location Metadata
ALTER TABLE properties ADD COLUMN IF NOT EXISTS country_id uuid REFERENCES countries(id) ON DELETE RESTRICT;
ALTER TABLE properties ADD COLUMN IF NOT EXISTS state_id uuid REFERENCES states(id) ON DELETE RESTRICT;
ALTER TABLE properties ADD COLUMN IF NOT EXISTS city_id uuid REFERENCES cities(id) ON DELETE RESTRICT;
ALTER TABLE properties ADD COLUMN IF NOT EXISTS locality_id uuid REFERENCES localities(id) ON DELETE SET NULL;
ALTER TABLE properties ADD COLUMN IF NOT EXISTS location_review_required boolean NOT NULL DEFAULT false;

-- 6. User Profile Location Preferences
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS preferred_city_id uuid REFERENCES cities(id) ON DELETE SET NULL;
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS preferred_city text;

-- 7. High-Performance Location Indexes
CREATE INDEX IF NOT EXISTS idx_states_country_active ON states(country_id, is_active);
CREATE INDEX IF NOT EXISTS idx_cities_state_active ON cities(state_id, is_active);
CREATE INDEX IF NOT EXISTS idx_cities_active ON cities(is_active);
CREATE INDEX IF NOT EXISTS idx_cities_name ON cities(name);
CREATE INDEX IF NOT EXISTS idx_localities_city_active ON localities(city_id, is_active);
CREATE INDEX IF NOT EXISTS idx_localities_name ON localities(name);
CREATE INDEX IF NOT EXISTS idx_properties_city_id ON properties(city_id);
CREATE INDEX IF NOT EXISTS idx_properties_city_text ON properties(city);
CREATE INDEX IF NOT EXISTS idx_properties_locality_id ON properties(locality_id);
CREATE INDEX IF NOT EXISTS idx_properties_coords ON properties(latitude, longitude);
CREATE INDEX IF NOT EXISTS idx_parking_spaces_status_active ON parking_spaces(status, is_active);

-- 8. Row Level Security Policies (Idempotent)
ALTER TABLE countries ENABLE ROW LEVEL SECURITY;
ALTER TABLE states ENABLE ROW LEVEL SECURITY;
ALTER TABLE cities ENABLE ROW LEVEL SECURITY;
ALTER TABLE localities ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  DROP POLICY IF EXISTS "Public can view active countries" ON countries;
  CREATE POLICY "Public can view active countries" ON countries FOR SELECT USING (is_active = true);

  DROP POLICY IF EXISTS "Public can view active states" ON states;
  CREATE POLICY "Public can view active states" ON states FOR SELECT USING (is_active = true);

  DROP POLICY IF EXISTS "Public can view active cities" ON cities;
  CREATE POLICY "Public can view active cities" ON cities FOR SELECT USING (is_active = true);

  DROP POLICY IF EXISTS "Public can view active localities" ON localities;
  CREATE POLICY "Public can view active localities" ON localities FOR SELECT USING (is_active = true);

  DROP POLICY IF EXISTS "Staff can view all countries" ON countries;
  CREATE POLICY "Staff can view all countries" ON countries FOR SELECT TO authenticated
    USING (EXISTS (SELECT 1 FROM profiles WHERE id = auth.uid() AND role IN ('super_admin', 'admin', 'operations_manager')));

  DROP POLICY IF EXISTS "Staff can manage countries" ON countries;
  CREATE POLICY "Staff can manage countries" ON countries FOR ALL TO authenticated
    USING (EXISTS (SELECT 1 FROM profiles WHERE id = auth.uid() AND role IN ('super_admin', 'admin', 'operations_manager')));

  DROP POLICY IF EXISTS "Staff can view all states" ON states;
  CREATE POLICY "Staff can view all states" ON states FOR SELECT TO authenticated
    USING (EXISTS (SELECT 1 FROM profiles WHERE id = auth.uid() AND role IN ('super_admin', 'admin', 'operations_manager')));

  DROP POLICY IF EXISTS "Staff can manage states" ON states;
  CREATE POLICY "Staff can manage states" ON states FOR ALL TO authenticated
    USING (EXISTS (SELECT 1 FROM profiles WHERE id = auth.uid() AND role IN ('super_admin', 'admin', 'operations_manager')));

  DROP POLICY IF EXISTS "Staff can view all cities" ON cities;
  CREATE POLICY "Staff can view all cities" ON cities FOR SELECT TO authenticated
    USING (EXISTS (SELECT 1 FROM profiles WHERE id = auth.uid() AND role IN ('super_admin', 'admin', 'operations_manager')));

  DROP POLICY IF EXISTS "Staff can manage cities" ON cities;
  CREATE POLICY "Staff can manage cities" ON cities FOR ALL TO authenticated
    USING (EXISTS (SELECT 1 FROM profiles WHERE id = auth.uid() AND role IN ('super_admin', 'admin', 'operations_manager')));

  DROP POLICY IF EXISTS "Staff can view all localities" ON localities;
  CREATE POLICY "Staff can view all localities" ON localities FOR SELECT TO authenticated
    USING (EXISTS (SELECT 1 FROM profiles WHERE id = auth.uid() AND role IN ('super_admin', 'admin', 'operations_manager')));

  DROP POLICY IF EXISTS "Staff can manage localities" ON localities;
  CREATE POLICY "Staff can manage localities" ON localities FOR ALL TO authenticated
    USING (EXISTS (SELECT 1 FROM profiles WHERE id = auth.uid() AND role IN ('super_admin', 'admin', 'operations_manager')));
END $$;

-- 9. Seed India & Core States + Backfill Existing Data Safely
DO $$
DECLARE
  india_id uuid;
  gj_id uuid;
BEGIN
  INSERT INTO countries (name, iso_code, currency, phone_code, is_active)
  VALUES ('India', 'IND', 'INR', '+91', true)
  ON CONFLICT (iso_code) DO UPDATE SET name = EXCLUDED.name
  RETURNING id INTO india_id;

  IF india_id IS NULL THEN
    SELECT id INTO india_id FROM countries WHERE iso_code = 'IND';
  END IF;

  INSERT INTO states (country_id, name, code, is_active) VALUES
    (india_id, 'Gujarat', 'GJ', true),
    (india_id, 'Maharashtra', 'MH', true),
    (india_id, 'Delhi', 'DL', true),
    (india_id, 'Karnataka', 'KA', true),
    (india_id, 'Telangana', 'TS', true),
    (india_id, 'Tamil Nadu', 'TN', true),
    (india_id, 'West Bengal', 'WB', true),
    (india_id, 'Rajasthan', 'RJ', true),
    (india_id, 'Uttar Pradesh', 'UP', true),
    (india_id, 'Madhya Pradesh', 'MP', true)
  ON CONFLICT (country_id, name) DO NOTHING;

  -- Link existing cities to countries and states
  UPDATE cities c
  SET
    country_id = india_id,
    state_id = s.id
  FROM states s
  WHERE lower(c.state) = lower(s.name)
    AND (c.country_id IS NULL OR c.state_id IS NULL);

  -- Migrate existing service_areas into localities
  INSERT INTO localities (city_id, name, postal_code, latitude, longitude, is_active)
  SELECT sa.city_id, sa.name, sa.postal_codes[1], sa.latitude, sa.longitude, sa.is_active
  FROM service_areas sa
  ON CONFLICT (city_id, name) DO NOTHING;

  -- Backfill properties.city_id, state_id, country_id where exact city match exists
  UPDATE properties p
  SET
    city_id = c.id,
    state_id = c.state_id,
    country_id = c.country_id
  FROM cities c
  WHERE lower(trim(p.city)) = lower(trim(c.name))
    AND p.city_id IS NULL;

  -- Backfill properties.locality_id where exact locality match exists within city
  UPDATE properties p
  SET locality_id = l.id
  FROM localities l
  WHERE p.city_id = l.city_id
    AND lower(trim(p.area)) = lower(trim(l.name))
    AND p.locality_id IS NULL;

  -- Flag properties whose legacy city could not be matched cleanly for admin review
  UPDATE properties
  SET location_review_required = true
  WHERE city_id IS NULL;
END $$;

-- 10. Database-Level Nearby & Strict City-Bounded Search Function
CREATE OR REPLACE FUNCTION search_nearby_parking_spaces(
  p_city_id uuid,
  p_lat numeric,
  p_lng numeric,
  p_radius_km numeric DEFAULT 25
)
RETURNS TABLE (
  space_id uuid,
  distance_km numeric
)
LANGUAGE sql
STABLE
AS $$
  SELECT
    ps.id AS space_id,
    ROUND((
      6371 * acos(
        LEAST(1.0, GREATEST(-1.0,
          cos(radians(p_lat)) * cos(radians(pr.latitude)) *
          cos(radians(pr.longitude) - radians(p_lng)) +
          sin(radians(p_lat)) * sin(radians(pr.latitude))
        ))
      )
    )::numeric, 2) AS distance_km
  FROM parking_spaces ps
  JOIN properties pr ON pr.id = ps.property_id
  JOIN cities c ON lower(trim(c.name)) = lower(trim(pr.city))
  WHERE ps.status = 'approved'
    AND ps.is_active = true
    AND c.is_active = true
    AND (p_city_id IS NULL OR pr.city_id = p_city_id OR c.id = p_city_id)
    AND (
      6371 * acos(
        LEAST(1.0, GREATEST(-1.0,
          cos(radians(p_lat)) * cos(radians(pr.latitude)) *
          cos(radians(pr.longitude) - radians(p_lng)) +
          sin(radians(p_lat)) * sin(radians(pr.latitude))
        ))
      )
    ) <= p_radius_km
  ORDER BY distance_km ASC;
$$;
