# PARKBNB — PARKING AVAILABILITY, OWNER CONTROL & CONCURRENCY AUDIT

## 1. Executive Summary

This Phase 1 audit inspects ParkBnB's existing database schema, availability logic, owner calendar controls, customer booking checkout, payment webhooks, and concurrency protections.

While the initial PostgreSQL schema includes foundational tables (`parking_spaces`, `availability_rules`, `provider_blocks`, `booking_holds`, `bookings`) and a GiST exclusion constraint on confirmed/active bookings, critical gaps exist across persistence, timezone handling, schedule enforcement, owner open/close semantics, and atomic hold execution.

---

## 2. Existing Architecture & Confirmed Issues

### 2.1 Unused / Disconnected Database Tables (`availability_rules` & `provider_blocks`)
* **Location:** `supabase/migrations/20261121000001_initial_schema.sql` (Lines 164–181), `src/server/actions/host-actions.ts` (Lines 346–425), `src/lib/db/supabase-repository.ts` (Lines 1755–1829).
* **Confirmed Issue:**
  - `availability_rules` and `provider_blocks` exist in live PostgreSQL (`count: 0`), but `SupabaseRepository` has zero methods reading or writing them.
  - `host-actions.ts` (`createHostAvailabilityBlockAction`, `deleteHostAvailabilityBlockAction`, `getHostCalendarDataAction`) reads and writes ONLY `getLocalStore()` in memory/disk JSON (`data/parkbnb-store.json`), completely bypassing PostgreSQL. On Vercel multi-container deployments, blocks created by owners do not synchronize across containers or survive cold starts.
  - `SupabaseRepository.isSpaceAvailable()` only queries `bookings` and `booking_holds`, ignoring `provider_blocks`, `availability_rules`, and listing open/closed state.

### 2.2 Broken `create_booking_hold` RPC Return Signature & Missing Hold Exclusion
* **Location:** `supabase/migrations/20261121000001_initial_schema.sql` (Lines 441–484) vs `src/lib/db/supabase-repository.ts` (Lines 1694–1718).
* **Confirmed Issue:**
  - `create_booking_hold` SQL RPC returns `uuid` (a scalar), whereas `supabase-repository.ts` expects `data[0].success`, `data[0].hold_id`, and `data[0].expires_at`. Consequently, `createHold` falls back to `getLocalStore().createHold()`, losing PostgreSQL transaction locking in live cloud execution.
  - `booking_holds` table lacks a PostgreSQL GiST exclusion constraint on `(space_id WITH =, hold_duration_range WITH &&) WHERE (is_active = true)` and `check_space_availability` does not evaluate weekly schedules or owner availability open/closed settings.

### 2.3 Hardcoded UTC (`Z`) Timezone Bug in Search & Checkout
* **Location:** `src/app/(marketplace)/search/search-client.tsx` (Lines 82–83) and `src/app/(marketplace)/parking/[slug]/space-detail-client.tsx` (Lines 144–145, and availability check).
* **Confirmed Issue:**
  - Client code constructs timestamps using `` `${startDate}T${startTime}:00Z` ``. Treating Indian user wall-clock time (`10:00 AM` IST) as UTC (`10:00Z`) shifts the actual reservation by +5 hours 30 minutes (`15:30 IST`), corrupting schedule windows, booking intervals, and overlap checks.
  - Listings do not store or expose an explicit `timezone` (e.g., `Asia/Kolkata`).

### 2.4 Conflated Admin Verification Status (`is_active`) vs Owner Availability (`open`/`closed`)
* **Location:** `src/types/database.ts`, `src/server/actions/space-actions.ts` (`hostToggleSpaceStatusAction`), `src/server/actions/admin-actions.ts` (`toggleSpaceActiveAction`).
* **Confirmed Issue:**
  - `parking_spaces.is_active` is toggled by BOTH admins (suspending non-compliant listings) and owners (temporarily pausing availability). If an owner pauses a space and later clicks "Open", there is no separation from Admin suspension or emergency lock, nor is `last_availability_change_at` tracked.

### 2.5 Missing Weekly Recurring Schedule & Silent "Available 24/7" Assumption
* **Location:** `src/lib/store/marketplace-store.ts` (`checkAvailability`, Lines 2312–2427), `src/app/(provider)/host/calendar/calendar-client.tsx`.
* **Confirmed Issue:**
  - No weekly schedule editor or schedule evaluation exists. A newly approved space is silently treated as bookable 24 hours a day, 7 days a week—even when an owner only wants weekday daytime hours (`Mon–Fri 08:00–20:00`, weekends closed).

### 2.6 Failed Payment Webhook Leaves Temporary Hold Active Until Expiry
* **Location:** `src/app/api/webhooks/razorpay/route.ts` (Lines 94–105).
* **Confirmed Issue:**
  - When Razorpay sends `payment.failed`, the webhook sets `booking.status = 'payment_failed'` but does **not** release the active row in `booking_holds` (`releaseHold`), leaving the slot blocked until the 10-minute timer expires.

### 2.7 Missing Block Conflict Protection & Private Note Privacy Boundaries
* **Location:** `src/lib/store/marketplace-store.ts` (`createAvailabilityBlock`, Lines 3259–3315).
* **Confirmed Issue:**
  - Owner block creation should verify conflicts against BOTH confirmed/active bookings AND unexpired active holds before creation, and never leak private owner block reasons (`Maintenance`, `Family event`, etc.) to customer endpoints.

---

## 3. Required Schema Extensions (Adapting Existing Tables Safely)

Instead of creating duplicate booking engines or discarding existing `bookings`, `booking_holds`, `availability_rules`, or `provider_blocks`, extend cleanly:

1. **Extend `parking_spaces`:**
   - `availability_status` (`text NOT NULL DEFAULT 'open'` — `'open' | 'closed'`)
   - `availability_schedule_mode` (`text NOT NULL DEFAULT 'every_day'` — `'every_day' | 'custom_weekly'`)
   - `availability_timezone` (`text NOT NULL DEFAULT 'Asia/Kolkata'`)
   - `availability_updated_at` (`timestamptz NOT NULL DEFAULT now()`)
   - `availability_updated_by` (`uuid REFERENCES profiles(id)`)
   - `min_lead_time_minutes` (`integer NOT NULL DEFAULT 0`)
   - `booking_notice_hours` (`integer NOT NULL DEFAULT 0`)
   - `admin_availability_override` (`text` — `NULL | 'force_closed'` for emergency admin restrictions)

2. **Extend `availability_rules`:**
   - Supports multiple availability windows per `day_of_week` (`0=Sun..6=Sat`), `is_enabled boolean NOT NULL DEFAULT true`, `start_time time`, `end_time time`, `updated_at timestamptz`.

3. **Extend `provider_blocks`:**
   - Add `block_type` (`'full_day' | 'time_range' | 'multi_day' | 'recurring_closure'`), `private_note text`, `is_active boolean DEFAULT true`, `created_by uuid`, `updated_at timestamptz`. (Keep `reason` for backward compatibility, strictly restricted to owner/admin RLS.)

4. **Create `availability_audit_logs`:**
   - `id uuid`, `space_id uuid`, `actor_id uuid`, `actor_role text`, `action_type text`, `previous_state jsonb`, `new_state jsonb`, `reason text`, `reference_id text`, `created_at timestamptz`.

5. **PostgreSQL Concurrency & Exclusion Constraints:**
   - Keep `no_overlapping_confirmed_bookings` GiST exclusion constraint on `bookings` (`WHERE status IN ('confirmed', 'active')`).
   - Add `no_overlapping_active_holds` GiST exclusion constraint on `booking_holds` (`WHERE is_active = true`) or atomic lock + cleanup inside `create_booking_hold` RPC returning `(success boolean, hold_id uuid, expires_at timestamptz, error_code text, error_message text)`.
   - Upgrade `check_space_availability` SQL function to evaluate `availability_status`, `admin_availability_override`, `availability_rules` (converted into `availability_timezone`, e.g., `'Asia/Kolkata'`), `provider_blocks`, `bookings`, and `booking_holds` atomically!

---

## 4. Migration & Compatibility Plan

- Existing bookings (`status IN ('confirmed', 'active', 'completed', ...)`), `parking_spaces`, and `profiles` remain 100% intact.
- Existing `parking_spaces` safely default to `availability_status = 'open'`, `availability_schedule_mode = 'every_day'`, `availability_timezone = 'Asia/Kolkata'`, with explicit UI visibility so owners can switch to custom schedules or close anytime.
- RLS policies protect `availability_rules`, `provider_blocks`, and `availability_audit_logs` so:
  - Customers can evaluate availability via safe public functions / sanitized slot availability without ever reading private owner notes or internal block reasons.
  - Owners can only manage rules/blocks/settings for their own listings.
  - Admins have read access across all schedules, blocks, conflicts, audit logs, and emergency restriction capability.
