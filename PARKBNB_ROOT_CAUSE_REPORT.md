# PARKBNB — CRITICAL ROOT CAUSE INVESTIGATION REPORT

**Date:** November 29, 2026  
**Auditor:** Principal Software Architect, Senior Next.js Engineer, Supabase/PostgreSQL Database Architect  
**Project:** ParkBnB (`d:\parkbnb`)  
**Status:** Investigation Completed — Root Causes Confirmed with Evidence  

---

## EXECUTIVE SUMMARY

A forensic examination of the entire ParkBnB repository, Next.js App Router architecture, Supabase client initialization, authentication lifecycle, server actions, and live Supabase PostgreSQL database was conducted.

The investigation confirmed that the system suffers from **architectural dual-state bifurcation**:
1. An ephemeral in-memory / local disk JSON store (`MarketplaceStore` / `data/parkbnb-store.json`) was acting as the de facto database for customer, host, and admin panels.
2. PostgreSQL database operations silently failed or were swallowed in repository fallbacks, returning synthetic success to the UI.
3. Two independent, competing authentication systems existed (Supabase Auth and a custom HMAC-SHA256 JWT cookie system), neither of which properly refreshed sessions across requests.
4. Database RLS policies completely lacked an `INSERT` policy on `public.profiles`, and no database trigger existed on `auth.users` to provision application profiles.
5. Critical mutations (listing approvals, booking check-ins, extensions, and host verifications) updated only the in-memory Map, never executing database updates.

As a result, records existed only ephemerally in RAM or in single worker processes. Upon server restart, process recycling, or serverless cold-start (e.g., Vercel), records vanished, sessions terminated, and panels displayed desynchronized data.

---

## SECTION 1: CONFIRMED ROOT CAUSES & EVIDENCE

### ISSUE 1: In-Memory `MarketplaceStore` Bypassing PostgreSQL Authoritative Storage
- **Severity:** CRITICAL (P0)
- **Status:** CONFIRMED ROOT CAUSE
- **Exact Files & Locations:**
  - `src/lib/store/marketplace-store.ts` (Lines 120–373, 3426–3432)
  - `src/app/(admin)/admin/listings/page.tsx` (Lines 7–8)
  - `src/app/(provider)/host/spaces/page.tsx` (Lines 14–15)
  - `src/app/(customer)/account/bookings/page.tsx` (Lines 14–15)
  - `src/app/(customer)/account/vehicles/page.tsx` (Lines 12–13)
  - `src/app/(marketing)/page.tsx` (Lines 6–7)
  - `src/lib/db/supabase-repository.ts` (45 invocations of `getLocalStore()`)
- **Actual Implementation:**
  A 3,432-line in-memory store (`MarketplaceStore`) manages Maps for profiles, provider profiles, spaces, properties, vehicles, holds, bookings, and ledger entries. It attempts to synchronize to `data/parkbnb-store.json` using synchronous file I/O (`fs.writeFileSync`). Nearly all Server Components read directly from `getLocalStore()` rather than querying PostgreSQL.
- **Expected Implementation:**
  PostgreSQL must be the single authoritative source of truth. Every Server Component must query PostgreSQL via direct database queries. In-memory Maps must never be used as a primary datastore or cache across requests.
- **Why the Issue Occurs:**
  In multi-process Node.js environments (Next.js development mode, cluster mode) and serverless environments (Vercel Lambdas), memory is not shared between processes or containers. Data written to process A's memory is invisible to process B. Furthermore, serverless runtimes have read-only or ephemeral filesystems, meaning `parkbnb-store.json` is lost on container recycling.
- **Evidence:**
  `data/parkbnb-store.json` and 10 `.tmp.*` files exist in `d:\parkbnb\data`.
  Lines 14–15 in `src/app/(provider)/host/spaces/page.tsx`:
  ```typescript
  const store = getLocalStore();
  const spaces = store.getSpacesByProvider(session.user.id);
  ```
- **Reproduction Steps:**
  1. Start Next.js dev server (`npm run dev`).
  2. Create a space in the host panel.
  3. Kill the dev server process and delete `data/parkbnb-store.json`.
  4. Restart the dev server.
  5. The space is gone because it was never saved to PostgreSQL or depended entirely on the JSON file.
- **Permanent Fix:**
  1. Refactor all Server Components (`/host/spaces`, `/admin/listings`, `/account/bookings`, etc.) to query Supabase PostgreSQL directly.
  2. Deprecate and remove `MarketplaceStore` as an authoritative state container.

---

### ISSUE 2: Swallowed Database Insert Errors Producing Fake Success UI
- **Severity:** CRITICAL (P0)
- **Status:** CONFIRMED ROOT CAUSE
- **Exact Files & Locations:**
  - `src/lib/db/supabase-repository.ts` (Lines 199, 203, 533–578, 601)
  - `src/server/actions/space-actions.ts` (Lines 235–239)
  - `src/server/actions/auth-actions.ts` (Lines 261, 278)
- **Actual Implementation:**
  In `createParkingSpace`, `upsertProfile`, and `upsertProviderProfile`, errors from Supabase `upsert` or `insert` are caught with `console.warn` or empty catch blocks. The methods then return the optimistic in-memory object (`return normalizedSpace;`, `return mergedProfile;`) without propagating the error or throwing.
  In `createSpaceAction`, the code calls `store.createSpace(space)` immediately before `await repository.createParkingSpace(space)`. If the database write fails, the action still returns `{ success: true }`.
- **Expected Implementation:**
  The server action must wait for the PostgreSQL transaction/insert to succeed. If Supabase returns an error, the operation must immediately abort, rollback any optimistic state, log the structured error, and return an actionable error message to the client.
- **Why the Issue Occurs:**
  Defensive coding was implemented incorrectly to prevent "crashes", but this masked database schema mismatches, RLS rejections, and foreign key errors, giving users false confirmation that their listing or account was saved.
- **Evidence:**
  `src/lib/db/supabase-repository.ts` Lines 552–577:
  ```typescript
  if (error) {
    console.warn('[Repository] createParkingSpace error:', error.message);
  }
  ...
  return normalizedSpace;
  ```
- **Reproduction Steps:**
  1. Trigger an insert with an invalid foreign key or during a network failure.
  2. The server action returns `{ success: true }`.
  3. The UI shows a success message.
  4. Querying PostgreSQL shows zero new rows.
- **Permanent Fix:**
  Ensure `repository` methods check `error` and throw or return `{ error: error.message }`, and server actions check `res.error` before confirming success to the frontend.

---

### ISSUE 3: Missing Profiles RLS INSERT Policy & Missing Database Auth Trigger
- **Severity:** CRITICAL (P0)
- **Status:** CONFIRMED ROOT CAUSE
- **Exact Files & Locations:**
  - `supabase/migrations/20261121000001_initial_schema.sql` (Lines 624–627)
  - `supabase/complete_production_database_setup.sql` (Lines 798–804)
  - Live Supabase Database (`vfgagycdlphosxkjfxuv.supabase.co`)
- **Actual Implementation:**
  The RLS configuration on `public.profiles` only defined:
  - `CREATE POLICY "Profiles read own" ON profiles FOR SELECT USING (auth.uid() = id OR is_admin());`
  - `CREATE POLICY "Profiles update own" ON profiles FOR UPDATE USING (auth.uid() = id);`
  There is **NO INSERT POLICY** for `profiles`.
  Furthermore, there is no PostgreSQL trigger on `auth.users` to automatically create a profile in `public.profiles` when a user registers.
- **Expected Implementation:**
  1. A `SECURITY DEFINER` trigger `on_auth_user_created` must exist on `auth.users` to automatically insert a corresponding row into `public.profiles` upon user creation.
  2. An RLS INSERT policy `CREATE POLICY "Users can insert own profile" ON profiles FOR INSERT WITH CHECK (auth.uid() = id);` must exist.
- **Why the Issue Occurs:**
  Without an insert policy or database trigger, user registration via standard Supabase clients fails with an RLS violation. The application worked around this by using `getSupabaseServiceRoleClient()` or generating random UUIDs in `crypto.randomUUID()`.
- **Evidence:**
  Direct database query on `vfgagycdlphosxkjfxuv.supabase.co`:
  `auth.users` has 8 users, but `public.profiles` has only 4 users!
  The 4 users missing profiles: `super@admin.com`, `ridham@gmail.com`, `admin@parkbnb.com`, `admin@mango.com`.
- **Reproduction Steps:**
  1. Sign up a new user via Supabase Auth without the service role.
  2. Profile insertion fails with `new row violates row-level security policy for table "profiles"`.
- **Permanent Fix:**
  Deploy a migration creating the `handle_new_user()` trigger on `auth.users` and add the RLS INSERT policy on `public.profiles`. Backfill the 4 missing profiles immediately.

---

### ISSUE 4: OTP Registration Violating `profiles.id REFERENCES auth.users(id)`
- **Severity:** HIGH (P1)
- **Status:** CONFIRMED ROOT CAUSE
- **Exact Files & Locations:**
  - `src/server/actions/otp-actions.ts` (Lines 190–214)
- **Actual Implementation:**
  In `verifyOtpAction`, when a new phone customer verifies an OTP:
  ```typescript
  const userId = crypto.randomUUID();
  const newProfile: Profile = {
    id: userId,
    customer_public_id: publicId,
    full_name: customerDetails?.fullName?.trim() || 'Valued Guest',
    phone: cleanPhone,
    ...
  };
  profile = await repository.upsertProfile(newProfile);
  ```
  It does not create a user in `auth.users`. It generates a random UUID and attempts to insert it into `public.profiles`.
- **Expected Implementation:**
  `public.profiles.id` has a foreign key constraint: `REFERENCES auth.users(id) ON DELETE CASCADE`.
  Any new customer must have a valid `auth.users` record (created via phone auth or admin phone user creation) before creating `public.profiles`.
- **Why the Issue Occurs:**
  Because `userId` does not exist in `auth.users`, PostgreSQL rejects the insert with `violates foreign key constraint "profiles_id_fkey"`. `repository.upsertProfile` catches and swallows the error, leaving the profile saved ONLY in `MarketplaceStore`.
- **Evidence:**
  `src/server/actions/otp-actions.ts` Line 193: `const userId = crypto.randomUUID();`.
  `supabase/migrations/20261121000001_initial_schema.sql` Line 65: `id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE`.
- **Reproduction Steps:**
  1. Enter mobile number and verify OTP as a new customer.
  2. Inspect Supabase PostgreSQL `profiles` table.
  3. No row is inserted; user only exists in memory.
- **Permanent Fix:**
  When a phone-based customer is verified, create or link a valid `auth.users` entity (or ensure phone user exists in Supabase Auth), and use its `id` for `profiles`.

---

### ISSUE 5: Dual Authentication Systems and Lack of Session Refresh in Middleware
- **Severity:** CRITICAL (P0)
- **Status:** CONFIRMED ROOT CAUSE
- **Exact Files & Locations:**
  - `src/middleware.ts` (Lines 7–35)
  - `src/lib/auth/session.ts` (Lines 44–71)
  - `src/lib/supabase/server.ts` (Lines 18–37)
- **Actual Implementation:**
  1. The app sets both `sb-<ref>-auth-token` (Supabase SSR) and `parkbnb_auth_token` (custom JWT).
  2. `middleware.ts` checks ONLY `parkbnb_auth_token`. It **never** invokes Supabase SSR session refresh (`updateSession`).
  3. Supabase access tokens expire every 3,600 seconds (1 hour).
  4. Server Components in Next.js 15 cannot set cookies during read operations (`cookies().set()` throws or is ignored).
- **Expected Implementation:**
  Next.js App Router requires Supabase session refreshing to occur inside `middleware.ts` on every request. When the access token expires, the middleware uses the refresh token to renew it and attaches updated cookies to both the request and response.
- **Why the Issue Occurs:**
  Because the middleware did not refresh the Supabase session, after 1 hour the Supabase session expired. On the next request, `supabase.auth.getUser()` failed. `getServerSession` fell back to `parkbnb_auth_token`. If `SESSION_SECRET` was rotated or if the session reached expiration, the user was instantly and unexpectedly logged out.
- **Evidence:**
  `src/middleware.ts` contains no Supabase client or token refresh logic:
  ```typescript
  const authToken = request.cookies.get('parkbnb_auth_token')?.value;
  const hasAuth = Boolean(authToken && authToken.length > 10);
  ```
- **Reproduction Steps:**
  1. Log in.
  2. Wait 1 hour (or manually expire the Supabase token).
  3. Attempt an action requiring authenticated Supabase client.
  4. Operation fails or user is logged out.
- **Permanent Fix:**
  1. Implement modern `@supabase/ssr` middleware that refreshes sessions on every route.
  2. Unify session management so Supabase Auth is the single authoritative identity provider.

---

### ISSUE 6: Admin Operations Updating Only In-Memory Store
- **Severity:** HIGH (P1)
- **Status:** CONFIRMED ROOT CAUSE
- **Exact Files & Locations:**
  - `src/server/actions/admin-actions.ts` (Lines 405–432, 434–455, 470–495)
- **Actual Implementation:**
  In `updateListingVerificationStatusAction` (approving or rejecting a listing):
  ```typescript
  store.updateSpace(params.spaceId, {
    status: params.status,
    is_active: params.status === 'approved',
  });
  ```
  It does **not** call Supabase or `repository.updateParkingSpace`.
- **Expected Implementation:**
  Admin approval must execute an `UPDATE parking_spaces SET status = 'approved', is_active = true WHERE id = $1` in PostgreSQL.
- **Why the Issue Occurs:**
  The action only updated the in-memory JavaScript Map. When a customer searched `/search`, the query hit PostgreSQL, where `status` was still `'submitted'` and `is_active = false`. The listing was never visible to customers.
- **Evidence:**
  `src/server/actions/admin-actions.ts` Line 411: Only `store.updateSpace(...)` is called. No `repository` or `supabase` call exists in that action!
- **Reproduction Steps:**
  1. Host creates a space (status: 'submitted').
  2. Admin approves space via Admin Console.
  3. Admin UI shows "Approved".
  4. Open `/search` in Customer portal.
  5. The space does not appear in search results because PostgreSQL was never updated.
- **Permanent Fix:**
  Update `updateListingVerificationStatusAction`, `toggleSpaceActiveAction`, and `updateSpacePricingAction` to execute `repository.updateParkingSpace` and verify PostgreSQL updates.

---

### ISSUE 7: Data Discrepancies in Repository Fallbacks (`data.length > 0`)
- **Severity:** MEDIUM (P2)
- **Status:** CONFIRMED ROOT CAUSE
- **Exact Files & Locations:**
  - `src/lib/db/supabase-repository.ts` (Lines 351, 384, 433)
- **Actual Implementation:**
  In `getApprovedSpaces`, `getAllSpaces`, and `getSpacesByProvider`:
  ```typescript
  if (!error && data && data.length > 0) {
    return data as unknown as ParkingSpace[];
  }
  return getLocalStore().getSpacesByProvider(providerId);
  ```
- **Expected Implementation:**
  If PostgreSQL returns `data = []` with `error = null`, that means the user legitimately has 0 spaces! It must return `[]`.
- **Why the Issue Occurs:**
  Checking `data.length > 0` causes an empty database result to trigger the fallback to `MarketplaceStore`, which returns hardcoded Ahmedabad mock listings (`spc-prahladnagar-01`, etc.). If a new host has 0 listings in PostgreSQL, they see mock listings or stale cached listings.
- **Evidence:**
  `src/lib/db/supabase-repository.ts` Line 433:
  `if (!error && data && data.length > 0)`
- **Reproduction Steps:**
  1. Create a brand new host with no listings in Supabase.
  2. Query `getSpacesByProvider(newHostId)`.
  3. Because `data.length === 0`, it returns local store fallback listings instead of an empty array.
- **Permanent Fix:**
  Return `data || []` whenever `!error`. Never fall back to mock data when PostgreSQL returns a successful query.

---

## SECTION 2: ENVIRONMENT & CONNECTION VERIFICATION

The environment and database connection were verified via server-side diagnostics:
- **Supabase URL:** `https://vfgagycdlphosxkjfxuv.supabase.co` (Consistent across `.env.local`, `NEXT_PUBLIC_SUPABASE_URL`, and `SUPABASE_URL`).
- **Keys:** `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SERVICE_ROLE_KEY` are all present, valid, and connect directly to the project.
- **Storage:** Bucket `parking-photos` is present and public in Supabase Storage.
- **Tables Verified in Supabase:**
  - `profiles`: 4 rows (4 auth users missing profiles)
  - `provider_profiles`: 4 rows
  - `properties`: 4 rows
  - `parking_spaces`: 4 rows (2 approved/active, 2 inactive)
  - `parking_space_photos`: 1 row
  - `customer_vehicles`: 4 rows
  - `bookings`: 3 rows
  - `otp_verifications`: present
  - `customer_sessions`: present
  - `availability_rules`: present
  - `provider_blocks`: present
  - `audit_logs`: 7 rows

---

## SECTION 3: SYSTEM REPAIR ACTION PLAN

To resolve these root causes permanently without breaking existing legitimate data or introducing superficial patches:

1. **Phase 3: Database Schema & RLS Migrations**
   - Apply SQL migration to add missing `INSERT` policy for `public.profiles`.
   - Create `on_auth_user_created` trigger on `auth.users` to automatically populate `public.profiles`.
   - Backfill missing profiles for existing users (`super@admin.com`, `ridham@gmail.com`, `admin@parkbnb.com`, `admin@mango.com`).
   - Fix RLS policy on `public.profiles` to ensure customers cannot read other customers' private data.

2. **Phase 4 & 5: Unified Supabase Authentication & Session Lifecycle**
   - Update `middleware.ts` to implement standard Supabase SSR session refreshing using `@supabase/ssr`.
   - Modernize `src/lib/supabase/server.ts` to use `getAll` / `setAll` cookie handlers compatible with Next.js 15.
   - Refactor `loginAction` and `registerAction` to use Supabase Auth as the single source of truth.
   - Ensure OTP verification creates/retrieves a genuine Supabase Auth user so foreign keys never fail.

3. **Phase 6 & 8: Authoritative Database Reads and Writes**
   - Update `createSpaceAction` to ensure `property` and `parking_spaces` are successfully inserted in PostgreSQL before reporting success.
   - Refactor `updateListingVerificationStatusAction` and other admin actions to update PostgreSQL tables directly.
   - Refactor `HostSpacesPage`, `AdminListingsPage`, and customer pages to load directly from `repository` (Supabase PostgreSQL), eliminating in-memory store reads.
   - Remove `data.length > 0` checks so empty states accurately represent zero database records.

4. **Phase 9, 10 & 12: Error Handling, Observability & Verification Testing**
   - Disallow swallowed exceptions in `repository`. Propagate genuine database errors to caller.
   - Run end-to-end multi-persona tests (Customer A/B, Owner A/B, Admin) against the database to confirm isolation, persistence, and cross-panel consistency.
