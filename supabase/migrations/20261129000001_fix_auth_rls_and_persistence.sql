-- ============================================================================
-- 20261129000001_fix_auth_rls_and_persistence.sql
-- Fix Auth Trigger, Profile Auto-Provisioning, RLS Boundaries & Column Alignment
-- ============================================================================

-- 1. Align Provider Profile Columns
ALTER TABLE public.provider_profiles 
  ADD COLUMN IF NOT EXISTS upi_id text,
  ADD COLUMN IF NOT EXISTS payout_preference text DEFAULT 'bank_transfer',
  ADD COLUMN IF NOT EXISTS commission_rate numeric(4, 2) DEFAULT 0.15;

-- 2. Ensure Correct Public ID Indexes
CREATE UNIQUE INDEX IF NOT EXISTS idx_profiles_customer_public_id 
  ON public.profiles(customer_public_id) 
  WHERE customer_public_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_provider_profiles_owner_public_id 
  ON public.provider_profiles(owner_public_id) 
  WHERE owner_public_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_parking_spaces_space_public_id 
  ON public.parking_spaces(space_public_id) 
  WHERE space_public_id IS NOT NULL;

-- 3. Row Level Security Policies for Profiles
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;

-- Allow users to read their own profile or admins to read all profiles
DROP POLICY IF EXISTS "Profiles read own" ON public.profiles;
DROP POLICY IF EXISTS "Public read basic profiles" ON public.profiles;
DROP POLICY IF EXISTS "Users read own profile" ON public.profiles;
CREATE POLICY "Users read own profile" ON public.profiles 
  FOR SELECT USING (auth.uid() = id OR public.is_admin());

-- Allow authenticated users to insert their own profile matching auth.uid()
DROP POLICY IF EXISTS "Users insert own profile" ON public.profiles;
CREATE POLICY "Users insert own profile" ON public.profiles 
  FOR INSERT WITH CHECK (auth.uid() = id);

-- Allow users to update their own profile; admins can update all profiles
DROP POLICY IF EXISTS "Profiles update own" ON public.profiles;
DROP POLICY IF EXISTS "Users can update own profile" ON public.profiles;
DROP POLICY IF EXISTS "Users update own profile" ON public.profiles;
CREATE POLICY "Users update own profile" ON public.profiles 
  FOR UPDATE USING (auth.uid() = id OR public.is_admin());

-- 4. Row Level Security Policies for Provider Profiles
ALTER TABLE public.provider_profiles ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Provider read own" ON public.provider_profiles;
CREATE POLICY "Provider read own" ON public.provider_profiles 
  FOR SELECT USING (auth.uid() = id OR public.is_admin());

DROP POLICY IF EXISTS "Provider insert own" ON public.provider_profiles;
CREATE POLICY "Provider insert own" ON public.provider_profiles 
  FOR INSERT WITH CHECK (auth.uid() = id);

DROP POLICY IF EXISTS "Provider update own" ON public.provider_profiles;
CREATE POLICY "Provider update own" ON public.provider_profiles 
  FOR UPDATE USING (auth.uid() = id OR public.is_admin());

-- 5. Row Level Security Policies for Parking Spaces
ALTER TABLE public.parking_spaces ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Spaces public view" ON public.parking_spaces;
DROP POLICY IF EXISTS "Anyone can discover approved active parking spaces" ON public.parking_spaces;
CREATE POLICY "Spaces public view" ON public.parking_spaces 
  FOR SELECT USING (
    (status = 'approved' AND is_active = true) OR 
    provider_id = auth.uid() OR 
    public.is_admin()
  );

DROP POLICY IF EXISTS "Spaces provider manage" ON public.parking_spaces;
CREATE POLICY "Spaces provider manage" ON public.parking_spaces 
  FOR ALL USING (provider_id = auth.uid() OR public.is_admin())
  WITH CHECK (provider_id = auth.uid() OR public.is_admin());

-- 6. Row Level Security Policies for Customer Vehicles
ALTER TABLE public.customer_vehicles ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Vehicles customer manage" ON public.customer_vehicles;
CREATE POLICY "Vehicles customer manage" ON public.customer_vehicles 
  FOR ALL USING (customer_id = auth.uid() OR public.is_admin())
  WITH CHECK (customer_id = auth.uid() OR public.is_admin());

-- 7. Row Level Security Policies for Bookings
ALTER TABLE public.bookings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Bookings view" ON public.bookings;
CREATE POLICY "Bookings view" ON public.bookings 
  FOR SELECT USING (customer_id = auth.uid() OR provider_id = auth.uid() OR public.is_admin());

DROP POLICY IF EXISTS "Bookings insert" ON public.bookings;
CREATE POLICY "Bookings insert" ON public.bookings 
  FOR INSERT WITH CHECK (customer_id = auth.uid());

DROP POLICY IF EXISTS "Bookings update" ON public.bookings;
CREATE POLICY "Bookings update" ON public.bookings 
  FOR UPDATE USING (customer_id = auth.uid() OR provider_id = auth.uid() OR public.is_admin());

-- 8. Automated Profile Provisioning Trigger on auth.users
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger AS $$
DECLARE
  v_role user_role := 'customer';
  v_full_name text;
  v_phone text;
  v_public_id text;
  v_owner_public_id text;
BEGIN
  -- Determine role from metadata
  IF NEW.raw_user_meta_data->>'role' IN ('provider', 'admin', 'super_admin') THEN
    v_role := (NEW.raw_user_meta_data->>'role')::user_role;
  END IF;

  v_full_name := COALESCE(
    NEW.raw_user_meta_data->>'full_name',
    NEW.raw_user_meta_data->>'name',
    split_part(NEW.email, '@', 1),
    'Valued User'
  );

  v_phone := COALESCE(NEW.phone, NEW.raw_user_meta_data->>'phone');
  v_public_id := 'PBN-C-' || upper(substr(md5(random()::text || clock_timestamp()::text), 1, 8));

  -- Insert profile
  INSERT INTO public.profiles (
    id,
    customer_public_id,
    full_name,
    email,
    phone,
    phone_verified,
    role,
    status,
    created_at,
    updated_at
  )
  VALUES (
    NEW.id,
    v_public_id,
    v_full_name,
    NEW.email,
    v_phone,
    (NEW.phone_confirmed_at IS NOT NULL),
    v_role,
    'active',
    now(),
    now()
  )
  ON CONFLICT (id) DO UPDATE SET
    full_name = EXCLUDED.full_name,
    email = COALESCE(public.profiles.email, EXCLUDED.email),
    phone = COALESCE(public.profiles.phone, EXCLUDED.phone),
    updated_at = now();

  -- If provider, ensure provider profile exists
  IF v_role = 'provider' THEN
    v_owner_public_id := 'PBN-O-' || upper(substr(md5(random()::text || clock_timestamp()::text), 1, 8));
    INSERT INTO public.provider_profiles (
      id,
      owner_public_id,
      provider_type,
      verification_status,
      created_at,
      updated_at
    )
    VALUES (
      NEW.id,
      v_owner_public_id,
      'individual_residential',
      'approved',
      now(),
      now()
    )
    ON CONFLICT (id) DO NOTHING;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

-- Attach trigger to auth.users
DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- 9. Backfill any existing auth.users without profiles
DO $$
DECLARE
  u RECORD;
  v_role user_role;
  v_full_name text;
  v_public_id text;
  v_owner_public_id text;
BEGIN
  FOR u IN 
    SELECT * FROM auth.users 
    WHERE id NOT IN (SELECT id FROM public.profiles)
  LOOP
    v_role := 'customer';
    IF u.raw_user_meta_data->>'role' IN ('provider', 'admin', 'super_admin') THEN
      v_role := (u.raw_user_meta_data->>'role')::user_role;
    END IF;

    v_full_name := COALESCE(
      u.raw_user_meta_data->>'full_name',
      u.raw_user_meta_data->>'name',
      split_part(u.email, '@', 1),
      'Valued User'
    );

    v_public_id := 'PBN-C-' || upper(substr(md5(random()::text || clock_timestamp()::text), 1, 8));

    INSERT INTO public.profiles (
      id, customer_public_id, full_name, email, phone, phone_verified, role, status
    ) VALUES (
      u.id, v_public_id, v_full_name, u.email, u.phone, (u.phone_confirmed_at IS NOT NULL), v_role, 'active'
    ) ON CONFLICT (id) DO NOTHING;

    IF v_role = 'provider' THEN
      v_owner_public_id := 'PBN-O-' || upper(substr(md5(random()::text || clock_timestamp()::text), 1, 8));
      INSERT INTO public.provider_profiles (
        id, owner_public_id, provider_type, verification_status
      ) VALUES (
        u.id, v_owner_public_id, 'individual_residential', 'approved'
      ) ON CONFLICT (id) DO NOTHING;
    END IF;
  END LOOP;
END $$;
